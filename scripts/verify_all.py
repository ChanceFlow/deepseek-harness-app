#!/usr/bin/env python3
"""Aggregate gate runner — CI's definition of "done".

Groups:
  docs  verify_md_links, verify_doc_budgets, verify_note_format,
        verify_skills, verify_env_names, verify_toolchain_pin,
        verify_ci_container_jobs, verify_i18n_json, verify_theme_native,
        verify_android_manifest, verify_wire_pin, verify_release_suite,
        gen_launcher_icons --check                   (seconds, no Node suite)
  code  tsc --noEmit, oxlint, vitest, check_ts_boundaries, unused deps
  all   docs + code (default)

Usage:
  python3 scripts/verify_all.py [--list] [docs|code|all]

.gitea/workflows/ci.yaml runs `docs` and `code` as parallel jobs on every push
and pull request, and both gate a merge. Locally, reach for the narrowest tool
that would fail for your change (docs/testing.md "Select evidence by
surface") — `all` is for a structural change that touches every surface.
Exit code 0 = every gate green, 1 = at least one gate failed.

Toolchain pin: Node 24.22.3 (verify_toolchain_pin.py reads this file as a
home; `.gitea/workflows/ci.yaml` is the source).
"""

from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
REFERENCE_PIN = REPO / "reference" / "deepseek-harness"

# `pnpm` runs the package scripts in mobile/package.json; the image and a
# developer checkout both put it on PATH. A named bin keeps the commands
# readable in the failure output.
PNPM = "pnpm"


def pnpm(*args: str) -> list[str]:
    """One `pnpm ...` command list rooted at the repository."""
    return [PNPM, "--dir", "mobile", *args]


GATES: list[dict] = [
    {
        "name": "md-links",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_md_links.py"],
        "cwd": REPO,
    },
    {
        "name": "doc-budgets",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_doc_budgets.py"],
        "cwd": REPO,
    },
    {
        "name": "note-format",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_note_format.py"],
        "cwd": REPO,
    },
    {
        "name": "skills",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_skills.py"],
        "cwd": REPO,
    },
    {
        "name": "env-names",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_env_names.py"],
        "cwd": REPO,
    },
    {
        "name": "toolchain-pin",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_toolchain_pin.py"],
        "cwd": REPO,
    },
    {
        "name": "ci-container-jobs",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_ci_container_jobs.py"],
        "cwd": REPO,
    },
    {
        # The JSON dictionaries are the shell's only user-visible strings; a key
        # that reaches one locale, an unsorted file or a placeholder that
        # differs is invisible at runtime until a raw `{{name}}` renders.
        "name": "i18n-json",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_i18n_json.py"],
        "cwd": REPO,
    },
    {
        # The chrome's colors and radii come from the theme package; the token
        # drift check runs the generator's own `--check` mode.
        "name": "theme-native",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_theme_native.py"],
        "cwd": REPO,
    },
    {
        # The manifest contract is split between the Expo config plugin and the
        # native module manifest; a dropped RECORD_AUDIO or
        # MODIFY_AUDIO_SETTINGS declaration shows up only as a NotReadableError
        # on a phone, and a required microphone feature silently narrows
        # installs. Both failures are invisible to every other gate.
        "name": "android-manifest",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_android_manifest.py"],
        "cwd": REPO,
    },
    {
        "name": "launcher-icon-drift",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/gen_launcher_icons.py", "--check"],
        "cwd": REPO,
        "requires": ("reference submodule", REFERENCE_PIN / ".git"),
    },
    {
        # Python-only and sub-second, but it is the process contract that a
        # re-pin cannot silently leave the client's endpoint registries behind:
        # it derives the pinned tree's Typert Remote surface and compares it
        # with mobile/src/adapter/wire-endpoints.ts, so it belongs in the fast
        # `docs` joint beside the other pin gates, not in the Node `code` job.
        "name": "wire-pin",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_wire_pin.py"],
        "cwd": REPO,
        "requires": ("reference submodule", REFERENCE_PIN / ".git"),
    },
    {
        # The release workflows re-run the suite before signing, so their
        # command is a second copy of `vitest` below. This gate holds the two
        # equal; a copy that drifts ships untested code inside an artifact
        # nobody can recall. `vitest` is the source of truth, so this one reads
        # it rather than repeating it.
        "name": "release-suite",
        "groups": ["docs"],
        "cmd": [sys.executable, "scripts/verify_release_suite.py"],
        "cwd": REPO,
    },
    {
        "name": "ts-typecheck",
        "groups": ["code"],
        # The aggregate runner does not resolve dependencies: `pnpm install` is
        # a named, bounded step in the workflow (and every developer checkout),
        # and this gate runs what that step produced. `pretypecheck` refreshes
        # the generated upstream declarations from the pinned bundles.
        "cmd": pnpm("run", "typecheck"),
        "cwd": REPO,
        "timeout": 1800,
    },
    {
        "name": "oxlint",
        "groups": ["code"],
        "cmd": pnpm("run", "lint"),
        "cwd": REPO,
        "timeout": 600,
    },
    {
        "name": "vitest",
        "groups": ["code"],
        # The mobile package script is `vitest run`; the release workflows
        # re-run this exact command before signing (verify_release_suite.py
        # holds both to it). `pretest` regenerates the upstream runtime
        # bundles, so the suite never reads stale bundles.
        "cmd": pnpm("run", "test"),
        "cwd": REPO,
        "timeout": 1800,
    },
    {
        "name": "ts-boundaries",
        "groups": ["code"],
        "cmd": [sys.executable, "scripts/check_ts_boundaries.py"],
        "cwd": REPO,
    },
    {
        "name": "unused-deps",
        "groups": ["code"],
        "cmd": [sys.executable, "scripts/verify_unused_deps.py"],
        "cwd": REPO,
    },
]


