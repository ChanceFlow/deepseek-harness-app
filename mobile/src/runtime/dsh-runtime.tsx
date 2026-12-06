/**
 * The DI runtime: the one place that assembles the live app.
 *
 * `DshRuntimeProvider` owns everything that must outlive a screen: the boot
 * sequence, one connection and one host-appearance client per enabled backend,
 * the notification coordinator, the keep-alive foreground service, the
 * reconnect/resume policies, the microphone-blocked recovery state and the
 * foreground toast. Screens and the WebView shell read the result through the
 * typed hooks in this module; only this module imports `../adapter`.
 *
 * The provider takes an optional `overrides` prop for isolated RNTL tests: an
 * overridden provider creates no clients, runs no boot sequence and answers the
 * exact context the test supplied, so a widget test can drive a deterministic
 * backend list, connection map or toast without a device or a host.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { AppState, PermissionsAndroid, Platform, type AppStateStatus } from 'react-native'
import { useStore } from 'zustand'

import { DshReachabilityProbe } from '../adapter'
import {
  kAssumedNotificationChannelHealth,
  getBatteryOptimizationStatus,
  hostCoreKeepAliveService,
  notificationChannelHealth,
  openAppSettings,
  openNotificationSettings,
  recordTelemetryEvent,
  requestIgnoreBatteryOptimizations,
  requestNotificationPermission,
  subscribeNetworkAvailable,
  subscribeWebPermissionBlocked,
  type BatteryOptimizationStatus,
  type NotificationChannelHealth,
} from '../platform'
import type {
  AppNotificationEvent,
  BackendConfig,
  ConnectionState,
  SessionSummary,
} from '../domain'

import type { ThemeMode } from '../theme'
import { keepAliveCopy } from '../notifications/notification-copy'
import { KeepAliveCoordinator } from '../notifications/keep-alive-coordinator'
import { NetworkReconnectBinder } from '../notifications/network-reconnect'
import {
  createPlatformNotificationTransporter,
  NotificationCoordinator,
} from '../notifications/notification-coordinator'
import {
  useBackendRegistryStore,
  useErrorLogStore,
  usePreferencesStore,
  StorageNotificationLedger,
} from '../state'
import { ResumeSyncGate, type AppLifecycleKind } from '../domain'
import { bootstrapDshRuntime } from './boot'
import { installWebDownloadDiagnostics } from './download-diagnostics'
import {
  BackendRuntime,
  summarizeBackendActivity,
  type SessionClient,
} from './backend-runtime'
import {
  kInitialHostThemePreferenceState,
  type BackendActivity,
  type HostProbeResult,
  type HostThemePreferenceState,
  type HostThemeSelection,
} from './types'

/** A bare invalidation signal the notification centers can subscribe to. */
interface ChangeBus {
  /** Subscribe to each emission. */
  subscribe(listener: () => void): () => void
  /** Notify every subscriber. */
  emit(): void
}

/** Build one in-process invalidation bus. */
function createChangeBus(): ChangeBus {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(): void {
      for (const listener of Array.from(listeners)) {
        try {
          listener()
        } catch {
          // A listener must not break invalidation.
        }
      }
    },
  }
}

/** The appearance controls, as the settings surface consumes them. */
export interface RuntimeHostTheme {
  /** The active host's last reported appearance facts. */
  readonly state: HostThemePreferenceState
  /** Persist one selection: a host preference, or the device-local OLED mode. */
  readonly selectPreference: (preference: HostThemeSelection) => Promise<void>
  /** Re-read the active host's appearance namespace. */
  readonly refresh: () => Promise<void>
}

/** The notification-permission and channel-health surface. */
export interface RuntimeNotificationHealth {
  /** The platform's channel report; the assumed all-on value until refreshed. */
  readonly health: NotificationChannelHealth
  /** Whether the app may post; true until the platform reports otherwise. */
  readonly permissionGranted: boolean
  /** Re-read the platform's channel report. */
  readonly refresh: () => Promise<void>
  /** Open the system notification settings, optionally scoped to one channel. */
  readonly openSettings: (channelId?: string) => Promise<void>
  /** Spend the one system permission ask; returns whether it is now granted. */
  readonly requestPermission: () => Promise<boolean>
}

