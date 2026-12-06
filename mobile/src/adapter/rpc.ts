/**
 * The unary-RPC seam every adapter client uses.
 *
 * `@deepseek-ai/dsh-client-connection/client` owns the wire envelope, request
 * correlation, and response parsing. This module narrows that machinery to the
 * one channel this app mounts (`/api`) and to the payload form the Typert Remote
 * dispatcher expects (`{ args }`).
 */

import type {
  ClientConnectionRpc,
  ConnectionRpcFailure,
  ConnectionRpcResult,
} from '@deepseek-ai/dsh-client-connection/client'

/** The shared Connection channel carrying Typert Remote endpoints. */
export const DSH_API_CHANNEL = '/api'

/** A business failure returned inside a successful transport response. */
export type DshRpcFailure = ConnectionRpcFailure

/** One endpoint result, mirroring the upstream Connection result. */
export type DshRpcResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DshRpcFailure }

/**
 * Call one Typert Remote endpoint on the shared `/api` channel.
 *
 * @param endpoint - channel-relative endpoint, e.g. `session/list`.
 * @param args - the Remote method's named wire arguments.
 * @param signal - optional caller cancellation.
 * @returns the endpoint's business result.
 */
export type DshRpcCaller = <T = unknown>(
  endpoint: string,
  args?: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
) => Promise<DshRpcResult<T>>

/**
 * A business refusal surfaced as an exception, carrying the Host's code and
 * details so a caller can distinguish a stale settings write from a transport
 * failure without parsing a message.
 */
export class DshRpcError extends Error {
  /** Stable Host error code (`settings/conflict`, `gateway/internal`, …). */
  readonly code: string
  /** Host-supplied structured detail. */
  readonly details: object

  /**
   * @param failure - the Host's refusal fields.
   */
  constructor(failure: DshRpcFailure) {
    super(failure.message)
    this.name = 'DshRpcError'
    this.code = failure.code
    this.details = failure.details
  }
}

/**
 * Narrow a Connection caller to {@link DshRpcCaller}.
 *
 * @param rpc - the Connection handle's generic caller.
 * @returns the endpoint caller with the Typert `{ args }` payload wrapper.
 */
export function createRpcCaller(rpc: ClientConnectionRpc): DshRpcCaller {
  return async <T>(endpoint: string, args: Readonly<Record<string, unknown>> = {}, signal?: AbortSignal) => {
    const result = (await rpc.call(
      DSH_API_CHANNEL,
      endpoint,
      { args },
      signal,
    )) as ConnectionRpcResult<unknown>
    return result as DshRpcResult<T>
  }
}

/**
 * Unwrap one result or throw its business refusal.
 *
 * @param result - the endpoint result.
 * @returns the success value.
 * @throws {DshRpcError} when the Host refused the call.
 */
export function unwrapRpcResult<T>(result: DshRpcResult<T>): T {
  if (!result.ok) throw new DshRpcError(result.error)
  return result.value
}

/**
 * Whether one failure is the settings revision conflict.
 *
 * @param error - the thrown value.
 * @returns true for a `settings/conflict` refusal.
 */
export function isSettingsConflict(error: unknown): error is DshRpcError {
  return error instanceof DshRpcError && error.code === 'settings/conflict'
}
