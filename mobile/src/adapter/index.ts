/**
 * Public surface of the dsh anti-corruption adapter.
 *
 * Everything above this layer speaks `domain` types and the platform bridge
 * contracts; the upstream `@deepseek-ai/*` wire packages stay below it. The
 * barrel is the one import point for the state layer and the shell.
 */

export {
  expoCryptoRandomFill,
  installWebCryptoPolyfill,
  type RandomFill,
} from './crypto-polyfill'

export {
  DSH_MUX_PATH,
  DSH_RPC_ENDPOINTS,
  DSH_STREAM_ENDPOINTS,
  DSH_STREAM_IDS,
  muxOpenBurst,
  muxOpenMessage,
} from './wire-endpoints'

export {
  DSH_API_CHANNEL,
  DshRpcError,
  createRpcCaller,
  isSettingsConflict,
  unwrapRpcResult,
  type DshRpcCaller,
  type DshRpcFailure,
  type DshRpcResult,
} from './rpc'

export {
  createClientTransportHooks,
  createDshConnection,
  createFetchCarrier,
  createWebSocketCarrier,
  emitDiagnostic,
  emitSlowExchange,
  installConnectionService,
  kLargeMuxFrameCharacters,
  kSlowRpcElapsedMs,
  kSlowRpcResponseBytes,
  normalizeBaseUrl,
  resolveDshRoute,
  resolveMuxSocketUrl,
  type DiagnosticEvent,
  type DiagnosticListener,
  type DshConnection,
  type DshConnectionOptions,
  type InstallConnectionOptions,
  type SlowExchange,
  type SlowExchangeListener,
  type TransportDependencies,
  type TransportTarget,
} from './transport'

export {
  DshReachabilityProbe,
  classifyProbeFailure,
  kDshReachabilityProbeTimeoutMs,
  type DshProbeAmbiguity,
  type DshProbeOutcome,
  type DshProbeResult,
  type DshReachabilityProbeOptions,
} from './reachability-probe'

export {
  kMuxOpenTimeoutMs,
  kMuxReadyTimeoutMs,
  MuxSessionClient,
  type ConnectionStateListener,
  type MuxSessionClientOptions,
  type SessionsListener,
} from './mux-session-client'

export {
  SessionPageTurnOutcomeProbe,
  decodeTurnOutcomePage,
  kTurnOutcomePageMessages,
  kTurnOutcomeProbeTimeoutMs,
  type SessionPageTurnOutcomeProbeOptions,
  type TurnOutcomeProbe,
} from './turn-outcome-probe'

export {
  SettingsThemeClient,
  THEME_PREFERENCES,
  THEME_PREFERENCE_FIELD,
  THEME_SETTINGS_NAMESPACE,
  kInitialThemePreferenceState,
  readThemeSettings,
  writeThemeSetting,
  type ThemePreference,
  type ThemePreferenceListener,
  type ThemePreferenceState,
  type ThemeSettingsSnapshot,
  type ThemeSettingsWrite,
} from './settings-theme-client'

export { WireDecodeError } from './wire'