/** The battery-exemption surface. */
export interface RuntimeBatteryOptimization {
  /** The platform's standing; `unsupported` until refreshed. */
  readonly status: BatteryOptimizationStatus
  /** Re-read the standing. */
  readonly refresh: () => Promise<void>
  /** Ask the system for the exemption dialog; returns whether it opened. */
  readonly requestExemption: () => Promise<boolean>
}

/** The transient shell UI facts and their actions. */
export interface RuntimeUiState {
  /** The notification to paint as a foreground toast, or null. */
  readonly toastEvent: AppNotificationEvent | null
  /** Dismiss the current toast. */
  readonly dismissToast: () => void
  /** Act on a toast: switch to its host and dismiss it. */
  readonly tapToast: (event: AppNotificationEvent) => void
  /** The host label blocked from the microphone, or null. */
  readonly micBlockedHost: string | null
  /** Dismiss the microphone recovery banner. */
  readonly dismissMicBanner: () => void
  /** Open this app's system settings page. */
  readonly openAppSettings: () => Promise<void>
  /** Whether the one-shot notification rationale modal is showing. */
  readonly permissionRationaleVisible: boolean
  /** Accept the rationale: spend the permission ask and hide the modal. */
  readonly acceptPermissionRationale: () => Promise<void>
  /** Hide the rationale without asking. */
  readonly dismissPermissionRationale: () => void
}

/** The registry facts the shell and the editor read. */
export interface RuntimeBackends {
  /** Every configured backend, in configuration order. */
  readonly backends: readonly BackendConfig[]
  /** The presented backend id; null when none is enabled. */
  readonly activeBackendId: string | null
  /** Whether the persisted registry (or its seed) has loaded. */
  readonly initialized: boolean
  /** Make one enabled backend the presented one. */
  readonly selectBackend: (backendId: string) => void
}

