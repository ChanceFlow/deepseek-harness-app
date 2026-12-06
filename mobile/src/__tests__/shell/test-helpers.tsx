/**
 * Test harness for the shell suites.
 *
 * Every shell test renders the real `ShellRoot` tree around a stand-in host view
 * (never a platform WebView) and an overridden runtime provider, so the shell's
 * policy, its interactions and its instrumentation are the production code while
 * the backends, connections and transient UI facts are deterministic.
 *
 * The harness's `selectBackend` is stateful: it flips the active host exactly as
 * the registry store does in production, which is what lets a bubble tap drive
 * the pool, the strip and the drawer the way the real app does.
 */

import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { Text } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { render, type RenderResult } from '@testing-library/react-native'
import { vi, type Mock } from 'vitest'

import type {
  AppNotificationEvent,
  BackendConfig,
  ConnectionPhase,
  ConnectionState,
} from '../../domain'
import { DshRuntimeProvider, type DshRuntimeOverrides } from '../../runtime'
import { DshThemeProvider, type ThemeMode } from '../../theme'
import {
  ShellRoot,
  type RendererGoneReport,
  type RendererWatch,
  type ShellRootProps,
} from '../../shell'

/** Every stand-in page mount, as `backendId:instance` entries. */
const standInMounts: string[] = []

let standInInstances = 0

/** The stand-in page's mount log, newest last. */
export function standInMountLog(): readonly string[] {
  return standInMounts
}

/** Clear the mount log before one assertion window. */
export function resetStandInMountLog(): void {
  standInMounts.length = 0
}

/**
 * A stand-in host page that records each mount.
 *
 * The shell must reuse a live page across a drawer open/close; counting real
 * mount effects (not builder calls) is how a test proves it did.
 */
function StandInHost({ host }: { readonly host: BackendConfig }): ReactElement {
  const [instance] = useState(() => {
    standInInstances += 1
    return standInInstances
  })
  useEffect(() => {
    standInMounts.push(`${host.id}:${String(instance)}`)
  }, [host.id, instance])
  return <Text testID={`standin-host-${host.id}`}>{`page:${host.id}`}</Text>
}

/** Build one configured host. */
export function backend(
  id: string,
  overrides: Partial<BackendConfig> = {},
): BackendConfig {
  return {
    id,
    label: `host-${id}`,
    baseUrl: `http://${id}.example:3080`,
    enabled: true,
    trustHostCertificate: false,
    ...overrides,
  }
}

/** Build one connection state. */
export function connection(
  phase: ConnectionPhase = 'connected',
  generation = 1,
): ConnectionState {
  return {
    phase,
    hostDescription: phase === 'connected' ? { home: '/home/dsh' } : null,
    generation,
  }
}

/** A foreground notification event fixture. */
export function notificationEvent(
  overrides: Partial<AppNotificationEvent> = {},
): AppNotificationEvent {
  return {
    kind: 'otherTurnComplete',
    backendId: 'a',
    sessionId: 'session-1',
    sessionTitle: 'Fix the build',
    sessionContext: null,
    replyPreview: 'Done.',
    hostLabel: 'Laptop',
    ...overrides,
  }
}

/** The runtime override shape a shell test names. */
export interface ShellHarnessOptions {
  readonly backends?: readonly BackendConfig[]
  readonly activeBackendId?: string | null
  readonly initialized?: boolean
  readonly connections?: Readonly<Record<string, ConnectionState>>
  readonly activity?: Readonly<
    Record<string, { readonly runningCount: number; readonly waitingCount: number }>
  >
  /** Extra runtime overrides merged over the harness's registry/connection facts. */
  readonly overrides?: Omit<DshRuntimeOverrides, 'registry'>
  readonly themeMode?: ThemeMode
  readonly shellProps?: Omit<ShellRootProps, 'hostViewBuilder' | 'onOpenSettings' | 'rendererWatch'>
  readonly rendererWatch?: RendererWatch
  readonly showHostView?: boolean
}

/** The spy that builds one host's stand-in page. */
export type HostViewBuilderSpy = Mock<(host: BackendConfig) => ReactNode>

