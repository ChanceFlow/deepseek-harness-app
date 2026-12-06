/**
 * Coalesced exponential-backoff recovery for a dead WebView renderer.
 *
 * Android reports one renderer death once per WebView attached to the dead
 * renderer, and iOS reports its own termination once. Every report describes
 * the same event, so this class turns the burst into one page rebuild: the
 * first report starts a backoff timer, the rest of the burst is dropped, and a
 * settle window after the rebuild absorbs late duplicates.
 *
 * Consecutive deaths double the delay up to a ceiling, so a page that kills its
 * renderer on every load reloads less and less often instead of spinning. A
 * quiet gap longer than the reset window starts a fresh streak, so an
 * occasional death never accumulates the long delays.
 */

/** One renderer-death report. */
export interface RendererGoneReport {
  /** Whether the platform called it a crash (as opposed to a kill). */
  readonly didCrash: boolean
  /** The platform's priority classification, when it reported one. */
  readonly priority: string | null
}

/** The renderer-death source the shell subscribes to. */
export interface RendererWatch {
  /**
   * Observe renderer-death reports.
   *
   * @param listener - receives each report.
   * @returns the unsubscribe function.
   */
  subscribe(listener: (report: RendererGoneReport) => void): () => void
}

/** The first death's backoff. */
export const kRendererDeathBackoffMs = 600

/** The longest a consecutive-death rebuild waits. */
export const kRendererDeathMaxBackoffMs = 5000

/** How long one rebuild absorbs further reports. */
export const kRendererDeathCoalesceMs = 1500

/** A quiet gap this long starts a fresh backoff streak. */
export const kRendererDeathResetMs = 60_000

/** Options for {@link RendererDeathRecovery}. */
export interface RendererDeathRecoveryOptions {
  /** Rebuild the dead pages; the shell bumps its page epoch here. */
  readonly onRecover: (report: RendererGoneReport, consecutiveDeaths: number) => void
  /** Receives the first report of each death, before the backoff starts. */
  readonly onReport?: (report: RendererGoneReport, consecutiveDeaths: number) => void
  /** Clock override for the streak reset; defaults to `Date.now`. */
  readonly now?: () => number
  /** Timer override for a unit test; defaults to `setTimeout`. */
  readonly schedule?: (callback: () => void, delayMs: number) => unknown
  /** Cancellation for the timer override; defaults to `clearTimeout`. */
  readonly cancel?: (handle: unknown) => void
}

/** The delay before a rebuild after `consecutiveDeaths` consecutive deaths. */
export function rendererDeathDelayMs(consecutiveDeaths: number): number {
  const exponent = Math.min(Math.max(0, consecutiveDeaths - 1), 10)
  return Math.min(kRendererDeathBackoffMs * 2 ** exponent, kRendererDeathMaxBackoffMs)
}

/**
 * The coalescing recovery machine.
 *
 * One instance belongs to one shell mount. `report` is called from the platform
 * callback (or the injected watch), and the class owns the timers that decide
 * when a rebuild runs and when the next death may start a new cycle.
 */
export class RendererDeathRecovery {
  private readonly options: RendererDeathRecoveryOptions
  private readonly now: () => number
  private readonly schedule: (callback: () => void, delayMs: number) => unknown
  private readonly cancel: (handle: unknown) => void

  private backoffTimer: unknown = null
  private settleTimer: unknown = null
  private pending = false
  private consecutiveDeaths = 0
  private lastReportAt: number | null = null
  private disposed = false

  /**
   * @param options - the recovery callback and the injectable timers.
   */
  constructor(options: RendererDeathRecoveryOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.schedule =
      options.schedule ??
      ((callback, delayMs) => setTimeout(callback, delayMs) as unknown)
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  /** Whether a death is waiting out its backoff or its settle window. */
  get isPending(): boolean {
    return this.pending
  }

  /** The current streak length. */
  get streak(): number {
    return this.consecutiveDeaths
  }

  /**
   * Handle one death report.
   *
   * @param report - the platform's report.
   */
  report(report: RendererGoneReport): void {
    if (this.disposed || this.pending) return
    const now = this.now()
    const last = this.lastReportAt
    if (last === null || now - last > kRendererDeathResetMs) this.consecutiveDeaths = 0
    this.lastReportAt = now
    this.consecutiveDeaths += 1
    this.pending = true
    this.options.onReport?.(report, this.consecutiveDeaths)
    const delay = rendererDeathDelayMs(this.consecutiveDeaths)
    this.backoffTimer = this.schedule(() => {
      this.backoffTimer = null
      this.recover(report)
    }, delay)
  }

  /** Cancel both timers; a late report is ignored. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.backoffTimer !== null) {
      this.cancel(this.backoffTimer)
      this.backoffTimer = null
    }
    if (this.settleTimer !== null) {
      this.cancel(this.settleTimer)
      this.settleTimer = null
    }
  }

  /** Run the rebuild and open the coalescing window. */
  private recover(report: RendererGoneReport): void {
    if (this.disposed) return
    this.options.onRecover(report, this.consecutiveDeaths)
    this.settleTimer = this.schedule(() => {
      this.settleTimer = null
      this.pending = false
    }, kRendererDeathCoalesceMs)
  }
}
