/**
 * The `DshWebViewExt` bridge — the per-host TLS trust set the WebView client
 * applies, the page's microphone/camera permission asks, the native hook
 * refresh, and the "permission blocked forever" event.
 *
 * The native module's own surface uses `CommonJS`-style `requireNativeModule`
 * because it is the app's own module; this wrapper loads it optionally instead,
 * so a JS-only test or a web bundle keeps working. A missing module answers the
 * documented no-op: the page keeps strict system TLS validation, a permission
 * ask returns `unavailable`, and `attachWebViewHooks` does nothing.
 */

import { requireOptionalNativeModule } from 'expo'

import type {
  DshWebViewExtBridge,
  EventSubscription,
  WebDownloadEvent,
  WebPermission,
  WebPermissionBlockedEvent,
  WebPermissionOutcome,
} from './contracts'

/** The Expo module name the Android/iOS implementations register. */
export const kDshWebViewExtModuleName = 'DshWebViewExt'

/** The native event a permanently blocked permission arrives on. */
export const kWebPermissionBlockedEvent = 'onWebPermissionBlocked'

/** The native events a page download reports on. */
export const kDownloadEnqueuedEvent = 'onDownloadEnqueued'
export const kDownloadFailedEvent = 'onDownloadFailed'

/** The page permissions the native module accepts. */
const kWebPermissions: readonly WebPermission[] = ['microphone', 'camera']

/** Outcomes the bridge contract accepts; anything else reads as unavailable. */
const kPermissionOutcomes: readonly WebPermissionOutcome[] = [
  'granted',
  'denied',
  'permanentlyDenied',
  'unavailable',
]

let cachedBridge: DshWebViewExtBridge | null | undefined
let bridgeOverride: DshWebViewExtBridge | null | undefined

/**
 * The `DshWebViewExt` module, or null when this runtime does not provide it.
 *
 * Never throws; see the host-core bridge for the Vitest proxy caveat (validate
 * answers, do not feature-detect on `typeof`).
 */
export function getWebViewExtBridge(): DshWebViewExtBridge | null {
  if (bridgeOverride !== undefined) return bridgeOverride
  if (cachedBridge === undefined) cachedBridge = loadOptionalModule(kDshWebViewExtModuleName)
  return cachedBridge
}

/**
 * Replace the bridge for a test.
 *
 * @param bridge - the fake bridge, or null to force the absent-module path.
 */
export function setWebViewExtBridgeForTesting(bridge: DshWebViewExtBridge | null): void {
  bridgeOverride = bridge
  cachedBridge = undefined
}

/** Drop a test override and re-read the real module on the next call. */
export function resetWebViewExtBridgeForTesting(): void {
  bridgeOverride = undefined
  cachedBridge = undefined
}

/**
 * Load one optional Expo module.
 *
 * @param name - the native module name.
 * @returns the module handle, or null.
 */
function loadOptionalModule(name: string): DshWebViewExtBridge | null {
  try {
    const loaded = requireOptionalNativeModule<Record<string, unknown>>(name)
    if (loaded === null || loaded === undefined) return null
    return loaded as unknown as DshWebViewExtBridge
  } catch {
    return null
  }
}

/** Whether the native bridge is present. */
export function isWebViewExtAvailable(): boolean {
  return getWebViewExtBridge() !== null
}

/**
 * Replace the exact hostnames whose certificate the WebView client may trust.
 *
 * The whole set is replaced on every call, so removing a host revokes its
 * override on the next reconcile. Hosts are hostnames (not URLs); the native
 * side normalizes case/root-dot/brackets and persists the set.
 *
 * @param hosts - hostnames the user explicitly opted into.
 */
export async function setTrustedHosts(hosts: readonly string[]): Promise<void> {
  const bridge = getWebViewExtBridge()
  if (bridge === null || typeof bridge.setTrustedHosts !== 'function') return
  try {
    await bridge.setTrustedHosts([...new Set(hosts)])
  } catch {
    // Strict validation stays in force when the override cannot be applied.
  }
}

/**
 * Ask the platform for the page's microphone and/or camera permission.
 *
 * The native side serializes asks and reports `permanentlyDenied` separately
 * from a plain denial, which is what lets the shell point at app settings
 * instead of re-prompting forever.
 *
 * @param permissions - the resources the page is asking for.
 * @returns the combined outcome; `unavailable` when no bridge exists.
 */
export async function requestWebPermissions(
  permissions: readonly WebPermission[],
): Promise<WebPermissionOutcome> {
  const bridge = getWebViewExtBridge()
  if (bridge === null || typeof bridge.requestWebPermissions !== 'function') return 'unavailable'
  const wanted: WebPermission[] = []
  for (const permission of permissions) {
    if (!isWebPermission(permission)) continue
    if (!wanted.includes(permission)) wanted.push(permission)
  }
  try {
    const outcome = await bridge.requestWebPermissions(wanted)
    if (typeof outcome === 'string' && isWebPermissionOutcome(outcome)) return outcome
    return 'unavailable'
  } catch {
    return 'unavailable'
  }
}

