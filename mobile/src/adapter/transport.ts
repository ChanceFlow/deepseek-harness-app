/**
 * The physical carriers under the upstream dsh Connection client.
 *
 * `@deepseek-ai/dsh-client-connection/client` owns the protocol: request
 * envelopes, correlation, reconnect backoff and generation readiness. This
 * module supplies the two things it cannot know on a phone:
 *
 * - **HTTP** — every RPC is POSTed to `<baseUrl>/api/<endpoint>`. A host the
 *   user opted into trusting is reached through the native exact-host TLS
 *   client (`trustedFetch`), never through a global certificate bypass; every
 *   other host rides the platform `fetch` (Android Cronet-OkHttp, iOS
 *   NSURLSession).
 * - **WebSocket** — the mux socket. A trusted `wss://` host is opened by the
 *   native trusted socket; otherwise the platform `WebSocket` is used.
 *
 * The fetch and socket seams are injectable so tests can drive routing,
 * framing and failure classification without a device or a network.
 */

import type {
  ClientConnectionRpc,
  ClientTransportHooks,
  ConnectionHandle,
  ConnectionRecoveryConfig,
  ConnectionWebSocket,
  ConnectionWebSocketFactory,
  RpcFetch,
} from '@deepseek-ai/dsh-client-connection/client'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import type { Context } from '@deepseek-ai/cordis'

import type {
  TrustedFetchRequest,
  TrustedFetchResponse,
  TrustedWebSocket,
  TrustedWsConnectOptions,
  TrustedWsEvent,
} from '../platform/contracts'
import { connectTrustedWebSocket, trustedFetch } from '../platform/host-core'
import { installWebCryptoPolyfill } from './crypto-polyfill'
import { createRpcCaller, type DshRpcCaller } from './rpc'
import { DSH_MUX_PATH } from './wire-endpoints'

/** One adapter diagnostic; consumed by the debug telemetry/operation trail. */
export interface DiagnosticEvent {
  /** Severity, matching the Flutter `AdapterDiagnosticLevel` vocabulary. */
  readonly level: 'debug' | 'info' | 'warning' | 'error'
  /** Short routing key, e.g. `mux.stream`. */
  readonly context: string
  /** Human-readable account. */
  readonly message: string
  /** Structured fields, when the diagnostic carries evidence. */
  readonly metadata?: Readonly<Record<string, unknown>>
  /** The underlying error, when one exists. */
  readonly error?: unknown
}

/** Receives adapter diagnostics. */
export type DiagnosticListener = (event: DiagnosticEvent) => void

/** One exchange that crossed the slow/large threshold. */
export interface SlowExchange {
  /** Whether the exchange was an unary RPC or one mux frame. */
  readonly kind: 'rpc' | 'mux'
  /** Wire route or mux path. */
  readonly route: string
  /** Response body / frame size in bytes or UTF-16 code units. */
  readonly bytes: number
  /** Round-trip or decode time in milliseconds. */
  readonly elapsedMs: number
}

/** Receives slow/large exchange reports (the operation trail). */
export type SlowExchangeListener = (exchange: SlowExchange) => void

/** A response at or above this size is reported. */
export const kSlowRpcResponseBytes = 256 * 1024

/** An RPC round trip at or above this duration is reported. */
export const kSlowRpcElapsedMs = 250

/** A mux frame at or above this character count is reported. */
export const kLargeMuxFrameCharacters = 128 * 1024

/** One (host base URL, certificate opt-in) pair. */
export interface TransportTarget {
  /** Normalized host base URL (`http://host:port` or `https://host`). */
  readonly baseUrl: string
  /** The user's exact-host TLS opt-in. */
  readonly trustHostCertificate: boolean
}

