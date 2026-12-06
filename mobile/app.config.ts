/**
 * Expo app config for the DSH mobile shell.
 *
 * Build-time inputs are ordinary environment variables so the release pipeline
 * (`.github/workflows` / `.gitea/workflows`) can stamp a build without editing
 * tracked files. Every value is copied into `extra`, which is what the app
 * reads at runtime through `expo-constants` (see `src/config.ts`).
 *
 * `version` must be a plain `MAJOR.MINOR.PATCH` string: Expo maps it to
 * Android's `versionName` and iOS's `CFBundleShortVersionString`. The dsh
 * `flutter/app/pubspec.yaml` carries `0.4.0+400`, so a `<semver>+<build>`
 * input is accepted and the `+<build>` suffix is dropped from `version`.
 */
import type { ConfigContext, ExpoConfig } from 'expo/config'

const kFallbackBaseUrl = 'http://127.0.0.1:3080'
const kFallbackAppVersion = '0.4.0'
const kFallbackBuildNumber = '401'
const kFallbackTelemetryEnabled = 'false'
const kFallbackDebugOtlpUrl = 'http://10.0.2.2:4318'
const kFallbackSourceCommit = 'unknown'
const kFallbackSourceRepo = 'ChanceFlow/deepseek-harness-app'

/** Build-time values the runtime reads from `Constants.expoConfig.extra`. */
interface DshBuildExtra {
  DSH_BASE_URL: string
  DSH_APP_VERSION: string
  DSH_BUILD_NUMBER: string
  DSH_TELEMETRY_ENABLED: string
  DSH_DEBUG_OTLP_URL: string
  DSH_SOURCE_COMMIT: string
  DSH_SOURCE_REPO: string
}

interface DshExpoConfig extends ExpoConfig {
  newArchEnabled?: boolean
}

/**
 * Read one non-empty environment variable.
 * @param name - environment variable name.
 * @param fallback - value used when the variable is unset or empty.
 * @returns the configured value, or the fallback.
 */
function readEnv(name: string, fallback: string): string {
  const value = process.env[name]
  return value === undefined || value === '' ? fallback : value
}

/**
 * Reduce a dsh-style version to the semver core Expo accepts.
 * @param version - full version, optionally carrying `+<build>` or `-<prerelease>`.
 * @returns `MAJOR.MINOR.PATCH`, or `0.0.0` when the input is unparseable.
 */
function baseSemver(version: string): string {
  const match = /^(\d+\.\d+\.\d+)/.exec(version)
  return match?.[1] ?? '0.0.0'
}

/**
 * Parse the Android version code from the stamped build number.
 * @param buildNumber - `DSH_BUILD_NUMBER` value.
 * @returns the numeric build number, or the documented default.
 */
function versionCodeOf(buildNumber: string): number {
  const parsed = Number.parseInt(buildNumber, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : Number(kFallbackBuildNumber)
}

/**
 * Build the Expo config for the current environment.
 * @param context - Expo's config context (the static `app.json` contents, if any).
 * @returns the complete config for prebuild, start and export.
 */
export default function appConfig({ config }: ConfigContext): DshExpoConfig {
  const appVersion = baseSemver(readEnv('DSH_APP_VERSION', kFallbackAppVersion))
  const buildNumber = readEnv('DSH_BUILD_NUMBER', kFallbackBuildNumber)

  const extra: DshBuildExtra = {
    DSH_BASE_URL: readEnv('DSH_BASE_URL', kFallbackBaseUrl),
    DSH_APP_VERSION: appVersion,
    DSH_BUILD_NUMBER: buildNumber,
    DSH_TELEMETRY_ENABLED: readEnv('DSH_TELEMETRY_ENABLED', kFallbackTelemetryEnabled),
    DSH_DEBUG_OTLP_URL: readEnv('DSH_DEBUG_OTLP_URL', kFallbackDebugOtlpUrl),
    DSH_SOURCE_COMMIT: readEnv('DSH_SOURCE_COMMIT', kFallbackSourceCommit),
    DSH_SOURCE_REPO: readEnv('DSH_SOURCE_REPO', kFallbackSourceRepo),
  }

  return {
    ...config,
    name: 'DSH Mobile',
    slug: 'dsh-mobile',
    version: appVersion,
    newArchEnabled: true,
    android: {
      ...config.android,
      package: 'com.deepseek.harness.app',
      versionCode: versionCodeOf(buildNumber),
    },
    ios: {
      ...config.ios,
      bundleIdentifier: 'com.deepseek.harness.app',
      buildNumber,
      // The page's getUserMedia ask reaches AVCaptureDevice; iOS terminates the
      // app when a capture authorization has no usage description. Keep these
      // strings beside the native permission ask they explain.
      infoPlist: {
        ...config.ios?.infoPlist,
        NSCameraUsageDescription:
          'The host page uses the camera for photos and video you choose to capture.',
        NSMicrophoneUsageDescription:
          'The host page uses the microphone for voice input you start yourself.',
      },
    },
    extra: {
      ...config.extra,
      ...extra,
    },
    // The Android build contract (signing, per-ABI split APKs, embedded
    // Cronet, permissions, launcher/notification resources) lives in the local
    // config plugin resolved from the project root.
    plugins: ['./plugins/withDshAndroidBuild'],
  }
}
