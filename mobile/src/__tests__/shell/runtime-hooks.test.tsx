/**
 * The runtime hooks: their inert defaults, the facts an override supplies, and
 * the actions each hook forwards.
 */

import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react-native'
import type { ReactNode } from 'react'

import {
  DshRuntimeProvider,
  kInitialHostThemePreferenceState,
  useActiveHostTheme,
  useBackendActivity,
  useBackendConnections,
  useBatteryOptimization,
  useNotificationChannelHealth,
  useReachabilityProbe,
  useRuntimeBackends,
  useRuntimeThemeMode,
  useRuntimeUiState,
  type DshRuntimeOverrides,
  type HostProbeResult,
} from '../../runtime'
import { kAssumedNotificationChannelHealth } from '../../platform'
import { usePreferencesStore } from '../../state'
import { connection, notificationEvent } from './test-helpers'

/** Render one runtime hook inside an overridden provider. */
async function renderRuntimeHook<T>(
  hook: () => T,
  overrides: DshRuntimeOverrides = {},
): Promise<{ readonly current: T; readonly unmount: () => Promise<void> }> {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <DshRuntimeProvider overrides={overrides}>{children}</DshRuntimeProvider>
  )
  const rendered = await renderHook(hook, { wrapper })
  return { current: rendered.result.current, unmount: rendered.unmount }
}

describe('default runtime facts', () => {
  it('answers the inert defaults before any host exists', async () => {
    const connections = await renderRuntimeHook(useBackendConnections)
    expect(connections.current).toEqual({})

    const activity = await renderRuntimeHook(useBackendActivity)
    expect(activity.current).toEqual({})

    const theme = await renderRuntimeHook(useActiveHostTheme)
    expect(theme.current.state).toEqual(kInitialHostThemePreferenceState)

    const health = await renderRuntimeHook(useNotificationChannelHealth)
    expect(health.current.health).toEqual(kAssumedNotificationChannelHealth)
    expect(health.current.permissionGranted).toBe(true)

    const battery = await renderRuntimeHook(useBatteryOptimization)
    expect(battery.current.status).toBe('unsupported')

    const registry = await renderRuntimeHook(useRuntimeBackends)
    expect(registry.current.backends).toEqual([])
    expect(registry.current.activeBackendId).toBeNull()
    expect(registry.current.initialized).toBe(true)

    const ui = await renderRuntimeHook(useRuntimeUiState)
    expect(ui.current.toastEvent).toBeNull()
    expect(ui.current.micBlockedHost).toBeNull()
    expect(ui.current.permissionRationaleVisible).toBe(false)
  })

  it('never throws a reachability probe without a host editor', async () => {
    const probe = await renderRuntimeHook(useReachabilityProbe)
    const result = await probe.current('http://127.0.0.1:3080', false)
    expect(result.outcome).toBe('unknown')
    expect(result.reachable).toBe(false)
    expect(result.ambiguity).toBe('unrecognizedFailure')
  })

  it('refuses to answer outside the provider', async () => {
    await expect(renderHook(useBackendConnections)).rejects.toThrow(
      'DSH runtime hooks must be used inside a DshRuntimeProvider.',
    )
  })
})

