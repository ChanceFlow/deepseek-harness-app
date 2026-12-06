/**
 * The mux generation handshake and its roster fold.
 *
 * Every frame below is the exact JSON shape the pinned reference's Gateway
 * emits (`packages/api/gateway/src/stream-protocol.ts`,
 * `api/workspace-controller/src/types.ts`,
 * `api/session-controller/src/types.ts`, `api/remotes/src/remote-events.ts`).
 * The socket is driven by hand; the Connection controller, the frame parser and
 * the mux open burst are the real ones.
 */

import { parseRemoteStreamClientMessage } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionSummary } from '../../domain/session'
import {
  MuxSessionClient,
  type MuxSessionClientOptions,
} from '../../adapter/mux-session-client'
import { DSH_STREAM_ENDPOINTS } from '../../adapter/wire-endpoints'
import { FakeMuxSocket, FakeRpc, rpcOk, socketFactory } from './fixtures'

const kBaseUrl = 'http://127.0.0.1:3080'

interface Harness {
  readonly client: MuxSessionClient
  readonly sockets: FakeMuxSocket[]
  readonly rpc: FakeRpc
}

const clients: MuxSessionClient[] = []

afterEach(() => {
  for (const client of clients.splice(0, clients.length)) client.dispose()
})

function createHarness(options: Partial<MuxSessionClientOptions> = {}): Harness {
  const sockets: FakeMuxSocket[] = []
  const rpc = new FakeRpc(() => rpcOk({ items: [] }))
  const client = new MuxSessionClient({
    baseUrl: kBaseUrl,
    trustHostCertificate: false,
    webSocketFactory: socketFactory(sockets),
    rpc,
    ...options,
  })
  clients.push(client)
  return { client, sockets, rpc }
}

async function waitForSocket(harness: Harness): Promise<FakeMuxSocket> {
  await vi.waitFor(() => {
    expect(harness.sockets.length).toBe(1)
  })
  return harness.sockets[0] as FakeMuxSocket
}

function sendReady(socket: FakeMuxSocket, home = '/home/dsh'): void {
  socket.message({
    type: 'item',
    streamId: 'remote-events',
    value: { type: 'ready', clientId: 'client-generation-1', host: { home } },
  })
}

async function connect(harness: Harness): Promise<FakeMuxSocket> {
  const socket = await waitForSocket(harness)
  socket.open()
  sendReady(socket)
  await vi.waitFor(() => {
    expect(harness.client.getConnectionState().phase).toBe('connected')
  })
  return socket
}

function emit(socket: FakeMuxSocket, event: string, args: readonly unknown[]): void {
  socket.message({
    type: 'item',
    streamId: 'remote-events',
    value: { type: 'emit', event, args },
  })
}

function sessionOf(harness: Harness, sessionId: string): SessionSummary {
  const session = harness.client.getSessions().find((candidate) => candidate.id === sessionId)
  if (session === undefined) throw new Error(`session ${sessionId} is not in the roster`)
  return session
}

function summary(
  sessionId: string,
  overrides: {
    readonly title?: string
    readonly running?: boolean
    readonly blank?: boolean
    readonly updatedAt?: number
    readonly parentSessionId?: string
  } = {},
): Record<string, unknown> {
  return {
    sessionId,
    updatedAt: overrides.updatedAt ?? 1000,
    running: overrides.running ?? false,
    blank: overrides.blank ?? true,
    ...(overrides.parentSessionId === undefined
      ? {}
      : { parentSessionId: overrides.parentSessionId }),
    projections: {
      kind: 'sequenced',
      asOfSeq: 4,
      values: { title: overrides.title ?? '' },
    },
  }
}

function sendWorkspaceBaseline(
  socket: FakeMuxSocket,
  items: readonly Record<string, unknown>[],
  archived: readonly string[] = [],
): void {
  socket.message({
    type: 'item',
    streamId: 'workspace-follow',
    value: {
      type: 'baseline',
      value: { items, archivedSessionIds: archived, pinnedSessionIds: [] },
    },
  })
}

function sendControlBaseline(
  socket: FakeMuxSocket,
  projections: Record<string, unknown>,
): void {
  socket.message({
    type: 'item',
    streamId: 'session-control',
    value: { type: 'baseline', value: { projections } },
  })
}

