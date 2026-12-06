/**
 * Reachability probe for one dsh base URL.
 *
 * A configured host fails in several ways that look identical to the UI: a
 * wrong address, a stopped gateway, an unreachable upstream, an untrusted
 * certificate, a deployment that demands authentication the client does not
 * carry. This probe sends one real public-plane RPC over the app's transport
 * seam and classifies the outcome, so the host editor can name the failure
 * honestly instead of showing an empty session list.
 *
 * The probe is an explicit one-shot: it is called for one address on user
 * action, never from a render, and it never throws — every failure is a
 * classified result.
 */

import type { RpcFetch } from '@deepseek-ai/dsh-client-connection/client'

import { installWebCryptoPolyfill } from './crypto-polyfill'
import { createRpcCaller, type DshRpcCaller } from './rpc'
import {
  createFetchCarrier,
  emitDiagnostic,
  installConnectionService,
  normalizeBaseUrl,
  type DiagnosticListener,
} from './transport'
import { DSH_RPC_ENDPOINTS } from './wire-endpoints'
import type { TrustedFetchRequest, TrustedFetchResponse } from '../platform/contracts'

/** The probe's request deadline; longer than a healthy exchange, shorter than a hung socket. */
export const kDshReachabilityProbeTimeoutMs = 8000

/** How one probe attempt ended, as far as the client can tell. */
export type DshProbeOutcome =
  /**
   * A well-formed JSON-RPC envelope came back — `ok: true`, or `ok: false`
   * with a business error, which proves the contract is live just as strongly.
   */
  | 'reachable'
  /** Connection refused, DNS failure, or the request deadline elapsed. */
  | 'unreachable'
  /** The TLS handshake failed; the per-host certificate opt-in is the remedy. */
  | 'certificateNotTrusted'
  /** The host answered 401: pairing or credentials this client does not carry. */
  | 'authenticationRequired'
  /** The host answered 404 on the probe route: something listened, not a dsh host. */
  | 'notDshSurface'
  /** A non-2xx status other than 401/404, or a body that is not a JSON-RPC envelope. */
  | 'unexpectedResponse'
  /** The failure carried no signal this classifier recognizes. */
  | 'unknown'

/** The alternative a class may equally be, when the available signal cannot separate them. */
export type DshProbeAmbiguity =
  /** The class is proven by the signal. */
  | 'none'
  /**
   * A TLS handshake failed without naming a certificate: a certificate the
   * system rejects and any other TLS mismatch look the same here. Classified
   * as `certificateNotTrusted` because the trust toggle is the remedy when it
   * is the certificate.
   */
  | 'tlsHandshakeUnspecified'
  /** An exception outside the transport's vocabulary. */
  | 'unrecognizedFailure'

/** One probe's classified outcome. */
export interface DshProbeResult {
  /** The model's answer. */
  readonly outcome: DshProbeOutcome
  /** The HTTP status the transport reported, when the failure was a non-2xx response. */
  readonly httpStatus: number | null
  /** The business error code of a well-formed `ok: false` answer. */
  readonly rpcErrorCode: string | null
  /** The alternative the class may equally be. */
  readonly ambiguity: DshProbeAmbiguity
  /** Whether the address reached the dsh contract. */
  readonly reachable: boolean
}

/** Options for {@link DshReachabilityProbe}. */
export interface DshReachabilityProbeOptions {
  /** Whole-exchange deadline; defaults to {@link kDshReachabilityProbeTimeoutMs}. */
  readonly timeoutMs?: number
  /** Platform fetch override. */
  readonly fetchImpl?: typeof globalThis.fetch
  /** Native exact-host fetch override. */
  readonly trustedFetchImpl?: (request: TrustedFetchRequest) => Promise<TrustedFetchResponse>
  /** Diagnostic sink. */
  readonly onDiagnostic?: DiagnosticListener
}

/** Internal deadline marker; classified as unreachable. */
class ProbeDeadlineExceeded extends Error {
  constructor() {
    super('reachability probe deadline exceeded')
    this.name = 'ProbeDeadlineExceeded'
  }
}

