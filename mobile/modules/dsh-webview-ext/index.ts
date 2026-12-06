/**
 * JS surface for the DSH WebView native extensions.
 *
 * The module exists because `react-native-webview` has no seam for two things the
 * DSH shell needs from its page: trusting one self-signed host the user opted
 * into, and telling `permanentlyDenied` apart from `denied` for microphone and
 * camera so the shell can point at app settings instead of re-prompting forever.
 * Both hooks are installed natively (see `android/` and `ios/`); this file is
 * only the typed bridge.
 *
 * The module is requested optionally, like `modules/dsh-host-core`: the app
 * loads it in production and in development builds, while unit tests and the web
 * bundle run without a native side. Importing this file therefore never throws,
 * and every helper treats `null` as "native unavailable" - policy calls become
 * no-ops and permission asks answer `unavailable` instead of crashing a call
 * site that cannot know the platform.
 *
 * `setTrustedHosts` is exact-host - a hostname is either trusted or not, and a
 * certificate error for any other host is still cancelled. `attachWebViewHooks`
 * is idempotent: the module re-wraps every mounted `RNCWebView`'s client, chrome
 * client and download listener, so call it after a page mounts as well as at
 * startup.
 */
import { requireOptionalNativeModule, type EventSubscription } from 'expo'

/** The page permissions the shell can ask Android for. */
export type WebPermission = 'microphone' | 'camera'

/**
 * The outcome of one runtime-permission ask.
 *
 * `permanentlyDenied` means Android will not show the dialog again; the only
 * path forward is the app's settings screen. `unavailable` means there was no
 * Activity to ask from, the platform cannot grant the permission at all, or the
 * native module is not present in this binary.
 */
export type WebPermissionOutcome = 'granted' | 'denied' | 'permanentlyDenied' | 'unavailable'

/** Payload of `onWebPermissionBlocked`. */
export interface WebPermissionBlockedEvent {
  resource: WebPermission
}

/** Payload of `onDownloadEnqueued` and `onDownloadFailed`. */
export interface WebDownloadEvent {
  url: string
  fileName: string
  /** Human-readable destination, or the failure message for `onDownloadFailed`. */
  location: string
}

/** The native module, registered by `expo-module.config.json`. */
interface DshWebViewExtNativeModule {
  setTrustedHosts(hosts: string[]): Promise<void>
  requestWebPermissions(permissions: WebPermission[]): Promise<WebPermissionOutcome>
  attachWebViewHooks(): Promise<void>
  addListener(
    eventName: 'onWebPermissionBlocked',
    listener: (event: WebPermissionBlockedEvent) => void,
  ): EventSubscription
  addListener(
    eventName: 'onDownloadEnqueued' | 'onDownloadFailed',
    listener: (event: WebDownloadEvent) => void,
  ): EventSubscription
}

/**
 * The native module, or `null` when this binary does not carry it.
 *
 * Never `requireNativeModule`: a missing module is a supported state (tests, web,
 * an OTA bundle ahead of its native build), not a startup error.
 */
const nativeModule: DshWebViewExtNativeModule | null =
  requireOptionalNativeModule<DshWebViewExtNativeModule>('DshWebViewExt')

/** Whether the native WebView extensions are present in this binary. */
export function isDshWebViewExtAvailable(): boolean {
  return nativeModule !== null
}

/**
 * Replace the exact hostnames whose certificate the page may trust.
 *
 * Hostnames are normalized natively (a full URL is reduced to its host, case is
 * folded), and the native copy is persisted so a WebView restored before JS runs
 * still applies the decision. A binary without the module has no hooks to
 * configure, so this is a no-op there.
 * @param hosts - hostnames, not URLs, the user explicitly opted into.
 */
export async function setTrustedHosts(hosts: readonly string[]): Promise<void> {
  if (nativeModule === null) {
    return
  }
  await nativeModule.setTrustedHosts([...hosts])
}

/**
 * Ask the platform for the page's microphone/camera permission.
 *
 * Asks are serialized natively and re-checked when they reach the front of the
 * queue; the answer distinguishes a plain refusal from Android's permanent one.
 * @param permissions - the resources the page is asking for.
 * @returns the combined outcome for the whole ask, or `unavailable` when no
 * native module can answer.
 */
export function requestWebPermissions(
  permissions: readonly WebPermission[],
): Promise<WebPermissionOutcome> {
  if (nativeModule === null) {
    return Promise.resolve('unavailable')
  }
  return nativeModule.requestWebPermissions([...permissions])
}

/**
 * Re-scan the current Activity's view tree and install/refresh the native hooks.
 *
 * New `RNCWebView`s are also wrapped when they mount, but calling this right
 * after a page mounts (and at startup) closes the window where a page loads
 * before its host Activity has finished mounting.
 */
export async function attachWebViewHooks(): Promise<void> {
  if (nativeModule === null) {
    return
  }
  await nativeModule.attachWebViewHooks()
}

/**
 * Listen for a permission the user blocked for good.
 *
 * The shell's microphone banner uses this to offer app settings instead of a
 * prompt Android will silently refuse.
 * @param listener - called once per blocked resource.
 * @returns the subscription, or `null` when the native module is absent (a
 * caller that stores no subscription must not crash on `null`).
 */
export function addWebPermissionBlockedListener(
  listener: (event: WebPermissionBlockedEvent) => void,
): EventSubscription | null {
  return nativeModule?.addListener('onWebPermissionBlocked', listener) ?? null
}

/**
 * Listen for a page download reaching the system download manager.
 * @param listener - called with the enqueue/failure payload.
 * @returns the subscription, or `null` when the native module is absent.
 */
export function addWebDownloadListener(
  listener: (event: WebDownloadEvent) => void,
): EventSubscription | null {
  if (nativeModule === null) {
    return null
  }
  const enqueued = nativeModule.addListener('onDownloadEnqueued', listener)
  const failed = nativeModule.addListener('onDownloadFailed', listener)
  return {
    remove(): void {
      enqueued.remove()
      failed.remove()
    },
  }
}
