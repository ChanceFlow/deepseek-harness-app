# AGENTS.md — deepseek-harness-app (public)

React Native client for DeepSeek Harness (dsh): a WebView shell that renders
the host's own web client, plus Android notifications, a device-local host
registry and a keep-alive service. It talks to an unmodified `dsh web` backend
pinned via the reference submodule.

## Repository layout

```text
mobile/                            Expo 58 / React Native 0.88 pnpm workspace
mobile/src/domain/                 Neutral models — pure TypeScript, no platform or wire types
mobile/src/adapter/                The ONLY layer that knows the dsh wire protocol
mobile/src/platform/               Native seam: Expo modules, trusted TLS, notifications, diagnostics
mobile/src/state/                  MMKV-backed Zustand stores (each with an injectable factory)
mobile/src/notifications/          Notification pipeline: detector, centers, coordinator, copy
mobile/src/runtime/                Assembly: boot, provider, hooks — adapter's only consumer above it
mobile/src/shell/                  WebView shell: page strip, 2c floating drawer, grabber, settings orb
mobile/src/screens/                Settings, host editor form sheet, error-log viewer
mobile/src/theme/                  Generated tokens plus palette, radius, type, motion and elevation
mobile/src/i18n/                   en.json / zh.json dictionaries and locale resolution
mobile/plugins/                    Expo config plugins (the Android build contract)
mobile/modules/                    Native Expo modules: dsh-host-core, dsh-webview-ext
mobile/scripts/                    prepare_upstream.mjs, sync_theme_tokens.mjs
scripts/                           Gates (verify_*.py, check_ts_boundaries.py) and gates_manifest.json
docker/                            The CI toolchain image and its build/publish script
.github/workflows/                 ci.yaml — the merge gate; release-apk.yaml — the public mirror
.gitea/workflows/                  Same CI + release + mirror pipelines for the internal forge
reference/deepseek-harness/        Pinned submodule — the dsh wire source of truth (read-only)
docs/                              spec.md (wire contract + coverage), design-standard.md, testing.md
.agents/notes/                     Public decision records — the repo's memory
.agents/skills/                    Project skills (react-native-expo)
```

## Commands

All commands from repo root unless noted. The CI image carries Node 24.22.3
and pnpm; `mobile/package.json` pins the dependency set, so a checkout needs no
other toolchain.

```sh
pnpm --dir mobile run typecheck                              # tsc --noEmit
pnpm --dir mobile run lint                                   # oxlint
pnpm --dir mobile run test                                   # vitest + vitest-native
pnpm --dir mobile run test -- src/__tests__/domain/session.test.ts   # one behavior
python3 scripts/verify_all.py docs                           # every doc gate
python3 scripts/check_ts_boundaries.py                       # the import boundary
pnpm --dir mobile run android                                # expo run:android, one device
node mobile/scripts/sync_theme_tokens.mjs                    # regenerate theme tokens
```

CI owns the exhaustive run — [ci.yaml](.gitea/workflows/ci.yaml) executes
`verify_all.py docs` and `verify_all.py code` plus an Android
`compileDebugKotlin` job on every push and PR, as three parallel required
statuses — so a local full aggregate before each commit buys a slower loop.
Pick the tool by surface: [docs/testing.md](docs/testing.md) §Select evidence
by surface; `python3 scripts/verify_all.py --list` names every gate, and
[mobile/AGENTS.md](mobile/AGENTS.md) carries the workspace mechanics.

- Wire-contract truth for any adapter change:
  [reference/README.md](reference/README.md) maps the submodule paths.

## Contribution workflow

- Cut a branch off latest `master`, open a PR, get all three CI statuses
  green; `master` is protected.
- [ci.yaml](.gitea/workflows/ci.yaml) runs the aggregate as three parallel
  jobs — `docs` (python only, seconds), `code` (typecheck, lint, full suite,
  boundary and dependency gates) and `android` (the Kotlin compile) — so a
  doc-only change settles on `docs` alone.
