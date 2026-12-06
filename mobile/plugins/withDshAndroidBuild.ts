/**
 * Expo config plugin for the DSH Android build contract.
 *
 * The Flutter shell's Android contract (signing, per-ABI split APKs, embedded
 * Cronet, the runtime permissions and the notification/launcher resources) is
 * re-expressed here so `expo prebuild` produces an equivalent project. The
 * plugin is the only writer of these facts in the generated native project:
 * the app config owns identity and versions, and this file owns everything that
 * used to live in `flutter/app/android/`.
 *
 * Prebuild regenerates `android/`; every transform is therefore idempotent -
 * Gradle blocks are appended once behind a generated marker, manifest entries
 * are ensured by name, and resources are copied from the tracked
 * `assets/android-res/` tree (which no longer depends on `flutter/`).
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import {
  AndroidConfig,
  CodeGenerator,
  withAndroidManifest,
  withAppBuildGradle,
  withFinalizedMod,
  withGradleProperties,
  withMainApplication,
  type ConfigPlugin,
} from 'expo/config-plugins'

/** The one application id every DSH Android channel signs. */
const APP_PACKAGE = 'com.deepseek.harness.app'

/**
 * ABI -> Flutter's split-APK band (`ABI_VERSION * 1000 + versionCode`).
 *
 * Flutter 3.47.1 (`FlutterPluginConstants.kt` + `FlutterPlugin.kt`) publishes
 * `armeabi-v7a` at 1000 + n, `arm64-v8a` at 2000 + n and `x86_64` at 4000 + n.
 * Keeping the same bands means a device that came from the Flutter channel
 * compares like-for-like, so the update relation is obvious instead of an
 * accidental ordering between unrelated numbers.
 */
const ABI_VERSION_CODES: Readonly<Record<string, number>> = {
  'armeabi-v7a': 1,
  'arm64-v8a': 2,
  x86_64: 4,
}

/**
 * The lowest base version code the split APKs may use.
 *
 * The legacy channel's highest published code is `4000 + <its last CI run
 * number>`, and the RN release workflow's run numbers restart. Without a floor a
 * fresh workflow would hand out codes below the installed Flutter APK and
 * Android would refuse the update with `INSTALL_FAILED_VERSION_DOWNGRADE`.
 * `DSH_ANDROID_VERSION_CODE_FLOOR` overrides the default when the old channel
 * ever grows past it.
 */
const VERSION_CODE_FLOOR_ENV = 'DSH_ANDROID_VERSION_CODE_FLOOR'
const DEFAULT_VERSION_CODE_FLOOR = 10_000

/** The release keystore contract shared with the Flutter build and CI. */
const RELEASE_KEYSTORE_ENV = [
  'DSH_KEYSTORE_FILE',
  'DSH_KEYSTORE_PASSWORD',
  'DSH_KEY_ALIAS',
  'DSH_KEY_PASSWORD',
] as const

/** Permissions the shell's page, notifications and keep-alive service need. */
const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.CAMERA',
  // Android 13+ replaced the blanket storage grant with per-type media reads;
  // without these, App Settings shows no file/media entry at all and some OEM
  // ROMs refuse file access even for files the app already owns.
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.VIBRATE',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
  'android.permission.WAKE_LOCK',
] as const

/**
 * Template permissions the contract does not grant.
 *
 * These are blocked with `tools:node="remove"` rather than merely deleted, so a
 * transitive library manifest cannot add them back to the merged APK. The
 * legacy storage pair is deliberately absent: the page's downloads need it on
 * API 32 and below, and the manifest transform caps each entry instead.
 */
const BLOCKED_PERMISSIONS = [
  // Declared by the React Native template for dev overlays; the shell draws its
  // own chrome and the Flutter contract never held it.
  'android.permission.SYSTEM_ALERT_WINDOW',
] as const

/** `<uses-feature>` entries that keep camera-less devices installable. */
const OPTIONAL_FEATURES = [
  'android.hardware.camera',
  'android.hardware.microphone',
] as const

/** Directory the launcher/notification resources are tracked in. */
const RESOURCE_ASSET_DIR = path.join('assets', 'android-res')

