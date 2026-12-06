/**
 * `session/page` → terminal turn facts.
 *
 * The page fixtures carry the exact durable event names the reference Session
 * log records (`turn/start`, `assistant/message`, `turn/end` with a
 * `TurnEndReasonMap` kind), so the probe is exercised through its real decode
 * path.
 */

import { describe, expect, it } from 'vitest'

import {
  SessionPageTurnOutcomeProbe,
  decodeTurnOutcomePage,
} from '../../adapter/turn-outcome-probe'
import { createRpcCaller } from '../../adapter/rpc'
import { rpcError, rpcOk, callArgs, FakeRpc, type RecordedCall } from './fixtures'

function pageRecord(type: string, seq: number, data: unknown): Record<string, unknown> {
  return {
    type: 'event',
    event: { type, seq, time: 1_700_000_000_000 + seq, data },
  }
}

function assistantMessage(turn: number, text: string, seq: number): Record<string, unknown> {
  return pageRecord('assistant/message', seq, {
    turn,
    step: 1,
    message: {
      id: `msg-${seq}`,
      role: 'assistant',
      content: [{ type: 'text', text }],
      source: { kind: 'model', provider: 'test', model: 'test-model' },
    },
    stream: [],
  })
}

function turnEnd(turn: number, kind: string, seq: number): Record<string, unknown> {
  return pageRecord('turn/end', seq, { turn, reason: { kind } })
}

function page(records: readonly unknown[]): Record<string, unknown> {
  return { records, hasMore: false, cursor: 100 }
}

function probeWith(handler: Parameters<FakeRpc['setHandler']>[0], timeoutMs?: number): {
  probe: SessionPageTurnOutcomeProbe
  rpc: FakeRpc
} {
  const rpc = new FakeRpc(handler)
  return {
    rpc,
    probe: new SessionPageTurnOutcomeProbe(
      createRpcCaller(rpc),
      timeoutMs === undefined ? {} : { timeoutMs },
    ),
  }
}

describe('SessionPageTurnOutcomeProbe', () => {
  it('reports a completed turn and its newest assistant text preview', async () => {
    const { probe, rpc } = probeWith(() =>
      rpcOk(
        page([
          pageRecord('turn/start', 1, { turn: 1 }),
          assistantMessage(1, 'First answer\nwith a second line', 2),
          assistantMessage(1, '  Newest answer  \nignored', 3),
          turnEnd(1, 'completed', 4),
        ]),
      ),
    )

    await expect(probe.probe('session-1')).resolves.toEqual({
      outcome: 'completed',
      replyPreview: 'Newest answer',
    })

    const call = rpc.calls[0] as RecordedCall
    expect(call.channel).toBe('/api')
    expect(call.endpoint).toBe('session/page')
    expect(callArgs(call)).toMatchObject({
      request: {
        address: { kind: 'session', sessionId: 'session-1' },
        maxMessages: 100,
      },
    })
  })

  it('maps aborted to stopped', async () => {
    const { probe } = probeWith(() =>
      rpcOk(
        page([
          pageRecord('turn/start', 1, { turn: 1 }),
          assistantMessage(1, 'Partial', 2),
          turnEnd(1, 'aborted', 3),
        ]),
      ),
    )
    await expect(probe.probe('session-1')).resolves.toEqual({
      outcome: 'stopped',
      replyPreview: 'Partial',
    })
  })

  it('maps every other terminal kind to failed', async () => {
    for (const kind of ['error', 'max-tokens', 'interrupted', 'blocked', 'forked']) {
      const { probe } = probeWith(() =>
        rpcOk(page([pageRecord('turn/start', 1, { turn: 1 }), turnEnd(1, kind, 2)])),
      )
      await expect(probe.probe('session-1')).resolves.toEqual({
        outcome: 'failed',
        replyPreview: null,
      })
    }
  })

  it('scopes the preview to the latest closed turn', async () => {
    const { probe } = probeWith(() =>
      rpcOk(
        page([
          pageRecord('turn/start', 1, { turn: 1 }),
          assistantMessage(1, 'Old answer', 2),
          turnEnd(1, 'completed', 3),
          pageRecord('turn/start', 4, { turn: 2 }),
          assistantMessage(2, 'New answer', 5),
          turnEnd(2, 'completed', 6),
        ]),
      ),
    )
    await expect(probe.probe('session-1')).resolves.toEqual({
      outcome: 'completed',
      replyPreview: 'New answer',
    })
  })

  it('returns null on a refused call', async () => {
    const { probe } = probeWith(() => rpcError('session/not-found', 'no such session'))
    await expect(probe.probe('session-1')).resolves.toBeNull()
  })

  it('returns null when the deadline elapses even if the carrier never settles', async () => {
    const { probe } = probeWith(() => new Promise(() => {}), 20)
    await expect(probe.probe('session-1')).resolves.toBeNull()
  })

  it('returns null on an unusable page', async () => {
    const { probe } = probeWith(() => rpcOk({ records: 'not-an-array' }))
    await expect(probe.probe('session-1')).resolves.toBeNull()
  })

  it('falls back to completed when the window carries no closed turn', async () => {
    const { probe } = probeWith(() => rpcOk(page([assistantMessage(1, 'Live answer', 1)])))
    await expect(probe.probe('session-1')).resolves.toEqual({
      outcome: 'completed',
      replyPreview: 'Live answer',
    })
  })
})

describe('decodeTurnOutcomePage', () => {
  it('returns null for an empty page and for an error result', () => {
    expect(decodeTurnOutcomePage(rpcOk(page([])))).toBeNull()
    expect(decodeTurnOutcomePage(rpcError('gateway/internal', 'boom'))).toBeNull()
  })

  it('strips a trivial enclosing code fence from the preview', () => {
    const facts = decodeTurnOutcomePage(
      rpcOk(
        page([
          pageRecord('turn/start', 1, { turn: 1 }),
          assistantMessage(1, '```ts\nconst value = 1\n```', 2),
          turnEnd(1, 'completed', 3),
        ]),
      ),
    )
    expect(facts).toEqual({ outcome: 'completed', replyPreview: 'const value = 1' })
  })

  it('rejects a turn/end without a reason kind', () => {
    expect(() =>
      decodeTurnOutcomePage(
        rpcOk(
          page([
            pageRecord('turn/start', 1, { turn: 1 }),
            pageRecord('turn/end', 2, { turn: 1, reason: {} }),
          ]),
        ),
      ),
    ).toThrow(/reason.kind/)
  })
})
