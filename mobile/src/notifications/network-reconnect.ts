/**
 * Bridges the platform's network-availability hints to the live connection
 * generations.
 *
 * A network loss starts the connection manager's exponential backoff, but the
 * device coming back online (screen unlock, Wi-Fi/cellular switch, Doze exit)
 * invalidates whatever that backoff assumed about reachability. This binder
 * turns each hint into one immediate reconnect request across every enabled
 * backend, so recovery does not wait out a delay that was chosen for a network
 * that no longer exists.
 *
 * Deliberately decoupled from the manager type: it takes a subscription source
 * and a callback, so the policy is unit-testable without a real socket and the
 * app shell owns which managers the callback reaches.
 */

/**
 * How long one reconnect suppresses the next.
 *
 * Android delivers several availability callbacks as a network settles — the
 * same default network re-reported, a validated one replacing an unvalidated
 * one, a handover — and `reconnectNow` tears the live generation down. A burst
 * therefore cancels the handshakes it just started and ends in the stream-open
 * timeout; one reconnect per window is the recovery the hint exists for, and a
 * socket that is still lost lands in the retry loop anyway.
 */
export const kNetworkHintWindowMs = 2000

/** The platform availability seam. */
export interface NetworkAvailabilitySource {
  /**
   * Subscribe to default-network availability changes.
   *
   * @param listener - receives true when the network is reachable.
   * @returns an unsubscribe function.
   */
  subscribe(listener: (available: boolean) => void): () => void
}

/** Options for {@link NetworkReconnectBinder}. */
export interface NetworkReconnectBinderOptions {
  /** The availability source. */
  readonly source: NetworkAvailabilitySource
  /** Reconnects every enabled backend now. */
  readonly reconnectAll: () => void
  /** The coalescing window; defaults to {@link kNetworkHintWindowMs}. */
  readonly windowMs?: number
}

/** Connects one availability source to one reconnect action. */
export class NetworkReconnectBinder {
  private readonly source: NetworkAvailabilitySource
  private readonly reconnectAll: () => void
  private readonly windowMs: number
  private unsubscribe: (() => void) | null = null
  private windowTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: NetworkReconnectBinderOptions) {
    this.source = options.source
    this.reconnectAll = options.reconnectAll
    this.windowMs = options.windowMs ?? kNetworkHintWindowMs
  }

  /** Whether the hint source is currently subscribed. */
  get isListening(): boolean {
    return this.unsubscribe !== null
  }

  /**
   * Starts listening; idempotent. A hint that arrives before `start` is dropped
   * — the connect loop is still dialing its first generation then, and a
   * reconnect request would be redundant.
   */
  start(): void {
    if (this.unsubscribe !== null) return
    this.unsubscribe = this.source.subscribe((available) => {
      if (!available) return
      this.hint()
    })
  }

  /**
   * Requests one reconnect, or drops the hint when the previous one is still
   * inside its window. The window starts on the hint that acted, so the first
   * report after a real loss still recovers without waiting.
   */
  private hint(): void {
    if (this.windowTimer !== null) return
    try {
      this.reconnectAll()
    } catch {
      // A reconnect attempt that throws is the connect loop's problem, not a
      // reason to stop listening.
    }
    this.windowTimer = setTimeout(() => {
      this.windowTimer = null
    }, this.windowMs)
  }

  /**
   * Stops listening and releases the host callback through the subscription's
   * cancel path. Safe to call twice.
   */
  dispose(): void {
    if (this.windowTimer !== null) {
      clearTimeout(this.windowTimer)
      this.windowTimer = null
    }
    const unsubscribe = this.unsubscribe
    this.unsubscribe = null
    if (unsubscribe !== null) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
  }
}