/** The generated Kotlin file that installs the Cronet transport. */
const CRONET_SOURCE_FILE = 'DshCronetOkHttpClient.kt'

const GRADLE_BLOCK_TAG = 'dsh-android-build-contract'

const MAIN_APPLICATION_TAG = 'dsh-cronet-okhttp'

/** `['a', 'b']` as the Groovy list literal the generated Gradle block needs. */
function toGroovyList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ')
}

/** The ABI band map as a Groovy map literal, built from `ABI_VERSION_CODES`. */
function toGroovyAbiMap(codes: Readonly<Record<string, number>>): string {
  return Object.entries(codes)
    .map(([abi, code]) => `'${abi}': ${code}`)
    .join(', ')
}

/** A `gradle.properties` line as `withGradleProperties` models it. */
type GradlePropertyItem =
  | { type: 'comment'; value: string }
  | { type: 'empty' }
  | { type: 'property'; key: string; value: string }

/**
 * The full app/build.gradle contract appended after Expo's generated block.
 *
 * Appended rather than edited in place so a template reflow cannot silently
 * drop a clause; the `android {}` block re-opens the extension and the Gradle
 * DSL merges it into the generated configuration.
 */
const APP_BUILD_GRADLE_BLOCK = `
// ---------------------------------------------------------------------------
// DSH Android build contract (@generated by withDshAndroidBuild).
//
// Re-opening \`android {}\` is supported: every clause below merges into the
// configuration Expo's template already declared.
// ---------------------------------------------------------------------------

// Release signing: the four DSH_KEYSTORE_* variables, when all present, select
// the release keystore; otherwise release stays on the debug key so a local
// \`expo run:android --variant release\` needs no setup. Mirrors the Flutter
// build.gradle.kts contract.
def dshReleaseKeystoreEnv = [${toGroovyList(RELEASE_KEYSTORE_ENV)}]
def dshHasReleaseKeystore = dshReleaseKeystoreEnv.every { System.getenv(it) != null }

// Per-ABI split APKs, Flutter's bands: armeabi-v7a = 1000 + base,
// arm64-v8a = 2000 + base, x86_64 = 4000 + base. The base is floored above the
// legacy Flutter channel's highest code so an update over an installed Flutter
// APK is never a version downgrade; DSH_ANDROID_VERSION_CODE_FLOOR raises it.
def dshAbiVersionCodes = [${toGroovyAbiMap(ABI_VERSION_CODES)}]
def dshVersionCodeFloor = (System.getenv('${VERSION_CODE_FLOOR_ENV}') ?: '${DEFAULT_VERSION_CODE_FLOOR}').toInteger()
def dshBaseVersionCode = Math.max((android.defaultConfig.versionCode ?: 1), dshVersionCodeFloor)

android {
    compileOptions {
        // opentelemetry-android and cronet-okhttp use java.util APIs that only
        // exist from API 26; desugaring keeps minSdk 24 installable.
        coreLibraryDesugaringEnabled true
    }

    signingConfigs {
        if (dshHasReleaseKeystore) {
            release {
                storeFile file(System.getenv('DSH_KEYSTORE_FILE'))
                storePassword System.getenv('DSH_KEYSTORE_PASSWORD')
                keyAlias System.getenv('DSH_KEY_ALIAS')
                keyPassword System.getenv('DSH_KEY_PASSWORD')
            }
        }
    }

    buildTypes {
        release {
            if (dshHasReleaseKeystore) {
                signingConfig signingConfigs.release
            }
        }
    }

    splits {
        abi {
            enable true
            reset()
            include 'armeabi-v7a', 'arm64-v8a', 'x86_64'
            universalApk false
        }
    }
}

androidComponents {
    onVariants(selector().all(), { variant ->
        variant.outputs.each { output ->
            def abi = output.filters.find { it.filterType.name() == 'ABI' }?.identifier
            def abiVersion = dshAbiVersionCodes[abi]
            if (abiVersion != null) {
                output.versionCode.set(abiVersion * 1000 + dshBaseVersionCode)
            }
        }
    } as org.gradle.api.Action)
}

dependencies {
    // Embedded (non-Play-Services) Cronet behind OkHttp. cronet-okhttp brings
    // org.chromium.net:cronet:500.1.0 (the API/provider chain) and
    // cronet-bundled:500.1.0 embeds the engine itself - the non-deprecated
    // artifact (cronet-embedded is a transitional alias that forwards to it).
    implementation 'com.google.net.cronet:cronet-okhttp:0.1.2'
    implementation 'org.chromium.net:cronet-bundled:500.1.0'
    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:2.1.4'
}
`

