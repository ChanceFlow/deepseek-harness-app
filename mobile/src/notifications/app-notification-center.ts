/**
 * Per-backend notification center: folds the session snapshot through
 * `NotificationDetector` and routes each event to the foreground (in-app toast)
 * or background (system notification) channel, and through
 * `foldWorkingSessions` to reconcile the ongoing per-session work
 * notifications. Only root sessions are ever notification subjects: a subagent
 * child's progress is its parent's story (the snapshot is filtered before
 * either fold), and archived sessions are not notification subjects either.
 *
 * Channel selection for transient events is a pure lifecycle decision made here
 * at emit time: an app the user is actively looking at gets a tappable toast,
 * an app that is not resumed gets a system notification. The one product
 * carve-out — the watched session's own turn completing while the app is
 * foregrounded — is silent on the toast because the user is already watching
 * it; the shade row still posts.
 *
 * Ongoing notifications are declarative: the fold says what each session's row
 * should look like now, and the center posts, updates, promotes or cancels only
 * where the desired state differs from what it last applied. That diff is also
 * what makes a user-swiped-away completion notice stay away — an OS dismiss is
 * not observable here, and an unchanged desired state produces no re-post. The
 * pending-interaction row follows the same diff: an event that posts it records
 * the interaction it names, and the first reconcile whose session no longer
 * waits on that interaction cancels it — answered in the app, on the web, or on
 * another device.
 */

import {
  announcementFor,
  foldWorkingSessions,
  isCompletionKind,
  pendingInteractionOf,
  sessionHasWorkInFlight,
  withEventFacts,
  NotificationDetector,
  workingSessionDecisionEquals,
  type AppNotificationEvent,
  type AppNotificationKind,
  type SessionPendingInteraction,
  type SessionSummary,
  type TurnOutcomeFacts,
  type WorkingSessionDecision,
} from '../domain'

/** A live session snapshot source (the adapter's `observeSessions`). */
export interface SessionSnapshotSource {
  /**
   * Subscribe to the full roster.
   *
   * @param listener - receives each published snapshot.
   * @returns an unsubscribe function.
   */
  subscribe(listener: (sessions: readonly SessionSummary[]) => void): () => void
}

/** A bare invalidation signal with no payload. */
export interface ChangeSignal {
  /**
   * Subscribe to changes.
   *
   * @param listener - called on each change.
   * @returns an unsubscribe function.
   */
  subscribe(listener: () => void): () => void
}

/** The seam the notification center codes against for turn facts. */
export interface TurnOutcomeProbe {
  /**
   * Reads one session's timeline once and reports how its latest turn ended.
   *
   * Null means "no extra facts": the center keeps its notification.
   *
   * @param sessionId - the session to read.
   * @returns the facts, or null.
   */
  probe(sessionId: string): Promise<TurnOutcomeFacts | null>
}

/** The OS/banner operations one center issues. */
export interface NotificationTransporter {
  /** Posts one transient event. */
  show(event: AppNotificationEvent): void | Promise<void>
  /** Arms a session's silent ongoing row. */
  showWork(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): void | Promise<void>
  /** Updates an armed ongoing row in place. */
  updateWorkBody(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): void | Promise<void>
  /** Replaces an ongoing row with a dismissible completion notice. */
  promoteWorkToDone(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): void | Promise<void>
  /** Cancels a session's ongoing/done row. */
  cancelWork(params: {
    readonly backendId: string
    readonly sessionId: string
  }): void | Promise<void>
  /** Cancels a session's pending-interaction row. */
  cancelPending(params: {
    readonly backendId: string
    readonly sessionId: string
  }): void | Promise<void>
}

/** Options for {@link AppNotificationCenter}. */
export interface AppNotificationCenterOptions {
  /** The backend this center folds for. */
  readonly backendId: string
  /** The session roster source. */
  readonly sessions: SessionSnapshotSource
  /** Whether the app is currently in the foreground. */
  readonly isForegrounded: () => boolean
  /** The session the user is watching, when the chat surface covers the screen. */
  readonly selectedSessionIdOf: () => string | null
  /** Receives the events routed to the OS shade. */
  readonly onBackground: (event: AppNotificationEvent) => void
  /** The OS/banner operations. */
  readonly notifier: NotificationTransporter
  /** Master switch; false stops both the shade and the banner. */
  readonly notificationsEnabled?: () => boolean
  /** Per-kind switch; absent allows every kind. */
  readonly allowsNotification?: (kind: AppNotificationKind) => boolean
  /** Reads how a completed turn ended and its reply's opening line. */
  readonly turnProbe?: TurnOutcomeProbe
  /** The registry's current display label for this backend. */
  readonly hostLabelOf?: () => string | null
  /** Selection invalidation; absent means the center reconciles on snapshots. */
  readonly selectionChanges?: ChangeSignal
  /** Foreground invalidation. */
  readonly foregroundChanges?: ChangeSignal
}

