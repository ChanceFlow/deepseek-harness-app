# deepseek-harness-app

English | [简体中文](README.zh.md)

[![CI](https://img.shields.io/github/actions/workflow/status/ChanceFlow/deepseek-harness-app/ci.yaml?label=CI&logo=github)](https://github.com/ChanceFlow/deepseek-harness-app/actions/workflows/ci.yaml)
[![Release](https://img.shields.io/github/v/release/ChanceFlow/deepseek-harness-app?include_prereleases&label=release)](https://github.com/ChanceFlow/deepseek-harness-app/releases)
[![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?logo=react&logoColor=white)](https://reactnative.dev)
[![Expo](https://img.shields.io/badge/Expo-58-000020?logo=expo&logoColor=white)](https://expo.dev)
[![Platform](https://img.shields.io/badge/platform-Android%20%7C%20iOS-3DDC84?logo=android&logoColor=white)](#deepseek-harness-app)
[![License: MIT](https://img.shields.io/github/license/ChanceFlow/deepseek-harness-app)](LICENSE)

A React Native client for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`dsh`), built with Expo. It connects to an **unmodified `dsh web` host**
running on your own machine and renders that host's own web client in a
WebView — one page per configured host — so the whole agent surface travels
with you unchanged: the transcript, approvals and questions, workspaces,
models, goals, subagents, plugins, schedules, terminals, and file previews,
in whatever language the host's page serves.

What the shell adds is its own: Android notifications for a turn that
finishes or a request that waits on you, a device-local registry of hosts, a
keep-alive foreground service that holds the event sockets open while work is
in flight, and a settings surface with host editing and an on-device error
log. Nothing is injected into the page, and there is no JavaScript bridge.

## Getting started

### 1. Install the APK

Grab the latest APK from the [Releases page](../../releases):

- **`v<semver>`** — a stable release.
- **`dev`** — the rolling prerelease, refreshed on every merge to
  `master`; the fastest way to try what just landed.

```sh
adb install dsh-android-<version>-arm64-v8a.apk
```

Each release carries one APK per ABI, because the native libraries are the
whole download and a phone installs exactly one of them:

| APK | Take it on |
|---|---|
| `-arm64-v8a` | every phone made since ~2017 (the one to grab) |
| `-armeabi-v7a` | older 32-bit phones |
| `-x86_64` | emulators and Chromebooks |

Every APK carries its own `.sha256` sidecar. The WebView engine ships with the
platform, so an APK is the React Native shell and nothing else — no downloaded
runtime to install. The Android build embeds Cronet through the committed
Expo config plugin, so it needs no Google Play Services and works on
de-Googled devices.

### 2. Run the host on your machine

The app speaks to a stock `dsh web` server — no plugins, no patches:

```sh
npx @deepseek-ai/dsh web --port 3080
```

### 3. Point the app at it

`dsh web` listens on loopback only — a deliberate upstream safety
decision, because the agent executes code: `dsh web` refuses
`--host 0.0.0.0` outright ("it would expose remote code execution to
the network"). There is no LAN mode to aim a phone at, so release APKs
ship with `http://127.0.0.1:3080` baked in and you reach the host
by forwarding that loopback port to the machine running dsh:

| Setup | What to do |
|---|---|
| **Phone or emulator over USB** | `adb reverse tcp:3080 tcp:3080` — one command, then the app connects. |
| **Emulator without adb** | Build your own APK with `DSH_BASE_URL=http://10.0.2.2:3080`, the emulator's own route to the host loopback. |
| **Anything else you can reach** — a tunnel, a second machine | Add it as another host right in the app, then use **Test connection** to name the failure. |

> The host serves its settings plane to loopback connections only, so the
> host's own settings pages, as rendered in the shell, need the same forward.

The shell's own settings survive every host: appearance (system, light, dark,
OLED), language (follow system, English, 简体中文), notification preferences,
and the background-connection switch are device-local.

### 4. iOS (developer builds)

The TypeScript shell and both native modules (`dsh-host-core`,
`dsh-webview-ext`) carry iOS implementations. The release channel is
Android-only; build iOS from source with Xcode:

```sh
pnpm --dir mobile install
pnpm --dir mobile run ios
```

An iOS device has no `adb reverse`, so point the app at a host URL the
simulator or device can reach (a port forward, a tunnel, or the gateway
below). iOS limits background network work: a running session keeps its
connection only while the app stays open, and the settings page says so.

## Remote access (gateway)

`adb reverse` is the on-device development path: one command reaches a
`dsh web` on the same machine over USB. It is not the only way in. To
reach a host across a network, put
[dsh-go-gateway](https://github.com/ChanceFlow/dsh-go-gateway) in front of
`dsh web`: it relays HTTP and WebSocket byte-for-byte and rewrites the
request `Host` to loopback, so dsh's reachability fence passes with no
change to dsh itself.

Point the app at the gateway's public origin and nothing else: it is a
plain base URL (`https://<host>:<port>`), with no path prefix and no
credentials to enter. The client performs no authentication — whether
the gateway requires any is the gateway's own deployment choice
(`gateway.json`, `auth.modes`). A gateway with a self-signed or
internal-CA certificate needs the app's per-host **Trust this host's
certificate** opt-in (hosts → edit); leave it off for any host you do not
control.

The client only ever resolves request paths against a base URL's
**origin**, so a deployment must expose the gateway at the root of its
own host or port rather than under a path prefix.

## Multiple hosts

One app, many dsh hosts: the floating host drawer keeps a device-local
registry — add a host and switch between them at any time. Each configured
host renders in its own WebView; pages sit side by side on one strip, so
switching translates the strip instead of reloading a page. Up to three
pages stay warm (the active one plus two neighbours), and a page beyond that
budget reloads from its URL when you select it. A fresh install seeds the
registry with the build-time URL, so nothing changes until you add your second
host — a laptop, a build box, a tunneled remote dsh.

The host editor validates the base URL, can disable a host without deleting
it, can opt one host into accepting an internal-CA certificate, and can probe
the address. The probe is a real RPC over the app's transport: it separates
an unreachable address, an untrusted certificate, a deployment that demands
credentials, a host that is not dsh, and an unexpected answer — so a typo
reads as a typo instead of an empty session list.

## Feature surface

- **The host's whole web client, unchanged** — the page is served by `dsh`
  and versioned with it: transcript and live runs, approvals and questions,
  plan review, workspaces, models and providers, goals, subagents and teams,
  plugins, schedules, terminals, file previews, and the host's own settings.
  A `dsh` upgrade moves the UI with no app update; nothing is injected or
  restyled.
- **One WebView per host** — every enabled host is a page on one horizontal
  strip, so switching is a translation rather than a reload. The pool keeps
  at most three live to bound memory, and a released host reloads when its
  page is rebuilt.
- **A floating host drawer (`2c`)** — a 32×4 grabber over the page opens a
  96 px drawer that floats above the page: opening it writes no layout to any
  WebView, so no page reflows and the reader's place is kept. Bubbles show
  identity, reachability and live/sleeping state; a settings orb opens the
  app's own screens.
- **Notifications** — a turn that finishes while the app is in the background
  posts an Android notification, and one that finishes in the foreground
  raises a tappable toast; a session that starts waiting on an approval, a
  question or a plan review does too, and ongoing work notifications follow
  running sessions from the same roster fold. The shell cannot tell which
  session the page is showing, so no session is treated as "watched" and
  every finished turn surfaces. A tap opens the app on the host that posted
  it.
- **Keep-alive while work is in flight** — a running or user-waiting root
  session starts a foreground service with a partial wake lock, so Android's
  cached-process freeze after screen lock cannot kill the event socket; it
  stops 30 seconds after the last session settles. A one-tap battery-
  optimization exemption asks the system to leave the connection alone while
  the screen is off.
- **Multi-host registry with a real editor** — add, rename, URL edit,
  enable/disable, remove, and the per-host internal-CA certificate opt-in all
  live behind the settings orb.
- **A device-local error log** — the app records warnings, errors, fatal
  crashes, the previous process's abnormal exit and its last large RPCs, and
  a settings row opens the viewer with level filter, copy, Markdown export and
  clear — in release builds as well as debug.
- **Localized shell chrome** — the host's page serves its own language; the
  drawer, host editor, settings, permission prompt and notification copy are
  English and 简体中文.
- **Failure surfaces** — the drawer's dot names an unreachable host, the
  host editor's probe names why, the page paints its own load error where it
  has one, and a renderer death is recovered without taking the app down.

## Wire compatibility

The upstream dsh repository is pinned as a git submodule under
[`reference/deepseek-harness`](reference/) at one official commit —
currently **`dsh-v0.2.2-rc.1`**
([pin and contract map](reference/README.md)). dsh is under active
development with breaking changes: this client tracks that one pinned
contract, so do not assume wire compatibility with any other dsh
version. Coverage today is 5 of 184 unary Remote methods registered by the
pinned tree, plus 3 mux streams — [docs/spec.md §4.6](docs/spec.md#46-wire-coverage)
has the exact machine-readable counts and the unwired remainder the host's
page owns; the `verify_wire_pin` gate holds both documents and both client
registries to the derived surface.

## Module boundaries

The React Native workspace lives under `mobile/`:

```text
mobile/src/domain          Neutral models: backend registry, sessions, notification folds. Pure TypeScript.
mobile/src/adapter         The ONLY layer that understands the dsh wire protocol.
mobile/src/platform        Native seam: Expo modules, trusted TLS, notifications, diagnostics.
mobile/src/state           MMKV-backed Zustand stores, each with an injectable factory.
mobile/src/notifications   Notification pipeline: detector, centers, coordinator, copy.
mobile/src/runtime         Assembly: boot, provider, hooks. The only layer above adapter that imports it.
mobile/src/shell           WebView shell: page strip, 2c floating drawer, grabber, settings orb.
mobile/src/screens         Settings, host editor form sheet, error-log viewer.
mobile/src/theme           Generated tokens plus the palette, radius, type and motion scales.
mobile/src/i18n            en.json / zh.json dictionaries and locale resolution.
mobile/modules             Native Expo modules: dsh-host-core, dsh-webview-ext (Kotlin/Swift).
mobile/plugins             Expo config plugin: the Android build contract.
```

`domain` imports no React Native, Expo, Zustand, MMKV or dsh type, and every
layer above `adapter` speaks domain types only; all wire knowledge stays in
`adapter` behind that boundary, enforced by
`scripts/check_ts_boundaries.py`.

## Development

```sh
git clone --recurse-submodules https://github.com/ChanceFlow/deepseek-harness-app.git
pnpm --dir mobile install          # Node 24.22.3 + pnpm; installs the native modules
adb reverse tcp:3080 tcp:3080      # device loopback 3080 -> the host's dsh
pnpm --dir mobile run android      # expo run:android, one device
```

The build-time default host is `http://127.0.0.1:3080`; override it with the
`DSH_BASE_URL` environment variable before a prebuild or `expo run:android`
(see [§Point the app at it](#3-point-the-app-at-it) for the emulator-only
`10.0.2.2` route). `app.config.ts` stamps `DSH_APP_VERSION`,
`DSH_BUILD_NUMBER`, `DSH_SOURCE_COMMIT`, `DSH_SOURCE_REPO` and the debug
telemetry settings into the build; the release pipeline supplies them.

Expo prebuild generates `mobile/android/` and `mobile/ios/` from
`app.config.ts` and the committed config plugin. Never hand-edit the
generated projects: signing, per-ABI splits, permissions, the network
security config, the launcher resources and the Cronet transport are all
written by `mobile/plugins/withDshAndroidBuild.ts`, and a prebuild restores
them. The generated upstream dsh declarations and runtime bundles under
`mobile/.dsh-upstream/` are likewise disposable: `pnpm --dir mobile run
prepare:upstream` regenerates them from the pinned submodule.

Android RPC traffic rides React Native's networking stack with the
plugin-installed embedded Cronet engine: HTTP/2 with opportunistic HTTP/3
(QUIC), no Google Play Services dependency. The engine self-identifies as
`dsh-android/<version> http3` in `User-Agent`, so HTTP/3 adoption reads
straight off the gateway's access log per UA group. A host the user opted
into trusting is reached through the native exact-host TLS client instead of
the platform stack.

The canonical command list and the aggregate verification gates live in
[AGENTS.md §Commands](AGENTS.md#commands); the generated-token table is
`mobile/src/theme/tokens.generated.ts`, regenerated by
`node mobile/scripts/sync_theme_tokens.mjs`.

## APK releases

Release APKs are built by the internal forge pipeline
([`.gitea/workflows/release-apk.yaml`](.gitea/workflows/release-apk.yaml))
and mirrored to the [Releases page](../../releases): every `master`
push refreshes the rolling `dev` prerelease, a `v<semver>` tag cuts
the stable Release, and both attach signed per-ABI APKs (release keystore,
not the debug key) each with its own `.sha256` sidecar. Naming follows SemVer
2.0; the internal release body carries a generated `## What's
Changed` changelog, and the mirrored GitHub release carries the
artifact with version metadata. The GitHub-side copy of the workflow
([`.github/workflows/release-apk.yaml`](.github/workflows/release-apk.yaml))
skips its build unless signing secrets are present — this repo is the
mirror, not a second build channel. Before signing, both pipelines re-run
`pnpm --dir mobile run test` on the same tree, so a signed artifact is never
built from code the suite did not see.

Release signing reads `DSH_KEYSTORE_FILE`, `DSH_KEYSTORE_PASSWORD`,
`DSH_KEY_ALIAS` and `DSH_KEY_PASSWORD` when all four are present; otherwise a
local release build stays on the debug key so `pnpm --dir mobile run android
--variant release` needs no setup. `DSH_ANDROID_VERSION_CODE_FLOOR` raises the
base version code above the legacy Flutter channel's last code, so an update
over an installed Flutter APK is never a downgrade.

## Verification status

`python3 scripts/verify_all.py` is the aggregate gate. It runs two groups:
`docs` (links, budgets, decision notes, skills, environment names, the
toolchain and image pins, i18n parity, theme tokens, the Android manifest
contract, launcher-icon drift, wire coverage, and the release suite) and
`code` (TypeScript typecheck, oxlint, the Vitest suite, the import-boundary
gate, and the unused-dependency gate). CI runs both, plus an Android
`compileDebugKotlin` job, as three required statuses on `master`.

## History

Rewritten from an original Kotlin/Compose prototype in Flutter —
[ADR-0001](docs/adr-0001-flutter-rewrite.md) — and then to React Native and
Expo for a cross-platform shell that keeps the host's page as the UI —
[ADR-0002](docs/adr-0002-react-native-rewrite.md). The older commits remain
in this history; the shipped codebase is the React Native workspace under
`mobile/`.

## License

[ MIT ](LICENSE)
