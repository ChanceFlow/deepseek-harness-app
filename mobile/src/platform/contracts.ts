/**
 * Native bridge contract — the exact surface `modules/dsh-host-core` and
 * `modules/dsh-webview-ext` expose to this app.
 *
 * Every method name, argument shape, return shape and event name here mirrors
 * the native modules' own TypeScript declarations
 * (`modules/dsh-host-core/src/DshHostCore.types.ts`,
 * `modules/dsh-webview-ext/index.ts`) one-for-one, so a call from this layer
 * reaches the Kotlin/Swift implementation instead of missing it. The wrappers in
 * `host-core.ts` and `webview-ext.ts` translate the app's friendlier inputs
 * (localized copy, a domain `ProcessExitReason`, a rich notification post) into
 * these native shapes and answer a documented no-op when the module is absent.
 */

import type { AppNotificationKind } from '../domain'

/** Where a notification tap should take the user. */
export interface NotificationTarget {
  readonly backendId: string
  readonly sessionId: string
}

/** Per-channel state as the platform reports it. */
export interface NotificationChannelHealth {
  /** The app-level notifications switch. */
  readonly appEnabled: boolean
  /** The `turns` channel can still post (Android importance ≠ NONE). */
  readonly replies: boolean
  /** The `pending` channel can still post. */
  readonly attention: boolean
}

/** The default assumed until the platform says otherwise. */
export const kAssumedNotificationChannelHealth: NotificationChannelHealth = Object.freeze({
  appEnabled: true,
  replies: true,
  attention: true,
})

/** The user-visible copy for the keep-alive service notification. */
export interface KeepAliveNotificationCopy {
  readonly title: string
  readonly text: string
  /** The notification channel's name. */
  readonly channelName: string
  /** That channel's description. */
  readonly channelDescription: string
}

/** The localized channel names/descriptions the native notifier creates. */
export interface NotificationChannelsCopy {
  readonly workingChannelName: string
  readonly workingChannelDescription: string
  readonly turnsChannelName: string
  readonly turnsChannelDescription: string
  readonly pendingChannelName: string
  readonly pendingChannelDescription: string
}

/** The native module's name for {@link NotificationChannelsCopy}. */
export type NotificationLocale = NotificationChannelsCopy

/** The native notification kinds (identical to the app's domain union). */
export type NotificationKind = AppNotificationKind

/**
 * `working` and `waiting` are the silent ongoing row; `done` is the dismissible
 * completion notice that replaces it under the same identity.
 */
export type WorkNotificationState = 'working' | 'waiting' | 'done'

/** One transient native notification request. */
export interface NotificationRequest {
  readonly kind: NotificationKind
  readonly backendId: string
  readonly sessionId: string
  readonly title: string
  readonly body: string
}

/** One native ongoing/done request. */
export interface WorkNotificationRequest {
  readonly backendId: string
  readonly sessionId: string
  readonly title: string
  readonly body: string
  readonly state: WorkNotificationState
}

/** The app's battery-optimization standing on this host. */
export type BatteryOptimizationStatus = 'unsupported' | 'notExempt' | 'exempt'

/** The page permissions the shell can ask the platform for. */
export type WebPermission = 'microphone' | 'camera'

/** The result of one native runtime-permission request. */
export type WebPermissionOutcome = 'granted' | 'denied' | 'permanentlyDenied' | 'unavailable'

/** Payload of the native `onWebPermissionBlocked` event. */
export interface WebPermissionBlockedEvent {
  readonly resource: WebPermission
}

/** Payload of the native `onDownloadEnqueued` and `onDownloadFailed` events. */
export interface WebDownloadEvent {
  /** The URL the page asked to download. */
  readonly url: string
  /** The destination file name the native side chose. */
  readonly fileName: string
  /** The human-readable destination, or the failure message for `onDownloadFailed`. */
  readonly location: string
}

/** One HTTP request executed by the native per-host trusted TLS client. */
export interface TrustedFetchRequest {
  readonly url: string
  /** Defaults to `GET` in the wrapper. */
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  /** UTF-8 request body. */
  readonly body?: string
  /** Native connect/read deadline; the native default applies when omitted. */
  readonly timeoutMs?: number
  /** Kept for caller intent; the host is re-derived from `url` for the native call. */
  readonly trustHostCertificate?: boolean
}

/** One native HTTP response. */
export interface TrustedFetchResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  /** UTF-8 response body. */
  readonly body: string
}