/**
 * The per-backend notification policy and reconcile loop.
 *
 * One instance belongs to one backend connection; `dispose` tears down every
 * row it owns so a disabled backend leaves no stale notification behind.
 */
export class AppNotificationCenter {
  private readonly backendId: string
  private readonly isForegrounded: () => boolean
  private readonly selectedSessionIdOf: () => string | null
  private readonly onBackground: (event: AppNotificationEvent) => void
  private readonly notifier: NotificationTransporter
  private readonly notificationsEnabled: (() => boolean) | undefined
  private readonly allowsNotification: ((kind: AppNotificationKind) => boolean) | undefined
  private readonly turnProbe: TurnOutcomeProbe | undefined
  private readonly hostLabelOf: (() => string | null) | undefined
  private readonly detector = new NotificationDetector()

  /** Latest filtered roster; invalidation reconciles re-fold this snapshot. */
  private lastSessions: readonly SessionSummary[] = []

  /**
   * Whether at least one snapshot has folded.
   *
   * The first snapshot is the detector's baseline even when it is the empty
   * roster: skipping it because it equals the initial empty list would make the
   * first real roster look like the baseline and swallow its events.
   */
  private hasRosterSnapshot = false

  /** The last decision applied to the OS per session id. */
  private readonly applied = new Map<string, WorkingSessionDecision>()

  /** The pending-interaction row last posted per session id. */
  private readonly appliedPending = new Map<string, SessionPendingInteraction>()

  private readonly foregroundListeners = new Set<(event: AppNotificationEvent) => void>()
  private readonly workInFlightListeners = new Set<(value: boolean) => void>()
  private readonly subscriptions: Array<() => void> = []
  private hasWorkInFlightValue = false
  private disposed = false

  constructor(options: AppNotificationCenterOptions) {
    this.backendId = options.backendId
    this.isForegrounded = options.isForegrounded
    this.selectedSessionIdOf = options.selectedSessionIdOf
    this.onBackground = options.onBackground
    this.notifier = options.notifier
    this.notificationsEnabled = options.notificationsEnabled
    this.allowsNotification = options.allowsNotification
    this.turnProbe = options.turnProbe
    this.hostLabelOf = options.hostLabelOf

    this.subscriptions.push(options.sessions.subscribe((sessions) => this.onSessions(sessions)))
    if (options.selectionChanges !== undefined) {
      this.subscriptions.push(options.selectionChanges.subscribe(() => this.reconcileWorking()))
    }
    if (options.foregroundChanges !== undefined) {
      this.subscriptions.push(options.foregroundChanges.subscribe(() => this.reconcileWorking()))
    }
  }

  /** The backend this center folds for. */
  get backend(): string {
    return this.backendId
  }

  /** Whether any root session of this backend has work in flight right now. */
  get hasWorkInFlight(): boolean {
    return this.hasWorkInFlightValue
  }

  /**
   * Subscribe to the foreground (in-app toast) channel.
   *
   * @param listener - receives each routed toast event.
   * @returns an unsubscribe function.
   */
  subscribeForegroundEvents(listener: (event: AppNotificationEvent) => void): () => void {
    this.foregroundListeners.add(listener)
    return () => {
      this.foregroundListeners.delete(listener)
    }
  }

  /**
   * Subscribe to work-in-flight changes; no value is replayed.
   *
   * @param listener - receives the new value on each edge.
   * @returns an unsubscribe function.
   */
  subscribeWorkInFlight(listener: (value: boolean) => void): () => void {
    this.workInFlightListeners.add(listener)
    return () => {
      this.workInFlightListeners.delete(listener)
    }
  }