describe('MuxSessionClient generation handshake', () => {
  it('opens workspace/follow, session/control and $events, then publishes the ready host', async () => {
    const harness = createHarness()
    const socket = await waitForSocket(harness)
    socket.open()

    const opens = socket.sent.map((text) => parseRemoteStreamClientMessage(text))
    expect(opens).toHaveLength(3)
    expect(opens).toEqual([
      {
        type: 'open',
        streamId: 'workspace-follow',
        endpoint: DSH_STREAM_ENDPOINTS.workspaceFollow,
        payload: { args: {} },
      },
      {
        type: 'open',
        streamId: 'session-control',
        endpoint: DSH_STREAM_ENDPOINTS.sessionControl,
        payload: { args: {} },
      },
      {
        type: 'open',
        streamId: 'remote-events',
        endpoint: DSH_STREAM_ENDPOINTS.events,
        payload: { args: {} },
      },
    ])

    sendReady(socket)
    await vi.waitFor(() => {
      expect(harness.client.getConnectionState()).toMatchObject({
        phase: 'connected',
        hostDescription: { home: '/home/dsh' },
        generation: 1,
      })
    })
    expect(harness.client.forwardedEventClientId).toBe('client-generation-1')
  })

  it('fails the generation loudly when the ready frame omits host.home', async () => {
    const diagnostics: string[] = []
    const harness = createHarness({
      onDiagnostic: (event) => {
        diagnostics.push(`${event.level}:${event.context}:${String(event.error)}`)
      },
    })
    const socket = await waitForSocket(harness)
    socket.open()
    socket.message({
      type: 'item',
      streamId: 'remote-events',
      value: { type: 'ready', clientId: 'client-1', host: {} },
    })

    await vi.waitFor(() => {
      expect(diagnostics.some((entry) => entry.includes('host.home'))).toBe(true)
    })
    expect(harness.client.getConnectionState().phase).not.toBe('connected')
  })

  it('re-dials on reconnectNow', async () => {
    const harness = createHarness()
    const first = await connect(harness)
    harness.client.reconnectNow()
    await vi.waitFor(() => {
      expect(harness.sockets.length).toBe(2)
    })
    expect(first.readyState).toBe(3)
  })
})

describe('MuxSessionClient roster fold', () => {
  it('folds workspace context, archive state, titles and the running completion edge', async () => {
    const harness = createHarness()
    const socket = await connect(harness)

    sendWorkspaceBaseline(
      socket,
      [
        {
          workspaceId: 'ws-1',
          path: '/repos/dsh-app',
          title: 'dsh-app',
          sessionIds: ['s1'],
        },
      ],
      ['s2'],
    )
    sendControlBaseline(socket, {
      s1: {
        asOfSeq: 5,
        values: {
          title: 'Build the adapter',
          sessionListMetadata: { blank: false, lastPromptAt: 900 },
        },
      },
    })
    emit(socket, 'api-session/added', [summary('s1', { title: 'Build the adapter', blank: true })])
    emit(socket, 'api-session/added', [summary('s2')])

    expect(sessionOf(harness, 's1')).toMatchObject({
      title: 'Build the adapter',
      workspaceContext: 'dsh-app',
      workspaceLabel: 'dsh-app',
      archived: false,
      blank: false,
      running: false,
      completed: false,
    })
    expect(sessionOf(harness, 's2')).toMatchObject({ archived: true, blank: true })

    emit(socket, 'api-session/status', ['s1', true])
    expect(sessionOf(harness, 's1')).toMatchObject({ running: true, blank: false, completed: false })

    emit(socket, 'api-session/status', ['s1', false])
    expect(sessionOf(harness, 's1')).toMatchObject({ running: false, completed: true })

    harness.client.openSession('s1')
    expect(sessionOf(harness, 's1').completed).toBe(false)

    emit(socket, 'api-session/status', ['s1', true])
    emit(socket, 'api-session/status', ['s1', false])
    expect(sessionOf(harness, 's1').completed).toBe(false)
  })

  it('applies live title and list-metadata projection updates', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    emit(socket, 'api-session/added', [summary('s1')])

    socket.message({
      type: 'item',
      streamId: 'session-control',
      value: {
        type: 'projection',
        sessionId: 's1',
        seq: 6,
        changes: [
          { key: 'title', val: 'Renamed by the host' },
          { key: 'sessionListMetadata', val: { blank: true } },
        ],
      },
    })

    expect(sessionOf(harness, 's1')).toMatchObject({
      title: 'Renamed by the host',
      blank: true,
    })
  })

  it('updates activity order and removes a root session', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    emit(socket, 'api-session/added', [summary('s1', { updatedAt: 100 })])
    emit(socket, 'api-session/added', [summary('s2', { updatedAt: 200 })])
    expect(harness.client.getSessions().map((session) => session.id)).toEqual(['s2', 's1'])

    emit(socket, 'api-session/activity', ['s1', 300])
    expect(harness.client.getSessions().map((session) => session.id)).toEqual(['s1', 's2'])

    emit(socket, 'api-session/removed', ['s1'])
    expect(harness.client.getSessions().map((session) => session.id)).toEqual(['s2'])
  })

  it('keeps a subagent child row and only stops it on removal', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    emit(socket, 'api-session/status', ['child', true])
    emit(socket, 'api-session/added', [
      summary('child', { parentSessionId: 'parent', running: true }),
    ])
    emit(socket, 'api-session/removed', ['child'])
    expect(sessionOf(harness, 'child')).toMatchObject({ running: false })
  })
})

