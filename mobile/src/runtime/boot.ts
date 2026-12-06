/**
 * Process boot for the runtime assembly.
 *
 * This is the one place that runs the launch sequence the shell depends on:
 * the WebCrypto polyfill the upstream wire client needs, the device-local
 * stores (including the Flutter `backends.json` migration), the native debug
 * telemetry reporter, the global crash capture that persists a fatal error
 * before the process dies, and the `ApplicationExitInfo` attribution that
 * explains the *previous* process's death.
 *
 * Boot is a process-wide singleton: a second provider mount (a remount, a
 * fast-refresh, a test) reuses the same promise instead of migrating twice.
 * Every step is best-effort — a launch never fails because diagnostics could
 * not be installed — and a boot failure is recorded as an error entry rather
 * than thrown into React.
 */

import { installWebCryptoPolyfill } from '../adapter'
import { kDshBaseUrl, kDshBuildConfig } from '../config'
import {
  initializeTelemetryFromConfig,
  recordProcessExitReasons,
  recordTelemetryEvent,
} from '../platform'
import { initializeStateStores, useErrorLogStore } from '../state'

/** A global `ErrorUtils`-shaped object, as React Native installs it. */
interface GlobalErrorUtils {
  /** The handler currently installed, when the platform exposes it. */
  getGlobalHandler?: () => ErrorHandler
  /** Installs the process-wide handler. */
  setGlobalHandler: (handler: ErrorHandler) => void
}

/** The shape React Native's global handler uses. */
type ErrorHandler = (error: unknown, isFatal?: boolean) => void

/** The rejection listener shape either dispatch path may hand us. */
interface RejectionEvent {
  readonly reason?: unknown
  readonly promise?: unknown
}

/** The global object surface the capture hooks are installed on. */
interface GlobalCaptureTarget {
  ErrorUtils?: Partial<GlobalErrorUtils>
  addEventListener?: (type: string, listener: (event: unknown) => void) => void
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void
  onunhandledrejection?: ((event: unknown) => void) | null
}

let bootPromise: Promise<void> | null = null
let errorCaptureInstalled = false
let rejectionListenerInstalled = false

/** Whether the launch sequence has been started in this process. */
export function isRuntimeBooted(): boolean {
  return bootPromise !== null
}

/**
 * Run the launch sequence once per process.
 *
 * Resolves when the stores are initialized and the diagnostics are installed;
 * never rejects. A caller may `await` the result to gate first paint on the
 * persisted registry, and a second caller receives the same promise.
 *
 * @returns the shared boot promise.
 */
export function bootstrapDshRuntime(): Promise<void> {
  if (bootPromise !== null) return bootPromise
  bootPromise = runBoot()
  return bootPromise
}

/** The ordered launch sequence; every step's failure stays inside boot. */
async function runBoot(): Promise<void> {
  try {
    // The wire client's upstream packages hash with WebCrypto; the polyfill
    // must be present before the first connection dials.
    installWebCryptoPolyfill()

    // The stores are synchronous once loaded, so awaiting this call is what
    // makes the first render see the migrated host list instead of the seed.
    await initializeStateStores(kDshBaseUrl)

    // Debug telemetry is opt-in; the reporter is a no-op for a build without it.
    await initializeTelemetryFromConfig(kDshBuildConfig)

    // Installed after the stores exist so a fatal error during boot still
    // reaches the persisted ring instead of only the console.
    installGlobalErrorCapture()

    // Android 11+ ApplicationExitInfo: attributes the previous process's death.
    await recordProcessExitReasons(useErrorLogStore.getState().processExitSink())

    const errorLog = useErrorLogStore.getState()
    errorLog.addOperation('runtime startup complete')
    recordTelemetryEvent('app.start', 'info', 'runtime startup complete', {
      baseUrl: kDshBaseUrl,
      appVersion: kDshBuildConfig.appVersion,
    })
  } catch (error) {
    try {
      useErrorLogStore.getState().captureError(error, {
        level: 'error',
        type: 'RuntimeBootError',
        context: { component: 'dshRuntime', step: 'boot' },
      })
    } catch {
      // A boot failure never becomes a launch failure.
    }
  }
}

/** Options for {@link installGlobalErrorCapture}. */
export interface InstallGlobalErrorCaptureOptions {
  /** Replace a previously installed handler; the tests use this to re-arm. */
  readonly force?: boolean
}

/**
 * Install the process-wide crash and rejection capture.
 *
 * The installed handler records the error with the error-log store and the
 * native telemetry reporter, then calls whatever handler was installed before
 * it — React Native's own handler in production, a test's spy in a unit test —
 * so the platform's logbox/reporting behavior is preserved instead of
 * replaced.
 *
 * @param options - force re-installation for a test.
 * @returns true when this call installed the handler.
 */