/**
 * The Cronet transport installed from `MainApplication.onCreate()`.
 *
 * Written as a separate Kotlin file by the plugin so the generated
 * `MainApplication.kt` only gains one call. It installs RN's OkHttp factory
 * once: every `NetworkingModule`/`WebSocketModule` client is built from it.
 * WebSocket upgrades bypass the Cronet interceptor because Cronet's
 * `UrlRequest` speaks HTTP, not WebSocket - the mux leg stays on OkHttp.
 */
const CRONET_SOURCE_CONTENTS = `package ${APP_PACKAGE}

import android.content.Context
import android.util.Log
import com.facebook.react.modules.network.OkHttpClientProvider
import com.google.net.cronet.okhttptransport.CronetInterceptor
import okhttp3.OkHttpClient
import org.chromium.net.CronetEngine

/**
 * HTTP/3 transport for React Native's networking module.
 *
 * The engine is built once per process and wrapped as an OkHttp interceptor;
 * every request React Native makes (including the host page's RPC traffic) then
 * rides Chromium's embedded Cronet with opportunistic QUIC. Construction is
 * deliberately total: any failure leaves the default OkHttp transport in place
 * instead of taking the app down at startup.
 */
internal object DshCronetTransport {
  private const val TAG = "DshCronet"

  @Volatile
  private var installed = false

  fun install(context: Context) {
    if (installed) {
      return
    }
    installed = true
    val engine = buildEngine(context)
    if (engine == null) {
      Log.w(TAG, "Cronet is unavailable; React Native keeps the default OkHttp transport")
      return
    }
    val interceptor = try {
      CronetInterceptor.newBuilder(engine).build()
    } catch (error: Throwable) {
      Log.w(TAG, "CronetInterceptor could not be built; keeping OkHttp", error)
      return
    }
    OkHttpClientProvider.setOkHttpClientFactory {
      val builder = OkHttpClientProvider.createClientBuilder(context)
      builder.addInterceptor { chain ->
        val request = chain.request()
        // Cronet's UrlRequest cannot carry a WebSocket upgrade: the mux leg
        // must stay on OkHttp's own transport or every socket would fail
        // after the 101 response.
        if (request.header("Upgrade")?.equals("websocket", ignoreCase = true) == true) {
          chain.proceed(request)
        } else {
          interceptor.intercept(chain)
        }
      }
      builder.build()
    }
  }

  private fun buildEngine(context: Context): CronetEngine? = try {
    CronetEngine.Builder(context)
      .enableHttp2(true)
      .enableQuic(true)
      .enableBrotli(true)
      .setUserAgent("dsh-android/" + versionName(context) + " http3")
      .build()
  } catch (error: Throwable) {
    Log.w(TAG, "CronetEngine.Builder failed; keeping OkHttp", error)
    null
  }

  @Suppress("DEPRECATION")
  private fun versionName(context: Context): String = try {
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "unknown"
  } catch (error: Exception) {
    "unknown"
  }
}

internal fun installDshCronetOkHttpFactory(context: Context) {
  DshCronetTransport.install(context)
}
`

/**
 * Add or replace one property in a parsed `gradle.properties`.
 * @param properties - parsed property list from the mod.
 * @param key - property name.
 * @param value - value to write.
 */
function setGradleProperty(
  properties: GradlePropertyItem[],
  key: string,
  value: string,
): void {
  const existing = properties.find(
    (item): item is Extract<GradlePropertyItem, { type: 'property' }> =>
      item.type === 'property' && item.key === key,
  )
  if (existing === undefined) {
    properties.push({ type: 'property', key, value })
    return
  }
  existing.value = value
}