/** Replaceable carrier seams. */
export interface TransportDependencies {
  /** Platform fetch; defaults to `globalThis.fetch`. */
  readonly fetchImpl?: typeof globalThis.fetch
  /** Platform WebSocket factory for the untrusted carrier. */
  readonly webSocketFactory?: ConnectionWebSocketFactory
  /** Native exact-host fetch; defaults to the `DshHostCore` wrapper. */
  readonly trustedFetchImpl?: (request: TrustedFetchRequest) => Promise<TrustedFetchResponse>
  /** Native exact-host WebSocket; defaults to the `DshHostCore` wrapper. */
  readonly connectTrustedWebSocketImpl?: (
    options: TrustedWsConnectOptions,
  ) => Promise<TrustedWebSocket>
  /** Optional whole-exchange deadline for the platform fetch carrier. */
  readonly requestTimeoutMs?: number
  /** Diagnostic sink. */
  readonly onDiagnostic?: DiagnosticListener
  /** Slow/large exchange sink. */
  readonly onSlowExchange?: SlowExchangeListener
  /** Monotone clock in milliseconds; defaults to `performance.now()`. */
  readonly now?: () => number
}

/**
 * Emit one diagnostic without letting the sink change control flow.
 *
 * @param listener - the configured sink, if any.
 * @param event - the diagnostic.
 */
export function emitDiagnostic(listener: DiagnosticListener | undefined, event: DiagnosticEvent): void {
  if (listener === undefined) return
  try {
    listener(event)
  } catch {
    // Diagnostics are evidence, never control flow.
  }
}

/**
 * Emit one slow/large exchange without letting the sink change control flow.
 *
 * @param listener - the configured sink, if any.
 * @param exchange - the exchange facts.
 */
export function emitSlowExchange(
  listener: SlowExchangeListener | undefined,
  exchange: SlowExchange,
): void {
  if (listener === undefined) return
  try {
    listener(exchange)
  } catch {
    // Same isolation as diagnostics.
  }
}

/**
 * Normalize a host base URL so relative routes resolve beneath it.
 *
 * @param baseUrl - the configured base URL.
 * @returns the URL with a trailing slash, preserving any mounted path.
 * @throws {TypeError} when the value is not an absolute URL.
 */
export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  // String parsing rather than `new URL(...).toString()`: React Native's URL
  // polyfill exposes a regex-based `host` getter that mangles IPv6 literals,
  // and the domain has already validated the value. Search and hash are
  // dropped because a base URL addresses a mount, not a resource.
  const match = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?/i.exec(trimmed)
  if (match === null) {
    throw new TypeError(`dsh transport: invalid host base URL "${baseUrl}"`)
  }
  const scheme = (match[1] as string).toLowerCase()
  const authority = match[2] as string
  const path = match[3] ?? '/'
  const normalizedPath = path.endsWith('/') ? path : `${path}/`
  return `${scheme}://${authority}${normalizedPath}`
}

/**
 * Resolve one document-relative dsh route against the host base URL.
 *
 * The upstream RPC caller hands over routes such as `api/session/list`; a
 * mounted gateway (`https://host/dsh`) keeps its mount prefix.
 *
 * @param baseUrl - the normalized host base URL.
 * @param route - the document-relative route.
 * @returns the absolute URL.
 */
export function resolveDshRoute(baseUrl: string, route: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(route)) {
    throw new TypeError(`dsh transport: RPC routes must be document-relative, got "${route}"`)
  }
  // Simple concatenation: the base is normalized with a trailing slash, so a
  // mounted gateway keeps its prefix. The URL constructor is avoided here for
  // the same React Native reason as `normalizeBaseUrl`, and because a route is
  // always a path rather than a full reference.
  return `${baseUrl}${route.replace(/^\/+/, '')}`
}

/**
 * Resolve the Gateway mux WebSocket URL for one host.
 *
 * @param baseUrl - the normalized host base URL.
 * @returns the `ws:`/`wss:` URL of `/api/remote.mux` beneath the host mount.
 */
