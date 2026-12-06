/**
 * The `DshHostCore` bridge — notifications, the foreground keep-alive service,
 * network availability, process-exit diagnostics, telemetry, the battery
 * optimization exemption and the trusted native transport.
 *
 * Every call below uses the native module's own method names and argument
 * shapes (see `contracts.ts` and `modules/dsh-host-core/`), so an installed
 * Android/iOS build actually executes the Kotlin/Swift function. The wrappers
 * add the app's conveniences — localized copy, a domain `ProcessExitReason`, a
 * rich notification post — and answer a documented no-op when the module is
 * absent, which is a supported state (tests, web, an OTA bundle ahead of its
 * native build).
 *
 * The module is loaded lazily and cached; `setHostCoreBridgeForTesting` swaps it
 * for a fake, which is how the state and notification tests drive the platform
 * without a device.
 */

import { requireOptionalNativeModule } from 'expo'

import { kDshBuildConfig, type DshBuildConfig } from '../config'
import {
  exitReasonLevel,
  isAbnormalExit,
  isTraceTruncated,
  kProcessExitTypePrefix,
  newestUnreportedExit,
  parseProcessExitReason,
  processExitReasonName,
  renderableTrace,
  type ErrorLogEntry,
  type ErrorLogLevel,
  type ProcessExitReason,
} from '../domain'
import { notificationChannelsCopy } from '../notifications/notification-copy'
import {
  DshBridgeUnavailableError,
  KeepAliveUnsupportedError,
  kAssumedNotificationChannelHealth,
  type BatteryOptimizationStatus,
  type DshHostCoreBridge,
  type EventSubscription,
  type KeepAliveNotificationCopy,
  type KeepAliveService,
  type NotificationChannelHealth,
  type NotificationChannelsCopy,
  type NotificationPost,
  type NotificationTarget,
  type TelemetryConfig,
  type TrustedFetchRequest,
  type TrustedFetchResponse,
  type TrustedWebSocket,
  type TrustedWsConnectOptions,
  type TrustedWsEvent,
  type WorkNotificationPost,
} from './contracts'

/** The Expo module name the Android/iOS implementations register. */
export const kDshHostCoreModuleName = 'DshHostCore'

/** Deadline for one process-exit trace read. */
export const kExitTraceTimeoutMs = 3000

/** The native event a notification tap arrives on. */
export const kNotificationTargetEvent = 'onNotificationTarget'

/** The native event the default network returning arrives on. */
export const kNetworkAvailableEvent = 'onNetworkAvailable'

/** The four native WebSocket events. */
export const kTrustedWsOpenEvent = 'onTrustedWsOpen'
export const kTrustedWsMessageEvent = 'onTrustedWsMessage'
export const kTrustedWsErrorEvent = 'onTrustedWsError'
export const kTrustedWsCloseEvent = 'onTrustedWsClose'

/** Placeholder unsubscribe the wrappers return when the bridge is absent. */
const kNoSubscription = (): void => {}

let cachedBridge: DshHostCoreBridge | null | undefined
let bridgeOverride: DshHostCoreBridge | null | undefined

/** How many live `subscribeNetworkAvailable` listeners share the monitor. */
let networkSubscriberCount = 0

/** Monotone suffix for JS-generated trusted socket ids. */
let trustedSocketSequence = 0

/**
 * The `DshHostCore` module, or null when this runtime does not provide it.
 *
 * Never throws: an import-time native failure becomes null, which every wrapper
 * treats as "no-op". Vitest's Expo shim may hand back a proxy object whose
 * unknown methods answer `undefined`; callers validate results instead of
 * feature-detecting on `typeof`.
 */
export function getHostCoreBridge(): DshHostCoreBridge | null {
  if (bridgeOverride !== undefined) return bridgeOverride
  if (cachedBridge === undefined) cachedBridge = loadOptionalModule(kDshHostCoreModuleName)
  return cachedBridge
}

/**
 * Replace the bridge for a test.
 *
 * @param bridge - the fake bridge, or null to force the absent-module path.
 */
export function setHostCoreBridgeForTesting(bridge: DshHostCoreBridge | null): void {
  bridgeOverride = bridge
  cachedBridge = undefined
  networkSubscriberCount = 0
}