/**
 * Copy one resource tree into the generated Android project.
 * @param source - directory holding the tracked resources.
 * @param destination - generated `res/` directory.
 * @param skippedDirectories - top-level directories handled separately.
 */
async function copyResourceTree(
  source: string,
  destination: string,
  skippedDirectories: ReadonlySet<string> = new Set(),
): Promise<void> {
  const entries = await fs.readdir(source, { withFileTypes: true })
  await fs.mkdir(destination, { recursive: true })
  for (const entry of entries) {
    const from = path.join(source, entry.name)
    const to = path.join(destination, entry.name)
    if (entry.isDirectory()) {
      if (skippedDirectories.has(entry.name)) {
        continue
      }
      await copyResourceTree(from, to)
      continue
    }
    if (entry.isFile()) {
      await fs.copyFile(from, to)
    }
  }
}

/**
 * Remove every launcher icon a previous prebuild or template dropped in `res/`.
 *
 * Resource names are unique per type and configuration, so a leftover
 * `mipmap-mdpi/ic_launcher.webp` beside the tracked `ic_launcher.png` is a
 * duplicate-resource build error, not a precedence question.
 * @param androidResRoot - generated `android/app/src/main/res`.
 */
async function removeGeneratedLauncherIcons(androidResRoot: string): Promise<void> {
  const directories = await fs.readdir(androidResRoot, { withFileTypes: true }).catch(() => [])
  for (const directory of directories) {
    if (!directory.isDirectory() || !/^(?:mipmap|drawable)(?:-|$)/.test(directory.name)) {
      continue
    }
    const directoryPath = path.join(androidResRoot, directory.name)
    const files = await fs.readdir(directoryPath, { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      if (!file.isFile() || !/^ic_launcher(?:_foreground|_round)?\.(?:png|webp|xml)$/.test(file.name)) {
        continue
      }
      await fs.rm(path.join(directoryPath, file.name), { force: true })
    }
  }
}

/**
 * Append the Gradle contract to `android/app/build.gradle` exactly once.
 * @param config - exported config with the app Gradle mod results.
 * @returns the config with modified Gradle contents.
 */
const withDshAppBuildGradle: ConfigPlugin = (config) =>
  withAppBuildGradle(config, (configWithGradle) => {
    const { modResults } = configWithGradle
    if (!modResults.contents.includes(`@generated ${GRADLE_BLOCK_TAG}`)) {
      modResults.contents =
        `${modResults.contents.trimEnd()}\n${APP_BUILD_GRADLE_BLOCK}` +
        `\n// @generated ${GRADLE_BLOCK_TAG} end\n`
    }
    return configWithGradle
  })

/**
 * Pin the Gradle properties the toolchain depends on.
 * @param config - exported config.
 * @returns the config with `android/gradle.properties` updated.
 */
const withDshGradleProperties: ConfigPlugin = (config) =>
  withGradleProperties(config, (configWithProperties) => {
    const properties = configWithProperties.modResults as GradlePropertyItem[]
    // Android 16 mandates edge-to-edge; the Expo template already sets it, and
    // the contract keeps it explicit.
    setGradleProperty(properties, 'edgeToEdgeEnabled', 'true')
    // AGP 9 ran the desugaring transform on a narrowed classpath and failed to
    // resolve opentelemetry-android's java.time references on minSdk 24; the
    // full-classpath transform is the documented fix.
    setGradleProperty(properties, 'android.useFullClasspathForDexingTransform', 'true')
    // Build only the three shipped ABIs (skips unused 32-bit x86 C++ targets).
    setGradleProperty(properties, 'reactNativeArchitectures', 'armeabi-v7a,arm64-v8a,x86_64')
    // Keep Kotlin in-process and Gradle build cache active for container CI budgets.
    setGradleProperty(properties, 'kotlin.compiler.execution.strategy', 'in-process')
    setGradleProperty(properties, 'org.gradle.caching', 'true')
    // In-process Kotlin compilation keeps every subproject's class metadata in
    // one Gradle daemon, so the Expo template's 2 GB heap and 512 MB metaspace
    // overflow while compiling `:react-native-safe-area-context` and
    // `:react-native-nitro-modules` ("java.lang.OutOfMemoryError: Metaspace").
    // The headroom is sized for those two plugins plus the Cronet/OTel chain.
    setGradleProperty(properties, 'org.gradle.jvmargs', '-Xmx6g -XX:MaxMetaspaceSize=2g')
    return configWithProperties
  })

/**
 * Install the Cronet transport from the generated `MainApplication.onCreate()`.
 *
 * The injected call is wrapped in a generated block so a later prebuild
 * replaces it rather than duplicating it, and the anchor is `super.onCreate()`
 * so it runs before React Native starts its networking modules.
 * @param config - exported config.
 * @returns the config with the application source updated.
 */
const withDshMainApplication: ConfigPlugin = (config) =>
  withMainApplication(config, (configWithApplication) => {
    const { modResults } = configWithApplication
    if (modResults.language !== 'kt') {
      throw new Error(
        `[withDshAndroidBuild] MainApplication is ${modResults.language}; the DSH shell expects the Kotlin Expo template`,
      )
    }
    const merged = CodeGenerator.mergeContents({
      src: modResults.contents,
      newSrc: '    installDshCronetOkHttpFactory(this)',
      tag: MAIN_APPLICATION_TAG,
      anchor: /super\.onCreate\(\)/,
      offset: 1,
      comment: '//',
    })
    modResults.contents = merged.contents
    return configWithApplication
  })

/**
 * Ensure one permission exists with a `maxSdkVersion` cap that survives a
 * library manifest declaring the same permission without the cap.
 * @param manifest - the manifest being transformed.
 * @param permission - fully-qualified permission name.
 * @param maxSdkVersion - highest API level the grant is declared for.
 */
function setPermissionMaxSdkVersion(
  manifest: AndroidConfig.Manifest.AndroidManifest,
  permission: string,
  maxSdkVersion: string,
): void {
  AndroidConfig.Permissions.ensurePermission(manifest, permission)
  const entry = (manifest.manifest['uses-permission'] ?? []).find(
    (candidate) => candidate.$['android:name'] === permission,
  )
  if (entry === undefined) {
    return
  }
  const attributes = entry.$ as Record<string, string>
  attributes['android:maxSdkVersion'] = maxSdkVersion
  attributes['tools:replace'] = 'android:maxSdkVersion'
}

/**
 * Declare the manifest contract: permissions, features, activity behaviour, and
 * the network security config that scopes cleartext to loopback/emulator.
 * @param config - exported config.
 * @returns the config with `AndroidManifest.xml` updated.
 */
const withDshAndroidManifest: ConfigPlugin = (config) =>
  withAndroidManifest(config, (configWithManifest) => {
    const { modResults: manifest } = configWithManifest
    const manifestRoot = manifest.manifest

    AndroidConfig.Manifest.ensureToolsAvailable(manifest)
    AndroidConfig.Permissions.removePermissions(manifest, [
      ...BLOCKED_PERMISSIONS,
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ])
    AndroidConfig.Permissions.addBlockedPermissions(manifest, [...BLOCKED_PERMISSIONS])
    AndroidConfig.Permissions.ensurePermissions(manifest, [...REQUIRED_PERMISSIONS])

    // The legacy storage pair is capped, not blocked: a page download on
    // Android 10-12 asks for the read half only to make App Settings show
    // "Files and media", and Android 9 and below needs the write half to reach
    // the public Downloads directory. `tools:replace` keeps each cap when a
    // library manifest declares the same permission without one.
    setPermissionMaxSdkVersion(manifest, 'android.permission.READ_EXTERNAL_STORAGE', '32')
    setPermissionMaxSdkVersion(manifest, 'android.permission.WRITE_EXTERNAL_STORAGE', '28')

    const features = (manifestRoot['uses-feature'] ??= [])
    for (const feature of OPTIONAL_FEATURES) {
      if (!features.some((entry) => entry.$['android:name'] === feature)) {
        features.push({
          $: { 'android:name': feature, 'android:required': 'false' },
        })
      }
    }

    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest)
    const applicationAttributes = application.$ as Record<string, string | undefined>
    applicationAttributes['android:networkSecurityConfig'] = '@xml/network_security_config'
    applicationAttributes['android:icon'] = '@mipmap/ic_launcher'
    // The template points at a round icon the DSH resource set does not carry;
    // the adaptive icon already fills every launcher mask.
    applicationAttributes['android:roundIcon'] = '@mipmap/ic_launcher'
    delete applicationAttributes['android:usesCleartextTraffic']

    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest)
    activity.$['android:launchMode'] = 'singleTop'
    activity.$['android:windowSoftInputMode'] = 'adjustResize'

    return configWithManifest
  })