export function resolveMuxSocketUrl(baseUrl: string): string {
  const url = resolveDshRoute(normalizeBaseUrl(baseUrl), DSH_MUX_PATH)
  if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`
  if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`
  throw new TypeError(`dsh transport: cannot derive a WebSocket URL from "${url}"`)
}

/** The default monotone clock. */
function defaultNow(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now()
}

/** A DOM-style abort error without requiring a DOMException constructor. */
function abortError(): Error {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

/** A signal plus its release hook. */
interface SignalLease {
  readonly signal: AbortSignal | undefined
  cleanup(): void
}

/**
 * Compose an optional caller signal with an optional carrier deadline.
 *
 * @param signal - the caller's cancellation.
 * @param timeoutMs - the deadline, when one applies.
 * @returns the composed signal and a cleanup hook.
 */
function composeSignal(signal: AbortSignal | null | undefined, timeoutMs: number | undefined): SignalLease {
  if (signal == null && timeoutMs === undefined) {
    return { signal: undefined, cleanup: () => {} }
  }
  if (timeoutMs === undefined) {
    return { signal: signal ?? undefined, cleanup: () => {} }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)
  let onAbort: (() => void) | undefined
  if (signal != null) {
    if (signal.aborted) {
      controller.abort()
    } else {
      onAbort = () => {
        controller.abort()
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (signal != null && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
    },
  }
}

/**
 * Settle with `promise`, or reject as an abort once `signal` fires.
 *
 * @param promise - the operation.
 * @param signal - the cancellation, when one exists.
 * @returns the operation's value.
 */
async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (signal == null) return promise
  if (signal.aborted) throw abortError()
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/**
 * Normalize `RequestInit.headers` to the record the native bridge accepts.
 *
 * @param headers - any fetch-accepted header form.
 * @returns a flat string record.
 */
function headersToRecord(headers: RequestInit['headers']): Record<string, string> {
  if (headers === undefined || headers === null) return {}
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers as readonly (readonly [string, string])[])
  }
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const record: Record<string, string> = {}
    headers.forEach((value, key) => {
      record[key] = value
    })
    return record
  }
  return { ...(headers as Readonly<Record<string, string>>) }
}

/**
 * Read one request body as UTF-8 text.
 *
 * @param body - the body init.
 * @returns the text, or undefined when there is no body.
 */
function bodyToText(body: RequestInit['body']): string | undefined {
  if (body === undefined || body === null) return undefined
  if (typeof body !== 'string') {
    throw new TypeError('dsh transport: only string request bodies are supported')
  }
  return body
}

/**
 * A `Response`-compatible view of one native trusted fetch answer.
 *
 * The upstream caller only reads `ok`, `status`, `headers.get`, `json()` and
 * `text()`, so this projects exactly those and keeps the transport contract
 * (no global `Response` polyfill is required on Hermes).
 */
class TrustedFetchResponseView {
  readonly ok: boolean
  readonly status: number
  readonly statusText = ''
  readonly headers: Headers

  private readonly body: string

  constructor(response: TrustedFetchResponse) {
    this.status = response.status
    this.ok = response.status >= 200 && response.status < 300
    this.headers = new Headers(response.headers)
    this.body = response.body
  }

  async text(): Promise<string> {
    return this.body
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.body) as unknown
  }
}

/**
 * Read a response's declared body size without consuming the body.
 *
 * @param response - a standard or shim response.
 * @returns the byte count, or 0 when the header is absent/unparseable.
 */