/** Drop a test override and re-read the real module on the next call. */
export function resetHostCoreBridgeForTesting(): void {
  bridgeOverride = undefined
  cachedBridge = undefined
  networkSubscriberCount = 0
}

/**
 * Load one optional Expo module.
 *
 * @param name - the native module name.
 * @returns the module handle, or null.
 */
function loadOptionalModule(name: string): DshHostCoreBridge | null {
  try {
    const loaded = requireOptionalNativeModule<Record<string, unknown>>(name)
    if (loaded === null || loaded === undefined) return null
    return loaded as unknown as DshHostCoreBridge
  } catch {
    return null
  }
}

/** Whether the native bridge is present. */
export function isHostCoreAvailable(): boolean {
  return getHostCoreBridge() !== null
}

/**
 * Normalize a native subscription, distinguishing "no subscription" from a
 * working no-op.
 *
 * @param subscription - the native object, or an empty answer.
 * @returns the unsubscribe function, or null when the native side answered
 *   nothing usable.
 */
function tryNormalizeSubscription(
  subscription: EventSubscription | null | undefined,
): (() => void) | null {
  if (subscription === null || subscription === undefined) return null
  if (typeof subscription.remove !== 'function') return null
  let removed = false
  return () => {
    if (removed) return
    removed = true
    try {
      subscription.remove()
    } catch {
      // A subscription that already went away is not an error.
    }
  }
}

/**
 * Register one native event listener on the module's emitter.
 *
 * @param bridge - the host-core module.
 * @param eventName - a native event name.
 * @param handler - receives the raw payload.
 * @returns the unsubscribe function, or null when the module cannot subscribe.
 */
function addBridgeListener(
  bridge: DshHostCoreBridge,
  eventName: string,
  handler: (payload: unknown) => void,
): (() => void) | null {
  if (typeof bridge.addListener !== 'function') return null
  try {
    return tryNormalizeSubscription(bridge.addListener(eventName, handler))
  } catch {
    return null
  }
}

/** Narrow one unknown payload to a record without asserting its fields. */
function asRecord(payload: unknown): Record<string, unknown> | null {
  if (typeof payload !== 'object' || payload === null) return null
  return payload as Record<string, unknown>
}

/**
 * Decode one native notification target event.
 *
 * @param payload - the native `{ backendId, sessionId }` payload.
 * @returns the target, or null for a foreign/legacy payload.
 */
export function parseNotificationTarget(payload: unknown): NotificationTarget | null {
  const record = asRecord(payload)
  if (record === null) return null
  const backendId = record.backendId
  const sessionId = record.sessionId
  if (typeof backendId !== 'string' || typeof sessionId !== 'string') return null
  return { backendId, sessionId }
}

/**
 * Initialize the native notification center and return the tap that launched
 * this process.
 *
 * The native method creates the three channels with the current locale's copy
 * and answers the cold-start target exactly once; a warm tap arrives later on
 * `onNotificationTarget`.
 *
 * @param copy - the localized channel metadata; defaults to the active locale.
 * @returns the cold-start target, or null for a plain launch/absent module.
 */
export async function initializePlatformNotifications(
  copy: NotificationChannelsCopy = notificationChannelsCopy(),
): Promise<NotificationTarget | null> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.initializeNotifications !== 'function') return null
  try {
    const target = await bridge.initializeNotifications(copy)
    return typeof target === 'object' && target !== null ? parseNotificationTarget(target) : null
  } catch {
    return null
  }
}

/**
 * Subscribe to notification taps (warm taps; the cold-start target is the
 * return value of {@link initializePlatformNotifications}).
 *
 * @param listener - receives each decoded navigation target.
 * @returns an unsubscribe function; no-op when the bridge is absent.
 */
export function subscribeNotificationTargets(
  listener: (target: NotificationTarget) => void,
): () => void {
  const bridge = getHostCoreBridge()
  if (bridge === null) return kNoSubscription
  const unsubscribe = addBridgeListener(bridge, kNotificationTargetEvent, (payload) => {
    const target = parseNotificationTarget(payload)
    if (target !== null) listener(target)
  })
  return unsubscribe ?? kNoSubscription
}

