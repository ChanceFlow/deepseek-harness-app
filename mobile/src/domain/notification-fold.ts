/**
 * Notification vocabulary — the neutral events a detector folds from session
 * snapshots, the per-session ongoing-notification decisions, and the surface
 * routing rule.
 *
 * The model carries facts only (kind + the session and host the event belongs
 * to); user-facing copy is composed in the notifications layer, so every
 * surface renders one wording. No dsh wire vocabulary crosses this file.
 */

import type { SessionPendingInteraction, SessionSummary } from './session'
import { displaySessionTitle } from './session'

/** What happened that a user might want to be told about. */
export type AppNotificationKind =
  | 'selectedTurnComplete'
  | 'otherTurnComplete'
  | 'approvalRequested'
  | 'planReviewRequested'
  | 'turnFailed'
  | 'turnStopped'

/** One notification-worthy occurrence, with the navigation target. */
export interface AppNotificationEvent {
  /** What happened. */
  readonly kind: AppNotificationKind
  /** The backend that owns the session (navigation). */
  readonly backendId: string
  /** The session the event belongs to. */
  readonly sessionId: string
  /** The session's display title at emit time. */
  readonly sessionTitle: string
  /**
   * The workspace the session belongs to, when it adds information the title
   * does not already carry. Null when repeating it would just crowd the body.
   */
  readonly sessionContext: string | null
  /** The reply's opening line, when the completion probe read one. */
  readonly replyPreview: string | null
  /**
   * The host's display label. Null when the registry has not resolved a label
   * yet; the body then omits the host instead of hiding the notification.
   */
  readonly hostLabel: string | null
}

/** The same event re-announced with facts learned after it fired. */
export function withEventFacts(
  event: AppNotificationEvent,
  facts: {
    readonly kind?: AppNotificationKind
    readonly replyPreview?: string | null
  },
): AppNotificationEvent {
  return {
    ...event,
    kind: facts.kind ?? event.kind,
    replyPreview: facts.replyPreview === undefined ? event.replyPreview : facts.replyPreview,
  }
}

/**
 * Pure fold that turns successive {@link SessionSummary} snapshots into
 * {@link AppNotificationEvent}s.
 *
 * The first snapshot seeds the baseline and emits nothing (a session that was
 * already running or already waiting when the observer attached is not "new");
 * every later snapshot emits the deltas. Kept stateless apart from the tracked
 * last-state maps so tests can drive it with plain lists and assert the exact
 * event stream.
 */
export class NotificationDetector {
  private readonly lastRunning = new Map<string, boolean>()
  private readonly lastPending = new Map<string, SessionPendingInteraction | null>()
  private seeded = false

  /**
   * Folds one snapshot into the events it newly produced.
   *
   * @param params.sessions - the full session list as observed.
   * @param params.selectedSessionId - the session the user is currently
   *   watching (drives the selected-vs-other turn classification).
   * @param params.backendId - the backend the snapshot belongs to.
   * @param params.hostLabel - the host's display label, when known.
   * @returns the new events, in roster order.
   */
  fold(params: {
    readonly sessions: readonly SessionSummary[]
    readonly selectedSessionId: string | null
    readonly backendId: string
    readonly hostLabel?: string | null
  }): AppNotificationEvent[] {
    const { sessions, selectedSessionId, backendId, hostLabel = null } = params
    if (!this.seeded) {
      this.seed(sessions)
      this.seeded = true
      return []
    }

    const events: AppNotificationEvent[] = []
    const liveIds = new Set<string>()
    for (const session of sessions) {
      liveIds.add(session.id)
      const wasRunning = this.lastRunning.get(session.id)
      const wasPending = this.lastPending.get(session.id)

      // Running -> idle means the session produced a finished turn.
      if (wasRunning === true && !session.running) {
        events.push(
          this.event({
            kind: session.id === selectedSessionId ? 'selectedTurnComplete' : 'otherTurnComplete',
            session,
            backendId,
            hostLabel,
          }),
        )
      }

      // A session that newly started waiting on the user.
      if (wasPending !== session.pendingInteraction) {
        switch (session.pendingInteraction) {
          case 'approval':
            events.push(
              this.event({ kind: 'approvalRequested', session, backendId, hostLabel }),
            )
            break
          case 'planReview':
            events.push(
              this.event({ kind: 'planReviewRequested', session, backendId, hostLabel }),
            )
            break
          case 'question':
          case null:
            break
        }
      }

      this.lastRunning.set(session.id, session.running)
      this.lastPending.set(session.id, session.pendingInteraction)
    }

    // Dropped sessions stop being tracked; their transitions can never fire.
    for (const id of this.lastRunning.keys()) {
      if (!liveIds.has(id)) this.lastRunning.delete(id)
    }
    for (const id of this.lastPending.keys()) {
      if (!liveIds.has(id)) this.lastPending.delete(id)
    }
    return events
  }