/**
 * Re-scan the current Activity's view tree and install/refresh the native hooks.
 *
 * The module also wraps a WebView when it mounts; this call closes the window
 * where a page loads before its host Activity finished mounting, so the shell
 * calls it at startup and after a page mounts.
 */
export async function attachWebViewHooks(): Promise<void> {
  const bridge = getWebViewExtBridge()
  if (bridge === null || typeof bridge.attachWebViewHooks !== 'function') return
  try {
    await bridge.attachWebViewHooks()
  } catch {
    // The module also hooks mounts; a failed refresh costs no functionality.
  }
}

/**
 * Listen for a permission the user blocked permanently.
 *
 * @param listener - receives the blocked resource.
 * @returns an unsubscribe function; no-op when the bridge is absent.
 */
export function subscribeWebPermissionBlocked(
  listener: (resource: WebPermission) => void,
): () => void {
  const bridge = getWebViewExtBridge()
  if (bridge === null || typeof bridge.addListener !== 'function') return () => undefined
  try {
    const subscription: EventSubscription | null | undefined = bridge.addListener(
      kWebPermissionBlockedEvent,
      (event: WebPermissionBlockedEvent) => {
        const resource = event?.resource
        if (isWebPermission(resource)) listener(resource)
      },
    )
    if (subscription === null || subscription === undefined) return () => undefined
    if (typeof subscription.remove !== 'function') return () => undefined
    let removed = false
    return () => {
      if (removed) return
      removed = true
      try {
        subscription.remove()
      } catch {
        // Already released.
      }
    }
  } catch {
    return () => undefined
  }
}

/** The download notifications a surface can observe. */
export interface WebDownloadHandlers {
  /** A download was handed to the platform's download manager. */
  readonly onEnqueued?: (event: WebDownloadEvent) => void
  /** A download failed; `location` carries the failure message. */
  readonly onFailed?: (event: WebDownloadEvent) => void
}

/**
 * Listen for the page's download events.
 *
 * Both handlers are optional: a caller that only surfaces failures registers
 * one native listener. Payloads are validated before delivery, so a foreign or
 * malformed native event is dropped instead of reaching the surface.
 *
 * @param handlers - the per-event callbacks.
 * @returns an idempotent unsubscribe function; no-op when the bridge is absent.
 */
export function subscribeWebDownloadEvents(handlers: WebDownloadHandlers): () => void {
  const bridge = getWebViewExtBridge()
  if (bridge === null || typeof bridge.addListener !== 'function') return () => undefined
  const unsubscribes: Array<() => void> = []

  const listen = (
    eventName: 'onDownloadEnqueued' | 'onDownloadFailed',
    handler: ((event: WebDownloadEvent) => void) | undefined,
  ): void => {
    if (handler === undefined) return
    try {
      const subscription = bridge.addListener(eventName, (event) => {
        const download = parseWebDownloadEvent(event)
        if (download !== null) handler(download)
      })
      if (subscription === null || subscription === undefined) return
      if (typeof subscription.remove !== 'function') return
      let removed = false
      unsubscribes.push(() => {
        if (removed) return
        removed = true
        try {
          subscription.remove()
        } catch {
          // Already released.
        }
      })
    } catch {
      // One failed registration must not take the other event down.
    }
  }

  listen(kDownloadEnqueuedEvent, handlers.onEnqueued)
  listen(kDownloadFailedEvent, handlers.onFailed)

  let removed = false
  return () => {
    if (removed) return
    removed = true
    for (const unsubscribe of unsubscribes.splice(0, unsubscribes.length)) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
  }
}

/**
 * Decode one native download payload.
 *
 * @param payload - the raw event.
 * @returns the validated event, or null for a malformed/foreign payload.
 */
function parseWebDownloadEvent(payload: unknown): WebDownloadEvent | null {
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as Record<string, unknown>
  const url = record.url
  const fileName = record.fileName
  const location = record.location
  if (typeof url !== 'string' || url === '') return null
  if (typeof fileName !== 'string') return null
  if (typeof location !== 'string') return null
  return { url, fileName, location }
}

/**
 * Whether one value is a permission the native module accepts.
 *
 * @param value - the candidate.
 * @returns true for `microphone` or `camera`.
 */
export function isWebPermission(value: unknown): value is WebPermission {
  return typeof value === 'string' && (kWebPermissions as readonly string[]).includes(value)
}

/**
 * Whether one value is a contract outcome.
 *
 * @param value - the candidate.
 * @returns true for a known outcome.
 */
function isWebPermissionOutcome(value: string): value is WebPermissionOutcome {
  return (kPermissionOutcomes as readonly string[]).includes(value)
}