/**
 * Run one bounded `settings/describe` and classify the outcome.
 *
 * `settings/describe` is the clearest available liveness signal: it needs no
 * argument beyond the empty `args` wrapper, a healthy gateway answers `200`
 * with a well-formed value, and it is the call the Settings surface itself
 * makes — so a green probe predicts the page it gates.
 */
export class DshReachabilityProbe {
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof globalThis.fetch | undefined
  private readonly trustedFetchImpl:
    | ((request: TrustedFetchRequest) => Promise<TrustedFetchResponse>)
    | undefined
  private readonly onDiagnostic: DiagnosticListener | undefined

  /**
   * @param options - deadline and carrier overrides.
   */
  constructor(options: DshReachabilityProbeOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? kDshReachabilityProbeTimeoutMs
    this.fetchImpl = options.fetchImpl
    this.trustedFetchImpl = options.trustedFetchImpl
    this.onDiagnostic = options.onDiagnostic
  }

  /**
   * Probe one address.
   *
   * @param baseUrl - the host base URL to test.
   * @param options.trustHostCertificate - the user's exact-host TLS opt-in.
   * @returns the classified outcome; never throws.
   */
  async probe(
    baseUrl: string,
    options: { readonly trustHostCertificate: boolean },
  ): Promise<DshProbeResult> {
    let normalized: string
    try {
      normalized = normalizeBaseUrl(baseUrl)
    } catch (error) {
      emitDiagnostic(this.onDiagnostic, {
        level: 'warning',
        context: 'reachability',
        message: 'probe address is not a valid host base URL',
        error,
      })
      return probeResult('unknown', { ambiguity: 'unrecognizedFailure' })
    }

    installWebCryptoPolyfill()
    let lastStatus: number | null = null
    let rpc: DshRpcCaller
    try {
      const carrier = createFetchCarrier(
        { baseUrl: normalized, trustHostCertificate: options.trustHostCertificate },
        {
          fetchImpl: this.fetchImpl,
          trustedFetchImpl: this.trustedFetchImpl,
          onDiagnostic: this.onDiagnostic,
        },
      )
      const captureStatus: RpcFetch = async (input, init) => {
        const response = await carrier(input, init)
        lastStatus = response.status
        return response
      }
      // The upstream client entry does not re-export `createWebConnectionRpc`,
      // so the probe installs the same Connection service without starting a
      // generation loop and uses its unary caller directly.
      const handle = installConnectionService({ fetch: captureStatus }, { interactions: 'none' })
      rpc = createRpcCaller(handle.rpc)
    } catch (error) {
      emitDiagnostic(this.onDiagnostic, {
        level: 'warning',
        context: 'reachability',
        message: 'probe carrier could not be built',
        error,
      })
      return probeResult('unknown', { ambiguity: 'unrecognizedFailure' })
    }

    const controller = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
        reject(new ProbeDeadlineExceeded())
      }, this.timeoutMs)
    })

    try {
      const result = await Promise.race([
        rpc(DSH_RPC_ENDPOINTS.settingsDescribe, {}, controller.signal),
        deadline,
      ])
      if (lastStatus !== null && (lastStatus < 200 || lastStatus >= 300)) {
        return classifyStatus(lastStatus)
      }
      return result.ok
        ? probeResult('reachable')
        : probeResult('reachable', { rpcErrorCode: result.error.code })
    } catch (error) {
      if (lastStatus !== null && (lastStatus < 200 || lastStatus >= 300)) {
        return classifyStatus(lastStatus)
      }
      if (lastStatus !== null) {
        // Something answered 2xx but the body was not a usable JSON-RPC
        // envelope (bad JSON, wrong envelope, or a mismatched correlation id).
        return probeResult('unexpectedResponse')
      }
      return classifyProbeFailure(error, timedOut)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
}

/**
 * Classify one non-2xx status.
 *
 * @param status - the HTTP status.
 * @returns the classified result.
 */
function classifyStatus(status: number): DshProbeResult {
  if (status === 401) return probeResult('authenticationRequired', { httpStatus: 401 })
  if (status === 404) return probeResult('notDshSurface', { httpStatus: 404 })
  return probeResult('unexpectedResponse', { httpStatus: status })
}

