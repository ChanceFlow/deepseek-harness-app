/**
 * Runtime build configuration for the DSH mobile shell.
 *
 * `app.config.ts` stamps every `DSH_*` value into the Expo config's `extra`
 * object at build time; `expo-constants` exposes that object to the app. A
 * Vitest run or a headless bundle has no embedded Expo config, so each value
 * also falls back to `process.env` and finally to the same default
 * `app.config.ts` uses. The two files must agree on those defaults.
 */
import Constants from 'expo-constants'

const kFallbackBaseUrl = 'http://127.0.0.1:3080'
const kFallbackAppVersion = '0.4.0'
const kFallbackBuildNumber = '401'
const kFallbackDebugOtlpUrl = 'http://10.0.2.2:4318'
const kFallbackSourceCommit = 'unknown'
const kFallbackSourceRepo = 'ChanceFlow/deepseek-harness-app'

/** Typed build-time configuration shared by the app shell and its tests. */
export interface DshBuildConfig {
  /** dsh host base URL the shell connects to. */
  readonly baseUrl: string
  /** OTLP/HTTP collector used by debug telemetry. */
  readonly debugOtlpUrl: string
  /** Source commit the binary was built from. */
  readonly sourceCommit: string
  /** Source repository the binary was built from. */
  readonly sourceRepo: string
  /** Display version (`MAJOR.MINOR.PATCH`). */
  readonly appVersion: string
  /** Monotone build number stamped by the release pipeline. */
  readonly buildNumber: string
  /** Whether the debug telemetry reporter may emit spans. */
  readonly telemetryEnabled: boolean
}

/**
 * Read the Expo `extra` object without trusting its shape.
 * @returns the build config record, or an empty record outside an Expo runtime.
 */
function readExtra(): Record<string, unknown> {
  const extra: unknown = Constants.expoConfig?.extra
  if (typeof extra !== 'object' || extra === null) return {}
  return extra as Record<string, unknown>
}

const kExtra = readExtra()

/**
 * Read the process environment without assuming it exists (the native runtime
 * exposes a partial `process` shim and nothing else).
 * @returns the environment map, or undefined when there is no process object.
 */
function readProcessEnv(): Record<string, string | undefined> | undefined {
  return typeof process === 'undefined' ? undefined : process.env
}

/**
 * Resolve one setting from `extra`, then `process.env`, then the default.
 * @param key - `DSH_*` setting name.
 * @param fallback - documented default shared with `app.config.ts`.
 * @returns the first non-empty string value.
 */
function readString(key: string, fallback: string): string {
  const fromExtra = kExtra[key]
  if (typeof fromExtra === 'string' && fromExtra.length > 0) return fromExtra

  const fromEnv = readProcessEnv()?.[key]
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv

  return fallback
}

/**
 * Resolve one boolean setting, accepting the spellings build tooling uses.
 * @param key - `DSH_*` setting name.
 * @param fallback - documented default shared with `app.config.ts`.
 * @returns the parsed boolean, or the fallback for unset/unknown values.
 */
function readBoolean(key: string, fallback: boolean): boolean {
  const raw = kExtra[key] ?? readProcessEnv()?.[key]
  if (typeof raw !== 'string') return fallback

  const normalized = raw.trim().toLowerCase()
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false
  return fallback
}

/** dsh host base URL. */
export const kDshBaseUrl: string = readString('DSH_BASE_URL', kFallbackBaseUrl)

/** OTLP/HTTP endpoint used by debug telemetry when it is enabled. */
export const kDshDebugOtlpUrl: string = readString('DSH_DEBUG_OTLP_URL', kFallbackDebugOtlpUrl)

/** Source commit stamped into this build. */
export const kDshSourceCommit: string = readString('DSH_SOURCE_COMMIT', kFallbackSourceCommit)

/** Source repository stamped into this build. */
export const kDshSourceRepo: string = readString('DSH_SOURCE_REPO', kFallbackSourceRepo)

/** Display version of this build. */
export const kDshAppVersion: string = readString('DSH_APP_VERSION', kFallbackAppVersion)

/** Monotone build number of this build. */
export const kDshBuildNumber: string = readString('DSH_BUILD_NUMBER', kFallbackBuildNumber)

/** Whether debug telemetry may report; opt-in, false unless stamped. */
export const kDebugTelemetryEnabled: boolean = readBoolean('DSH_TELEMETRY_ENABLED', false)

/** The same values as one typed record for dependency injection. */
export const kDshBuildConfig: DshBuildConfig = Object.freeze({
  baseUrl: kDshBaseUrl,
  debugOtlpUrl: kDshDebugOtlpUrl,
  sourceCommit: kDshSourceCommit,
  sourceRepo: kDshSourceRepo,
  appVersion: kDshAppVersion,
  buildNumber: kDshBuildNumber,
  telemetryEnabled: kDebugTelemetryEnabled,
})
