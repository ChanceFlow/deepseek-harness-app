/**
 * The app-wide notification orchestration: one `AppNotificationCenter` per
 * enabled backend, the foreground toast fan-out, the OS post/cancel transport,
 * the startup sweep of the previous process's rows, and the channel-metadata
 * sync that a locale switch re-runs.
 *
 * The coordinator is dependency-injected rather than wired to React/registry
 * singletons: the app shell hands it the enabled backend list, a per-backend
 * snapshot source, the selection/foreground closures and the preferences gate.
 * That keeps the whole orchestration drivable in a unit test.
 */

import {
  type AppNotificationEvent,
  type AppNotificationKind,
  type BackendConfig,
  type WorkingSessionDecision,
} from '../domain'
import { i18n } from '../i18n'
import {
  cancelPendingNotification,
  cancelWorkNotification,
  initializePlatformNotifications,
  showNotification,
  showWorkNotification,
  subscribeNotificationTargets,
  syncNotificationChannels,
  type NotificationTarget,
} from '../platform'
import type { MutableNotificationLedger } from '../state/notification-ledger-store'
import {
  AppNotificationCenter,
  type ChangeSignal,
  type NotificationTransporter,
  type SessionSnapshotSource,
  type TurnOutcomeProbe,
} from './app-notification-center'
import {
  notificationChannelsCopy,
  notificationPostFor,
  workNotificationPostFor,
} from './notification-copy'

/** The platform transport: renders copy, records rows, calls the native notifier. */
export class PlatformNotificationTransporter implements NotificationTransporter {
  private readonly ledger: MutableNotificationLedger

  /**
   * @param options.ledger - the posted-row ledger.
   */
  constructor(options: { readonly ledger: MutableNotificationLedger }) {
    this.ledger = options.ledger
  }

  /**
   * Posts one transient event, recording a pending row when the kind owns one
   * (turn completions ride the session's work row and own no separate row).
   */
  async show(event: AppNotificationEvent): Promise<void> {
    if (event.kind === 'approvalRequested' || event.kind === 'planReviewRequested') {
      this.ledger.recordPending({
        backendId: event.backendId,
        sessionId: event.sessionId,
      })
    }
    await showNotification(notificationPostFor(event))
  }

  /** Arms or updates a session's ongoing work row. */
  async showWork(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.ledger.recordWork({ backendId: params.backendId, sessionId: params.work.sessionId })
    await showWorkNotification(workNotificationPostFor(params.backendId, params.work))
  }

  /** Updates an armed ongoing row in place. */
  async updateWorkBody(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.ledger.recordWork({ backendId: params.backendId, sessionId: params.work.sessionId })
    await showWorkNotification(workNotificationPostFor(params.backendId, params.work))
  }

  /** Promotes an ongoing row to the dismissible completion notice. */
  async promoteWorkToDone(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.ledger.recordWork({ backendId: params.backendId, sessionId: params.work.sessionId })
    await showWorkNotification(workNotificationPostFor(params.backendId, params.work))
  }

  /** Cancels one session's work row and its ledger record. */
  async cancelWork(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.ledger.removeWork(params)
    await cancelWorkNotification(params.backendId, params.sessionId)
  }

  /** Cancels one session's pending row and its ledger record. */
  async cancelPending(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.ledger.removePending(params)
    await cancelPendingNotification(params.backendId, params.sessionId)
  }
}

/** One enabled backend's wiring the coordinator needs. */
export interface BackendCenterWiring {
  /** The session roster source. */
  readonly sessions: SessionSnapshotSource
  /** The turn-outcome probe, when the adapter can read timelines. */
  readonly turnProbe?: TurnOutcomeProbe
}