  /**
   * Stops folding; cancels any ongoing and pending rows posted by this center
   * and closes its listeners.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const sessionId of Array.from(this.applied.keys())) {
      this.run(this.notifier.cancelWork({ backendId: this.backendId, sessionId }))
    }
    this.applied.clear()
    for (const sessionId of Array.from(this.appliedPending.keys())) {
      this.run(this.notifier.cancelPending({ backendId: this.backendId, sessionId }))
    }
    this.appliedPending.clear()
    for (const unsubscribe of this.subscriptions.splice(0, this.subscriptions.length)) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
    this.foregroundListeners.clear()
    this.workInFlightListeners.clear()
  }

  /** Folds one roster snapshot. */
  private onSessions(sessions: readonly SessionSummary[]): void {
    if (this.disposed) return
    // Subagent child sessions are not first-class notification subjects: a
    // delegated turn speaks through its root parent (the host keeps the parent
    // running while its children work), so child rows never reach the transient
    // detector or the ongoing fold. Archived sessions are the same: they stay
    // in the roster for the browsing surfaces but are not notification
    // subjects. Filtering here means their ids also leave `live` in the
    // reconcile, so an ongoing row a pre-filter build left posted is cancelled
    // on the next snapshot.
    const previous = this.lastSessions
    this.lastSessions = sessions.filter(
      (session) => session.parentSessionId === null && !session.archived,
    )
    // An equal roster has no running/pending transition to observe, and the
    // folds below are O(roster). The first snapshot is never skipped: it seeds
    // the transient detector's baseline.
    if (this.hasRosterSnapshot && sameSessionRows(this.lastSessions, previous)) return
    this.hasRosterSnapshot = true

    // The connection fact, emitted on its own edges: the keep-alive service is
    // a process-lifetime decision, so it must not re-run on every snapshot the
    // way the declarative notification reconcile does.
    const inFlight = this.lastSessions.some(sessionHasWorkInFlight)
    if (inFlight !== this.hasWorkInFlightValue) {
      this.hasWorkInFlightValue = inFlight
      for (const listener of Array.from(this.workInFlightListeners)) {
        try {
          listener(inFlight)
        } catch {
          // A listener must not break the fold.
        }
      }
    }

    // Reconcile the ongoing rows BEFORE routing this snapshot's transient
    // events. A turn-complete post rides the session's own (id, tag), so the
    // order decides the outcome: reconciling first lets the fold promote the
    // done row (or cancel a row the session no longer wants), and the transient
    // post then lands on the settled state. Routing first would let a `gone`
    // decision cancel the very notice just delivered — which is what happens to
    // the open session, whose `completed` bit never arms.
    this.reconcileWorking()
    const events = this.detector.fold({
      sessions: this.lastSessions,
      selectedSessionId: this.selectedSessionIdOf(),
      backendId: this.backendId,
      hostLabel: this.hostLabelOf?.() ?? null,
    })
    for (const event of events) {
      if (this.turnProbe !== undefined && isCompletionKind(event.kind)) {
        void this.announceWithFacts(event)
      } else {
        this.route(event)
      }
    }
  }

  /**
   * Re-announces a completion with the facts the timeline carries: a failed or
   * stopped turn says so, and a finished reply carries its opening line. A probe
   * that reads nothing leaves the event exactly as the fold made it.
   */
  private async announceWithFacts(event: AppNotificationEvent): Promise<void> {
    let facts: TurnOutcomeFacts | null = null
    try {
      facts = (await this.turnProbe?.probe(event.sessionId)) ?? null
    } catch {
      // A probe failure is not a notification failure: keep the plain event.
      facts = null
    }
    if (facts === null) {
      this.route(event)
      return
    }
    const kind: AppNotificationKind =
      facts.outcome === 'failed'
        ? 'turnFailed'
        : facts.outcome === 'stopped'
          ? 'turnStopped'
          : event.kind
    this.route(withEventFacts(event, { kind, replyPreview: facts.replyPreview }))
  }

  /** Routes one transient event to its surfaces. */
  private route(event: AppNotificationEvent): void {
    if (this.notificationsEnabled?.() === false) return
    if (this.allowsNotification?.(event.kind) === false) return
    const announcement = announcementFor(event, this.isForegrounded())
    if (announcement.system) {
      this.onBackground(event)
      // The row is posted (or the callback owns it): record the interaction it
      // names so the next reconcile that no longer waits on it cancels exactly
      // that row instead of leaving it in the shade.
      const pending = pendingInteractionOf(event.kind)
      if (pending !== null) this.appliedPending.set(event.sessionId, pending)
    }
    if (announcement.toast) {
      for (const listener of Array.from(this.foregroundListeners)) {
        try {
          listener(event)
        } catch {
          // A toast listener must not break routing.
        }
      }
    }
  }

  /** Cancels every row this center owns (notifications switched off). */
  private cancelAppliedRows(): void {
    for (const sessionId of Array.from(this.applied.keys())) {
      this.run(this.notifier.cancelWork({ backendId: this.backendId, sessionId }))
    }
    this.applied.clear()
    for (const sessionId of Array.from(this.appliedPending.keys())) {
      this.run(this.notifier.cancelPending({ backendId: this.backendId, sessionId }))
    }
    this.appliedPending.clear()
  }

