/**
 * Keeps the Android keep-alive foreground service in step with agent work in
 * flight.
 *
 * The service is the price of a connection that survives screen lock, so it
 * must be scoped to the window where it buys something: while at least one
 * session is running or waiting on the user. This class owns that policy — the
 * app shell only feeds it the merged fact and the localized copy.
 */

import {
  isKeepAliveUnsupportedError,
  type KeepAliveNotificationCopy,
  type KeepAliveService,
} from '../platform/contracts'

/**
 * How long the service lingers after the last session settles.
 *
 * A follow-on turn — a queued prompt, the next round of a goal loop — often
 * starts seconds after the previous one settles. Android refuses a
 * foreground-service start from the background, so letting the service lapse
 * and immediately requesting it again is both churn and a start that can be
 * refused; the linger keeps the same service (and the socket) across the gap.
 */
export const kKeepAliveLingerMs = 30_000

/** Resolves the notification copy at call time, so locale changes land. */
export type KeepAliveCopyResolver = () => KeepAliveNotificationCopy

/**
 * Receives a failed start/stop. The coordinator treats every seam failure as a
 * diagnostic: losing the keep-alive degrades to a reconnect on resume, it never
 * fails a turn.
 */
export type KeepAliveFailureListener = (error: unknown, stackTrace?: string) => void

/** Options for {@link KeepAliveCoordinator}. */
export interface KeepAliveCoordinatorOptions {
  /** The foreground-service seam. */
  readonly service: KeepAliveService
  /** Resolves the localized copy at start time. */
  readonly copy: KeepAliveCopyResolver
  /** Receives seam failures; defaults to silently ignoring them. */
  readonly onFailure?: KeepAliveFailureListener
  /** The linger window; defaults to {@link kKeepAliveLingerMs}. */
  readonly lingerMs?: number
}

/**
 * Drives one keep-alive service from the merged work-in-flight fact.
 *
 * Start/stop calls are serialized: a fact change that lands mid-apply is
 * coalesced, so a burst of snapshots reaches the service as at most one start
 * and one stop, in order.
 */
export class KeepAliveCoordinator {
  private readonly service: KeepAliveService
  private readonly copy: KeepAliveCopyResolver
  private readonly onFailure: KeepAliveFailureListener | undefined
  private readonly lingerMs: number

  /** Desired state; a settle keeps it true until the linger expires. */
  private wanted = false
  /** Host-reported state: the service was accepted and has not been stopped. */
  private running = false
  private applying = false
  private applyQueued = false
  private disposed = false
  private unsupported = false
  private lingerTimer: ReturnType<typeof setTimeout> | null = null

  /** Whether agent work is in flight right now, with no linger applied. */
  private workInFlight = false

  private readonly workInFlightListeners = new Set<(value: boolean) => void>()

  constructor(options: KeepAliveCoordinatorOptions) {
    this.service = options.service
    this.copy = options.copy
    this.onFailure = options.onFailure
    this.lingerMs = options.lingerMs ?? kKeepAliveLingerMs
  }

  /** Whether the service is currently asked to run and accepted. */
  get isRunning(): boolean {
    return this.running
  }

  /**
   * Whether agent work is in flight right now, with no linger applied: the raw
   * merged fact, emitted on transitions only.
   */
  get hasWorkInFlight(): boolean {
    return this.workInFlight
  }

  /**
   * Subscribe to work-in-flight transitions; no value is replayed on listen.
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
   * Feeds the merged work-in-flight fact. Idempotent: a value equal to the
   * current desire changes nothing. A failed start clears the desire, so this
   * same call is the retry point once the fact is recomputed.
   *
   * @param params.workInFlight - whether any enabled backend has work in flight.
   */
  update(params: { readonly workInFlight: boolean }): void {
    if (this.disposed) return
    const workInFlight = params.workInFlight
    if (workInFlight !== this.workInFlight) {
      this.workInFlight = workInFlight
      for (const listener of Array.from(this.workInFlightListeners)) {
        try {
          listener(workInFlight)
        } catch {
          // A listener must not break the coordinator.
        }
      }
    }
    if (workInFlight) {
      if (this.unsupported) return
      this.cancelLinger()
      if (this.wanted) return
      this.wanted = true
      void this.apply()
      return
    }
    if (!this.wanted) return
    this.cancelLinger()
    this.lingerTimer = setTimeout(() => {
      this.lingerTimer = null
      this.wanted = false
      void this.apply()
    }, this.lingerMs)
  }

  /**
   * Retries a start that was refused while the app was in the background.
   *
   * Android raises `ForegroundServiceStartNotAllowedException` for a start
   * requested behind the UI; the refusal clears the desire so the next fact
   * change retries. A resume is that change when the work never settled, so the
   * shell calls this from its lifecycle handler.
   */
  onAppForegrounded(): void {
    if (this.disposed || this.unsupported) return
    if (!this.workInFlight || this.wanted) return
    this.wanted = true
    void this.apply()
  }

  /**
   * Stops the service and releases the coordinator. Safe to call more than
   * once; a stop failure is reported and swallowed.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.cancelLinger()
    this.wanted = false
    await this.stopService()
    this.workInFlightListeners.clear()
  }

  /** Applies the desired state until it matches, coalescing concurrent calls. */
  private async apply(): Promise<void> {
    if (this.applying) {
      this.applyQueued = true
      return
    }
    this.applying = true
    try {
      do {
        this.applyQueued = false
        while (!this.disposed && this.running !== this.wanted) {
          if (!this.wanted) {
            await this.stopService()
            continue
          }
          try {
            await this.service.start(this.copy())
            this.running = true
          } catch (error) {
            if (isKeepAliveUnsupportedError(error)) {
              // No host implements the seam (headless, desktop): never retry.
              this.unsupported = true
              this.wanted = false
            } else {
              // Android refused the start, typically from the background.
              // Drop the desire so the next change or resume retries instead
              // of spinning.
              this.wanted = false
              this.onFailure?.(error)
            }
          }
        }
      } while (this.applyQueued && !this.disposed)
    } finally {
      this.applying = false
    }
  }

  /** Stops the service, treating a missing channel as already stopped. */
  private async stopService(): Promise<void> {
    try {
      await this.service.stop()
    } catch (error) {
      if (!isKeepAliveUnsupportedError(error)) this.onFailure?.(error)
    }
    this.running = false
  }

  /** Drops a pending linger. */
  private cancelLinger(): void {
    if (this.lingerTimer === null) return
    clearTimeout(this.lingerTimer)
    this.lingerTimer = null
  }
}
