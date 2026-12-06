/**
 * How a session's latest turn ended, and how its reply opened.
 *
 * The notification path calls a probe when the roster reports a turn
 * completion (running → idle). The facts come from the host's own terminal
 * record instead of being inferred: `session/page` returns the newest durable
 * events, whose latest closed `turn/end` carries the reason kind and whose
 * assistant messages carry the answer's opening line.
 *
 * Like the Flutter probe (`turn_outcome_probe.dart`), this never throws: a
 * deadline, a refused call, or an unusable snapshot is `null`, and the caller
 * keeps its notification.
 */

import { clipReplyPreview, type TurnOutcome, type TurnOutcomeFacts } from '../domain/session'
import type { DshRpcCaller, DshRpcResult } from './rpc'
import { asRecord, optionalArray, optionalNumber, requireArray, requireString, type JsonRecord } from './wire'
import { DSH_RPC_ENDPOINTS } from './wire-endpoints'

/** Deadline for one probe read. */
export const kTurnOutcomeProbeTimeoutMs = 3000

/** Message budget for the one backwards page the probe reads. */
export const kTurnOutcomePageMessages = 100

/** The seam the notification fold codes against. */
export interface TurnOutcomeProbe {
  /**
   * Read one session's latest closed turn once.
   *
   * @param sessionId - the session whose turn just ended.
   * @returns the terminal facts, or null when nothing usable arrived.
   */
  probe(sessionId: string): Promise<TurnOutcomeFacts | null>
}

/** Options for {@link SessionPageTurnOutcomeProbe}. */
export interface SessionPageTurnOutcomeProbeOptions {
  /** Whole-exchange deadline; defaults to {@link kTurnOutcomeProbeTimeoutMs}. */
  readonly timeoutMs?: number
  /** Backwards page message budget; defaults to {@link kTurnOutcomePageMessages}. */
  readonly maxMessages?: number
}

/** The probe's internal deadline signal; never escapes {@link SessionPageTurnOutcomeProbe.probe}. */
class ProbeDeadlineExceeded extends Error {
  constructor() {
    super('turn-outcome probe deadline exceeded')
    this.name = 'ProbeDeadlineExceeded'
  }
}

/** One durable event read from a `session/page` record. */
interface PageEvent {
  readonly type: string
  readonly data: JsonRecord
}

/**
 * Reads the terminal turn facts from one `session/page` answer.
 *
 * The request asks for the newest messages with no `throughSeq`, so the page is
 * the log end the completion just committed.
 */
export class SessionPageTurnOutcomeProbe implements TurnOutcomeProbe {
  private readonly rpc: DshRpcCaller
  private readonly timeoutMs: number
  private readonly maxMessages: number

  /**
   * @param rpc - the backend's unary endpoint caller.
   * @param options - deadline and page budget overrides.
   */
  constructor(rpc: DshRpcCaller, options: SessionPageTurnOutcomeProbeOptions = {}) {
    this.rpc = rpc
    this.timeoutMs = options.timeoutMs ?? kTurnOutcomeProbeTimeoutMs
    this.maxMessages = options.maxMessages ?? kTurnOutcomePageMessages
  }

  /**
   * Read one session's latest closed turn.
   *
   * @param sessionId - the session whose turn just ended.
   * @returns the terminal facts, or null on deadline, refusal, or bad data.
   */
  async probe(sessionId: string): Promise<TurnOutcomeFacts | null> {
    if (sessionId === '') return null
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Abort the carrier so a trusted native exchange stops too; the race
        // below is what bounds a carrier that ignores the signal.
        controller.abort()
        reject(new ProbeDeadlineExceeded())
      }, this.timeoutMs)
    })
    try {
      const result = await Promise.race([
        this.rpc<unknown>(
          DSH_RPC_ENDPOINTS.sessionPage,
          {
            request: {
              address: { kind: 'session', sessionId },
              maxMessages: this.maxMessages,
            },
          },
          controller.signal,
        ),
        deadline,
      ])
      return decodeTurnOutcomePage(result)
    } catch {
      return null
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}

/**
 * Decode one `session/page` result into the terminal facts.
 *
 * @param result - the endpoint result.
 * @returns the facts, or null when the value is unusable.
 */
export function decodeTurnOutcomePage(result: DshRpcResult<unknown>): TurnOutcomeFacts | null {
  if (!result.ok) return null
  const value = asRecord(result.value)
  if (value === null) return null
  const events = decodePageEvents(value)
  if (events.length === 0) return null

  let endIndex = -1
  let turn: number | null = null
  let reasonKind: string | null = null
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index] as PageEvent
    if (event.type !== 'turn/end') continue
    const reason = asRecord(event.data.reason)
    if (reason === null) throw new Error('turn/end reason is missing')
    const kind = reason.kind
    if (typeof kind !== 'string' || kind === '') throw new Error('turn/end reason.kind is missing')
    endIndex = index
    turn = optionalNumber(event.data, 'turn')
    reasonKind = kind
    break
  }

  // No closed turn in the window: the running→idle edge that triggered the
  // probe is the completion signal itself, so the outcome stays completed.
  const outcome: TurnOutcome =
    reasonKind === null || reasonKind === 'completed'
      ? 'completed'
      : reasonKind === 'aborted'
        ? 'stopped'
        : 'failed'

  const start = endIndex >= 0 ? endIndex - 1 : events.length - 1
  for (let index = start; index >= 0; index--) {
    const event = events[index] as PageEvent
    if (event.type !== 'assistant/message') continue
    if (turn !== null) {
      const messageTurn = optionalNumber(event.data, 'turn')
      if (messageTurn !== null && messageTurn !== turn) continue
    }
    const message = asRecord(event.data.message)
    if (message === null) continue
    const preview = clipReplyPreview(collectMessageText(message))
    if (preview !== null) return { outcome, replyPreview: preview }
  }
  return { outcome, replyPreview: null }
}

/**
 * Read the chronological event entries out of one page value.
 *
 * @param value - the decoded `SessionEventsPage` object.
 * @returns the page's events, oldest first.
 */
function decodePageEvents(value: JsonRecord): readonly PageEvent[] {
  const records = requireArray(value, 'records', 'value.records')
  const events: PageEvent[] = []
  for (let index = 0; index < records.length; index++) {
    const entry = asRecord(records[index])
    if (entry === null) throw new Error(`value.records[${index}] is not an object`)
    if (entry.type !== 'event') continue
    const event = asRecord(entry.event)
    if (event === null) throw new Error(`value.records[${index}].event is not an object`)
    const type = requireString(event, 'type', `value.records[${index}].event.type`)
    events.push({ type, data: asRecord(event.data) ?? {} })
  }
  return events
}

/**
 * The text of one assistant message: every text block concatenated, with
 * nested tool-result content included, matching the timeline reducer's
 * `_collectText`.
 *
 * @param message - the assistant message object.
 * @returns the concatenated text (possibly empty).
 */
function collectMessageText(message: JsonRecord): string {
  let text = ''
  for (const rawBlock of optionalArray(message, 'content')) {
    const block = asRecord(rawBlock)
    if (block === null) continue
    if (block.type === 'text' && typeof block.text === 'string') {
      text += block.text
    } else if (block.type === 'tool-result') {
      text += collectMessageText(block)
    }
  }
  return text
}