/** Everything one provider supplies to its subtree. */
export interface DshRuntimeContextValue {
  /** The registry facts. */
  readonly registry: RuntimeBackends
  /** Every enabled host's connection state, keyed by backend id. */
  readonly connections: Readonly<Record<string, ConnectionState>>
  /** Every enabled host's running/waiting counts, keyed by backend id. */
  readonly activity: Readonly<Record<string, BackendActivity>>
  /** The active host's appearance controls. */
  readonly theme: RuntimeHostTheme
  /** The reachability probe for the host editor. */
  readonly probe: (baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>
  /** Notification permission and channel health. */
  readonly notificationHealth: RuntimeNotificationHealth
  /** Battery-exemption standing and request. */
  readonly battery: RuntimeBatteryOptimization
  /** Transient shell UI facts. */
  readonly ui: RuntimeUiState
}

/**
 * Deterministic values a test may substitute for the live runtime.
 *
 * Every field is optional; an omitted field keeps the inert default. Nested
 * objects merge field-by-field so a test names only the fact it cares about.
 */
export interface DshRuntimeOverrides {
  readonly registry?: Partial<RuntimeBackends>
  readonly connections?: Readonly<Record<string, ConnectionState>>
  readonly activity?: Readonly<Record<string, BackendActivity>>
  readonly theme?: Partial<RuntimeHostTheme>
  readonly probe?: (baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>
  readonly notificationHealth?: Partial<RuntimeNotificationHealth>
  readonly battery?: Partial<RuntimeBatteryOptimization>
  readonly ui?: Partial<RuntimeUiState>
}

/** Props for {@link DshRuntimeProvider}. */
export interface DshRuntimeProviderProps {
  /** The subtree that reads the runtime. */
  readonly children: ReactNode
  /** Test seam: answer a fixed context and skip boot/live wiring entirely. */
  readonly overrides?: DshRuntimeOverrides
}

/** The one context every runtime hook reads. */
const DshRuntimeContext = createContext<DshRuntimeContextValue | null>(null)

/** The inert probe answer an unconfigured runtime returns. */
const kUnprobedResult: HostProbeResult = Object.freeze({
  outcome: 'unknown',
  httpStatus: null,
  rpcErrorCode: null,
  ambiguity: 'unrecognizedFailure',
  reachable: false,
})

/** Resolve one notification copy through the translation hook. */
const noopAsync = async (): Promise<void> => undefined

/** An async action that always answers false. */
const noopFalse = async (): Promise<boolean> => false

/**
 * Answer a fixed runtime context for an isolated test.
 *
 * @param overrides - the facts the test supplies.
 * @returns the merged, frozen context.
 */
function buildOverriddenRuntime(overrides: DshRuntimeOverrides): DshRuntimeContextValue {
  const registry: RuntimeBackends = {
    backends: [],
    activeBackendId: null,
    initialized: true,
    selectBackend: () => undefined,
    ...overrides.registry,
  }
  const theme: RuntimeHostTheme = {
    state: kInitialHostThemePreferenceState,
    selectPreference: noopAsync,
    refresh: noopAsync,
    ...overrides.theme,
  }
  const notificationHealth: RuntimeNotificationHealth = {
    health: kAssumedNotificationChannelHealth,
    permissionGranted: true,
    refresh: noopAsync,
    openSettings: noopAsync,
    requestPermission: async () => true,
    ...overrides.notificationHealth,
  }
  const battery: RuntimeBatteryOptimization = {
    status: 'unsupported',
    refresh: noopAsync,
    requestExemption: noopFalse,
    ...overrides.battery,
  }
  const ui: RuntimeUiState = {
    toastEvent: null,
    dismissToast: () => undefined,
    tapToast: () => undefined,
    micBlockedHost: null,
    dismissMicBanner: () => undefined,
    openAppSettings: noopAsync,
    permissionRationaleVisible: false,
    acceptPermissionRationale: noopAsync,
    dismissPermissionRationale: () => undefined,
    ...overrides.ui,
  }
  return {
    registry,
    connections: overrides.connections ?? {},
    activity: overrides.activity ?? {},
    theme,
    probe: overrides.probe ?? (async () => kUnprobedResult),
    notificationHealth,
    battery,
    ui,
  }
}

/**
 * Supply the assembled runtime to the app.
 *
 * With `overrides` the provider is synchronous and side-effect free; without it
 * the provider runs the launch sequence, creates the per-host clients and keeps
 * the lifecycle coordinators alive for its mounted lifetime.
 *
 * @param props - the subtree and an optional test override.
 * @returns the provider element.
 */
export function DshRuntimeProvider({
  children,
  overrides,
}: DshRuntimeProviderProps): ReactElement {
  if (overrides !== undefined) {
    return (
      <StaticRuntimeProvider overrides={overrides}>{children}</StaticRuntimeProvider>
    )
  }
  return <LiveRuntimeProvider>{children}</LiveRuntimeProvider>
}

/** The override-backed provider; builds its value once. */
function StaticRuntimeProvider({
  children,
  overrides,
}: {
  readonly children: ReactNode
  readonly overrides: DshRuntimeOverrides
}): ReactElement {
  const value = useMemo(() => buildOverriddenRuntime(overrides), [overrides])
  return <DshRuntimeContext.Provider value={value}>{children}</DshRuntimeContext.Provider>
}

/** The live provider; owns boot, clients and the lifecycle coordinators. */
function LiveRuntimeProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const [ready, setReady] = useState(false)
  const [connections, setConnections] = useState<Record<string, ConnectionState>>({})
  const [activity, setActivity] = useState<Record<string, BackendActivity>>({})
  const [themeStates, setThemeStates] = useState<Record<string, HostThemePreferenceState>>({})
  const [toastEvent, setToastEvent] = useState<AppNotificationEvent | null>(null)
  const [micBlockedHost, setMicBlockedHost] = useState<string | null>(null)
  const [permissionRationaleVisible, setPermissionRationaleVisible] = useState(false)
  const [notificationHealth, setNotificationHealth] = useState<NotificationChannelHealth>(
    kAssumedNotificationChannelHealth,
  )
  const [permissionGranted, setPermissionGranted] = useState(true)
  const [batteryStatus, setBatteryStatus] = useState<BatteryOptimizationStatus>('unsupported')

  const backends = useStore(useBackendRegistryStore, (state) => state.backends)
  const activeBackendId = useStore(useBackendRegistryStore, (state) => state.activeId)
  const registryInitialized = useStore(useBackendRegistryStore, (state) => state.initialized)

