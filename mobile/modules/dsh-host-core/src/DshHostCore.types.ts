/**
 * Type surface of the local `DshHostCore` Expo module.
 *
 * Every member here has an implementation in
 * `android/src/main/java/expo/modules/dshhostcore/` and `ios/`: the two native
 * sides answer the same names, with the same argument shapes and the same
 * failure modes, so app code never branches on `Platform.OS` for a capability
 * this module owns.
 *
 * Everything is nullable-module aware: the module is loaded through
 * `requireOptionalNativeModule`, so a JS-only test or a web build sees `null`
 * and the typed helpers in `index.ts` no-op instead of throwing.
 */
import type { EventEmitter } from 'expo'

/** Copy for the foreground keep-alive service (Android) and its row. */
export type KeepAliveCopy = {
  /** Notification title, e.g. the session title. */
  title: string
  /** Notification body, e.g. the working/waiting line. */
  text: string
  /** Name of the `keep-alive` notification channel. */
  channelName: string
  /** Description of the `keep-alive` notification channel. */
  channelDescription: string
}

/**
 * Localized copy for the three channels the notification center owns.
 *
 * The channel ids are fixed (`working`, `turns`, `pending`) because Android
 * treats an id as channel identity across process restarts and app updates:
 * only the user-facing name and description change with the locale.
 */
export type NotificationLocale = {
  workingChannelName: string
  workingChannelDescription: string
  turnsChannelName: string
  turnsChannelDescription: string
  pendingChannelName: string
  pendingChannelDescription: string
}

/** Where a notification tap points: one host, one session. */
export type NotificationTarget = {
  backendId: string
  sessionId: string
}

/**
 * What the OS actually allows right now.
 *
 * `replies` is the `turns` channel and `attention` is the `pending` channel:
 * `false` means the user lowered that channel to "off" (Android reports
 * `IMPORTANCE_NONE`; iOS has one app-wide switch, so both follow it).
 */
export type NotificationChannelHealth = {
  appEnabled: boolean
  replies: boolean
  attention: boolean
}

/**
 * Turn completions replace the session's ongoing work row in place; approvals
 * and plan reviews own the session's separate pending row.
 */
export type NotificationKind =
  | 'selectedTurnComplete'
  | 'otherTurnComplete'
  | 'turnFailed'
  | 'turnStopped'
  | 'approvalRequested'
  | 'planReviewRequested'

export type NotificationRequest = {
  kind: NotificationKind
  backendId: string
  sessionId: string
  title: string
  body: string
}

/**
 * `working` and `waiting` are the silent, ongoing row; `done` is the
 * dismissible completion notice that replaces it under the same identity.
 */
export type WorkNotificationState = 'working' | 'waiting' | 'done'

export type WorkNotificationRequest = {
  backendId: string
  sessionId: string
  title: string
  body: string
  state: WorkNotificationState
}

/**
 * One record from Android's `ApplicationExitInfo` history.
 *
 * `reason` and `status` are the platform constants verbatim (Android 11+
 * `ApplicationExitInfo.REASON_*` / `STATUS_*`), so a renderer or crash
 * classifier reads them with the numbers it already knows. `isOwnProcess` is
 * false for the WebView sandboxed renderer; `hasTrace` is only ever true for
 * the app's own process because a foreign process's trace is never opened.
 */
export type ProcessExitReason = {
  /** Wall-clock milliseconds of the exit (`ApplicationExitInfo.timestamp`). */
  timestamp: number
  reason: number
  /** The system's description, or null when it supplied none. */
  description: string | null
  importance: number
  status: number
  processName: string
  pid: number
  isOwnProcess: boolean
  hasTrace: boolean
}

/** Android battery-optimization exemption; iOS has no equivalent switch. */
export type BatteryOptimizationStatus = 'unsupported' | 'notExempt' | 'exempt'

/**
 * One request through the per-host trusted TLS client.
 *
 * `trustedHost` is the only host this request may reach: the native side
 * refuses the URL before connecting when the host differs, and the TLS layer
 * pins the same name. Redirects are never followed, so a redirect cannot move
 * the request to another host.
 */
