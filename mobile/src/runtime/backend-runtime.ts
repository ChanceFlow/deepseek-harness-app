/**
 * One live connection and one host-appearance client per enabled backend.
 *
 * The shell keeps every enabled host connected so a notification, a drawer
 * switch or a foreground resume never waits for a fresh dial. This class owns
 * that set: it reconciles against the registry's enabled list, disposing a host
 * whose entry was disabled, removed, re-pointed at another URL or re-toggled
 * for certificate trust, and creating the replacement generation.
 *
 * Every member publishes neutral domain facts — connection state, the session
 * roster, the host appearance state — through the callbacks the provider hands
 * in. Nothing here reads React and nothing here reads the WebView: the shell
 * only switches which host's page is on screen.
 */

import {
  MuxSessionClient,
  SettingsThemeClient,
  type ConnectionStateListener,
  type DshRpcCaller,
  type SessionsListener,
  type ThemePreference,
  type ThemePreferenceListener,
  type ThemePreferenceState,
  type TurnOutcomeProbe,
} from '../adapter'
import type { BackendConfig, ConnectionState, SessionSummary } from '../domain'
import { setTrustedHosts as applyTrustedHosts } from '../platform'

/** The session-client surface the runtime drives. */
export interface SessionClient {
  /** The unary caller the appearance client is built over. */
  readonly rpc: DshRpcCaller
  /** The current connection state. */
  getConnectionState(): ConnectionState
  /** Observe connection-state publications. */
  onConnectionState(listener: ConnectionStateListener): () => void
  /** Observe roster publications. */
  onSessions(listener: SessionsListener): () => void
  /** Roster subscription alias (the notification fold's snapshot source). */
  subscribe(listener: SessionsListener): () => void
  /** Re-read the session roster. */
  refreshSessions(): Promise<void>
  /** Re-dial now instead of waiting out the backoff. */
  reconnectNow(): void
  /** The turn-outcome probe bound to this host. */
  turnProbe(): TurnOutcomeProbe
  /** Stop the generation loop and clear observers. */
  dispose(): void
}

/** The host-appearance surface the runtime drives. */
export interface ThemeClient {
  /** The current appearance state. */
  getState(): ThemePreferenceState
  /** Observe appearance-state publications. */
  subscribe(listener: ThemePreferenceListener): () => void
  /** Re-describe the host namespace. */
  refresh(): Promise<void>
  /** Persist one host preference. */
  select(preference: ThemePreference): Promise<void>
  /** Stop publishing. */
  dispose(): void
}

/** Builds one backend's session client. */
export type SessionClientFactory = (backend: BackendConfig) => SessionClient

/** Builds one backend's appearance client over its session client's caller. */
export type ThemeClientFactory = (backend: BackendConfig, rpc: DshRpcCaller) => ThemeClient

/** Options for {@link BackendRuntime}. */
export interface BackendRuntimeOptions {
  /** Receives every host's connection-state replacement. */
  readonly onConnectionState: (backendId: string, state: ConnectionState) => void
  /** Receives every host's roster replacement. */
  readonly onSessions: (backendId: string, sessions: readonly SessionSummary[]) => void
  /** Receives every host's appearance-state replacement. */
  readonly onThemeState: (backendId: string, state: ThemePreferenceState) => void
  /** Receives the reconciled trusted-host set after a registry change. */
  readonly onTrustedHostsChanged?: (hosts: readonly string[]) => void
  /** The native trusted-host setter; defaults to the platform bridge. */
  readonly setTrustedHosts?: (hosts: readonly string[]) => Promise<void>
  /** Session-client factory; defaults to the mux adapter over the app carriers. */
  readonly createSessionClient?: SessionClientFactory
  /** Appearance-client factory; defaults to the settings/theme adapter. */
  readonly createThemeClient?: ThemeClientFactory
  /** Receives a factory failure; the backend stays unconnected on this pass. */
  readonly reportError?: (error: unknown, context: Readonly<Record<string, unknown>>) => void
}

/** One live backend entry. */
interface BackendEntry {
  /** The identity key: id + URL + trust, so any change replaces the entry. */
  readonly key: string
  readonly backend: BackendConfig
  readonly session: SessionClient
  readonly theme: ThemeClient
  readonly unsubscriptions: readonly (() => void)[]
}