  /** Builds one event from a session row, filling the derived facts. */
  private event(params: {
    readonly kind: AppNotificationKind
    readonly session: SessionSummary
    readonly backendId: string
    readonly hostLabel: string | null
  }): AppNotificationEvent {
    return {
      kind: params.kind,
      backendId: params.backendId,
      sessionId: params.session.id,
      sessionTitle: displaySessionTitle(params.session),
      sessionContext: params.session.workspaceContext,
      replyPreview: null,
      hostLabel: params.hostLabel,
    }
  }

  /** Records the baseline a later snapshot is compared against. */
  private seed(sessions: readonly SessionSummary[]): void {
    for (const session of sessions) {
      this.lastRunning.set(session.id, session.running)
      this.lastPending.set(session.id, session.pendingInteraction)
    }
  }
}

/** What notification presence one session should currently have. */
export type WorkingSessionState = 'gone' | 'working' | 'waiting' | 'done'

/** The desired notification state for one session. */
export interface WorkingSessionDecision {
  /** The session this decision is for. */
  readonly sessionId: string
  /** The session's display title. */
  readonly sessionTitle: string
  /** The desired state. */
  readonly state: WorkingSessionState
  /** The workspace label when it adds information the title does not carry. */
  readonly sessionContext: string | null
  /** The host's display label, when the registry has resolved one. */
  readonly hostLabel: string | null
  /** The interaction being waited on; set exactly when `state` is `waiting`. */
  readonly pending: SessionPendingInteraction | null
}

/** Whether two decisions are equal (the reconcile diff). */
export function workingSessionDecisionEquals(
  left: WorkingSessionDecision | undefined,
  right: WorkingSessionDecision | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  return (
    left.sessionId === right.sessionId &&
    left.sessionTitle === right.sessionTitle &&
    left.state === right.state &&
    left.sessionContext === right.sessionContext &&
    left.hostLabel === right.hostLabel &&
    left.pending === right.pending
  )
}

/**
 * Folds one snapshot into the desired per-session notification state.
 *
 * Priority per session: a blank placeholder is `gone`; else a non-null
 * `pendingInteraction` is `waiting` (pending outranks running — the agent
 * waits on the user while the turn is still open); else `running` is
 * `working`; else the domain's `completed` bit is `done`; else `gone`.
 *
 * While the app is foregrounded, the watched session — the one the user is
 * watching — is suppressed to gone for `working` and `waiting` (the standing
 * "selected stays silent" rule). `done` is exempt: the `completed` bit already
 * never arms for the session the adapter has open, and opening the session
 * clears the bit, which routes the done notice to gone.
 *
 * @param params.sessions - the roster rows to fold (candidates may be
 *   pre-filtered by the caller).
 * @param params.selectedSessionId - the watched session id, or null.
 * @param params.isForegrounded - whether the app is currently in front.
 * @param params.hostLabel - the host's display label, when known.
 * @returns one decision per input row, in input order.
 */
