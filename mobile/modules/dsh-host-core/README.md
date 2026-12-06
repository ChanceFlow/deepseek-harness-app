# `dsh-host-core` — local Expo module

Thin native capabilities the DSH mobile shell needs and Expo does not ship.
One module, two platforms, one TypeScript surface. It lives at
`mobile/modules/dsh-host-core/`, which is Expo Autolinking's `nativeModulesDir`
(`./modules`), so it is linked from this directory without a `package.json`
dependency or a config plugin.

```
index.ts                     requireOptionalNativeModule('DshHostCore') + typed listener helpers
src/DshHostCore.types.ts     the JS contract; mirrors both native implementations
android/                     Kotlin (classic Expo Modules API, `expoModule { v2 true }`)
ios/                         Swift (classic Expo Modules API), DshHostCore.podspec
```

Import from app code as `modules/dsh-host-core` (or the `dsh-host-core`
package name when the app's resolver maps it). The module is requested
*optionally*: tests and web builds see `null`, and the helpers in `index.ts`
no-op instead of throwing.

## Surface

| JS | Android | iOS |
| --- | --- | --- |
| `startKeepAlive(copy)` | Starts `DshKeepAliveService` (`dataSync\|specialUse`, partial wake lock, `START_NOT_STICKY`, `onTimeout` → `stopSelf`). Rejects `start_refused` on an Android 12+ background refusal. | `UIApplication.beginBackgroundTask`; returns whether a ~30 s grace window was granted. |
| `stopKeepAlive()` | Stops the service. | Ends the background task. |
| `initializeNotifications(locale)` | Creates the three channels, returns the cold-start tap target once. | Installs the notification delegate, returns a stored launch target once. |
| `updateNotificationLocale(locale)` | Re-creates the channels with new name/description (only those are mutable). | No-op: iOS has no named channels; row text is localized at post time. |
| `requestNotificationPermission()` | API 33+ `POST_NOTIFICATIONS` via Expo permissions; below that, the app switch. | `UNUserNotificationCenter.requestAuthorization([.alert, .sound, .badge])`. |
| `getNotificationChannelHealth()` | App switch + `turns` / `pending` importance ≠ `NONE`. | One app-wide authorization switch; both channel answers follow it. |
| `openNotificationSettings(id?)`, `openAppSettings()` | `ACTION_CHANNEL_NOTIFICATION_SETTINGS` / `ACTION_APP_NOTIFICATION_SETTINGS` / `ACTION_APPLICATION_DETAILS_SETTINGS`. | `openNotificationSettingsURLString` / `openSettingsURLString`. |
| `postNotification(req)` | `turns` (DEFAULT) or `pending` (HIGH) row, `VISIBILITY_PRIVATE`, `onlyAlertOnce`, `autoCancel`, `BigTextStyle`, group `host:<backendId>`, deterministic `(id, tag)`, `PendingIntent` carrying `backendId`/`sessionId`. | One `UNNotificationRequest` per row, identifier = the tag, `threadIdentifier = host:<backendId>`, `userInfo` carries the target. |
| `showWorkNotification(req)` | `working` (LOW, ongoing, no alert) / `waiting` / `done` (turns channel, dismissible). `working → done` re-posts the same `(id, tag)`, so the row is replaced in place. | Same identifiers; `working`/`waiting` are silent, `done` carries the default sound. |
| `cancelWorkNotification`, `cancelPendingNotification` | `NotificationManagerCompat.cancel(tag, id)`. | Removes delivered + pending requests by identifier. |
| `startNetworkMonitor`, `stopNetworkMonitor` | `registerDefaultNetworkCallback` with the announced-network rule: the already-active network is baselined, a return/handover emits `onNetworkAvailable`. | `NWPathMonitor`: baseline on first path, `onNetworkAvailable` on unsatisfied→satisfied or an interface switch. |
| `getLastExitReasons()` | Android 11+ `ApplicationExitInfo` history, own-process attribution, `hasTrace` probed only for the own process. | `[]` — iOS keeps no such history. |
| `readExitTrace(timestampMs, pid)` | 64 KiB cap, gzip magic peek, binary tombstone rejection, pid / `Cmd line:` block filter. | `null`. |
| `getBatteryOptimizationStatus()` | `unsupported` (<23) / `notExempt` / `exempt`. | `unsupported`. |
| `requestIgnoreBatteryOptimizations()` | `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`; `true` only when an activity actually started. | `false`. |
| `trustedFetch(req)` | OkHttp client per trusted host: URL guard, exact-host `HostnameVerifier`, exact-host `X509ExtendedTrustManager`, no redirects. | Ephemeral `URLSession` with a delegate that cancels any challenge from another host and refuses redirects. |
| `trustedWsOpen/send/close` | OkHttp WebSocket from the same per-host client. | `URLSessionWebSocketTask` with the same delegate. |
| `readLegacyBackendsJson()` | `filesDir.parent/app_flutter/backends.json`, then `filesDir/backends.json`; UTF-8, ≤ 2 MiB. | `Documents/backends.json`; UTF-8, ≤ 2 MiB. |
| `initializeTelemetry(cfg)` | `enabled == false` builds no client and sends nothing; otherwise OTLP/HTTP logs. | Same. |
| `recordTelemetryEvent(name, level, message, attrs)` | Synchronous enqueue on one daemon worker. | Same, serial queue + `JSONSerialization`. |

Events: `onNotificationTarget`, `onNetworkAvailable`, `onTrustedWsOpen`,
`onTrustedWsMessage`, `onTrustedWsError`, `onTrustedWsClose`.

## Trusted TLS invariant

The trusted client is *only* reached when the caller observed
`trustHostCertificate === true` for that host. It is per-host isolated:

1. the URL guard rejects any request whose `host` is not `trustedHost`
   (before a socket exists);
2. the trust manager (`X509ExtendedTrustManager` on Android) verifies the peer
   name from the socket/engine and refuses a chain presented by another host;
3. the hostname verifier re-checks the same exact match;
4. redirects are never followed, so a redirect cannot move the request;
5. URLs carrying `user:password@` are refused.

Name matching is exact after case/root-dot/IPv6-bracket normalization — no
suffix, subdomain, or wildcard matching. On iOS the delegate uses
`URLCredential(trust:)` for the pinned host only, which deliberately skips
WebPKI path validation for the host the user opted into; encryption and the
exact-host check still hold.

## Dependency versions (verify during the real Gradle/Pod compile)

Android (`android/build.gradle`):

- `expoModule { v2 true }` — SDK 58's module plugin path. The module uses the
  **classic** Expo Modules API (`AsyncFunction`, `Function`, `Events`,
  `OnCreate`, `OnDestroy`, `OnNewIntent`) because it needs class-based
  personalization the `@ExpoModule` annotation DSL does not expose. Classic and
  v2 modules coexist in one build (expo-crypto ships both).
- `androidx.core:core-ktx:1.17.0` — matches what expo-modules-core exposes.
- `com.squareup.okhttp3:okhttp:4.9.2` — the version React Native 0.88.1
  resolves (`react-native/gradle/libs.versions.toml`). **Deliberately not
  OkHttp 5.x**: a 5.x pin would win Gradle's highest-version conflict
  resolution and upgrade the app's whole networking stack.
- `junit:junit:4.13.2` — the JVM tests under `android/src/test/`.

OpenTelemetry: no OTel artifact is declared. The bridge emits OTLP/HTTP JSON
logs (`telemetry/OtlpJson.kt`) because `io.opentelemetry.android:android-agent`
(v1.9.0, BOM `1.9.0-alpha`) is an alpha RUM/session stack that pins its own OTel
API generation into the app graph. When the app already runs a native OTel SDK
and wants native spans, swap the exporter behind `DshTelemetry` without
changing the JS surface.

iOS (`ios/DshHostCore.podspec`): deployment target 16.4, Swift 5.9, depends on
`ExpoModulesCore`, system frameworks `UserNotifications`, `Network`, `UIKit`
(via `import`, no explicit pod). No `@available` guard is needed at a 16.4
floor.

## Known platform gaps (by design)

- iOS notifications are always dismissible and have no ongoing/channel
  importance concept; `working` rows are silent and grouped, not pinned.
- iOS lock-screen preview visibility is a user setting; the private-visibility
  flag is Android-only.
- A cold-launch notification tap on iOS is captured by the delegate installed
  in `OnCreate`. If the response arrives before JS drains it, it is stored in
  `UserDefaults` and returned by `initializeNotifications`; a config-plugin
  `AppDelegateSubscriber` would be the only stronger hook, and would change
  `expo-module.config.json`.
- Android `getHistoricalProcessExitReasons` needs `android:exported`-free
  normal app permissions; none required.

## Verification in this change

- `kotlinc 2.2.21` compile of all Android Kotlin sources against API-faithful
  stubs plus the real OkHttp 4.9.2/Okio 2.8.0 jars: clean.
- JUnit 4 tests (`android/src/test/...`): notification identity golden vectors
  (FNV-1a), exact-host rejections, exit-trace parser, OTLP payload — 25 tests,
  all passing. Actual Gradle `testDebugUnitTest` still runs in CI/Stage 3.
- `tsc -p modules/dsh-host-core/tsconfig.json --noEmit`: clean.
- OTLP payload passed through a real JSON parser (`python3 json`): valid.
- Swift files parse cleanly with tree-sitter-swift; the real Xcode compile
  runs on the iOS stage.
