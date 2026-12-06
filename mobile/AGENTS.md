# mobile/AGENTS.md — the React Native workspace

Delta to the root [AGENTS.md](../AGENTS.md): workspace mechanics, the native
seam, and the authoring rules for theme and copy. Everything here is scoped to
`mobile/`.

## Commands

`pnpm --dir mobile <script>` runs the package scripts from the repo root;
inside `mobile/`, plain `pnpm <script>` works.

```sh
pnpm install                 # installs node_modules and native Expo modules
pnpm run typecheck           # tsc --noEmit over src, plugins, modules
pnpm run lint                # oxlint over src
pnpm run test                # vitest run through vitest-native
pnpm run test -- src/__tests__/shell/shell-root-render.test.tsx
pnpm run android             # expo run:android; one device
pnpm run ios                 # expo run:ios; Xcode
pnpm run prepare:upstream    # regenerate .dsh-upstream from the pinned submodule
```

`pretypecheck`, `pretest` and `prelint` all run `prepare:upstream` first, so a
gate never reads a stale generated bundle. `.dsh-upstream/` is generated and
gitignored: delete it freely, never edit it.

## Workspace rules

- **The generated native projects are output.** `expo prebuild` writes
  `mobile/android/` and `mobile/ios/` from `app.config.ts` plus
  `mobile/plugins/`. The plugin owns signing, per-ABI splits, permissions, the
  network security config, the launcher resources and the Cronet transport; a
  hand edit is lost on the next prebuild. Track changes in the plugin, the app
  config or `mobile/assets/android-res/`, which the plugin copies into `res/`.
- **One platform wrapper.** `mobile/src/platform/` is the only code that calls
  `requireNativeModule` or reads an Expo module. Every other layer imports the
  typed wrapper, which returns a documented no-op when the native side is
  absent, so the app boots and the suite runs headless.
- **`app.config.ts` is the build-input boundary.** Build-time values arrive as
  environment variables and are stamped into Expo `extra`; `mobile/src/config.ts`
  reads `extra`, then `process.env`, then the same fallback. The two files
  must agree on defaults.
- **The adapter owns upstream types.** Only `mobile/src/adapter/` imports
  `@deepseek-ai/*`; `runtime/` imports the adapter through its barrel and is
  the only layer above it that does. The TypeScript path mappings live in
  `tsconfig.json` and point at generated declarations.
  `scripts/check_ts_boundaries.py` fails a violation.
- **Theme tokens are generated.** `mobile/src/theme/tokens.generated.ts` is
  produced from the pinned reference's CSS by
  `node mobile/scripts/sync_theme_tokens.mjs`; `--check` is a gate. Colors
  come from `useDshTheme().palette`, radii/type/motion/elevation from
  `DshRadius`, `DshType`, `DshMotion`, `DshElevation`. `mobile/src/shell/`,
  `mobile/src/screens/` and `mobile/src/App.tsx` carry no raw color or
  numeric radius — `verify_theme_native` rejects one.
- **Copy ships in both dictionaries.** A user-visible string is a key in
  `mobile/src/i18n/en.json` and `zh.json` in the same change. Keys are
  alphabetized, placeholder sets match, and every key has a source reference
  (`verify_i18n_json`).
- **Tests own their storage.** Stores export a factory that takes a memory
  storage; the singleton hooks are app wiring. A test never touches MMKV or a
  device: `vitest-native` runs React Native's own components in Node, and
  `@testing-library/react-native` renders the real trees.

## Testing

The pinned reference's translations are not copied: `en.json` and `zh.json`
are the shell's own copy, and `mobile/src/i18n/index.ts` asserts parity at
import. Test fixtures are transcribed from the reference's contract files,
never invented; a decode failure asserts the field name it reports. The
Kotlin tests under `mobile/modules/*/android/src/test/` cover the native
value types (identity folding, TLS host matching, exit parsing, OTLP encoding)
and run in the container image with
`cd mobile/android && ./gradlew :dsh-host-core:testDebugUnitTest`.