/**
 * Subscribe to "the default network is available" hints.
 *
 * The native monitor is refcounted: the first listener starts it, the last
 * unsubscribe stops it, so the platform callback never outlives its consumer.
 *
 * @param listener - receives the positive availability hint.
 * @returns an unsubscribe function; no-op when the bridge is absent.
 */
export function subscribeNetworkAvailable(
  listener: (available: boolean) => void,
): () => void {
  const bridge = getHostCoreBridge()
  if (bridge === null) return kNoSubscription
  const unsubscribe = addBridgeListener(bridge, kNetworkAvailableEvent, () => {
    listener(true)
  })
  if (unsubscribe === null) return kNoSubscription

  networkSubscriberCount += 1
  if (networkSubscriberCount === 1) void setNetworkMonitor(bridge, true)

  let active = true
  return () => {
    if (!active) return
    active = false
    unsubscribe()
    networkSubscriberCount = Math.max(0, networkSubscriberCount - 1)
    if (networkSubscriberCount === 0) void setNetworkMonitor(bridge, false)
  }
}

/** Starts or stops the native network monitor, swallowing a failure. */
async function setNetworkMonitor(bridge: DshHostCoreBridge, start: boolean): Promise<void> {
  try {
    if (start) {
      if (typeof bridge.startNetworkMonitor === 'function') await bridge.startNetworkMonitor()
    } else if (typeof bridge.stopNetworkMonitor === 'function') {
      await bridge.stopNetworkMonitor()
    }
  } catch {
    // A missing hint costs one reconnect on the next generation loss.
  }
}

/**
 * Read the legacy Flutter `backends.json` for one-time migration.
 *
 * @returns the document text, or null when the file is absent or unreadable.
 */
export async function readLegacyBackendsJson(): Promise<string | null> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.readLegacyBackendsJson !== 'function') return null
  try {
    const raw = await bridge.readLegacyBackendsJson()
    if (typeof raw !== 'string' || raw.trim() === '') return null
    return raw
  } catch {
    return null
  }
}

/**
 * Read Android's actual per-channel notification health.
 *
 * @returns the platform answer, defaulting to "everything can post".
 */
export async function notificationChannelHealth(): Promise<NotificationChannelHealth> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.getNotificationChannelHealth !== 'function') {
    return kAssumedNotificationChannelHealth
  }
  try {
    const health = await bridge.getNotificationChannelHealth()
    if (typeof health !== 'object' || health === null) return kAssumedNotificationChannelHealth
    return {
      appEnabled: health.appEnabled !== false,
      replies: health.replies !== false,
      attention: health.attention !== false,
    }
  } catch {
    return kAssumedNotificationChannelHealth
  }
}

/**
 * Whether the app may post notifications; read from the platform's own health
 * report rather than a second native call.
 *
 * @returns the app-level switch, defaulting to enabled.
 */
export async function areNotificationsEnabled(): Promise<boolean> {
  return (await notificationChannelHealth()).appEnabled
}

/**
 * Spend the one system notification-permission ask.
 *
 * A missing bridge answers true: there is no permission concept to deny, and a
 * headless host must not disable the notification path it cannot ask about.
 *
 * @returns whether the permission is granted.
 */
export async function requestNotificationPermission(): Promise<boolean> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.requestNotificationPermission !== 'function') return true
  try {
    const granted = await bridge.requestNotificationPermission()
    return typeof granted === 'boolean' ? granted : true
  } catch {
    return false
  }
}

/**
 * Post one transient OS notification; a failure is swallowed (a notification
 * never breaks the surface that raised it).
 *
 * @param post - the fully resolved post.
 */
export async function showNotification(post: NotificationPost): Promise<void> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.postNotification !== 'function') return
  try {
    await bridge.postNotification({
      kind: post.kind,
      backendId: post.target.backendId,
      sessionId: post.target.sessionId,
      title: post.title,
      body: post.body,
    })
  } catch {
    // Swallowed: notifications are best-effort.
  }
}

/**
 * Post or update one ongoing/done OS notification.
 *
 * @param post - the fully resolved post.
 */
