/**
 * The per-backend live client set: creation, replacement, disposal, the trusted
 * host set and the resume/reconnect policies.
 */

import { describe, expect, it, vi } from 'vitest'

import type {
  BackendConfig,
  ConnectionState,
  SessionSummary,
} from '../../domain'
import type { DshRpcCaller, ThemePreference, ThemePreferenceState } from '../../adapter'
import {
  BackendRuntime,
  backendEntryKey,
  summarizeBackendActivity,
  trustedHostnamesFor,
  type SessionClient,
  type ThemeClient,
} from '../../runtime/backend-runtime'
import { backend, connection } from './test-helpers'

const rpc = (async () => null) as unknown as DshRpcCaller

/** A session client whose publications a test drives. */
function fakeSession(): {
  client: SessionClient
  emitConnection: (state: ConnectionState) => void
  emitSessions: (sessions: readonly SessionSummary[]) => void
  refresh: ReturnType<typeof vi.fn<() => Promise<void>>>
  reconnect: ReturnType<typeof vi.fn<() => void>>
  isDisposed: () => boolean
} {
  const connectionListeners = new Set<(state: ConnectionState) => void>()
  const sessionListeners = new Set<(sessions: readonly SessionSummary[]) => void>()
  let current = connection('connected', 1)
  let disposed = false
  const refresh = vi.fn<() => Promise<void>>(async () => undefined)
  const reconnect = vi.fn<() => void>()

  const client: SessionClient = {
    rpc,
    getConnectionState: () => current,
    onConnectionState(listener) {
      connectionListeners.add(listener)
      listener(current)
      return () => {
        connectionListeners.delete(listener)
      }
    },
    onSessions(listener) {
      sessionListeners.add(listener)
      listener([])
      return () => {
        sessionListeners.delete(listener)
      }
    },
    subscribe(listener) {
      return client.onSessions(listener)
    },
    refreshSessions: refresh,
    reconnectNow: reconnect,
    turnProbe: () => ({
      probe: async () => null,
    }),
    dispose() {
      disposed = true
      connectionListeners.clear()
      sessionListeners.clear()
    },
  }

  return {
    client,
    emitConnection(state) {
      current = state
      for (const listener of Array.from(connectionListeners)) listener(state)
    },
    emitSessions(sessions) {
      for (const listener of Array.from(sessionListeners)) listener(sessions)
    },
    refresh,
    reconnect,
    isDisposed: () => disposed,
  }
}

/** An appearance client whose publications a test drives. */
function fakeTheme(): {
  client: ThemeClient
  select: ReturnType<typeof vi.fn<(preference: ThemePreference) => Promise<void>>>
  refresh: ReturnType<typeof vi.fn<() => Promise<void>>>
  isDisposed: () => boolean
} {
  const listeners = new Set<(state: ThemePreferenceState) => void>()
  let state: ThemePreferenceState = {
    preference: 'system',
    revision: 1,
    exposed: true,
    writable: true,
    loading: false,
    saving: false,
    failed: false,
  }
  let disposed = false
  const select = vi.fn<(preference: ThemePreference) => Promise<void>>(async (preference) => {
    state = { ...state, preference }
    for (const listener of Array.from(listeners)) listener(state)
  })
  const refresh = vi.fn<() => Promise<void>>(async () => undefined)

  const client: ThemeClient = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      listener(state)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh,
    select,
    dispose() {
      disposed = true
      listeners.clear()
    },
  }
  return { client, select, refresh, isDisposed: () => disposed }
}