describe('overridden runtime facts', () => {
  it('returns the supplied registry, connections and activity verbatim', async () => {
    const state = connection('reconnecting', 4)
    const overrides: DshRuntimeOverrides = {
      registry: {
        backends: [
          {
            id: 'a',
            label: 'host-a',
            baseUrl: 'http://a.example:3080',
            enabled: true,
            trustHostCertificate: false,
          },
        ],
        activeBackendId: 'a',
        initialized: true,
      },
      connections: { a: state },
      activity: { a: { runningCount: 2, waitingCount: 1 } },
    }

    const connections = await renderRuntimeHook(useBackendConnections, overrides)
    expect(connections.current.a).toEqual(state)

    const activity = await renderRuntimeHook(useBackendActivity, overrides)
    expect(activity.current.a).toEqual({ runningCount: 2, waitingCount: 1 })

    const registry = await renderRuntimeHook(useRuntimeBackends, overrides)
    expect(registry.current.activeBackendId).toBe('a')
    expect(registry.current.backends).toHaveLength(1)
  })

  it('forwards every runtime action', async () => {
    const selectBackend = vi.fn<(backendId: string) => void>()
    const selectPreference = vi.fn<(preference: string) => Promise<void>>(async () => undefined)
    const refreshTheme = vi.fn<() => Promise<void>>(async () => undefined)
    const refreshHealth = vi.fn<() => Promise<void>>(async () => undefined)
    const openSettings = vi.fn<(channelId?: string) => Promise<void>>(async () => undefined)
    const requestPermission = vi.fn<() => Promise<boolean>>(async () => true)
    const refreshBattery = vi.fn<() => Promise<void>>(async () => undefined)
    const requestExemption = vi.fn<() => Promise<boolean>>(async () => false)
    const dismissToast = vi.fn<() => void>()
    const tapToast = vi.fn<(event: ReturnType<typeof notificationEvent>) => void>()
    const dismissMicBanner = vi.fn<() => void>()
    const openAppSettings = vi.fn<() => Promise<void>>(async () => undefined)
    const acceptPermissionRationale = vi.fn<() => Promise<void>>(async () => undefined)
    const dismissPermissionRationale = vi.fn<() => void>()

    const registry = await renderRuntimeHook(useRuntimeBackends, {
      registry: { selectBackend },
    })
    registry.current.selectBackend('b')
    expect(selectBackend).toHaveBeenCalledWith('b')

    const theme = await renderRuntimeHook(useActiveHostTheme, {
      theme: { selectPreference, refresh: refreshTheme },
    })
    await theme.current.selectPreference('dark')
    await theme.current.refresh()
    expect(selectPreference).toHaveBeenCalledWith('dark')
    expect(refreshTheme).toHaveBeenCalledTimes(1)

    const health = await renderRuntimeHook(useNotificationChannelHealth, {
      notificationHealth: { refresh: refreshHealth, openSettings, requestPermission },
    })
    await health.current.refresh()
    await health.current.openSettings('turns')
    expect(await health.current.requestPermission()).toBe(true)
    expect(refreshHealth).toHaveBeenCalledTimes(1)
    expect(openSettings).toHaveBeenCalledWith('turns')
    expect(requestPermission).toHaveBeenCalledTimes(1)

    const battery = await renderRuntimeHook(useBatteryOptimization, {
      battery: { refresh: refreshBattery, requestExemption },
    })
    await battery.current.refresh()
    expect(await battery.current.requestExemption()).toBe(false)
    expect(refreshBattery).toHaveBeenCalledTimes(1)

    const event = notificationEvent()
    const ui = await renderRuntimeHook(useRuntimeUiState, {
      ui: {
        toastEvent: event,
        dismissToast,
        tapToast,
        micBlockedHost: 'Build box',
        dismissMicBanner,
        openAppSettings,
        permissionRationaleVisible: true,
        acceptPermissionRationale,
        dismissPermissionRationale,
      },
    })
    expect(ui.current.toastEvent).toBe(event)
    expect(ui.current.micBlockedHost).toBe('Build box')
    expect(ui.current.permissionRationaleVisible).toBe(true)
    ui.current.dismissToast()
    ui.current.tapToast(event)
    ui.current.dismissMicBanner()
    await ui.current.openAppSettings()
    await ui.current.acceptPermissionRationale()
    ui.current.dismissPermissionRationale()
    expect(dismissToast).toHaveBeenCalledTimes(1)
    expect(tapToast).toHaveBeenCalledWith(event)
    expect(dismissMicBanner).toHaveBeenCalledTimes(1)
    expect(openAppSettings).toHaveBeenCalledTimes(1)
    expect(acceptPermissionRationale).toHaveBeenCalledTimes(1)
    expect(dismissPermissionRationale).toHaveBeenCalledTimes(1)
  })

  it('forwards the supplied probe answer', async () => {
    const answer: HostProbeResult = {
      outcome: 'reachable',
      httpStatus: 200,
      rpcErrorCode: null,
      ambiguity: 'none',
      reachable: true,
    }
    const probe = vi.fn<(baseUrl: string, trust: boolean) => Promise<HostProbeResult>>(
      async () => answer,
    )
    const rendered = await renderRuntimeHook(useReachabilityProbe, { probe })
    expect(await rendered.current('http://a.example:3080', true)).toEqual(answer)
    expect(probe).toHaveBeenCalledWith('http://a.example:3080', true)
  })
})

describe('useRuntimeThemeMode', () => {
  afterEach(async () => {
    await act(async () => {
      usePreferencesStore.getState().setOledEnabled(false)
    })
  })

  it('follows the host preference when OLED is off', async () => {
    const dark = await renderRuntimeHook(useRuntimeThemeMode, {
      theme: { state: { ...kInitialHostThemePreferenceState, preference: 'dark' } },
    })
    expect(dark.current).toBe('dark')

    const light = await renderRuntimeHook(useRuntimeThemeMode, {
      theme: { state: { ...kInitialHostThemePreferenceState, preference: 'light' } },
    })
    expect(light.current).toBe('light')

    const system = await renderRuntimeHook(useRuntimeThemeMode)
    expect(system.current).toBe('system')
  })

  it('lets the device-local OLED override win', async () => {
    await act(async () => {
      usePreferencesStore.getState().setOledEnabled(true)
    })
    const rendered = await renderRuntimeHook(useRuntimeThemeMode, {
      theme: { state: { ...kInitialHostThemePreferenceState, preference: 'light' } },
    })
    expect(rendered.current).toBe('oled')
  })
})