def run_group(group: str) -> int:
    selected = [g for g in GATES if group in g["groups"] or group == "all"]
    failures: list[str] = []
    for gate in selected:
        print(f"\n=== gate: {gate['name']} " + "=" * max(0, 50 - len(gate["name"])))
        requirement = gate.get("requires")
        if requirement and not Path(requirement[1]).exists():
            print(
                f"FAIL {gate['name']}: {requirement[0]} missing at {requirement[1]}\n"
                "      fix: git submodule update --init reference/deepseek-harness"
            )
            failures.append(gate["name"])
            continue
        started = time.monotonic()
        try:
            result = subprocess.run(
                gate["cmd"],
                cwd=gate["cwd"],
                timeout=gate.get("timeout", 900),
                check=False,
            )
        except FileNotFoundError as error:
            print(f"FAIL {gate['name']}: cannot execute {gate['cmd'][0]} ({error})")
            failures.append(gate["name"])
            continue
        except subprocess.TimeoutExpired:
            print(f"FAIL {gate['name']}: timed out after {gate.get('timeout', 900)}s")
            failures.append(gate["name"])
            continue
        elapsed = time.monotonic() - started
        status = "ok" if result.returncode == 0 else f"FAIL (exit {result.returncode})"
        print(f"--- {gate['name']}: {status} in {elapsed:.1f}s")
        if result.returncode != 0:
            failures.append(gate["name"])

    print("\n" + "=" * 64)
    if failures:
        print(f"AGGREGATE: {len(failures)} gate(s) failed: {', '.join(failures)}")
        print("Fix the first failure's output above; re-run this script.")
        return 1
    print(f"AGGREGATE: all {len(selected)} gates green ({group})")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if "--list" in args:
        for gate in GATES:
            print(f"{gate['name']:<20} groups={','.join(gate['groups'])}")
        return 0
    group = "all"
    for arg in args:
        if arg in ("docs", "code", "all"):
            group = arg
        else:
            print(f"unknown argument: {arg} (expected docs|code|all|--list)")
            return 2
    return run_group(group)


if __name__ == "__main__":
    sys.exit(main())