/** Options for {@link NotificationCoordinator}. */
export interface NotificationCoordinatorOptions {
  /** The enabled backends right now (reads the registry). */
  readonly backends: () => readonly BackendConfig[]
  /** Fires when the backend list changes. */
  readonly backendsChanged: ChangeSignal
  /** The display label for one backend, when resolved. */
  readonly hostLabelOf: (backendId: string) => string | null
  /**
   * Builds one backend's wiring. Returns null while the adapter for a backend
   * is not ready; a later `reconcile()` retries.
   */
  readonly centerOf: (backendId: string) => BackendCenterWiring | null
  /** Whether the app is currently in the foreground. */
  readonly isForegrounded: () => boolean
  /** The session the user is watching, when the chat surface covers the screen. */
  readonly selectedSessionIdOf: () => string | null
  /** Selection invalidation. */
  readonly selectionChanges?: ChangeSignal
  /** Foreground invalidation. */
  readonly foregroundChanges: ChangeSignal
  /** Master notification switch. */
  readonly notificationsEnabled: () => boolean
  /** Per-kind switch. */
  readonly allowsNotification: (kind: AppNotificationKind) => boolean
  /** The OS transport. */
  readonly transporter: NotificationTransporter
  /** The posted-row ledger, swept at startup. */
  readonly ledger: MutableNotificationLedger
  /** Receives the merged work-in-flight fact (feeds the keep-alive policy). */
  readonly onWorkInFlight?: (workInFlight: boolean) => void
}

/**
 * Coordinates every backend's notification center.
 *
 * `start` performs the two startup duties — cancel the previous process's
 * unconfirmed rows and create the channels with the current locale's copy — then
 * subscribes to the backend list and notification taps. `dispose` tears every
 * center down and releases the subscriptions.
 */
export class NotificationCoordinator {
  private readonly options: NotificationCoordinatorOptions
  private readonly centers = new Map<string, AppNotificationCenter>()
  private readonly centerSubscriptions = new Map<string, Array<() => void>>()
  private readonly foregroundListeners = new Set<(event: AppNotificationEvent) => void>()
  private readonly targetListeners = new Set<(target: NotificationTarget) => void>()
  private readonly workInFlightListeners = new Set<(value: boolean) => void>()
  private readonly subscriptions: Array<() => void> = []
  private readonly onLanguageChanged = (): void => {
    // Android cannot raise a channel's importance after the user lowered it,
    // but the names/descriptions it shows come from the last sync; an in-app
    // language switch re-creates the metadata in the new language.
    void this.syncNotificationChannels()
  }
  private workInFlightValue = false
  private coldStartTarget: NotificationTarget | null = null
  private started = false
  private disposed = false

  constructor(options: NotificationCoordinatorOptions) {
    this.options = options
  }

  /** Whether any enabled backend has work in flight right now. */
  get workInFlight(): boolean {
    return this.workInFlightValue
  }

  /**
   * Starts the coordinator. Idempotent.
   *
   * @returns a promise that settles once the startup sweep and channel sync
   *   have run (their failures are swallowed).
   */
  async start(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    // The cold-start tap is answered exactly once, by native initialization.
    this.coldStartTarget = await initializePlatformNotifications()
    await this.sweepUnconfirmedRows()
    await this.syncNotificationChannels()
    this.subscriptions.push(this.options.backendsChanged.subscribe(() => this.reconcile()))
    this.subscriptions.push(
      subscribeNotificationTargets((target) => {
        for (const listener of Array.from(this.targetListeners)) {
          try {
            listener(target)
          } catch {
            // A navigation listener must not break delivery.
          }
        }
      }),
    )
    i18n.on('languageChanged', this.onLanguageChanged)
    this.subscriptions.push(() => {
      i18n.off('languageChanged', this.onLanguageChanged)
    })
    this.reconcile()
  }

  /**
   * Rebuilds the center set from the current enabled backend list.
   *
   * New backends get a center; a backend that was disabled or removed has its
   * center disposed, which cancels every row it owned.
   */
  reconcile(): void {
    if (this.disposed) return
    const enabled = new Set(this.options.backends().map((backend) => backend.id))
    for (const [backendId, center] of Array.from(this.centers)) {
      if (enabled.has(backendId)) continue
      this.disposeCenter(backendId, center)
    }
    for (const backendId of enabled) {
      if (this.centers.has(backendId)) continue
      const wiring = this.options.centerOf(backendId)
      if (wiring === null) continue
      this.createCenter(backendId, wiring)
    }
    this.recomputeWorkInFlight()
  }

  /**
   * Cancels every row the previous process recorded as posted.
   *
   * An ongoing row is not swipeable, so a leftover one is a permanent scar in
   * the shade, and nothing in this process can confirm it: the session may have
   * finished, or the host may be unreachable so no snapshot will ever say either
   * way. The ledger therefore records what the last process posted, and this
   * treats all of it as unconfirmed: for each recorded session both the work row
   * and the pending row are cancelled. The first real snapshot re-arms whatever
   * is genuinely still running.
   */
  async sweepUnconfirmedRows(): Promise<void> {
    const entries = this.options.ledger.readEntries()
    if (entries.length === 0) return
    for (const entry of entries) {
      await this.options.transporter.cancelWork(entry)
      await this.options.transporter.cancelPending(entry)
    }
    this.options.ledger.clear()
  }