export function installGlobalErrorCapture(
  options: InstallGlobalErrorCaptureOptions = {},
): boolean {
  if (errorCaptureInstalled && options.force !== true) return false
  const target = globalCaptureTarget()
  const errorUtils = readErrorUtils(target)
  const previous = errorUtils?.getGlobalHandler?.()

  if (errorUtils !== null) {
    const handler: ErrorHandler = (error, isFatal) => {
      captureUnhandledException(error, isFatal === true)
      if (typeof previous === 'function') {
        try {
          previous(error, isFatal)
        } catch {
          // The previous handler is not allowed to break reporting.
        }
      }
    }
    try {
      errorUtils.setGlobalHandler(handler)
    } catch {
      // A frozen global keeps the rejection path below as the only capture.
    }
  }

  installRejectionCapture(target)
  errorCaptureInstalled = true
  return true
}

/**
 * Drop the boot/capture latches so a unit test can drive launch again.
 *
 * Production never calls this; it exists so the boot tests can assert the
 * handler chain and the store initialization without leaking a handler into
 * the next test file.
 */
export function resetRuntimeBootForTesting(): void {
  bootPromise = null
  errorCaptureInstalled = false
  rejectionListenerInstalled = false
}

/**
 * The global object the capture hooks are installed on.
 *
 * @returns the writable global, or null in an exotic runtime.
 */
function globalCaptureTarget(): GlobalCaptureTarget | null {
  return globalThis as unknown as GlobalCaptureTarget
}

/**
 * Read React Native's `ErrorUtils` without trusting its shape.
 *
 * @param target - the global object.
 * @returns the usable surface, or null when the runtime does not expose it.
 */
function readErrorUtils(target: GlobalCaptureTarget | null): GlobalErrorUtils | null {
  const candidate = target?.ErrorUtils
  if (candidate === undefined || typeof candidate.setGlobalHandler !== 'function') return null
  return candidate as GlobalErrorUtils
}

/**
 * Install the unhandled-rejection listener.
 *
 * React Native exposes either an `unhandledrejection` event (newer runtimes,
 * web-compatible targets) or the `onunhandledrejection` property; both are
 * supported so the hook exists wherever a rejected promise can escape. A
 * previous property handler is chained, never discarded.
 *
 * @param target - the global object.
 */
function installRejectionCapture(target: GlobalCaptureTarget | null): void {
  if (target === null || rejectionListenerInstalled) return
  const listener = (event: unknown): void => {
    const reason = isRejectionEvent(event) ? event.reason : event
    captureUnhandledException(reason, false)
  }

  if (typeof target.addEventListener === 'function') {
    try {
      target.addEventListener('unhandledrejection', listener)
      rejectionListenerInstalled = true
      return
    } catch {
      // Fall through to the property hook.
    }
  }

  if ('onunhandledrejection' in target || Object.isExtensible(target)) {
    const previous = target.onunhandledrejection
    target.onunhandledrejection = (event: unknown) => {
      listener(event)
      if (typeof previous === 'function') {
        try {
          previous(event)
        } catch {
          // The previous handler is not allowed to break reporting.
        }
      }
    }
    rejectionListenerInstalled = true
  }
}

/**
 * Whether a rejection payload carries its `reason` field.
 *
 * @param value - the event or rejection value.
 * @returns true for the structured form.
 */
function isRejectionEvent(value: unknown): value is RejectionEvent {
  return typeof value === 'object' && value !== null && 'reason' in value
}

/**
 * Record one uncaught error with the error log and the native reporter.
 *
 * @param error - the thrown/rejected value.
 * @param fatal - whether React Native reported the error as fatal.
 */
function captureUnhandledException(error: unknown, fatal: boolean): void {
  const message = describeError(error)
  const level = fatal ? 'fatal' : 'error'
  const type = fatal ? 'RNGlobalFatalError' : 'RNUnhandledRejection'
  const context: Record<string, unknown> = { component: 'globalErrorCapture', fatal }

  try {
    useErrorLogStore.getState().captureError(error, {
      level,
      type,
      context,
    })
  } catch {
    // Capture is best-effort; the previous handler still runs.
  }

  try {
    recordTelemetryEvent('app.error', level, message, context)
  } catch {
    // Telemetry is optional at every call site.
  }
}

/**
 * Render one thrown value as a log line.
 *
 * @param error - the thrown value.
 * @returns the error's message, or a string form of a non-Error value.
 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message === '' ? error.name : `${error.name}: ${error.message}`
  }
  try {
    return String(error)
  } catch {
    return 'uncaught error'
  }
}