/** One wired runtime plus the fakes it created. */
function harness(): {
  runtime: BackendRuntime
  sessions: Map<string, ReturnType<typeof fakeSession>>
  themes: Map<string, ReturnType<typeof fakeTheme>>
  onConnectionState: ReturnType<typeof vi.fn>
  onSessions: ReturnType<typeof vi.fn>
  onThemeState: ReturnType<typeof vi.fn>
  onTrustedHostsChanged: ReturnType<typeof vi.fn>
  setTrustedHosts: ReturnType<typeof vi.fn<(hosts: readonly string[]) => Promise<void>>>
} {
  const sessions = new Map<string, ReturnType<typeof fakeSession>>()
  const themes = new Map<string, ReturnType<typeof fakeTheme>>()
  const onConnectionState = vi.fn<(backendId: string, state: ConnectionState) => void>()
  const onSessions = vi.fn<(backendId: string, sessions: readonly SessionSummary[]) => void>()
  const onThemeState = vi.fn<(backendId: string, state: ThemePreferenceState) => void>()
  const onTrustedHostsChanged = vi.fn<(hosts: readonly string[]) => void>()
  const setTrustedHosts = vi.fn<(hosts: readonly string[]) => Promise<void>>(
    async () => undefined,
  )

  const runtime = new BackendRuntime({
    onConnectionState,
    onSessions,
    onThemeState,
    onTrustedHostsChanged,
    setTrustedHosts,
    createSessionClient: (host: BackendConfig) => {
      const fake = fakeSession()
      sessions.set(host.id, fake)
      return fake.client
    },
    createThemeClient: (host: BackendConfig) => {
      const fake = fakeTheme()
      themes.set(host.id, fake)
      return fake.client
    },
  })

  return {
    runtime,
    sessions,
    themes,
    onConnectionState,
    onSessions,
    onThemeState,
    onTrustedHostsChanged,
    setTrustedHosts,
  }
}

/** A minimal roster row for the activity fold. */
function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    title: 'Session',
    workspaceContext: null,
    parentSessionId: null,
    archived: false,
    blank: false,
    running: false,
    completed: false,
    pendingInteraction: null,
    updatedAt: 1,
    ...overrides,
  }
}

describe('trustedHostnamesFor', () => {
  it('names only enabled opt-ins and deduplicates hostnames', () => {
    const hosts = [
      backend('a', { baseUrl: 'https://box.example:8443', trustHostCertificate: true }),
      backend('b', { baseUrl: 'https://box.example:9443', trustHostCertificate: true }),
      backend('c', { baseUrl: 'https://other.example', trustHostCertificate: false }),
      backend('d', { baseUrl: 'https://disabled.example', trustHostCertificate: true, enabled: false }),
    ]
    expect(trustedHostnamesFor(hosts)).toEqual(['box.example'])
  })

  it('tolerates an unparseable URL instead of throwing', () => {
    expect(
      trustedHostnamesFor([backend('a', { baseUrl: 'nonsense', trustHostCertificate: true })]),
    ).toEqual([])
  })
})

describe('BackendRuntime reconcile', () => {
  it('creates one session and one theme client per enabled host', async () => {
    const h = harness()
    h.runtime.reconcile([
      backend('a'),
      backend('b', { enabled: false }),
      backend('c', { baseUrl: 'https://c.example', trustHostCertificate: true }),
    ])
    await Promise.resolve()

    expect([...h.sessions.keys()]).toEqual(['a', 'c'])
    expect([...h.themes.keys()]).toEqual(['a', 'c'])
    expect(h.runtime.backendIds).toEqual(['a', 'c'])
    expect(h.onConnectionState).toHaveBeenCalledWith('a', connection('connected', 1))
    expect(h.onSessions).toHaveBeenCalledWith('a', [])
    expect(h.onThemeState).toHaveBeenCalledWith('a', expect.objectContaining({ preference: 'system' }))
    expect(h.setTrustedHosts).toHaveBeenCalledWith(['c.example'])
  })

  it('reuses entries when nothing about a host changed', async () => {
    const h = harness()
    const hosts = [backend('a')]
    h.runtime.reconcile(hosts)
    const firstSession = h.sessions.get('a')
    h.runtime.reconcile(hosts)
    expect(h.sessions.get('a')).toBe(firstSession)
    expect(h.themes.size).toBe(1)
  })

  it('replaces a host entry when its URL or trust changes', async () => {
    const h = harness()
    h.runtime.reconcile([backend('a', { baseUrl: 'http://a.example:3080' })])
    const firstSession = h.sessions.get('a')
    h.runtime.reconcile([backend('a', { baseUrl: 'http://a.example:4080' })])
    expect(h.sessions.get('a')).not.toBe(firstSession)
    expect(firstSession?.isDisposed()).toBe(true)
    expect(h.runtime.sessionClientOf('a')).toBe(h.sessions.get('a')?.client)
  })

  it('disposes a disabled or removed host and refuses its lookup', async () => {
    const h = harness()
    h.runtime.reconcile([backend('a'), backend('b')])
    const session = h.sessions.get('b')
    const theme = h.themes.get('b')
    h.runtime.reconcile([backend('a'), backend('b', { enabled: false })])

    expect(session?.isDisposed()).toBe(true)
    expect(theme?.isDisposed()).toBe(true)
    expect(h.runtime.sessionClientOf('b')).toBeNull()
    expect(h.runtime.backendIds).toEqual(['a'])
  })

  it('reports a client factory failure and keeps the other hosts', async () => {
    const reportError = vi.fn<
      (error: unknown, context: Readonly<Record<string, unknown>>) => void
    >()
    const runtime = new BackendRuntime({
      onConnectionState: () => undefined,
      onSessions: () => undefined,
      onThemeState: () => undefined,
      setTrustedHosts: async () => undefined,
      createSessionClient: (host) => {
        if (host.id === 'bad') throw new Error('dial setup failed')
        const fake = fakeSession()
        return fake.client
      },
      createThemeClient: () => fakeTheme().client,
      reportError,
    })
    runtime.reconcile([backend('bad'), backend('good')])

    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ backendId: 'bad' }),
    )
    expect(runtime.sessionClientOf('bad')).toBeNull()
    expect(runtime.backendIds).toEqual(['good'])
  })

  it('disposes everything and ignores later reconciles', async () => {
    const h = harness()
    h.runtime.reconcile([backend('a'), backend('b')])
    const sessions = [...h.sessions.values()]
    h.runtime.dispose()

    expect(sessions.every((fake) => fake.isDisposed())).toBe(true)
    expect(h.runtime.isDisposed).toBe(true)
    h.runtime.reconcile([backend('c')])
    expect(h.runtime.backendIds).toEqual([])
  })
})