- [release-apk.yaml](.gitea/workflows/release-apk.yaml) publishes: every
  `master` push refreshes the rolling `dev` prerelease, a `v<semver>` tag
  cuts the stable Release, and both attach signed per-ABI APKs to the
  Releases page ([README §APK releases](README.md#apk-releases)). The
  release workflow re-runs `pnpm --dir mobile run test` before signing.
- Every toolchain job runs in one container image, built and published by
  [docker/build-image.sh](docker/build-image.sh). A republished image is a new
  build: bump `ci.image_tag` in
  [gates_manifest.json](scripts/gates_manifest.json) in the same change, or the
  jobs fail on their first step
  ([why](.agents/notes/implemented/process/2026-09-12-ci-image-registry.md)).

## Conventions

- **The import boundary is absolute.** `domain` imports no React Native,
  Expo, Zustand, MMKV or dsh type; `adapter` is the only layer that speaks
  `@deepseek-ai/*`; `runtime` is the only layer above it that imports
  `adapter`. Everything else consumes the domain types through the runtime
  barrel. Boundaries are owned by
  [README §Module boundaries](README.md#module-boundaries) and enforced by
  `python3 scripts/check_ts_boundaries.py`.
- **Wire truth is the reference submodule.** Read request/response shapes
  under `reference/deepseek-harness/` before encoding or decoding anything;
  [reference/README.md](reference/README.md) maps the paths, and
  `scripts/verify_wire_pin.py` holds both client registries to the derived
  surface.
- **Decoders are hand-written and fail loud.** A required field absent throws
  with its name; a known discriminant with no arm fails compilation, not
  production. Reaching for a generated schema or a name-folding compatibility
  map reopens a rejected decision ([ADR-0002](docs/adr-0002-react-native-rewrite.md)).
- **The host's page is the aesthetic.** The shell draws only its chrome — a
  floating host drawer over the page — and never injects CSS, a script, or a
  design-system port into it. Every shell color comes from
  `useDshTheme().palette`, every radius from `DshRadius.*`; the values are the
  pin's aliases in `mobile/src/theme/tokens.generated.ts`. Ownership:
  [mobile/AGENTS.md](mobile/AGENTS.md); the facts behind the thin chrome:
  [docs/design-standard.md](docs/design-standard.md).
- **User-visible text is a JSON key in both locales**, added in the same
  change ([mobile/AGENTS.md](mobile/AGENTS.md)); `verify_i18n_json` fails a key
  that reaches one locale, an unsorted dictionary, a placeholder mismatch, or
  a key no source references.
- **Native modules are total functions of their inputs.** A missing Expo
  module leaves a documented no-op; a shell must boot and a test must pass
  without a device, and the platform wrapper in `mobile/src/platform/` is the
  only place that reaches for `requireNativeModule`.
- **Telemetry is optional at every call site.** App code emits through the
  platform telemetry wrapper and behaves identically when it is not
  configured; the OTLP reporter is debug-only and opt-in through
  `DSH_TELEMETRY_ENABLED`.
- **State is stores with injectable storage.** Zustand stores are built by
  exported factories so a unit test injects memory storage; the singleton
  `use*Store` hooks are wired at boot. The host's page owns the rest of the
  app's state; spatial layout belongs to `mobile/src/shell/` alone.
- **Every non-trivial change updates a decision note in the same change.**
  Non-trivial = behavior, architecture, cross-file contract, process,
  testing strategy, or an on-disk/wire format change. Format and lifecycle:
  [`.agents/notes/README.md`](.agents/notes/README.md); enforced by
  `verify_note_format` in `verify_all`.
- **Prose states current contracts.** Comments, docs, and commit text carry
  live behavior and failure modes; the story of how it got there belongs to a
  decision record. Standard: [docs/prose-standard.md](docs/prose-standard.md).
- **Tests assert external state through real entry paths.** Shell tests render
  real component trees with a stand-in host view; wire decoding goes through
  the real decoders under Vitest. Policy: [docs/testing.md](docs/testing.md).

## Defensive patterns

- **Fail loud on malformed wire data.** Required-field decode throws with the
  field name; a missing referent surfaces, never defaults silently.
- **Switches on discriminants are exhaustive.** Closed unions (wire event
  types, connection phases, notification kinds) end without a wildcard so a
  new variant fails compilation, not production.
- **One async operation, one lifecycle owner.** Connection readiness,
  cancellation, and disposal fold into the upstream connection client and the
  adapter's mux client; a split needs a settlement point.
- **A release artifact is tested before it is signed.** The release workflow
  runs the same suite as the merge gate; `verify_release_suite` fails when the
  two commands drift.

## Editing these instructions

This file is the single instruction home. Subtree `AGENTS.md` files carry
deltas only: [mobile/AGENTS.md](mobile/AGENTS.md) owns the workspace
mechanics, the native-module contract and the theme/i18n authoring rules.
Word budgets live in [scripts/gates_manifest.json](scripts/gates_manifest.json)
and are enforced by `verify_doc_budgets`; raising a ceiling takes a manifest
diff plus a decision note saying why. A rule here links its owning home; a
rule without a home is a smell.
