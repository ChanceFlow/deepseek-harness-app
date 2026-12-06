# Testing policy: verify the world, not the self-report

Agents optimize what the check measures and report success in prose unless
the environment contradicts them. These tiers are that environment.

## Rules

1. **Assert external state.** Rendered text and roles, decoded domain
   objects, thrown errors, written stores — never a re-encoding of the input or
   a flag the code under test sets about itself.
2. **Drive the real entry path.** Component tests render real trees (the
   shell, a screen, the provider ring) with stand-in platform seams; adapter
   tests decode fixture JSON through the real decoders and folds. A hand-built
   fake of the wiring under test passes while the product is broken.
3. **Fixtures come from the wire.** Transcribe JSON from the pinned contract
   files under `reference/deepseek-harness/`
   ([reference/README.md](../reference/README.md)) and cite the source path in
   the fixture. Invented payloads test imagination, not the contract.
4. **Prove failure modes.** Every fail-loud decoder has a negative fixture
   (required field absent → throws with the field name); every collapsible,
   dismissible or disposable interaction has a test that observes the
   collapsed or removed state.
5. **No device, no network.** The suite runs in Node. A platform module that
   is absent returns its documented no-op, so the same code path is exercised
   headless; a test that needs the native side belongs to the container's
   Android job, not the Vitest run.

## Tiers

| Tier | What it is | Runs |
|---|---|---|
| Unit | Pure TypeScript: domain models, folds, the host pool, shell geometry | Every change touching them |
| Component | Real component trees through `vitest-native` + RNTL: shell, drawer, screens, notification surfaces | Every `mobile/src/shell/` or `mobile/src/screens/` change |
| Adapter fixture | Recorded wire JSON through the real decoders and mux folds | Every `mobile/src/adapter/` change |
| Native value types | Kotlin JUnit under `mobile/modules/*/android/src/test/`: identity folding, TLS host matching, exit parsing, OTLP encoding | Every native module change |
| Build smoke | `expo prebuild` + container Gradle compile, then the real APK checks | Release-critical changes; the `android` CI job and the release pipeline |

## Select evidence by surface

Run the narrowest tool that would fail for your regression. Commands run
from the repo root ([AGENTS.md §Commands](../AGENTS.md#commands)). The
exhaustive matrix is CI's job — [ci.yaml](../.gitea/workflows/ci.yaml) runs it
as `docs`, `code` and `android` jobs on every push and pull request:

| Surface | Local tool |
|---|---|
| Behavior of one module | `pnpm --dir mobile run test -- src/__tests__/domain/session.test.ts` |
| The shell's chrome or notifications | the component test that renders the role the theme resolves ([mobile/AGENTS.md](../mobile/AGENTS.md)) |
| Types after an edit | `pnpm --dir mobile run typecheck` |
| Wire coverage, package boundaries | `python3 scripts/verify_wire_pin.py`, then `python3 scripts/check_ts_boundaries.py` |
| Native Android value types | `cd mobile/android && ./gradlew :dsh-host-core:testDebugUnitTest` |
| Docs, decision notes, skills | `python3 scripts/verify_all.py docs` — python only, seconds |

`verify_all.py` with no group is for the rare structural change that touches
every surface at once; everywhere else CI is the proof. The release pipeline
re-runs `pnpm --dir mobile run test` before signing, and
`verify_release_suite` holds that command equal to the aggregate gate's.

The host's page is the UI, so this repository ships no screen renderer and no
design screenshots. A look inside the WebView belongs to the host's own
project; the shell's drawer, screens and notification surfaces are proved as
component trees.

## Review bar

A test passes review when deleting the code under test makes it fail — mutate
once and watch. Coverage percentage is not a target; a missing failure-mode
assertion is a defect.
