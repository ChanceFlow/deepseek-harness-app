/**
 * Public surface of the app runtime.
 *
 * `screens` and `shell` import from this barrel and nothing deeper: the
 * navigation param list, the host-probe and appearance vocabulary, the
 * `DshRuntimeProvider` and the typed hooks that read the assembled runtime.
 * Only modules inside `runtime/` reach for `../adapter`; keeping the barrel
 * free of adapter types is what makes that boundary checkable.
 */

export {
  bootstrapDshRuntime,
  installGlobalErrorCapture,
  isRuntimeBooted,
  type InstallGlobalErrorCaptureOptions,
} from './boot'

export {
  DshRuntimeProvider,
  useActiveHostTheme,
  useBackendActivity,
  useBackendConnections,
  useBatteryOptimization,
  useNotificationChannelHealth,
  useReachabilityProbe,
  useRuntimeBackends,
  useRuntimeThemeMode,
  useRuntimeUiState,
  type DshRuntimeContextValue,
  type DshRuntimeOverrides,
  type DshRuntimeProviderProps,
  type RuntimeBackends,
  type RuntimeBatteryOptimization,
  type RuntimeHostTheme,
  type RuntimeNotificationHealth,
  type RuntimeUiState,
} from './dsh-runtime'

export {
  kInitialHostThemePreferenceState,
  type BackendActivity,
  type HostProbeAmbiguity,
  type HostProbeOutcome,
  type HostProbeResult,
  type HostThemePreference,
  type HostThemePreferenceState,
  type HostThemeSelection,
  type RootStackParamList,
} from './types'