describe('MuxSessionClient pending interactive waterfalls', () => {
  it('tracks approval, plan-review and question, clears on cancel, and prioritizes non-approvals', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    for (const id of ['s1', 's2', 's3']) emit(socket, 'api-session/added', [summary(id)])

    const waterfall = (
      event: string,
      eventId: string,
      sessionId: string,
      request: Record<string, unknown>,
    ): void => {
      socket.message({
        type: 'item',
        streamId: 'remote-events',
        value: { type: 'waterfall', event, eventId, agentId: sessionId, request },
      })
    }

    waterfall('approval/request', 'ev-approval', 's1', { toolName: 'bash' })
    expect(sessionOf(harness, 's1').pendingInteraction).toBe('approval')

    waterfall('user-questions/request', 'ev-plan', 's2', {
      questions: [
        {
          id: 'plan',
          question: 'Approve the plan?',
          detail: 'Step one\nStep two',
          intent: { kind: 'plan-review', approve: 'Approve' },
          options: [{ label: 'Approve' }, { label: 'Revise' }],
        },
      ],
    })
    expect(sessionOf(harness, 's2').pendingInteraction).toBe('planReview')

    waterfall('user-questions/request', 'ev-question', 's3', {
      questions: [{ id: 'q1', question: 'Which colour?', options: [{ label: 'Red' }] }],
    })
    expect(sessionOf(harness, 's3').pendingInteraction).toBe('question')

    waterfall('user-questions/request', 'ev-question-2', 's1', {
      questions: [{ id: 'q2', question: 'Proceed?' }],
    })
    expect(sessionOf(harness, 's1').pendingInteraction).toBe('question')

    socket.message({
      type: 'item',
      streamId: 'remote-events',
      value: { type: 'cancel', eventId: 'ev-question-2' },
    })
    expect(sessionOf(harness, 's1').pendingInteraction).toBe('approval')

    socket.message({
      type: 'item',
      streamId: 'remote-events',
      value: { type: 'cancel', eventId: 'ev-plan' },
    })
    expect(sessionOf(harness, 's2').pendingInteraction).toBeNull()

    // A new generation re-baselines the pending set.
    sendReady(socket)
    expect(sessionOf(harness, 's1').pendingInteraction).toBeNull()
  })
})

describe('MuxSessionClient roster pull', () => {
  it('replaces the roster from session/list and retains the completion edge', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    sendWorkspaceBaseline(socket, [
      {
        workspaceId: 'ws-1',
        path: '/repos/dsh-app',
        title: 'dsh-app',
        sessionIds: ['s1'],
      },
    ])
    emit(socket, 'api-session/added', [
      summary('s1', { title: 'Stale title', running: true, updatedAt: 100 }),
    ])
    emit(socket, 'api-session/status', ['s1', true])

    harness.rpc.setHandler((endpoint) => {
      if (endpoint !== 'session/list') return rpcOk({ items: [] })
      return rpcOk({
        items: [
          {
            sessionId: 's1',
            updatedAt: 500,
            running: false,
            blank: false,
            projections: {
              kind: 'sequenced',
              asOfSeq: 9,
              values: {
                title: 'From the pull',
                sessionListMetadata: { blank: false, lastPromptAt: 400 },
              },
            },
          },
        ],
      })
    })
    await harness.client.refreshSessions()

    expect(sessionOf(harness, 's1')).toMatchObject({
      title: 'From the pull',
      running: false,
      completed: true,
      workspaceContext: 'dsh-app',
      updatedAt: 500,
    })
  })

  it('shares one in-flight session/list read', async () => {
    let resolveList: ((value: unknown) => void) | undefined
    const harness = createHarness()
    harness.rpc.setHandler(
      () =>
        new Promise((resolve) => {
          resolveList = (value) => {
            resolve(rpcOk(value))
          }
        }),
    )
    const first = harness.client.refreshSessions()
    const second = harness.client.refreshSessions()
    expect(harness.rpc.calls).toHaveLength(1)
    resolveList?.({ items: [] })
    await Promise.all([first, second])
    expect(harness.rpc.calls).toHaveLength(1)
  })
})

describe('MuxSessionClient diagnostics', () => {
  it('reports a mux frame above the large-frame threshold', async () => {
    const slow: { kind: string; bytes: number }[] = []
    const harness = createHarness({
      onSlowExchange: (exchange) => {
        slow.push({ kind: exchange.kind, bytes: exchange.bytes })
      },
    })
    const socket = await connect(harness)
    emit(socket, 'settings/document-updated', ['x'.repeat(200 * 1024)])
    expect(slow.some((entry) => entry.kind === 'mux' && entry.bytes >= 128 * 1024)).toBe(true)
  })

  it('publishes a disconnected state and clears observers on dispose', async () => {
    const harness = createHarness()
    const socket = await connect(harness)
    const states: string[] = []
    harness.client.onConnectionState((state) => {
      states.push(state.phase)
    })
    harness.client.dispose()
    clients.splice(clients.indexOf(harness.client), 1)
    expect(states.at(-1)).toBe('disconnected')
    expect(harness.client.getSessions()).toEqual([])
    expect(socket.readyState).toBe(3)
  })
})