/** The native request shape (adds the exact host the client may reach). */
export interface NativeTrustedFetchRequest {
  readonly url: string
  readonly method: string
  readonly headers: Record<string, string>
  readonly body?: string | null
  readonly trustedHost: string
  readonly timeoutMs?: number | null
}

/** Options for opening one native trusted WebSocket. */
export interface TrustedWsConnectOptions {
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  readonly protocols?: readonly string[]
  /** Kept for caller intent; the host is re-derived from `url` for the native call. */
  readonly trustHostCertificate?: boolean
}

/** The native WebSocket open shape (adds the caller-chosen socket id and host). */
export interface NativeTrustedWsOpenRequest {
  readonly socketId: string
  readonly url: string
  readonly trustedHost: string
  readonly headers?: Record<string, string> | null
}

/** One normalized WebSocket event. */
export type TrustedWsEvent =
  | { readonly type: 'open'; readonly socketId: string }
  | {
      readonly type: 'message'
      readonly socketId: string
      readonly data: string
      readonly binary: boolean
    }
  | {
      readonly type: 'closed'
      readonly socketId: string
      readonly code: number
      readonly reason: string
    }
  | { readonly type: 'error'; readonly socketId: string; readonly message: string }

/** One native socket's public handle. */
export interface TrustedWebSocket {
  readonly id: string
  send(data: string): Promise<void>
  close(code?: number, reason?: string): Promise<void>
  subscribe(listener: (event: TrustedWsEvent) => void): () => void
}

/** A removable native event subscription. */
export interface EventSubscription {
  remove(): void
}

/** One rich transient post the notification layer composes. */
export interface NotificationPost extends NotificationRequest {
  readonly target: NotificationTarget
  /** The Android channel id (mirrored on iOS as the row family). */
  readonly channel: 'turns' | 'pending'
  readonly channelName: string
  readonly channelDescription: string
  readonly priority: 'default' | 'high'
  readonly category: 'message' | 'reminder'
  /** Groups per host: `host:<backendId>`. */
  readonly groupKey: string
  /** The second identity axis, carrying the `backendId/sessionId[/pending]` key. */
  readonly tag: string
  /** The deterministic notification id (FNV-1a of the tag, int32-positive). */
  readonly id: number
}

/** One rich ongoing-work or promoted-done post the notification layer composes. */
export interface WorkNotificationPost extends WorkNotificationRequest {
  readonly target: NotificationTarget
  /** `working` for the silent ongoing row, `turns` for the promoted done row. */
  readonly channel: 'working' | 'turns'
  readonly channelName: string
  readonly channelDescription: string
  /** True while the session works or waits; false for the done notice. */
  readonly ongoing: boolean
  readonly priority: 'low' | 'default'
  readonly category: 'progress' | 'message'
  /** Groups per host: `host:<backendId>`. */
  readonly groupKey: string
  readonly tag: string
  readonly id: number
}

/** The native telemetry bootstrap shape. */
export interface TelemetryConfig {
  readonly enabled: boolean
  /** OTLP/HTTP collector base URL. */
  readonly endpoint: string
  readonly serviceName: string
  readonly serviceVersion: string
  /** Source commit stamped at build time. */
  readonly commit: string
  /** Source repository. */
  readonly repo: string
  readonly buildNumber: string
}

/** One raw `ApplicationExitInfo` record as the native module reports it. */
export interface NativeProcessExitReason {
  readonly timestamp: number
  readonly reason: number
  readonly description: string | null
  readonly importance: number
  readonly status: number
  readonly processName: string
  readonly pid: number
  readonly isOwnProcess: boolean
  readonly hasTrace: boolean
}

/**
 * The foreground-service seam the keep-alive coordinator drives.
 *
 * Production wires `hostCoreKeepAliveService`; a test injects its own object.
 */
export interface KeepAliveService {
  start(copy: KeepAliveNotificationCopy): Promise<void>
  stop(): Promise<void>
}

/** Raised when a native capability this call requires is not installed. */
export class DshBridgeUnavailableError extends Error {
  readonly code: string = 'ERR_DSH_BRIDGE_UNAVAILABLE'

  constructor(moduleName: string, capability?: string) {
    super(
      capability === undefined
        ? `native module "${moduleName}" is not available`
        : `native module "${moduleName}" does not implement ${capability}`,
    )
    this.name = 'DshBridgeUnavailableError'
  }
}

/**
 * Raised by the keep-alive service where no host implements the foreground
 * service (headless tests, a build without the channel).
 */