/**
 * Write the resources and the Cronet source into the generated project.
 *
 * Finalized mod: it runs after every other mod, so the launcher mipmaps and the
 * network security config win over Expo's generated defaults.
 * @param config - exported config.
 * @returns the config unchanged (files are written in place).
 */
const withDshAndroidResources: ConfigPlugin = (config) =>
  withFinalizedMod(config, [
    'android',
    async (configWithMod) => {
      const projectRoot = configWithMod.modRequest.projectRoot
      const resourceAssetRoot = path.join(projectRoot, RESOURCE_ASSET_DIR)
      const androidResRoot = path.join(projectRoot, 'android', 'app', 'src', 'main', 'res')
      const sourceRoot = path.join(
        projectRoot,
        'android',
        'app',
        'src',
        'main',
        'java',
        ...APP_PACKAGE.split('.'),
      )

      try {
        await fs.access(resourceAssetRoot)
      } catch {
        throw new Error(
          `[withDshAndroidBuild] missing tracked Android resources at ${resourceAssetRoot}`,
        )
      }

      // Expo's template (and its icon generator, when configured) writes its own
      // launcher mipmaps; a second resource with the same name in the same
      // density makes AAPT fail, so the DSH icon set replaces them wholesale.
      await removeGeneratedLauncherIcons(androidResRoot)

      // `values/` is handled separately: Expo's generated colors.xml carries the
      // splash-screen colors, so the DSH palette lands in its own file instead.
      await copyResourceTree(resourceAssetRoot, androidResRoot, new Set(['values']))
      const colorsSource = path.join(resourceAssetRoot, 'values', 'colors.xml')
      await fs.mkdir(path.join(androidResRoot, 'values'), { recursive: true })
      await fs.copyFile(colorsSource, path.join(androidResRoot, 'values', 'dsh_colors.xml'))

      await fs.mkdir(sourceRoot, { recursive: true })
      await fs.writeFile(path.join(sourceRoot, CRONET_SOURCE_FILE), CRONET_SOURCE_CONTENTS, 'utf8')

      return configWithMod
    },
  ])

/**
 * Apply the DSH Android build contract to an Expo config.
 * @param config - the app config being resolved.
 * @returns the config with the Android build contract wired in.
 */
const withDshAndroidBuild: ConfigPlugin = (config) => {
  const androidPackage = config.android?.package
  if (androidPackage !== APP_PACKAGE) {
    throw new Error(
      `[withDshAndroidBuild] app config android.package is ${String(androidPackage)}; expected ${APP_PACKAGE}`,
    )
  }
  let nextConfig = withDshAppBuildGradle(config)
  nextConfig = withDshGradleProperties(nextConfig)
  nextConfig = withDshMainApplication(nextConfig)
  nextConfig = withDshAndroidManifest(nextConfig)
  nextConfig = withDshAndroidResources(nextConfig)
  return nextConfig
}

export default withDshAndroidBuild

export {
  APP_PACKAGE,
  ABI_VERSION_CODES,
  DEFAULT_VERSION_CODE_FLOOR,
  REQUIRED_PERMISSIONS,
  RELEASE_KEYSTORE_ENV,
  VERSION_CODE_FLOOR_ENV,
}