/**
 * The key that decides when a host's live generation is still valid.
 *
 * A URL edit or a certificate-trust toggle changes the key, which is what makes
 * `reconcile` replace the transport instead of silently keeping a connection to
 * the old address.
 *
 * @param backend - the configured host.
 * @returns the identity key.
 */
export function backendEntryKey(backend: BackendConfig): string {
  return `${backend.id}\u0000${backend.baseUrl}\u0000${backend.trustHostCertificate ? '1' : '0'}`
}

/**
 * The exact hostnames whose certificates the WebView may trust.
 *
 * Only enabled hosts that opted in are named, the result is deduplicated, and
 * a URL the runtime cannot parse contributes nothing (the native setter then
 * revokes whatever it held for that name).
 *
 * @param backends - every configured host.
 * @returns the deduplicated hostname list, in configuration order.
 */
export function trustedHostnamesFor(backends: readonly BackendConfig[]): string[] {
  const hosts: string[] = []
  const seen = new Set<string>()
  for (const backend of backends) {
    if (!backend.enabled || !backend.trustHostCertificate) continue
    const hostname = hostnameOf(backend.baseUrl)
    if (hostname === '' || seen.has(hostname)) continue
    seen.add(hostname)
    hosts.push(hostname)
  }
  return hosts
}

/**
 * The hostname of one base URL.
 *
 * @param baseUrl - the host base URL.
 * @returns the hostname, or the empty string when the URL cannot be parsed.
 */
function hostnameOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname
  } catch {
    return ''
  }
}

/**
 * Fold one roster into the drawer's activity fact.
 *
 * Archived and blank sessions are not subjects, and a completed session is not
 * waiting on the user: only an executing turn counts as running and only a
 * pending approval, plan review or question counts as waiting.
 *
 * @param sessions - the host's current roster.
 * @returns the running and waiting counts.
 */
export function summarizeBackendActivity(
  sessions: readonly SessionSummary[],
): { readonly runningCount: number; readonly waitingCount: number } {
  let runningCount = 0
  let waitingCount = 0
  for (const session of sessions) {
    if (session.archived) continue
    if (session.running) runningCount += 1
    if (session.pendingInteraction !== null) waitingCount += 1
  }
  return { runningCount, waitingCount }
}

/**
 * Reconciles the live client set against the enabled registry.
 *
 * A host entry is created on its first reconcile and disposed when the registry
 * no longer contains the same `(id, baseUrl, trust)` identity. The trusted-host
 * set is reconciled on every pass because the native WebView client replaces
 * its whole set: a removed or disabled opt-in must revoke its override even
 * when no new host appeared.
 */
export class BackendRuntime {
  private readonly options: BackendRuntimeOptions
  private readonly entries = new Map<string, BackendEntry>()
  private readonly byBackendId = new Map<string, BackendEntry>()
  private readonly setTrustedHosts: (hosts: readonly string[]) => Promise<void>
  private disposed = false

  /**
   * @param options - the publication callbacks and injectable factories.
   */
  constructor(options: BackendRuntimeOptions) {
    this.options = options
    this.setTrustedHosts = options.setTrustedHosts ?? applyTrustedHosts
  }

  /** Whether this runtime has been torn down. */
  get isDisposed(): boolean {
    return this.disposed
  }

  /** The live backend ids, in configuration order. */
  get backendIds(): readonly string[] {
    return [...this.byBackendId.keys()]
  }

  /**
   * The live session client for one host.
   *
   * @param backendId - the backend identity.
   * @returns the client, or null for a host with no live entry.
   */
  sessionClientOf(backendId: string): SessionClient | null {
    return this.byBackendId.get(backendId)?.session ?? null
  }

  /**
   * The live appearance client for one host.
   *
   * @param backendId - the backend identity.
   * @returns the client, or null for a host with no live entry.
   */
  themeClientOf(backendId: string): ThemeClient | null {
    return this.byBackendId.get(backendId)?.theme ?? null
  }

