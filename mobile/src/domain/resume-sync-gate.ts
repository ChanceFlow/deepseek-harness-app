/**
 * Decides which app lifecycle transitions warrant a foreground re-sync.
 *
 * A re-sync pulls every enabled backend's session roster — megabytes on a warm
 * host — and folds it, so it belongs to the case it exists for: the process was
 * not visible, and sockets can have been suspended or replaced without a TCP
 * reset. Android reports several `active` transitions in a launch, and a
 * connection that just reached `connected` has already run its own resync;
 * polling again on those transitions only queues redundant roster reads.
 */

/** The lifecycle facts this gate consumes. */
export type AppLifecycleKind = 'active' | 'background' | 'inactive'

/**
 * Latches one app's foreground history and answers whether a transition needs
 * the roster re-polled.
 *
 * The gate is a plain object with no clock and no I/O: one instance belongs to
 * one lifecycle subscription, and a test drives it with states alone.
 */
export class ResumeSyncGate {
  /** Whether the app has been out of the foreground since the last sync. */
  private leftForeground = false

  /**
   * Records a lifecycle state and reports whether it warrants a re-sync.
   *
   * Leaving the foreground (`background`) arms the latch and syncs nothing.
   * The first `active` after it syncs once and clears the latch, so a later
   * `inactive` -> `active` flicker stays silent; an app that has never left the
   * foreground (the launch state) reports false on every `active`, because the
   * connection manager's own post-connect resync already reads the roster.
   *
   * @param next - the lifecycle state just observed.
   * @returns true when the roster should be re-polled.
   */
  shouldSync(next: AppLifecycleKind): boolean {
    switch (next) {
      case 'background':
        this.leftForeground = true
        return false
      case 'active':
        if (!this.leftForeground) return false
        this.leftForeground = false
        return true
      case 'inactive':
        return false
    }
  }
}