export function foldWorkingSessions(params: {
  readonly sessions: readonly SessionSummary[]
  readonly selectedSessionId: string | null
  readonly isForegrounded: boolean
  readonly hostLabel?: string | null
}): WorkingSessionDecision[] {
  const { sessions, selectedSessionId, isForegrounded, hostLabel = null } = params
  return sessions.map((session) =>
    decisionFor(session, isForegrounded && session.id === selectedSessionId, hostLabel),
  )
}

/**
 * Whether one session row represents work a live connection must be kept for:
 * the agent is running, or it is blocked waiting on the user.
 *
 * Deliberately not `foldWorkingSessions(...).state !== 'gone'`: that fold
 * suppresses the watched session while the app is foregrounded, which says
 * nothing about whether the host still has work to finish.
 *
 * @param session - the roster row.
 * @returns true when the host still has work in flight for it.
 */
export function sessionHasWorkInFlight(session: SessionSummary): boolean {
  if (session.blank) return false
  return session.running || session.pendingInteraction !== null
}

/** The desired decision for one session row. */
function decisionFor(
  session: SessionSummary,
  suppressed: boolean,
  hostLabel: string | null,
): WorkingSessionDecision {
  const sessionTitle = displaySessionTitle(session)
  const base = {
    sessionId: session.id,
    sessionTitle,
    sessionContext: session.workspaceContext,
    hostLabel,
  }
  if (session.blank) return { ...base, state: 'gone', pending: null }
  const pending = session.pendingInteraction
  if (pending !== null) {
    return suppressed
      ? { ...base, state: 'gone', pending: null }
      : { ...base, state: 'waiting', pending }
  }
  if (session.running) {
    return suppressed ? { ...base, state: 'gone', pending: null } : { ...base, state: 'working', pending: null }
  }
  if (session.completed) return { ...base, state: 'done', pending: null }
  return { ...base, state: 'gone', pending: null }
}

/** What one event announces, per surface. */
export interface NotificationAnnouncement {
  /** Whether the OS shade posts the event. */
  readonly system: boolean
  /** Whether the in-app banner shows it. */
  readonly toast: boolean
}

/**
 * Routes one transient event to the shade and the banner.
 *
 * The shade is always told; the banner is an addition while the app is in
 * front. The watched session's own completion stays off the banner (the user is
 * already looking at it) but still leaves a row: banner silence must never mean
 * a lost event.
 *
 * @param event - the transient event.
 * @param isForegrounded - whether the app is currently in front.
 * @returns the per-surface routing.
 */
export function announcementFor(
  event: AppNotificationEvent,
  isForegrounded: boolean,
): NotificationAnnouncement {
  if (!isForegrounded) return { system: true, toast: false }
  if (event.kind === 'selectedTurnComplete') return { system: true, toast: false }
  return { system: true, toast: true }
}

/**
 * The pending-interaction row an event announces, or null when the kind owns no
 * pending row (turn completions ride the work row, and questions raise no
 * system row).
 *
 * @param kind - the transient event kind.
 * @returns the interaction, or null.
 */
export function pendingInteractionOf(
  kind: AppNotificationKind,
): SessionPendingInteraction | null {
  switch (kind) {
    case 'approvalRequested':
      return 'approval'
    case 'planReviewRequested':
      return 'planReview'
    case 'selectedTurnComplete':
    case 'otherTurnComplete':
    case 'turnFailed':
    case 'turnStopped':
      return null
  }
}

/**
 * Whether a transient event describes a finished turn (the completion probe's
 * kind).
 *
 * @param kind - the transient event kind.
 * @returns true for the two turn-complete kinds.
 */
export function isCompletionKind(kind: AppNotificationKind): boolean {
  return kind === 'selectedTurnComplete' || kind === 'otherTurnComplete'
}