  /**
   * Reconcile the live set with the currently enabled backends.
   *
   * @param backends - every configured backend; disabled entries are ignored.
   */
  reconcile(backends: readonly BackendConfig[]): void {
    if (this.disposed) return
    const enabled = backends.filter((backend) => backend.enabled)
    const wanted = new Map<string, BackendConfig>()
    for (const backend of enabled) wanted.set(backendEntryKey(backend), backend)

    for (const [key, entry] of Array.from(this.entries)) {
      if (wanted.has(key)) continue
      this.disposeEntry(entry)
      this.entries.delete(key)
    }

    for (const [key, backend] of wanted) {
      if (this.entries.has(key)) continue
      const entry = this.createEntry(key, backend)
      if (entry !== null) this.entries.set(key, entry)
    }

    void this.setTrustedHosts(trustedHostnamesFor(backends)).catch(() => {
      // Strict TLS validation stays in force when the override cannot apply.
    })
    this.options.onTrustedHostsChanged?.(trustedHostnamesFor(backends))
  }

  /** Re-dial every live generation now. */
  reconnectAll(): void {
    if (this.disposed) return
    for (const entry of this.entries.values()) entry.session.reconnectNow()
  }

  /**
   * Recover every live generation after a foreground resume: a dead or
   * reconnecting generation re-dials, a connected one re-polls its roster so
   * changes made while the app was hidden converge.
   */
  syncOnResume(): void {
    if (this.disposed) return
    for (const entry of this.entries.values()) {
      const phase = entry.session.getConnectionState().phase
      if (phase === 'disconnected' || phase === 'reconnecting') {
        entry.session.reconnectNow()
      } else if (phase === 'connected') {
        void entry.session.refreshSessions().catch(() => {
          // A refresh failure leaves the last roster standing; the socket's
          // own reconnect loop owns the recovery.
        })
      }
    }
  }

  /** Dispose every live entry and refuse further reconciles. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const entry of this.entries.values()) this.disposeEntry(entry)
    this.entries.clear()
    this.byBackendId.clear()
  }

  /** Build one entry and start its two clients. */
  private createEntry(key: string, backend: BackendConfig): BackendEntry | null {
    let session: SessionClient | null = null
    let theme: ThemeClient | null = null
    try {
      session = (this.options.createSessionClient ?? createDefaultSessionClient)(backend)
      theme = (this.options.createThemeClient ?? createDefaultThemeClient)(backend, session.rpc)
    } catch (error) {
      this.options.reportError?.(error, { component: 'backendRuntime', backendId: backend.id })
      session?.dispose()
      return null
    }

    const unsubscriptions = [
      session.onConnectionState((state) => this.options.onConnectionState(backend.id, state)),
      session.onSessions((sessions) => this.options.onSessions(backend.id, sessions)),
      theme.subscribe((state) => this.options.onThemeState(backend.id, state)),
    ]
    const entry: BackendEntry = { key, backend, session, theme, unsubscriptions }
    this.byBackendId.set(backend.id, entry)
    return entry
  }

  /** Release one entry's subscriptions and clients. */
  private disposeEntry(entry: BackendEntry): void {
    for (const unsubscribe of entry.unsubscriptions) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
    this.byBackendId.delete(entry.backend.id)
    try {
      entry.theme.dispose()
    } catch {
      // Teardown must never crash the registry reconcile.
    }
    try {
      entry.session.dispose()
    } catch {
      // Teardown must never crash the registry reconcile.
    }
  }
}

/**
 * Build the production session client for one host.
 *
 * @param backend - the configured host.
 * @returns a client already dialing.
 */
function createDefaultSessionClient(backend: BackendConfig): MuxSessionClient {
  return new MuxSessionClient({
    baseUrl: backend.baseUrl,
    trustHostCertificate: backend.trustHostCertificate,
  })
}

/**
 * Build the production appearance client over a host's unary caller.
 *
 * @param backend - the configured host (unused beyond context).
 * @param rpc - the session client's caller.
 * @returns a client that describes the `ui-theme` namespace on construction.
 */
function createDefaultThemeClient(backend: BackendConfig, rpc: DshRpcCaller): SettingsThemeClient {
  void backend
  return new SettingsThemeClient(rpc)
}