  /** Applies the fold's desired per-session states, touching only changes. */
  private reconcileWorking(): void {
    if (this.disposed) return
    if (this.notificationsEnabled?.() === false) {
      this.cancelAppliedRows()
      return
    }
    // Only rows that can own a notification need a decision: a session with a
    // live row, work in flight, an outstanding interaction, a
    // finished-but-unviewed completion, or a blank placeholder that may still
    // hold a row. An idle session with nothing applied can only fold to `gone`.
    const candidates = this.lastSessions.filter(
      (session) =>
        this.applied.has(session.id) ||
        session.blank ||
        session.running ||
        session.pendingInteraction !== null ||
        session.completed,
    )
    const decisions = foldWorkingSessions({
      sessions: candidates,
      selectedSessionId: this.selectedSessionIdOf(),
      isForegrounded: this.isForegrounded(),
      hostLabel: this.hostLabelOf?.() ?? null,
    })
    // Every session still present owns its row: the cancel loop below must not
    // mistake a skipped idle row for a deleted one.
    const live = new Set(this.lastSessions.map((session) => session.id))
    // The alert row follows the session's raw waiting fact, not the fold's
    // display suppression. The watched-session rule silences the *silent* work
    // row for the page on screen; the pending row is the shade's alert that a
    // person still owes an answer, so a foreground watch must not cancel it.
    const desiredPending = new Map<string, SessionPendingInteraction | null>()
    for (const session of candidates) {
      const pending = session.blank ? null : session.pendingInteraction
      desiredPending.set(
        session.id,
        pending === 'approval' || pending === 'planReview' ? pending : null,
      )
    }
    for (const decision of decisions) {
      const applied = this.applied.get(decision.sessionId)
      const nothingToShow = decision.state === 'gone'
      if (workingSessionDecisionEquals(applied, decision)) continue
      if (nothingToShow && applied === undefined) continue
      switch (decision.state) {
        case 'gone':
          this.applied.delete(decision.sessionId)
          this.run(
            this.notifier.cancelWork({
              backendId: this.backendId,
              sessionId: decision.sessionId,
            }),
          )
          break
        case 'working':
        case 'waiting':
          this.applied.set(decision.sessionId, decision)
          if (applied === undefined || applied.state === 'done') {
            this.run(this.notifier.showWork({ backendId: this.backendId, work: decision }))
          } else {
            this.run(
              this.notifier.updateWorkBody({ backendId: this.backendId, work: decision }),
            )
          }
          break
        case 'done':
          this.applied.set(decision.sessionId, decision)
          this.run(
            this.notifier.promoteWorkToDone({ backendId: this.backendId, work: decision }),
          )
          break
      }
    }
    // The pending row is a separate OS row from the work row, so it has its
    // own diff. A session whose raw row no longer waits on the recorded
    // interaction — resolved in the app, on the web, or on another device — or
    // waits on a different one has its old row cancelled. A changed interaction
    // is dropped here, before the detector emits this snapshot's event, so the
    // post that follows lands as the new row.
    for (const [sessionId, pending] of Array.from(this.appliedPending)) {
      if (desiredPending.get(sessionId) === pending) continue
      this.appliedPending.delete(sessionId)
      this.run(this.notifier.cancelPending({ backendId: this.backendId, sessionId }))
    }
    for (const sessionId of Array.from(this.applied.keys())) {
      if (live.has(sessionId)) continue
      // Deleted or archived sessions drop out of the snapshot; their row goes
      // with them.
      this.applied.delete(sessionId)
      this.run(this.notifier.cancelWork({ backendId: this.backendId, sessionId }))
    }
  }

  /** Runs an optional async notifier call without letting it reject. */
  private run(action: void | Promise<void>): void {
    Promise.resolve(action).catch(() => {
      // A notification failure never breaks the fold.
    })
  }
}

/** Whether two filtered rosters are the same rows with the same facts. */
function sameSessionRows(
  left: readonly SessionSummary[],
  right: readonly SessionSummary[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    const a = left[index]
    const b = right[index]
    if (a === b) continue
    if (a === undefined || b === undefined) return false
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.workspaceContext !== b.workspaceContext ||
      a.workspaceLabel !== b.workspaceLabel ||
      a.parentSessionId !== b.parentSessionId ||
      a.archived !== b.archived ||
      a.blank !== b.blank ||
      a.running !== b.running ||
      a.completed !== b.completed ||
      a.pendingInteraction !== b.pendingInteraction ||
      a.updatedAt !== b.updatedAt
    ) {
      return false
    }
  }
  return true
}