export async function showWorkNotification(post: WorkNotificationPost): Promise<void> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.showWorkNotification !== 'function') return
  try {
    await bridge.showWorkNotification({
      backendId: post.target.backendId,
      sessionId: post.target.sessionId,
      title: post.title,
      body: post.body,
      state: post.state,
    })
  } catch {
    // Swallowed: notifications are best-effort.
  }
}

/**
 * Cancel one session's ongoing/done row.
 *
 * @param backendId - the backend that owns the session.
 * @param sessionId - the session identity.
 */
export async function cancelWorkNotification(
  backendId: string,
  sessionId: string,
): Promise<void> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.cancelWorkNotification !== 'function') return
  try {
    await bridge.cancelWorkNotification(backendId, sessionId)
  } catch {
    // Swallowed: notifications are best-effort.
  }
}

/**
 * Cancel one session's pending-interaction row.
 *
 * @param backendId - the backend that owns the session.
 * @param sessionId - the session identity.
 */
export async function cancelPendingNotification(
  backendId: string,
  sessionId: string,
): Promise<void> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.cancelPendingNotification !== 'function') return
  try {
    await bridge.cancelPendingNotification(backendId, sessionId)
  } catch {
    // Swallowed: notifications are best-effort.
  }
}

/**
 * Re-create the Android channels with the current locale's copy (the ids and
 * importance stay; only the user-facing name/description change).
 *
 * @param copy - the localized channel metadata.
 */
export async function syncNotificationChannels(copy: NotificationChannelsCopy): Promise<void> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.updateNotificationLocale !== 'function') return
  try {
    await bridge.updateNotificationLocale(copy)
  } catch {
    // Swallowed: channel metadata is best-effort.
  }
}

/**
 * Open the system notification settings for the app or one channel.
 *
 * @param channelId - the channel to scope the page to, when supported.
 * @returns true when the platform opened a settings activity.
 */
export async function openNotificationSettings(channelId?: string): Promise<boolean> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.openNotificationSettings !== 'function') return false
  try {
    const opened = await bridge.openNotificationSettings(channelId ?? null)
    return opened === true
  } catch {
    return false
  }
}

/**
 * Open this app's system settings page.
 *
 * @returns true when the platform opened a settings activity.
 */
export async function openAppSettings(): Promise<boolean> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.openAppSettings !== 'function') return false
  try {
    const opened = await bridge.openAppSettings()
    return opened === true
  } catch {
    return false
  }
}

/**
 * Read the app's historical process exits, newest first.
 *
 * @returns the decoded exits; empty when the platform cannot report them.
 */
export async function readProcessExitReasons(): Promise<ProcessExitReason[]> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.getLastExitReasons !== 'function') return []
  try {
    const raw = await bridge.getLastExitReasons()
    if (!Array.isArray(raw)) return []
    const reasons: ProcessExitReason[] = []
    for (const item of raw) {
      const parsed = parseProcessExitReason(item)
      if (parsed !== null) reasons.push(parsed)
    }
    return reasons
  } catch {
    return []
  }
}

/**
 * The native name for the exit-history read, kept as an alias so call sites can
 * use one vocabulary.
 */
export const getLastExitReasons = readProcessExitReasons

/**
 * The bounded system trace belonging to one exit record, or null.
 *
 * The platform answers only while the exit record is still in its history, and
 * only with the trace blocks that belong to this app's process, capped at 64
 * KiB. The trace is optional diagnostic evidence, so a null answer leaves the
 * recorded exit unchanged.
 *
 * @param timestampMs - the exit's wall-clock milliseconds.
 * @param pid - the dead process's pid.
 * @param timeoutMs - deadline so a stalled platform worker cannot suppress the
 *   record itself; defaults to {@link kExitTraceTimeoutMs}.
 * @returns the trace, or null.
 */
export async function readExitTrace(
  timestampMs: number,
  pid: number,
  timeoutMs: number = kExitTraceTimeoutMs,
): Promise<string | null> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.readExitTrace !== 'function') return null
  try {
    const answer = await withTimeout(bridge.readExitTrace(timestampMs, pid), timeoutMs, null)
    if (typeof answer !== 'string' || answer.trim() === '') return null
    return answer
  } catch {
    return null
  }
}