  const runtimeRef = useRef<BackendRuntime | null>(null)
  const coordinatorRef = useRef<NotificationCoordinator | null>(null)
  const keepAliveRef = useRef<KeepAliveCoordinator | null>(null)
  const probeRef = useRef<DshReachabilityProbe | null>(null)
  const appStateRef = useRef<AppStateStatus>((AppState.currentState ?? 'active') as AppStateStatus)
  const micBlockedHostRef = useRef<string | null>(null)
  const notificationsBlockedRef = useRef(false)
  const [foregroundBus] = useState(createChangeBus)

  const enabledBackends = useMemo(
    () => backends.filter((backend) => backend.enabled),
    [backends],
  )
  const enabledSignature = enabledBackends
    .map((backend) => `${backend.id}|${backend.baseUrl}|${backend.trustHostCertificate ? '1' : '0'}`)
    .join('\n')

  /** Keep the banner ref in step with state for the resume check. */
  useEffect(() => {
    micBlockedHostRef.current = micBlockedHost
  }, [micBlockedHost])

  // Boot once for the process; the first render stays empty until the stores
  // have loaded so the shell never flashes the "no hosts" state at launch.
  useEffect(() => {
    let cancelled = false
    void bootstrapDshRuntime().then(() => {
      if (!cancelled) setReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handleConnectionState = useCallback((backendId: string, state: ConnectionState) => {
    setConnections((previous) => ({ ...previous, [backendId]: state }))
  }, [])

  const handleSessions = useCallback((backendId: string, sessions: readonly SessionSummary[]) => {
    setActivity((previous) => ({
      ...previous,
      [backendId]: summarizeBackendActivity(sessions),
    }))
  }, [])

  const handleThemeState = useCallback((backendId: string, state: HostThemePreferenceState) => {
    setThemeStates((previous) => ({ ...previous, [backendId]: state }))
  }, [])

  // Create the host clients after boot and reconcile them whenever an enabled
  // host's identity changes (add, remove, disable, URL edit, trust toggle).
  useEffect(() => {
    if (!ready) return
    const runtime =
      runtimeRef.current ??
      new BackendRuntime({
        onConnectionState: handleConnectionState,
        onSessions: handleSessions,
        onThemeState: handleThemeState,
        reportError: (error, context) => {
          useErrorLogStore.getState().captureError(error, {
            level: 'error',
            type: 'BackendRuntimeError',
            context,
          })
          recordTelemetryEvent('backend.runtime', 'error', 'client creation failed', { ...context })
        },
      })
    runtimeRef.current = runtime
    runtime.reconcile(enabledBackends)
  }, [
    ready,
    enabledBackends,
    enabledSignature,
    handleConnectionState,
    handleSessions,
    handleThemeState,
  ])

  const selectBackend = useCallback((backendId: string) => {
    useBackendRegistryStore.getState().selectBackend(backendId)
  }, [])

  const refreshNotificationHealth = useCallback(async (): Promise<void> => {
    const health = await notificationChannelHealth()
    notificationsBlockedRef.current = !health.appEnabled
    setNotificationHealth(health)
    if (!health.appEnabled) setPermissionGranted(false)
  }, [])

  const requestPermission = useCallback(async (): Promise<boolean> => {
    const granted = await requestNotificationPermission()
    const health = await notificationChannelHealth()
    notificationsBlockedRef.current = !health.appEnabled
    setNotificationHealth(health)
    const allowed = granted && health.appEnabled
    setPermissionGranted(allowed)
    recordTelemetryEvent(
      'notification.permission',
      'info',
      allowed ? 'notification permission granted' : 'notification permission denied',
    )
    return allowed
  }, [])

  const refreshBattery = useCallback(async (): Promise<void> => {
    setBatteryStatus(await getBatteryOptimizationStatus())
  }, [])

  const requestExemption = useCallback(async (): Promise<boolean> => {
    const started = await requestIgnoreBatteryOptimizations()
    await refreshBattery()
    return started
  }, [refreshBattery])

  // On first ready, read the OS facts once so the settings surface has an
  // answer before the user opens it.
  useEffect(() => {
    if (!ready) return
    // oxlint-disable-next-line react/set-state-in-effect -- Reads an external system (the OS channel registry) into state.
    void refreshNotificationHealth()
    void refreshBattery()
  }, [ready, refreshNotificationHealth, refreshBattery])

  /** Open the one-shot rationale when the first real work appears. */
  const maybeShowPermissionRationale = useCallback(() => {
    const preferences = usePreferencesStore.getState()
    if (preferences.notificationPermissionPrompted) return
    if (notificationsBlockedRef.current) return
    preferences.markNotificationPermissionPrompted()
    setPermissionRationaleVisible(true)
    recordTelemetryEvent('notification.rationale', 'info', 'notification rationale shown')
  }, [])

  const dismissToast = useCallback(() => setToastEvent(null), [])

  const tapToast = useCallback(
    (event: AppNotificationEvent) => {
      setToastEvent(null)
      selectBackend(event.backendId)
    },
    [selectBackend],
  )

  const dismissMicBanner = useCallback(() => setMicBlockedHost(null), [])

  const openAppSettingsPage = useCallback(async (): Promise<void> => {
    await openAppSettings()
  }, [])

  const acceptPermissionRationale = useCallback(async (): Promise<void> => {
    setPermissionRationaleVisible(false)
    await requestPermission()
  }, [requestPermission])

  const dismissPermissionRationale = useCallback(() => {
    setPermissionRationaleVisible(false)
  }, [])

  // Keep-alive service: declared before the coordinator so its ref exists by
  // the time the coordinator reports the first work-in-flight edge.
  useEffect(() => {
    if (!ready) return
    const keepAlive = new KeepAliveCoordinator({
      service: hostCoreKeepAliveService,
      copy: keepAliveCopy,
      onFailure: (error) => {
        useErrorLogStore.getState().captureError(error, {
          level: 'warning',
          type: 'KeepAliveFailure',
          context: { component: 'keepAliveCoordinator' },
        })
        recordTelemetryEvent('keepalive.failure', 'warn', 'keep-alive service failed')
      },
    })
    keepAliveRef.current = keepAlive
    return () => {
      keepAliveRef.current = null
      void keepAlive.dispose()
    }
  }, [ready])

  // Notification coordinator: one center per enabled host, the startup sweep,
  // the foreground toast channel and the tap destinations.
  useEffect(() => {
    if (!ready) return
    const runtime = runtimeRef.current
    if (runtime === null) return
    const registry = useBackendRegistryStore
    const ledger = new StorageNotificationLedger()
    const coordinator = new NotificationCoordinator({
      backends: () => registry.getState().backends.filter((backend) => backend.enabled),
      backendsChanged: {
        subscribe: (listener) => registry.subscribe(() => listener()),
      },
      hostLabelOf: (backendId) =>
        registry.getState().backends.find((backend) => backend.id === backendId)?.label ?? null,
      centerOf: (backendId) => {
        const client: SessionClient | null = runtime.sessionClientOf(backendId)
        if (client === null) return null
        return { sessions: client, turnProbe: client.turnProbe() }
      },
      isForegrounded: () => appStateRef.current === 'active',
      // 1a: the shell has no JS bridge into the page, so nothing is ever
      // "selected" inside the WebView.
      selectedSessionIdOf: () => null,
      foregroundChanges: foregroundBus,
      notificationsEnabled: () => usePreferencesStore.getState().notifications.enabled,
      allowsNotification: (kind) => usePreferencesStore.getState().allowsNotification(kind),
      transporter: createPlatformNotificationTransporter(ledger),
      ledger,
      onWorkInFlight: (workInFlight) => {
        keepAliveRef.current?.update({ workInFlight })
        if (workInFlight) maybeShowPermissionRationale()
      },
    })
    coordinatorRef.current = coordinator
    const unsubscribeEvents = coordinator.subscribeForegroundEvents((event) => {
      setToastEvent(event)
    })
    const unsubscribeTargets = coordinator.subscribeTargets((target) => {
      selectBackend(target.backendId)
    })
    void coordinator
      .start()
      .then(() => {
        if (coordinatorRef.current !== coordinator) return
        const coldStart = coordinator.takeColdStartTarget()
        if (coldStart !== null) selectBackend(coldStart.backendId)
        // A client created after `start` finds its center on this pass.
        coordinator.reconcile()
      })
      .catch((error: unknown) => {
        useErrorLogStore.getState().captureError(error, {
          level: 'error',
          type: 'NotificationCoordinatorError',
          context: { component: 'notificationCoordinator' },
        })
      })
    return () => {
      coordinatorRef.current = null
      unsubscribeEvents()
      unsubscribeTargets()
      coordinator.dispose()
    }
  }, [ready, foregroundBus, maybeShowPermissionRationale, selectBackend])

  // Network availability: wake every live generation when the default network
  // returns, so recovery does not wait out a backoff chosen for a lost network.
  useEffect(() => {
    if (!ready) return
    const binder = new NetworkReconnectBinder({
      source: {
        subscribe: (listener) => subscribeNetworkAvailable(() => listener(true)),
      },
      reconnectAll: () => runtimeRef.current?.reconnectAll(),
    })
    binder.start()
    return () => {
      binder.dispose()
    }
  }, [ready])

  // Microphone recovery: a permanently denied ask shows the banner naming the
  // active host; returning from settings with the permission granted clears it.
  useEffect(() => {
    if (!ready) return
    const unsubscribe = subscribeWebPermissionBlocked((resource) => {
      if (resource !== 'microphone') return
      const registry = useBackendRegistryStore.getState()
      const active =
        registry.backends.find((backend) => backend.id === registry.activeId) ?? null
      if (active === null) return
      setMicBlockedHost(active.label)
      recordTelemetryEvent('web.permission', 'warn', 'microphone permission blocked')
    })
    return () => {
      unsubscribe()
    }
  }, [ready])

  // Page downloads: note each enqueue in the diagnostic trail and record a
  // failure as a warning. The URL is never logged — it can carry a credential.
  useEffect(() => {
    if (!ready) return
    return installWebDownloadDiagnostics()
  }, [ready])

  /** Clear the microphone banner when the OS now says the ask would pass. */
  const clearMicrophoneBannerWhenGranted = useCallback((): void => {
    if (micBlockedHostRef.current === null) return
    if (Platform.OS !== 'android') return
    try {
      void PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)
        .then((granted) => {
          if (granted) setMicBlockedHost(null)
        })
        .catch(() => {
          // A host without the permission module keeps the banner.
        })
    } catch {
      // Same: the banner stays until the user dismisses it.
    }
  }, [])

  // App lifecycle: the keep-alive retry point, the rationale's foreground
  // invalidation and the resume re-sync.
  useEffect(() => {
    if (!ready) return
    const gate = new ResumeSyncGate()
    const subscription = AppState.addEventListener('change', (status) => {
      appStateRef.current = status
      const kind: AppLifecycleKind =
        status === 'active' ? 'active' : status === 'background' ? 'background' : 'inactive'
      useErrorLogStore.getState().addOperation(`app lifecycle ${status}`)
      foregroundBus.emit()
      if (status === 'active') {
        keepAliveRef.current?.onAppForegrounded()
        void clearMicrophoneBannerWhenGranted()
      }
      if (!gate.shouldSync(kind)) return
      runtimeRef.current?.syncOnResume()
      recordTelemetryEvent('app.resume', 'info', 'foreground resume re-sync')
    })
    return () => {
      subscription.remove()
    }
  }, [ready, foregroundBus, clearMicrophoneBannerWhenGranted])

  // Reconcile the coordinators after the host clients changed, so a center for
  // a host that just became enabled is created immediately.
  useEffect(() => {
    if (!ready) return
    coordinatorRef.current?.reconcile()
  }, [ready, enabledSignature])

  const themeState = useMemo<HostThemePreferenceState>(() => {
    if (activeBackendId === null) return kInitialHostThemePreferenceState
    return themeStates[activeBackendId] ?? kInitialHostThemePreferenceState
  }, [activeBackendId, themeStates])

  const selectPreference = useCallback(async (preference: HostThemeSelection): Promise<void> => {
    const preferences = usePreferencesStore.getState()
    const backendId = useBackendRegistryStore.getState().activeId
    if (preference === 'oled') {
      preferences.setOledEnabled(true)
      const client = backendId === null ? null : runtimeRef.current?.themeClientOf(backendId)
      await client?.select('dark')
      return
    }
    preferences.setOledEnabled(false)
    const client = backendId === null ? null : runtimeRef.current?.themeClientOf(backendId)
    await client?.select(preference)
  }, [])

  const refreshTheme = useCallback(async (): Promise<void> => {
    const backendId = useBackendRegistryStore.getState().activeId
    const client = backendId === null ? null : runtimeRef.current?.themeClientOf(backendId)
    await client?.refresh()
  }, [])

  const probe = useCallback(
    async (baseUrl: string, trustHostCertificate: boolean): Promise<HostProbeResult> => {
      probeRef.current ??= new DshReachabilityProbe()
      const result = await probeRef.current.probe(baseUrl, { trustHostCertificate })
      return {
        outcome: result.outcome,
        httpStatus: result.httpStatus,
        rpcErrorCode: result.rpcErrorCode,
        ambiguity: result.ambiguity,
        reachable: result.reachable,
      }
    },
    [],
  )

  const value = useMemo<DshRuntimeContextValue>(
    () => ({
      registry: {
        backends,
        activeBackendId,
        initialized: registryInitialized,
        selectBackend,
      },
      connections,
      activity,
      theme: {
        state: themeState,
        selectPreference,
        refresh: refreshTheme,
      },
      probe,
      notificationHealth: {
        health: notificationHealth,
        permissionGranted,
        refresh: refreshNotificationHealth,
        openSettings: async (channelId?: string) => {
          await openNotificationSettings(channelId)
        },
        requestPermission,
      },
      battery: {
        status: batteryStatus,
        refresh: refreshBattery,
        requestExemption,
      },
      ui: {
        toastEvent,
        dismissToast,
        tapToast,
        micBlockedHost,
        dismissMicBanner,
        openAppSettings: openAppSettingsPage,
        permissionRationaleVisible,
        acceptPermissionRationale,
        dismissPermissionRationale,
      },
    }),
    [
      backends,
      activeBackendId,
      registryInitialized,
      selectBackend,
      connections,
      activity,
      themeState,
      selectPreference,
      refreshTheme,
      probe,
      notificationHealth,
      permissionGranted,
      refreshNotificationHealth,
      requestPermission,
      batteryStatus,
      refreshBattery,
      requestExemption,
      toastEvent,
      dismissToast,
      tapToast,
      micBlockedHost,
      dismissMicBanner,
      openAppSettingsPage,
      permissionRationaleVisible,
      acceptPermissionRationale,
      dismissPermissionRationale,
    ],
  )

  return <DshRuntimeContext.Provider value={value}>{children}</DshRuntimeContext.Provider>
}

/** The runtime context, or a loud failure when a surface is outside its provider. */
function useRuntimeContext(): DshRuntimeContextValue {
  const value = useContext(DshRuntimeContext)
  if (value === null) {
    throw new Error('DSH runtime hooks must be used inside a DshRuntimeProvider.')
  }
  return value
}

/** The registry facts: backends, the active id and the selection action. */
export function useRuntimeBackends(): RuntimeBackends {
  return useRuntimeContext().registry
}

/** Every enabled host's connection state, keyed by backend id. */
export function useBackendConnections(): Readonly<Record<string, ConnectionState>> {
  return useRuntimeContext().connections
}

/** Every enabled host's running/waiting counts, keyed by backend id. */
export function useBackendActivity(): Readonly<Record<string, BackendActivity>> {
  return useRuntimeContext().activity
}

/** The active host's appearance controls. */
export function useActiveHostTheme(): RuntimeHostTheme {
  return useRuntimeContext().theme
}

/** The one-shot reachability probe the host editor calls on user action. */
export function useReachabilityProbe(): (
  baseUrl: string,
  trustHostCertificate: boolean,
) => Promise<HostProbeResult> {
  return useRuntimeContext().probe
}

/** Notification permission and channel health, with their actions. */
export function useNotificationChannelHealth(): RuntimeNotificationHealth {
  return useRuntimeContext().notificationHealth
}

/** Battery-exemption standing, with its refresh and request actions. */
export function useBatteryOptimization(): RuntimeBatteryOptimization {
  return useRuntimeContext().battery
}

/** The transient shell UI facts: toast, microphone banner, rationale modal. */
export function useRuntimeUiState(): RuntimeUiState {
  return useRuntimeContext().ui
}

/**
 * The appearance the app tree paints: the device-local OLED override wins,
 * otherwise the active host's own `ui-theme` preference is followed.
 *
 * @returns the `ThemeMode` a `DshThemeProvider` accepts.
 */
export function useRuntimeThemeMode(): ThemeMode {
  const runtime = useRuntimeContext()
  const oledEnabled = useStore(usePreferencesStore, (state) => state.oledEnabled)
  if (oledEnabled) return 'oled'
  return runtime.theme.state.preference
}