export type TrustedFetchRequest = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string | null
  trustedHost: string
  timeoutMs?: number | null
}

export type TrustedFetchResponse = {
  status: number
  headers: Record<string, string>
  body: string
}

export type TrustedWsOpenRequest = {
  socketId: string
  url: string
  trustedHost: string
  headers?: Record<string, string> | null
}

/** Telemetry bootstrap, mirroring the Flutter `DebugTelemetry` identity. */
export type TelemetryConfig = {
  enabled: boolean
  /** OTLP/HTTP collector base URL, e.g. `http://10.0.2.2:4318`. */
  endpoint: string
  serviceName: string
  serviceVersion: string
  /** Source commit stamped at build time (`source.commit` on the wire). */
  commit: string
  /** Source repository (`source.repo` on the wire). */
  repo: string
  buildNumber: string
}

/** Event map of `DshHostCore`; listeners take exactly these arguments. */
export type DshHostCoreEvents = {
  /** A notification tap: cold-start answer plus warm taps. */
  onNotificationTarget: (target: NotificationTarget) => void
  /** The default network returned, was replaced, or was restored by a wake. */
  onNetworkAvailable: () => void
  onTrustedWsOpen: (payload: { socketId: string }) => void
  onTrustedWsMessage: (payload: { socketId: string; data: string }) => void
  onTrustedWsError: (payload: { socketId: string; message: string }) => void
  onTrustedWsClose: (payload: {
    socketId: string
    code: number
    reason: string
  }) => void
}

/**
 * The native module instance.
 *
 * `startKeepAlive` rejects with code `start_refused` when Android 12+ refuses
 * a background foreground-service start (the caller shows its own notice);
 * every other failure is best-effort and resolves false rather than throwing.
 */
export interface DshHostCoreModule extends EventEmitter<DshHostCoreEvents> {
  // Keep-alive.
  startKeepAlive(copy: KeepAliveCopy): Promise<boolean>
  stopKeepAlive(): Promise<void>

  // System notifications.
  initializeNotifications(
    locale: NotificationLocale,
  ): Promise<NotificationTarget | null>
  updateNotificationLocale(locale: NotificationLocale): Promise<void>
  requestNotificationPermission(): Promise<boolean>
  getNotificationChannelHealth(): Promise<NotificationChannelHealth>
  openNotificationSettings(channelId?: string | null): Promise<boolean>
  openAppSettings(): Promise<boolean>
  postNotification(request: NotificationRequest): Promise<void>
  showWorkNotification(request: WorkNotificationRequest): Promise<void>
  cancelWorkNotification(backendId: string, sessionId: string): Promise<void>
  cancelPendingNotification(
    backendId: string,
    sessionId: string,
  ): Promise<void>

  // Network monitor.
  startNetworkMonitor(): Promise<void>
  stopNetworkMonitor(): Promise<void>

  // Exit diagnostics (ApplicationExitInfo on Android 11+; empty elsewhere).
  getLastExitReasons(): Promise<ProcessExitReason[]>
  readExitTrace(timestampMs: number, pid: number): Promise<string | null>

  // Battery optimization exemption.
  getBatteryOptimizationStatus(): Promise<BatteryOptimizationStatus>
  requestIgnoreBatteryOptimizations(): Promise<boolean>

  // Per-host trusted TLS HTTP and WebSocket.
  trustedFetch(request: TrustedFetchRequest): Promise<TrustedFetchResponse>
  trustedWsOpen(request: TrustedWsOpenRequest): Promise<void>
  trustedWsSend(socketId: string, data: string): Promise<void>
  trustedWsClose(
    socketId: string,
    code?: number | null,
    reason?: string | null,
  ): Promise<void>

  // Legacy Flutter `backends.json` migration helper.
  readLegacyBackendsJson(): Promise<string | null>

  // OpenTelemetry native bridge.
  initializeTelemetry(config: TelemetryConfig): Promise<void>
  /** Fire-and-forget; never blocks the caller and never throws. */
  recordTelemetryEvent(
    name: string,
    level: string,
    message: string,
    attrs?: Record<string, unknown> | null,
  ): void
}