/**
 * Read the trace for one candidate exit, honoring the record's own evidence
 * flags.
 *
 * A record without a readable stream, a foreign process record, or a missing
 * pid has no trace to read; the native read is skipped entirely.
 */
async function readTraceForExit(
  exit: ProcessExitReason,
  timeoutMs: number = kExitTraceTimeoutMs,
): Promise<string | null> {
  if (!exit.hasTrace || !exit.isOwnProcess) return null
  const pid = exit.pid
  if (pid === null) return null
  return readExitTrace(exit.timestamp, pid, timeoutMs)
}

/** Resolves with `fallback` when `promise` settles later than `timeoutMs`. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback)
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(fallback)
      },
    )
  })
}

/** The diagnostics sink {@link recordProcessExitReasons} writes through. */
export interface ProcessExitSink {
  /** The collector's current entries, including the ones restored from disk. */
  readonly entries: readonly ErrorLogEntry[]
  /** The previous process's operation ring, oldest first. */
  readonly previousOperations: readonly string[]
  /** Appends one breadcrumb line. */
  addBreadcrumb(message: string, level?: ErrorLogLevel): void
  /** Records one process-exit entry. */
  captureError(
    message: string,
    options: {
      readonly level: ErrorLogLevel
      readonly type: string
      readonly context: Readonly<Record<string, unknown>>
      readonly trace: string | null
      readonly previousOperations: readonly string[]
    },
  ): void
}

/** Options for {@link recordProcessExitReasons}. */
export interface RecordProcessExitOptions {
  /** Deadline for the trace read; defaults to {@link kExitTraceTimeoutMs}. */
  readonly traceTimeoutMs?: number
}

/**
 * Records the newest abnormal exit from the previous run, at most once.
 *
 * Called after the collector has restored its persisted entries and previous
 * operations, so the dedupe compares against what the last launch wrote. A
 * deliberate stop produces nothing; an abnormal exit becomes an entry of type
 * `process-exit:<name>` carrying the platform's own description and identity,
 * plus a breadcrumb for later errors. A null trace leaves the record exactly as
 * a build without trace capture would write it. Best-effort: any failure leaves
 * the app starting unchanged.
 *
 * @param sink - the error-log collector surface.
 * @param options - trace deadline override.
 * @returns the exit that was recorded, or null when there was nothing new.
 */
export async function recordProcessExitReasons(
  sink: ProcessExitSink,
  options: RecordProcessExitOptions = {},
): Promise<ProcessExitReason | null> {
  try {
    const reasons = await readProcessExitReasons()
    const exit = newestUnreportedExit(reasons, sink.entries)
    if (exit === null) return null

    const name = processExitReasonName(exit.reason)
    const level = exitReasonLevel(exit.reason)
    const description = (exit.description ?? '').trim()
    const trace = renderableTraceOrNull(
      await readTraceForExit(exit, options.traceTimeoutMs ?? kExitTraceTimeoutMs),
    )
    const previousOperations = [...sink.previousOperations]
    sink.addBreadcrumb(`Previous run: process exit ${name} (reason ${exit.reason})`, level)
    sink.captureError(
      description === ''
        ? `Previous process exit: ${name}`
        : `Previous process exit: ${name} — ${description}`,
      {
        level,
        type: `${kProcessExitTypePrefix}${name}`,
        context: buildProcessExitContext(exit, name, description, trace, previousOperations),
        trace,
        previousOperations,
      },
    )
    return exit
  } catch {
    // Best-effort diagnostics: attribution failure never breaks startup.
    return null
  }
}

/** The form of a trace the log stores: null when absent, else bounded. */
function renderableTraceOrNull(trace: string | null): string | null {
  if (trace === null || trace.trim() === '') return null
  return renderableTrace(trace)
}

