# Agent Note: The client moved to React Native and Expo

Status: implemented

## Problem

The WebView shell left the Flutter client owning very little UI: one floating
host drawer, its grabber and settings orb, a settings page, a host editor, an
error-log viewer and the notification surfaces. The chat, workspaces, files,
terminals and every other agent surface are the host's page. Against that thin
shell the Flutter workspace still carried a hand-written port of the dsh wire
layer — `rpc_map.dart`, the RPC envelope, the mux handshake and its folds —
while the upstream client connection and stream protocol the pin ships are
TypeScript packages. Two copies of one contract drift, and the fake host
accepted the registry it was meant to police, so renames stayed green.

The remaining surfaces also wanted the reference's shape: React components
over one JSON socket, with native modules for notifications, keep-alive,
trusted TLS and diagnostics. Flutter's Material system was overridden on every
screen; its theme was one alias table.

## Decision

- **React Native 0.88 + Expo 58 + TypeScript** replace Flutter for a
  cross-platform shell; the workspace is `mobile/`, and the Flutter workspace
  is removed. `ADR-0002` records the decision.
- **Layers stay explicit.** `mobile/src/domain` is pure TypeScript;
  `mobile/src/adapter` is the only layer that imports `@deepseek-ai/*`;
  `mobile/src/platform` wraps Expo modules with documented no-ops;
  `mobile/src/state` holds MMKV-backed Zustand factories; `mobile/src/runtime`
  is the assembly and the only layer above the adapter that imports it; shell,
  screens, theme and i18n sit above the barrel. `scripts/check_ts_boundaries.py`
  enforces the boundary.
- **The wire client is the pin's own code.** `prepare_upstream.mjs` generates
  ESM bundles and declarations from the submodule into `.dsh-upstream/`;
  `tsconfig.json` maps type imports there and Vitest aliases the same bundles.
  The adapter supplies only the phone's carriers (platform fetch/socket, or
  the native exact-host TLS client) and folds the facts the shell consumes:
  the roster, the running edge, turn outcome, settings. The client endpoint
  registries are `DSH_RPC_ENDPOINTS` (5 unary) and `DSH_STREAM_ENDPOINTS`
  (3 streams) in `mobile/src/adapter/wire-endpoints.ts`.
- **The chrome keeps its 2c facts.** One WebView per host on one translated
  strip, a 96 px drawer floating over the page without writing layout to any
  WebView, 108×64 bubbles, a 40 px orb, at most three live pages, renderer-death
  recovery, keep-alive while work is in flight, and one notification pipeline
  with a toast, system rows and a device-local ledger.
- **The generated native project is output.** `withDshAndroidBuild` owns
  signing, per-ABI splits, permissions, the network security config, the
  launcher resources and the Cronet transport; `dsh-host-core` and
  `dsh-webview-ext` are the native modules (Kotlin and Swift). Tracked Android
  resources live in `mobile/assets/android-res/`.
- **Every gate pivots to the new tree.** `check_ts_boundaries` replaces the
  Dart import gate; `verify_theme_native` scans shell/screens/App and runs the
  token generator's `--check`; `verify_i18n_json` replaces the ARB gate;
  `verify_wire_pin` compares both TS registries (streams included);
  `verify_android_manifest` reads the Expo plugin and keep-alive manifest;
  `verify_unused_deps` reads `mobile/package.json`; `verify_release_suite`
  holds the release workflows to the `vitest` gate. `verify_all.py` groups
  them as `docs` and `code`, pinning `node-version` and the container label.

## Alternatives considered

- **Keep Flutter.** Rejected: the shell draws one drawer, so the framework buys
  little, while the hand-ported wire layer keeps a second copy of the pinned
  contract that upstream moves at any time.
- **Fully native Kotlin + Swift.** Rejected: the same drawer, registry,
  notification, keep-alive and error surfaces would be written twice, and two
  native UI stacks are more expensive than one thin TypeScript shell plus two
  native modules.
- **PWA / TWA.** Rejected: one origin cannot hold a device-local multi-host
  registry, system notification rows, a foreground keep-alive service or a
  native per-host TLS exception.
- **React Native without Expo.** Rejected: prebuild, autolinking and config
  plugins are exactly the build contract the Android shell needs; hand-written
  equivalents would be a more fragile plugin.
- **Keep the native chat UI and port it to RN.** Rejected: the WebView
  decision stands — the host's page is the UI — and the rewrite carries only
  the chrome and the client's own surfaces.

## Consequences

- Wire coverage is deliberately small: 5 of 184 unary methods and 3 of 22
  streams; 179 unary methods are the page's own surface, so the
  declared-only allowlist is empty. `verify_wire_pin` now also validates
  stream endpoints and fails a name-folding test double.
- Theme and copy drift are gated in the new formats: generated tokens from the
  pinned CSS, JSON dictionaries with key/order/placeholder/reference checks.
- Tests move from `flutter_test` to Vitest + `vitest-native` + RNTL; Kotlin
  JUnit still covers native value types, and the release pipeline re-runs the
  same suite before signing.
- Android is the release channel; iOS modules and the shell build from
  source, where background network work is limited.
- The first launch migrates the Flutter `backends.json` into MMKV once; the
  Kotlin and Flutter history stays in git and ADR-0001.