/** The spy the shell calls to switch hosts. */
export type SelectBackendSpy = Mock<(backendId: string) => void>

/** The spy the shell calls to open settings. */
export type OpenSettingsSpy = Mock<() => void>

/** The rendered shell plus the callbacks a test asserts against. */
export interface RenderedShell {
  readonly result: RenderResult
  readonly hostViewBuilder: HostViewBuilderSpy
  readonly onOpenSettings: OpenSettingsSpy
  readonly selectBackend: SelectBackendSpy
}

/** The provider ring around one element. */
function Providers({
  overrides,
  themeMode,
  children,
}: {
  readonly overrides: DshRuntimeOverrides
  readonly themeMode: ThemeMode
  readonly children: ReactNode
}): ReactElement {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <DshRuntimeProvider overrides={overrides}>
          <DshThemeProvider mode={themeMode}>{children}</DshThemeProvider>
        </DshRuntimeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

/** The stateful shell the tests drive. */
function ShellHarness({
  options,
  selectBackend,
  hostViewBuilder,
  onOpenSettings,
}: {
  readonly options: ShellHarnessOptions
  readonly selectBackend: SelectBackendSpy
  readonly hostViewBuilder: HostViewBuilderSpy
  readonly onOpenSettings: OpenSettingsSpy
}): ReactElement {
  const hosts = useMemo(() => options.backends ?? [backend('a'), backend('b')], [options.backends])
  const initialActive =
    options.activeBackendId === undefined ? (hosts[0]?.id ?? null) : options.activeBackendId
  const [activeId, setActiveId] = useState<string | null>(initialActive)
  const [selectedId] = useState(initialActive)

  const chooseBackend = useCallback(
    (backendId: string) => {
      selectBackend(backendId)
      setActiveId(backendId)
    },
    [selectBackend],
  )

  const overrides: DshRuntimeOverrides = useMemo(
    () => ({
      registry: {
        backends: hosts,
        activeBackendId: activeId,
        initialized: options.initialized ?? true,
        selectBackend: chooseBackend,
      },
      connections: options.connections ?? {},
      activity: options.activity ?? {},
      ...options.overrides,
    }),
    [activeId, chooseBackend, hosts, options.activity, options.connections, options.initialized, options.overrides],
  )

  // `selectedId` is the initial active host; it keeps the state initializer
  // honest across a rerender of the harness.
  void selectedId

  return (
    <Providers overrides={overrides} themeMode={options.themeMode ?? 'dark'}>
      <ShellRoot
        hostViewBuilder={options.showHostView === false ? undefined : hostViewBuilder}
        onOpenSettings={onOpenSettings}
        rendererWatch={options.rendererWatch}
        {...options.shellProps}
      />
    </Providers>
  )
}

/**
 * Render the real shell around deterministic runtime overrides.
 *
 * @param options - the host list, connections and transient facts.
 * @returns the rendered tree and the spy callbacks.
 */
export async function renderShell(options: ShellHarnessOptions = {}): Promise<RenderedShell> {
  const selectBackend: SelectBackendSpy = vi.fn<(backendId: string) => void>()
  const onOpenSettings: OpenSettingsSpy = vi.fn<() => void>()
  const hostViewBuilder: HostViewBuilderSpy = vi.fn<(host: BackendConfig) => ReactNode>(
    (host) => <StandInHost host={host} />,
  )
  resetStandInMountLog()

  // The harness owns stable spies; this outer pair is only used by tests that
  // render the shell without the stateful harness (kept for parity).
  void onOpenSettings
  void hostViewBuilder

  const result = await render(
    <ShellHarness
      options={options}
      selectBackend={selectBackend}
      hostViewBuilder={hostViewBuilder}
      onOpenSettings={onOpenSettings}
    />,
  )

  return { result, hostViewBuilder, onOpenSettings, selectBackend }
}

/** A renderer-death report fixture. */
export function rendererDeath(overrides: Partial<RendererGoneReport> = {}): RendererGoneReport {
  return { didCrash: true, priority: null, ...overrides }
}