/** The entry context for one exit, matching the Flutter record's fields. */
function buildProcessExitContext(
  exit: ProcessExitReason,
  name: string,
  description: string,
  trace: string | null,
  previousOperations: readonly string[],
): Record<string, unknown> {
  const context: Record<string, unknown> = {
    exitTimestamp: new Date(exit.timestamp).toISOString(),
    reason: exit.reason,
    reasonName: name,
  }
  if (description !== '') context.description = description
  context.importance = exit.importance
  context.status = exit.status
  if (exit.processName !== null) context.processName = exit.processName
  if (trace !== null) {
    context.traceChars = trace.length
    context.traceTruncated = isTraceTruncated(trace)
  }
  if (previousOperations.length > 0) context.previousOperationsCount = previousOperations.length
  return context
}

/**
 * Whether one exit record would be attributed (exported for tests and the exit
 * diagnostics surface).
 *
 * @param exit - the record.
 * @returns true for an abnormal own-process exit.
 */
export function shouldAttributeExit(exit: ProcessExitReason): boolean {
  return exit.isOwnProcess && isAbnormalExit(exit)
}

/**
 * Bring up the native debug telemetry reporter from the build config.
 *
 * Telemetry is opt-in: a build that did not set `DSH_TELEMETRY_ENABLED` never
 * calls the platform, and a missing native reporter is not an error.
 *
 * @param config - the build config; defaults to the app's own.
 * @returns true when the native reporter accepted the settings.
 */
export async function initializeTelemetryFromConfig(
  config: DshBuildConfig = kDshBuildConfig,
): Promise<boolean> {
  if (!config.telemetryEnabled) return false
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.initializeTelemetry !== 'function') return false
  const settings: TelemetryConfig = {
    enabled: true,
    endpoint: config.debugOtlpUrl,
    serviceName: 'dsh-android',
    serviceVersion: config.appVersion,
    commit: config.sourceCommit,
    repo: config.sourceRepo,
    buildNumber: config.buildNumber,
  }
  try {
    await bridge.initializeTelemetry(settings)
    return true
  } catch {
    return false
  }
}

/**
 * Record one structured telemetry event on the native reporter.
 *
 * Synchronous and best-effort by contract: the native side enqueues on a
 * worker and never throws, and a build without the reporter is a no-op.
 *
 * @param name - the event name (`app.start`, `notification.post`, …).
 * @param level - the log level (`info`, `warn`, `error`).
 * @param message - the human-readable line.
 * @param attrs - optional attributes.
 */
export function recordTelemetryEvent(
  name: string,
  level: string,
  message: string,
  attrs?: Record<string, unknown>,
): void {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.recordTelemetryEvent !== 'function') return
  try {
    bridge.recordTelemetryEvent(name, level, message, attrs ?? null)
  } catch {
    // Diagnostics must never break the caller.
  }
}

/**
 * Read the battery-optimization standing without throwing.
 *
 * @returns the status the platform reports; `unsupported` on failure or an
 *   absent bridge.
 */
export async function getBatteryOptimizationStatus(): Promise<BatteryOptimizationStatus> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.getBatteryOptimizationStatus !== 'function') {
    return 'unsupported'
  }
  try {
    const status = await bridge.getBatteryOptimizationStatus()
    if (status === 'exempt' || status === 'notExempt' || status === 'unsupported') return status
    return 'unsupported'
  } catch {
    return 'unsupported'
  }
}

/** Alias kept for call sites that read the standing rather than fetch it. */
export const readBatteryOptimizationStatus = getBatteryOptimizationStatus

/**
 * Open the system's battery-exemption dialog.
 *
 * @returns true only when an activity resolved and was started.
 */
export async function requestIgnoreBatteryOptimizations(): Promise<boolean> {
  const bridge = getHostCoreBridge()
  if (bridge === null || typeof bridge.requestIgnoreBatteryOptimizations !== 'function') {
    return false
  }
  try {
    const started = await bridge.requestIgnoreBatteryOptimizations()
    return started === true
  } catch {
    return false
  }
}

/** Alias kept for the settings row's wording. */
export const requestBatteryOptimizationExemption = requestIgnoreBatteryOptimizations