describe('BackendRuntime policies', () => {
  it('reconnects every live generation', () => {
    const h = harness()
    h.runtime.reconcile([backend('a'), backend('b')])
    h.runtime.reconnectAll()
    expect(h.sessions.get('a')?.reconnect).toHaveBeenCalledTimes(1)
    expect(h.sessions.get('b')?.reconnect).toHaveBeenCalledTimes(1)
  })

  it('re-dials a disconnected generation and refreshes a connected one on resume', async () => {
    const h = harness()
    h.runtime.reconcile([backend('a'), backend('b')])

    h.sessions.get('a')?.emitConnection(connection('disconnected', 2))
    h.sessions.get('b')?.emitConnection(connection('connected', 2))
    h.runtime.syncOnResume()
    await Promise.resolve()

    expect(h.sessions.get('a')?.reconnect).toHaveBeenCalledTimes(1)
    expect(h.sessions.get('a')?.refresh).not.toHaveBeenCalled()
    expect(h.sessions.get('b')?.refresh).toHaveBeenCalledTimes(1)
    expect(h.sessions.get('b')?.reconnect).not.toHaveBeenCalled()
  })

  it('does nothing for a connecting generation', () => {
    const h = harness()
    h.runtime.reconcile([backend('a')])
    h.sessions.get('a')?.emitConnection(connection('connecting', 2))
    h.runtime.syncOnResume()
    expect(h.sessions.get('a')?.reconnect).not.toHaveBeenCalled()
    expect(h.sessions.get('a')?.refresh).not.toHaveBeenCalled()
  })
})

describe('backendEntryKey', () => {
  it('changes for a URL edit or a trust toggle but not a rename', () => {
    const base = backend('a')
    expect(backendEntryKey(base)).toBe(backendEntryKey({ ...base, label: 'renamed' }))
    expect(backendEntryKey(base)).not.toBe(
      backendEntryKey({ ...base, baseUrl: 'http://other.example:3080' }),
    )
    expect(backendEntryKey(base)).not.toBe(
      backendEntryKey({ ...base, trustHostCertificate: true }),
    )
  })
})

describe('summarizeBackendActivity', () => {
  it('counts running and waiting subjects, skipping archived rows', () => {
    expect(
      summarizeBackendActivity([
        session({ id: 'a', running: true }),
        session({ id: 'b', running: true, pendingInteraction: 'question' }),
        session({ id: 'c', pendingInteraction: 'approval' }),
        session({ id: 'd', running: true, archived: true }),
        session({ id: 'e', completed: true }),
      ]),
    ).toEqual({ runningCount: 2, waitingCount: 2 })
  })
})
