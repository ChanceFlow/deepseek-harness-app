/**
 * Connection vocabulary — the phase one host connection is in, and the host
 * facts a live generation reported.
 *
 * Kept as neutral domain types so every surface (chrome, notifications,
 * diagnostics) reads one spelling of the connection state; the adapter owns
 * how the wire produces them.
 */

/** The connection lifecycle phase. */
export type ConnectionPhase = 'disconnected' | 'connecting' | 'reconnecting' | 'connected'

/** The host's identity as reported by a ready generation. */
export interface HostDescription {
  /** The host's working directory, as the page reports it. */
  readonly home: string
}

/** One published connection state. */
export interface ConnectionState {
  /** The current phase. */
  readonly phase: ConnectionPhase
  /** The host facts of the ready generation; null before the first connect. */
  readonly hostDescription: HostDescription | null
  /** Monotone generation counter; incremented for every dial attempt. */
  readonly generation: number
}

/** The state before any connection attempt. */
export const kInitialConnectionState: ConnectionState = Object.freeze({
  phase: 'disconnected',
  hostDescription: null,
  generation: 0,
})

/**
 * Whether the connection can carry requests in [phase].
 *
 * @param phase - the phase to test.
 * @returns true only for `connected`.
 */
export function isConnected(phase: ConnectionPhase): boolean {
  return phase === 'connected'
}