/** The production keep-alive service over the native bridge. */
export const hostCoreKeepAliveService: KeepAliveService = {
  async start(copy: KeepAliveNotificationCopy): Promise<void> {
    const bridge = getHostCoreBridge()
    if (bridge === null || typeof bridge.startKeepAlive !== 'function') {
      throw new KeepAliveUnsupportedError()
    }
    try {
      // A `false` answer is the native side's best-effort "accepted, but the
      // platform granted no window" (iOS) — not a refusal to retry.
      await bridge.startKeepAlive(copy)
    } catch (error) {
      throw error instanceof Error ? error : new KeepAliveUnsupportedError()
    }
  },
  async stop(): Promise<void> {
    const bridge = getHostCoreBridge()
    if (bridge === null || typeof bridge.stopKeepAlive !== 'function') return
    await bridge.stopKeepAlive()
  },
}

/**
 * Execute one HTTP request through the native per-host trusted TLS client.
 *
 * The native side refuses a URL whose host differs from `trustedHost`, pins the
 * certificate to that exact name and never follows a redirect; this wrapper
 * derives the host from the URL so callers cannot forget it.
 *
 * @param request - the request to run.
 * @returns the validated response.
 * @throws {DshBridgeUnavailableError} when the native transport is absent or
 *   answers an unusable shape.
 */
export async function trustedFetch(request: TrustedFetchRequest): Promise<TrustedFetchResponse> {
  const bridge = requireHostCoreBridge('trustedFetch')
  const raw = await bridge.trustedFetch({
    url: request.url,
    method: request.method !== undefined && request.method.trim() !== '' ? request.method : 'GET',
    headers: request.headers === undefined ? {} : { ...request.headers },
    body: request.body ?? null,
    trustedHost: trustedHostOf(request.url),
    timeoutMs: request.timeoutMs ?? null,
  })
  if (typeof raw !== 'object' || raw === null) {
    throw new DshBridgeUnavailableError(kDshHostCoreModuleName, 'trustedFetch')
  }
  const status = (raw as { status?: unknown }).status
  const headers = (raw as { headers?: unknown }).headers
  const body = (raw as { body?: unknown }).body
  if (typeof status !== 'number' || typeof body !== 'string') {
    throw new DshBridgeUnavailableError(kDshHostCoreModuleName, 'trustedFetch')
  }
  return {
    status,
    headers: isStringRecord(headers) ? headers : {},
    body,
  }
}

/**
 * Open one native trusted WebSocket.
 *
 * A JS-generated socket id is registered before the native open resolves, so
 * the native side's `onTrustedWsOpen` (and any frame racing it) is buffered for
 * the first `subscribe` caller instead of lost.
 *
 * @param options - the connection options.
 * @returns the socket handle.
 * @throws {DshBridgeUnavailableError} when the native transport is absent.
 */