  /**
   * Creates/refreshes the three Android channels with the current locale's copy.
   * The app shell re-runs this after an in-app language switch.
   */
  async syncNotificationChannels(): Promise<void> {
    await syncNotificationChannels(notificationChannelsCopy())
  }

  /**
   * Subscribe to foreground toast events from every center.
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
   * Subscribe to notification taps (navigation targets).
   *
   * @param listener - receives each decoded target.
   * @returns an unsubscribe function.
   */
  subscribeTargets(listener: (target: NotificationTarget) => void): () => void {
    this.targetListeners.add(listener)
    return () => {
      this.targetListeners.delete(listener)
    }
  }

  /**
   * Take the notification target that cold-launched this process, if any.
   *
   * One-shot, like the platform's own answer: a second call returns null so a
   * re-render cannot navigate again.
   *
   * @returns the launch target, or null.
   */
  takeColdStartTarget(): NotificationTarget | null {
    const target = this.coldStartTarget
    this.coldStartTarget = null
    return target
  }

  /**
   * Subscribe to the merged work-in-flight fact; no value is replayed.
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

  /** Tears down every center and releases every subscription. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [backendId, center] of Array.from(this.centers)) {
      this.disposeCenter(backendId, center)
    }
    for (const unsubscribe of this.subscriptions.splice(0, this.subscriptions.length)) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
    this.foregroundListeners.clear()
    this.targetListeners.clear()
    this.workInFlightListeners.clear()
  }

  /** Creates one center and wires its channels into the coordinator. */
  private createCenter(backendId: string, wiring: BackendCenterWiring): void {
    const center = new AppNotificationCenter({
      backendId,
      sessions: wiring.sessions,
      isForegrounded: this.options.isForegrounded,
      selectedSessionIdOf: this.options.selectedSessionIdOf,
      onBackground: (event) => {
        void Promise.resolve(this.options.transporter.show(event)).catch(() => {})
      },
      notifier: this.options.transporter,
      notificationsEnabled: this.options.notificationsEnabled,
      allowsNotification: this.options.allowsNotification,
      turnProbe: wiring.turnProbe,
      hostLabelOf: () => this.options.hostLabelOf(backendId),
      selectionChanges: this.options.selectionChanges,
      foregroundChanges: this.options.foregroundChanges,
    })
    this.centers.set(backendId, center)
    const subscriptions = [
      center.subscribeForegroundEvents((event) => {
        for (const listener of Array.from(this.foregroundListeners)) {
          try {
            listener(event)
          } catch {
            // A toast listener must not break delivery.
          }
        }
      }),
      center.subscribeWorkInFlight(() => this.recomputeWorkInFlight()),
    ]
    this.centerSubscriptions.set(backendId, subscriptions)
    this.recomputeWorkInFlight()
  }

  /** Disposes one center and forgets its wiring. */
  private disposeCenter(backendId: string, center: AppNotificationCenter): void {
    for (const unsubscribe of this.centerSubscriptions.get(backendId) ?? []) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
    this.centerSubscriptions.delete(backendId)
    this.centers.delete(backendId)
    center.dispose()
  }

  /** Recomputes the merged fact and emits it on transitions only. */
  private recomputeWorkInFlight(): void {
    let inFlight = false
    for (const center of this.centers.values()) {
      if (center.hasWorkInFlight) {
        inFlight = true
        break
      }
    }
    if (inFlight === this.workInFlightValue) return
    this.workInFlightValue = inFlight
    this.options.onWorkInFlight?.(inFlight)
    for (const listener of Array.from(this.workInFlightListeners)) {
      try {
        listener(inFlight)
      } catch {
        // A listener must not break the coordinator.
      }
    }
  }
}

/**
 * The production wiring helper: build the platform transporter over a ledger.
 *
 * @param ledger - the posted-row ledger.
 * @returns the transporter.
 */
export function createPlatformNotificationTransporter(
  ledger: MutableNotificationLedger,
): PlatformNotificationTransporter {
  return new PlatformNotificationTransporter({ ledger })
}