function responseByteLength(response: Response): number {
  const declared = response.headers.get('content-length')
  if (declared === null) return 0
  const parsed = Number.parseInt(declared, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Build the fetch carrier for one host.
 *
 * @param target - the host and trust pair.
 * @param deps - carrier seams.
 * @returns the `RpcFetch` the upstream Connection client posts through.
 */
export function createFetchCarrier(target: TransportTarget, deps: TransportDependencies = {}): RpcFetch {
  const baseUrl = normalizeBaseUrl(target.baseUrl)
  const platformFetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const nativeFetch = deps.trustedFetchImpl ?? trustedFetch
  const now = deps.now ?? defaultNow

  return async (input, init) => {
    const route = typeof input === 'string' ? input : input.toString()
    const url = resolveDshRoute(baseUrl, route)
    const trusted = target.trustHostCertificate && url.startsWith('https://')
    const started = now()

    if (trusted) {
      const request: TrustedFetchRequest = {
        url,
        method: init.method ?? 'POST',
        headers: headersToRecord(init.headers),
        body: bodyToText(init.body),
        trustHostCertificate: true,
        ...(deps.requestTimeoutMs === undefined ? {} : { timeoutMs: deps.requestTimeoutMs }),
      }
      const response = await raceWithAbort(nativeFetch(request), init.signal)
      reportExchange(deps, now() - started, route, response.body.length)
      return new TrustedFetchResponseView(response) as unknown as Response
    }

    const lease = composeSignal(init.signal, deps.requestTimeoutMs)
    try {
      const response = await platformFetch(url, { ...init, signal: lease.signal })
      reportExchange(deps, now() - started, route, responseByteLength(response))
      return response
    } finally {
      lease.cleanup()
    }
  }
}

/**
 * Report one RPC exchange when it crossed the slow/large threshold.
 *
 * @param deps - carrier seams.
 * @param elapsedMs - round-trip time.
 * @param route - wire route.
 * @param bytes - response body size.
 */
function reportExchange(
  deps: TransportDependencies,
  elapsedMs: number,
  route: string,
  bytes: number,
): void {
  if (bytes < kSlowRpcResponseBytes && elapsedMs < kSlowRpcElapsedMs) return
  emitSlowExchange(deps.onSlowExchange, {
    kind: 'rpc',
    route,
    bytes,
    elapsedMs: Math.round(elapsedMs),
  })
}

/** Standard readyState values shared by browser and native sockets. */
const kConnecting = 0
const kOpen = 1
const kClosing = 2
const kClosed = 3

/**
 * The socket event map the Connection client consumes.
 *
 * Upstream declares this in `client/socket.d.ts` but does not re-export it from
 * the client entry, so the adapter restates the four events it must deliver.
 */
interface ConnectionSocketEventMap {
  readonly open: object
  readonly error: object
  readonly close: object
  readonly message: { readonly data: unknown }
}

/** One registered socket listener. */
interface SocketListener {
  readonly listener: (event: never) => void
  readonly once: boolean
}

/**
 * Adapt a native `TrustedWebSocket` to the `ConnectionWebSocket` interface.
 *
 * The native socket is text-frame only and event-driven; this class owns the
 * standard readyState, the listener bookkeeping, and the one-time dispatch of
 * open/close so the upstream Gateway framing can use it unchanged.
 */
class TrustedConnectionWebSocket implements ConnectionWebSocket {
  private state = kConnecting
  private readonly listeners = new Map<keyof ConnectionSocketEventMap, SocketListener[]>()
  private readonly connectImpl: (options: TrustedWsConnectOptions) => Promise<TrustedWebSocket>
  private readonly url: string
  private readonly onDiagnostic: DiagnosticListener | undefined
  private socket: TrustedWebSocket | null = null
  private unsubscribeNative: (() => void) | null = null
  private closeRequested = false
  private closeEmitted = false

  constructor(
    url: string,
    deps: TransportDependencies,
  ) {
    this.url = url
    this.onDiagnostic = deps.onDiagnostic
    this.connectImpl = deps.connectTrustedWebSocketImpl ?? connectTrustedWebSocket
    void this.connect(deps)
  }

  get readyState(): number {
    return this.state
  }

  private async connect(deps: TransportDependencies): Promise<void> {
    try {
      const socket = await this.connectImpl({ url: this.url, trustHostCertificate: true })
      this.socket = socket
      // `subscribe` replays every event the connector buffered before this
      // handle existed (including `open`), so no frame is lost between the
      // native open and this registration.
      this.unsubscribeNative = socket.subscribe((event) => {
        this.applyNativeEvent(event, deps)
      })
      if (this.closeRequested) {
        this.unsubscribeNative()
        this.unsubscribeNative = null
        void socket.close(1000, 'closed before open')
      }
    } catch (error) {
      emitDiagnostic(deps.onDiagnostic, {
        level: 'error',
        context: 'transport.ws',
        message: 'trusted WebSocket failed to open',
        metadata: { url: this.url },
        error,
      })
      this.state = kClosed
      this.dispatch('error', {})
      this.emitClose()
    }
  }

  private applyNativeEvent(event: TrustedWsEvent, deps: TransportDependencies): void {
    switch (event.type) {
      case 'open':
        if (this.state !== kConnecting) return
        this.state = kOpen
        this.dispatch('open', {})
        return
      case 'message':
        if (event.binary) {
          emitDiagnostic(deps.onDiagnostic, {
            level: 'warning',
            context: 'transport.ws',
            message: 'binary mux frame ignored; the Remote stream is text-only',
          })
          return
        }
        this.dispatch('message', { data: event.data })
        return
      case 'error':
        emitDiagnostic(deps.onDiagnostic, {
          level: 'error',
          context: 'transport.ws',
          message: 'trusted WebSocket error',
          metadata: { url: this.url, nativeMessage: event.message },
        })
        this.dispatch('error', {})
        return
      case 'closed':
        this.state = kClosed
        this.emitClose()
        return
      default:
        return
    }
  }

  send(data: string): void {
    if (this.state !== kOpen || this.socket === null) {
      throw new Error('dsh transport: trusted WebSocket is not open')
    }
    void this.socket.send(data).catch((error: unknown) => {
      emitDiagnostic(this.onDiagnostic, {
        level: 'warning',
        context: 'transport.ws',
        message: 'trusted WebSocket send failed',
        metadata: { url: this.url },
        error,
      })
      this.dispatch('error', {})
    })
  }

  close(code?: number, reason?: string): void {
    if (this.state === kClosed || this.state === kClosing) return
    this.state = kClosing
    this.closeRequested = true
    const socket = this.socket
    if (socket === null) {
      // The native connect has not resolved yet; `connect` closes it when it
      // does, and the pending listeners learn about the close now.
      this.state = kClosed
      this.emitClose()
      return
    }
    void socket.close(code, reason).finally(() => {
      this.state = kClosed
      this.emitClose()
    })
  }

  addEventListener<Event extends keyof ConnectionSocketEventMap>(
    event: Event,
    listener: (event: ConnectionSocketEventMap[Event]) => void,
    options?: { readonly once?: boolean },
  ): void {
    const entries = this.listenerEntries(event)
    entries.push({
      listener,
      once: options?.once === true,
    })
  }

  removeEventListener<Event extends keyof ConnectionSocketEventMap>(
    event: Event,
    listener: (event: ConnectionSocketEventMap[Event]) => void,
  ): void {
    const entries = this.listeners.get(event)
    if (entries === undefined) return
    const index = entries.findIndex((entry) => entry.listener === listener)
    if (index >= 0) entries.splice(index, 1)
  }

  private listenerEntries(event: keyof ConnectionSocketEventMap): SocketListener[] {
    const existing = this.listeners.get(event)
    if (existing !== undefined) return existing
    const created: SocketListener[] = []
    this.listeners.set(event, created)
    return created
  }

  private dispatch<Event extends keyof ConnectionSocketEventMap>(
    event: Event,
    payload: ConnectionSocketEventMap[Event],
  ): void {
    const entries = this.listeners.get(event)
    if (entries === undefined) return
    const dispatchEntries = entries.slice()
    for (const entry of dispatchEntries) {
      if (entry.once) {
        const index = entries.indexOf(entry)
        if (index >= 0) entries.splice(index, 1)
      }
      try {
        ;(entry.listener as (event: ConnectionSocketEventMap[Event]) => void)(payload)
      } catch {
        // A listener must not break delivery to the remaining listeners.
      }
    }
  }

  private emitClose(): void {
    if (this.closeEmitted) return
    this.closeEmitted = true
    this.unsubscribeNative?.()
    this.unsubscribeNative = null
    this.dispatch('close', {})
  }
}

/**
 * Build the WebSocket carrier for one host.
 *
 * @param target - the host and trust pair.
 * @param deps - carrier seams.
 * @returns the factory the upstream Connection client calls with each mux URL.
 */
export function createWebSocketCarrier(
  target: TransportTarget,
  deps: TransportDependencies = {},
): ConnectionWebSocketFactory {
  const fallbackFactory =
    deps.webSocketFactory ??
    ((url: string) => new WebSocket(url) as unknown as ConnectionWebSocket)
  return (url: string) => {
    if (target.trustHostCertificate && url.startsWith('wss://')) {
      return new TrustedConnectionWebSocket(url, deps)
    }
    return fallbackFactory(url)
  }
}

/**
 * Build the full upstream transport hooks for one host.
 *
 * @param target - the host and trust pair.
 * @param deps - carrier seams.
 * @returns the hooks `installConnection` consumes.
 */
export function createClientTransportHooks(
  target: TransportTarget,
  deps: TransportDependencies = {},
): ClientTransportHooks {
  const baseUrl = normalizeBaseUrl(target.baseUrl)
  return {
    fetch: createFetchCarrier({ ...target, baseUrl }, deps),
    createWebSocket: createWebSocketCarrier({ ...target, baseUrl }, deps),
    streamBaseUrl: baseUrl,
  }
}

/** The Cordis surface `installConnection` touches; only `provide` is called. */
interface ConnectionServiceHost {
  provide(name: string, service: unknown): void
}

/** Install inputs shared by the live composition and the standalone probe. */
export interface InstallConnectionOptions {
  /** Forwarded-event participation; defaults to `answer`. */
  readonly interactions?: 'answer' | 'none'
  /** Reconnect timing overrides. */
  readonly recovery?: ConnectionRecoveryConfig
}

/**
 * Install the upstream Connection service with one explicit transport.
 *
 * The upstream plugin is a Cordis service provider. It only calls
 * `ctx.provide('connection', handle)` at install time, so a two-line service
 * host stands in for the full plugin context instead of pulling the client
 * runtime into this shell. The returned handle's unary caller works whether or
 * not a generation loop is started, which is what the reachability probe uses.
 *
 * @param transport - the physical carrier hooks.
 * @param options - participation and recovery inputs.
 * @returns the installed service handle.
 */
export function installConnectionService(
  transport: ClientTransportHooks,
  options: InstallConnectionOptions = {},
): ConnectionHandle {
  const services = new Map<string, unknown>()
  const context: ConnectionServiceHost = {
    provide(name: string, service: unknown): void {
      services.set(name, service)
    },
  }
  installConnection(context as unknown as Context, {
    // The upstream client defaults to `none` outside a page; this shell answers
    // forwarded waterfalls, so participation is explicit.
    interactions: options.interactions ?? 'answer',
    transport,
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
  })
  const handle = services.get('connection') as ConnectionHandle | undefined
  if (handle === undefined) {
    throw new Error('dsh transport: installConnection did not provide the connection service')
  }
  return handle
}

/**
 * Build one installed Connection service and its caller.
 *
 * @param options - composition inputs.
 * @returns the upstream handle plus the adapter's unary caller and mux opener.
 */
export interface DshConnectionOptions extends TransportTarget {
  /** Forwarded-event participation; defaults to `answer` so waterfalls reach this client. */
  readonly interactions?: 'answer' | 'none'
  /** Reconnect timing overrides. */
  readonly recovery?: ConnectionRecoveryConfig
  /** Injectable platform carriers (tests, a non-native shell). */
  readonly fetchImpl?: typeof globalThis.fetch
  readonly webSocketFactory?: ConnectionWebSocketFactory
  readonly trustedFetchImpl?: (request: TrustedFetchRequest) => Promise<TrustedFetchResponse>
  readonly connectTrustedWebSocketImpl?: (
    options: TrustedWsConnectOptions,
  ) => Promise<TrustedWebSocket>
  /** Whole-exchange deadline for the platform fetch carrier. */
  readonly requestTimeoutMs?: number
  /** Replace the upstream Connection RPC caller (in-process transport, tests). */
  readonly rpc?: ClientConnectionRpc
  /** Diagnostic sink. */
  readonly onDiagnostic?: DiagnosticListener
  /** Slow/large exchange sink. */
  readonly onSlowExchange?: SlowExchangeListener
  /** Monotone clock override. */
  readonly now?: () => number
}

/** One installed Connection service, ready for a generation source. */
export interface DshConnection {
  /** The normalized host base URL. */
  readonly baseUrl: string
  /** The upstream Connection service. */
  readonly handle: ConnectionHandle
  /** The hooks the service was installed with. */
  readonly transport: ClientTransportHooks
  /** Unary Typert Remote caller on the shared `/api` channel. */
  readonly rpc: DshRpcCaller
  /** Open one socket on the installed carrier (the mux opener). */
  openMuxSocket(): ConnectionWebSocket
}

/**
 * Install the upstream Connection client with this app's carriers.
 *
 * The upstream plugin is a Cordis service provider. It only calls
 * `ctx.provide('connection', handle)` at install time, so a two-line service
 * host stands in for the full plugin context instead of pulling the client
 * runtime into this shell.
 *
 * @param options - host, trust, carriers, and recovery inputs.
 * @returns the installed service and the adapter caller.
 */
export function createDshConnection(options: DshConnectionOptions): DshConnection {
  installWebCryptoPolyfill()
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const deps: TransportDependencies = {
    fetchImpl: options.fetchImpl,
    webSocketFactory: options.webSocketFactory,
    trustedFetchImpl: options.trustedFetchImpl,
    connectTrustedWebSocketImpl: options.connectTrustedWebSocketImpl,
    requestTimeoutMs: options.requestTimeoutMs,
    onDiagnostic: options.onDiagnostic,
    onSlowExchange: options.onSlowExchange,
    now: options.now,
  }
  const transport: ClientTransportHooks =
    options.rpc === undefined
      ? createClientTransportHooks({ baseUrl, trustHostCertificate: options.trustHostCertificate }, deps)
      : {
          rpc: options.rpc,
          createWebSocket: createWebSocketCarrier(
            { baseUrl, trustHostCertificate: options.trustHostCertificate },
            deps,
          ),
          streamBaseUrl: baseUrl,
        }

  const handle = installConnectionService(transport, {
    interactions: options.interactions ?? 'answer',
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
  })
  const rpc =
    options.rpc === undefined
      ? createRpcCaller(handle.rpc)
      : createRpcCaller(options.rpc)

  return {
    baseUrl,
    handle,
    transport,
    rpc,
    openMuxSocket(): ConnectionWebSocket {
      // The upstream client entry does not export `openConnectionWebSocket`,
      // and its browser resolver depends on a relative `new URL(base, path)`
      // that React Native's URL polyfill does not support for single-label
      // hosts. The factory is the same one the Connection service was
      // installed with, so the transport policy is unchanged.
      const factory =
        transport.createWebSocket ??
        ((url: string) => new WebSocket(url) as unknown as ConnectionWebSocket)
      return factory(resolveMuxSocketUrl(baseUrl))
    },
  }
}