export async function connectTrustedWebSocket(
  options: TrustedWsConnectOptions,
): Promise<TrustedWebSocket> {
  const bridge = requireHostCoreBridge('trustedWsOpen')
  const socketId = `dsh-ws-${++trustedSocketSequence}`
  const listeners = new Set<(event: TrustedWsEvent) => void>()
  const buffered: TrustedWsEvent[] = []
  let opened = false
  let closed = false
  const subscriptions: Array<() => void> = []

  const listen = (
    eventName: string,
    normalize: (payload: unknown) => TrustedWsEvent | null,
  ): void => {
    const unsubscribe = addBridgeListener(bridge, eventName, (payload) => {
      const event = normalize(payload)
      if (event === null || event.socketId !== socketId) return
      if (!opened) {
        // The native open has not resolved; hold the frame for this socket.
        if (buffered.length < 64) buffered.push(event)
        return
      }
      if (closed) return
      for (const listener of Array.from(listeners)) {
        try {
          listener(event)
        } catch {
          // A listener must not break the socket's delivery loop.
        }
      }
    })
    if (unsubscribe !== null) subscriptions.push(unsubscribe)
  }

  listen(kTrustedWsOpenEvent, taggedNativeEvent('open'))
  listen(kTrustedWsMessageEvent, taggedNativeEvent('message'))
  listen(kTrustedWsErrorEvent, taggedNativeEvent('error'))
  listen(kTrustedWsCloseEvent, taggedNativeEvent('closed'))
  const unsubscribeAll = (): void => {
    for (const unsubscribe of subscriptions.splice(0, subscriptions.length)) {
      try {
        unsubscribe()
      } catch {
        // Already released.
      }
    }
  }

  try {
    await bridge.trustedWsOpen({
      socketId,
      url: options.url,
      trustedHost: trustedHostOf(options.url),
      headers: options.headers === undefined ? null : { ...options.headers },
    })
  } catch (error) {
    unsubscribeAll()
    throw error
  }
  opened = true

  return {
    id: socketId,
    async send(data: string): Promise<void> {
      if (closed) throw new Error('trusted websocket is closed')
      if (typeof bridge.trustedWsSend !== 'function') {
        throw new DshBridgeUnavailableError(kDshHostCoreModuleName, 'trustedWsSend')
      }
      await bridge.trustedWsSend(socketId, data)
    },
    async close(code?: number, reason?: string): Promise<void> {
      if (closed) return
      closed = true
      try {
        if (typeof bridge.trustedWsClose === 'function') {
          await bridge.trustedWsClose(socketId, code ?? null, reason ?? null)
        }
      } finally {
        unsubscribeAll()
      }
    },
    subscribe(listener: (event: TrustedWsEvent) => void): () => void {
      listeners.add(listener)
      if (buffered.length > 0) {
        const pending = buffered.splice(0, buffered.length)
        for (const event of pending) {
          try {
            listener(event)
          } catch {
            // Same isolation as the live path.
          }
        }
      }
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Tag one native WebSocket payload with its event type and normalize it.
 *
 * @param type - the native event's normalized type.
 * @returns the payload normalizer.
 */
function taggedNativeEvent(
  type: TrustedWsEvent['type'],
): (payload: unknown) => TrustedWsEvent | null {
  return (payload: unknown): TrustedWsEvent | null => {
    const record = asRecord(payload)
    if (record === null) return null
    return parseTrustedWsEvent({ ...record, type })
  }
}

/**
 * Decode one native WebSocket payload.
 *
 * @param payload - the raw payload (with a `type` discriminator for tests).
 * @returns the normalized event, or null for an unknown shape.
 */
export function parseTrustedWsEvent(payload: unknown): TrustedWsEvent | null {
  const record = asRecord(payload)
  if (record === null) return null
  const socketId = record.socketId
  if (typeof socketId !== 'string') return null
  switch (record.type) {
    case 'open':
      return { type: 'open', socketId }
    case 'message':
      return {
        type: 'message',
        socketId,
        data: typeof record.data === 'string' ? record.data : '',
        binary: record.binary === true,
      }
    case 'closed':
      return {
        type: 'closed',
        socketId,
        code: typeof record.code === 'number' ? record.code : 1000,
        reason: typeof record.reason === 'string' ? record.reason : '',
      }
    case 'error':
      return {
        type: 'error',
        socketId,
        message: typeof record.message === 'string' ? record.message : 'websocket error',
      }
    default:
      return null
  }
}

/**
 * The exact host a trusted URL names.
 *
 * The native client compares this case-insensitively after stripping IPv6
 * brackets and a trailing root dot, so `new URL(...).hostname` is the right
 * input; the regex is only a fallback for a runtime without `URL`.
 *
 * @param url - the absolute http(s)/ws(s) URL.
 * @returns the hostname, or the empty string when the URL cannot be parsed
 *   (the native guard then refuses it).
 */
export function trustedHostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    // Fall through to authority extraction.
  }
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(url.trim())
  return match?.[1] ?? ''
}

/**
 * Require the native bridge for a capability, or throw the typed error.
 *
 * @param capability - the failing method name, for the message.
 * @returns the bridge.
 */
function requireHostCoreBridge(capability: string): DshHostCoreBridge {
  const bridge = getHostCoreBridge()
  if (bridge === null) throw new DshBridgeUnavailableError(kDshHostCoreModuleName, capability)
  if (typeof bridge[capability as keyof DshHostCoreBridge] !== 'function') {
    throw new DshBridgeUnavailableError(kDshHostCoreModuleName, capability)
  }
  return bridge
}

/** Whether a decoded value is a `string -> string` record. */
function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null) return false
  return Object.values(value).every((entry) => typeof entry === 'string')
}