/**
 * Classify one thrown exchange.
 *
 * @param error - the thrown value.
 * @param timedOut - whether the probe's own deadline fired.
 * @returns the classified result.
 */
export function classifyProbeFailure(error: unknown, timedOut = false): DshProbeResult {
  if (timedOut || isDeadlineError(error)) return probeResult('unreachable')
  if (isEnvelopeDecodeFailure(error)) return probeResult('unexpectedResponse')
  if (isTlsFailure(error)) {
    return probeResult('certificateNotTrusted', {
      ambiguity: namesCertificate(error) ? 'none' : 'tlsHandshakeUnspecified',
    })
  }
  if (isTransportFailure(error)) return probeResult('unreachable')
  return probeResult('unknown', { ambiguity: 'unrecognizedFailure' })
}

/**
 * A 2xx body the transport could not decode as a JSON-RPC envelope, or an
 * envelope carrying an unexpected `rpcId`.
 *
 * @param error - the thrown value.
 * @returns whether the envelope was unusable.
 */
function isEnvelopeDecodeFailure(error: unknown): boolean {
  const message = errorMessage(error)
  return (
    message.includes('invalid server-response') ||
    message.includes('rpcId mismatch') ||
    message.includes('invalid binary response')
  )
}

/**
 * Whether the failure is a timeout/abort.
 *
 * @param error - the thrown value.
 * @returns whether the deadline elapsed or a carrier aborted.
 */
function isDeadlineError(error: unknown): boolean {
  if (error instanceof ProbeDeadlineExceeded) return true
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
    const message = error.message.toLowerCase()
    return message.includes('deadline') || message.includes('timed out') || message.includes('timeout')
  }
  return false
}

/**
 * Whether the failure is a TLS handshake/certificate failure.
 *
 * @param error - the thrown value.
 * @returns whether the text names a TLS failure.
 */
function isTlsFailure(error: unknown): boolean {
  const text = `${errorMessage(error)} ${causeMessage(error)}`.toLowerCase()
  return (
    text.includes('handshake') ||
    text.includes('err_ssl') ||
    text.includes('err_cert') ||
    text.includes('certificate') ||
    text.includes('tls')
  )
}

/**
 * Whether the failure names a certificate specifically.
 *
 * @param error - the thrown value.
 * @returns whether the text names a certificate.
 */
function namesCertificate(error: unknown): boolean {
  return `${errorMessage(error)} ${causeMessage(error)}`.toLowerCase().includes('cert')
}

/**
 * Whether the failure is the transport seam's own failure class.
 *
 * @param error - the thrown value.
 * @returns whether the message names a transport failure.
 */
function isTransportFailure(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase()
  return (
    message.startsWith('transport failure') ||
    message.includes('network request failed') ||
    message.includes('failed to fetch') ||
    message.includes('connection refused') ||
    message.includes('econnrefused') ||
    message.includes('enotfound')
  )
}

/**
 * The message of one thrown value.
 *
 * @param error - the thrown value.
 * @returns the message text.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The message of one thrown value's `cause`, when it has one.
 *
 * @param error - the thrown value.
 * @returns the cause text, or an empty string.
 */
function causeMessage(error: unknown): string {
  if (!(error instanceof Error) || error.cause === undefined) return ''
  const cause = error.cause
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * Build one result with every field present.
 *
 * @param outcome - the class.
 * @param extras - status, code, or ambiguity evidence.
 * @returns the result.
 */
function probeResult(
  outcome: DshProbeOutcome,
  extras: {
    readonly httpStatus?: number
    readonly rpcErrorCode?: string
    readonly ambiguity?: DshProbeAmbiguity
  } = {},
): DshProbeResult {
  return Object.freeze({
    outcome,
    httpStatus: extras.httpStatus ?? null,
    rpcErrorCode: extras.rpcErrorCode ?? null,
    ambiguity: extras.ambiguity ?? 'none',
    reachable: outcome === 'reachable',
  })
}
