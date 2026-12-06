---
name: react-native-expo
description: Engineering guide for this repository's React Native 0.88 / Expo 58 client. Use when building, refactoring, testing or debugging TypeScript under mobile/ — React components and Reanimated worklets, Expo config plugins and native modules, Vitest with vitest-native and React Native Testing Library, MMKV/Zustand stores, Metro and pnpm workspace issues, and Android prebuild or APK problems.
---

# React Native + Expo engineering guide

The shipped client is the TypeScript workspace under `mobile/` (React Native
0.88 with Expo 58). The host's web page is the UI; this workspace owns the
chrome, the registry, notifications, keep-alive, settings, the error log and
the dsh wire adapter. Read
[mobile/AGENTS.md](../../../mobile/AGENTS.md) for the workspace rules and
[docs/design-standard.md](../../../docs/design-standard.md) for the design
facts before changing chrome.

## Commands

Run from the repo root; `pnpm --dir mobile <script>` is the canonical form.

```sh
pnpm --dir mobile install
pnpm --dir mobile run typecheck
pnpm --dir mobile run lint
pnpm --dir mobile run test                                   # vitest-native suite
pnpm --dir mobile run test -- src/__tests__/shell/host-web-view.test.tsx
pnpm --dir mobile run android                                # expo run:android
pnpm --dir mobile run ios                                    # expo run:ios
node mobile/scripts/sync_theme_tokens.mjs [--check]
python3 scripts/check_ts_boundaries.py
python3 scripts/verify_all.py docs
```

`pretest`, `pretypecheck` and `prelint` regenerate `mobile/.dsh-upstream/` from
the pinned reference submodule. That directory, `mobile/android/`,
`mobile/ios/` and `mobile/dist/` are generated output — never edit them.

## Architecture in one screen

```text
domain        pure TypeScript models and folds (no React Native, Expo, Zustand, MMKV, dsh)
adapter       the only layer that imports @deepseek-ai/*; wire endpoints and mux folds
platform      typed wrapper around Expo modules; documented no-op when a module is absent
state         MMKV-backed Zustand stores, each with an injectable factory
notifications detector + centers + coordinator; no React dependency in the fold
runtime       boot, DshRuntimeProvider and hooks; the only layer above adapter that imports it
shell         page strip, floating host drawer, grabber, orb, WebView, toasts, banners
screens       Settings, host editor form sheet, error-log viewer
theme         generated tokens + palette / radius / type / motion / elevation scales
i18n          en.json / zh.json and locale resolution
```

Only `runtime/` and `adapter/` may import the adapter or `@deepseek-ai/*`;
`domain/` may not import React Native, Expo, Zustand, MMKV or any sibling
layer. `scripts/check_ts_boundaries.py` fails either violation.

## Component and UI rules

- Colors come from `useDshTheme().palette`; radii from `DshRadius`, type from
  `DshType`, motion from `DshMotion`, elevation from `DshElevation`. A hex or
  `rgb()` color, a raw color keyword other than `transparent`, or a numeric
  `borderRadius` in `src/shell/`, `src/screens/` or `src/App.tsx` fails
  `verify_theme_native`.
- The drawer floats over the page (`2c`): opening it must not change any
  WebView's size or key. The page strip translates; it never resizes pages.
- Settings screens draw their own header through `screens/ui.tsx`; the
  navigator's native header stays off. Do not introduce Material/Navigation
  chrome the design standard does not name.
- Reanimated worklets: keep shared-value writes on the UI thread, pass
  `Easing`/`DshMotion` values computed on the JS side, and never call into
  Zustand or `i18n` from a worklet.
- Copy is a key in both `src/i18n/en.json` and `zh.json`: alphabetized,
  placeholders identical, every key referenced somewhere under `src/`.

## Testing recipe

The suite runs React Native's own JavaScript in Node through `vitest-native`;
there is no Jest. Use `@testing-library/react-native` for components and real
store factories (memory storage) for state.

- Put tests under `mobile/src/__tests__/<layer>/`, mirroring the source path.
- Render the real tree: `ShellRoot` with a stand-in `hostViewBuilder`, screens
  through their real props, the provider ring where the component reads it.
- Drive wire behaviour through the real decoders with injected transport
  seams; transcribe fixtures from the pinned reference and cite the path.
- Assert external state: visible text, roles, calls passed to a seam, thrown
  field names. Never assert a flag the code sets about itself.
- `vitest.setup.ts` pins `DSH_TELEMETRY_ENABLED=false`; a test that wants the
  telemetry path sets its own environment before importing `config.ts`.
- Kotlin value types live in `mobile/modules/*/android/src/test/` and run in
  the container image with
  `cd mobile/android && ./gradlew :dsh-host-core:testDebugUnitTest`.

## Native modules and prebuild

- `mobile/plugins/withDshAndroidBuild.ts` owns the generated manifest,
  Gradle contract, signing, per-ABI splits, resources and the Cronet install.
  Change the plugin, not `mobile/android/`.
- `mobile/modules/dsh-host-core` owns notifications, keep-alive, trusted TLS
  fetch/socket, process-exit diagnostics and OTLP. `dsh-webview-ext` owns the
  WebView renderer-death guard, permission prompts, downloads, external links
  and trusted SSL.
- Only `src/platform/` calls `requireNativeModule` or reads Expo modules. Add
  the typed contract there and a no-op fallback so the suite stays headless.
- Run `npx expo prebuild --clean` (or `expo run:android`, which prebuilds) after
  changing the plugin or app config; then rebuild. A stale prebuild is the most
  common "manifest/Gradle change did nothing".

## Metro, pnpm and upstream bundles

- `.dsh-upstream/` holds generated ESM bundles and declarations from the pinned
  submodule. The Vitest alias in `vitest.config.ts` points at the same bundles,
  so tests and the app run one implementation.
- `tsconfig.json` maps each `@deepseek-ai/*` type path into
  `.dsh-upstream/types/`; a new upstream import needs a mapping there and a
  bundle entry in `prepare_upstream.mjs`.
- `mobile` is its own pnpm package (`mobile/pnpm-workspace.yaml`); install from
  `mobile/`. A Metro cache error after a dependency change: `pnpm --dir mobile
  install`, then restart Metro with `--clear`.
- Never import Node built-ins (`fs`, `path`) from `src/`; they belong to
  `scripts/`, `plugins/` and app config only.

## Debugging checklist

1. `pnpm --dir mobile run typecheck` — a type error is the cheapest failure.
2. `pnpm --dir mobile run test -- <one file>` — reproduce at the narrowest tier.
3. `python3 scripts/check_ts_boundaries.py` for an import that "should work".
4. `node mobile/scripts/sync_theme_tokens.mjs --check` for theme drift.
5. `python3 scripts/verify_all.py docs` before committing docs or copy.
6. Native: `cd mobile/android && ./gradlew :dsh-host-core:testDebugUnitTest`
   or the `android` CI job; a manifest or Gradle change needs a prebuild.

## References

- [mobile/AGENTS.md](../../../mobile/AGENTS.md) — workspace rules.
- [docs/testing.md](../../../docs/testing.md) — evidence policy and tiers.
- [docs/design-standard.md](../../../docs/design-standard.md) — chrome facts.
- [docs/spec.md](../../../docs/spec.md) — wire contract and coverage.
- [ADR-0002](../../../docs/adr-0002-react-native-rewrite.md) — why RN/Expo.