export class KeepAliveUnsupportedError extends DshBridgeUnavailableError {
  readonly code: string = 'ERR_KEEP_ALIVE_UNSUPPORTED'

  constructor(moduleName = 'DshHostCore') {
    super(moduleName, 'startKeepAlive')
    this.name = 'KeepAliveUnsupportedError'
  }
}

/**
 * Whether an error means the keep-alive capability does not exist here.
 *
 * Matches on the code as well as the class so a duplicated module instance (two
 * bundles in one test process) still classifies correctly.
 *
 * @param error - the caught value.
 * @returns true when the capability is absent.
 */
export function isKeepAliveUnsupportedError(error: unknown): boolean {
  return (
    error instanceof KeepAliveUnsupportedError ||
    (error instanceof Error &&
      (error.name === 'KeepAliveUnsupportedError' ||
        (error as { code?: unknown }).code === 'ERR_KEEP_ALIVE_UNSUPPORTED'))
  )
}

/**
 * The `DshHostCore` native module's surface.
 *
 * Event names and payloads are the native ones; `addListener` is the Expo
 * `EventEmitter` API every module instance carries.
 */
export interface DshHostCoreBridge {
  /** Expo event emitter; the wrappers subscribe to the module's named events. */
  addListener(
    eventName: string,
    listener: (payload: unknown) => void,
  ): EventSubscription | null | undefined

  // Keep-alive.
  startKeepAlive(copy: KeepAliveNotificationCopy): Promise<boolean>
  stopKeepAlive(): Promise<void>

  // System notifications.
  initializeNotifications(locale: NotificationLocale): Promise<NotificationTarget | null>
  updateNotificationLocale(locale: NotificationLocale): Promise<void>
  requestNotificationPermission(): Promise<boolean>
  getNotificationChannelHealth(): Promise<NotificationChannelHealth>
  openNotificationSettings(channelId?: string | null): Promise<boolean>
  openAppSettings(): Promise<boolean>
  postNotification(request: NotificationRequest): Promise<void>
  showWorkNotification(request: WorkNotificationRequest): Promise<void>
  cancelWorkNotification(backendId: string, sessionId: string): Promise<void>
  cancelPendingNotification(backendId: string, sessionId: string): Promise<void>

  // Network monitor.
  startNetworkMonitor(): Promise<void>
  stopNetworkMonitor(): Promise<void>

  // Exit diagnostics (ApplicationExitInfo on Android 11+; empty elsewhere).
  getLastExitReasons(): Promise<readonly NativeProcessExitReason[]>
  readExitTrace(timestampMs: number, pid: number): Promise<string | null>

  // Battery optimization exemption.
  getBatteryOptimizationStatus(): Promise<BatteryOptimizationStatus>
  requestIgnoreBatteryOptimizations(): Promise<boolean>

  // Per-host trusted TLS HTTP and WebSocket.
  trustedFetch(request: NativeTrustedFetchRequest): Promise<TrustedFetchResponse>
  trustedWsOpen(request: NativeTrustedWsOpenRequest): Promise<void>
  trustedWsSend(socketId: string, data: string): Promise<void>
  trustedWsClose(socketId: string, code?: number | null, reason?: string | null): Promise<void>

  // Legacy Flutter `backends.json` migration helper.
  readLegacyBackendsJson(): Promise<string | null>

  // OpenTelemetry native bridge.
  initializeTelemetry(config: TelemetryConfig): Promise<void>
  /** Synchronous and fire-and-forget; the native side never throws. */
  recordTelemetryEvent(
    name: string,
    level: string,
    message: string,
    attrs?: Record<string, unknown> | null,
  ): void
}

/** The `DshWebViewExt` native module's surface. */
export interface DshWebViewExtBridge {
  /** Replace the exact hostnames whose certificate the page may trust. */
  setTrustedHosts(hosts: string[]): Promise<void>
  /** Ask for the page's microphone/camera permission. */
  requestWebPermissions(permissions: WebPermission[]): Promise<WebPermissionOutcome>
  /** Re-scan the Activity's view tree and install/refresh the native hooks. */
  attachWebViewHooks(): Promise<void>
  /** Native event: a resource the user blocked permanently. */
  addListener(
    eventName: 'onWebPermissionBlocked',
    listener: (event: WebPermissionBlockedEvent) => void,
  ): EventSubscription | null | undefined
  /** Native event: a download was enqueued or failed. */
  addListener(
    eventName: 'onDownloadEnqueued' | 'onDownloadFailed',
    listener: (event: WebDownloadEvent) => void,
  ): EventSubscription | null | undefined
}
