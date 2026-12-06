#!/usr/bin/env python3
"""Gate: a release workflow signs an APK only after the suite CI runs.

A signed artifact cannot be withdrawn once a user has installed it, so the
release workflows run the test suite themselves instead of trusting that CI
passed on the same tree. That makes their command a second copy of the
`vitest` gate in `scripts/verify_all.py`, and a copy drifts in silence: the
old Flutter release workflows ran a package list that fell behind the
aggregate, so signed APKs shipped code no release build had tested.

This gate holds the copies equal. The source of truth is the `vitest` gate in
`scripts/verify_all.py`; every home in gates_manifest.json
(`release_suite.homes`) must run the same test command. The aggregate's
command is also held to the package script it invokes, so
`verify_all.py` -> `mobile/package.json` -> Vitest is one chain:

  verify_all.py `vitest` gate:  pnpm --dir mobile run test
  mobile/package.json:          "test": "vitest run"

Accepted spellings in a home: `pnpm --dir mobile run test` (the canonical
form), `vitest run`, and the same commands with flags. Extra flags must match
between the gate and a home; a different runner, package directory or suite
fails. A `flutter test`, `pnpm --dir mobile test` or Gradle unit-test line is
not this gate's suite and is ignored.

Inside a home, commands are joined across `\\` line continuations, and a
command in a comment is ignored — only a logical line whose first token is
`pnpm` or `vitest` counts.

Exit code 0 = every home runs the aggregate's suite, 1 = violations found.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
MANIFEST: Path = REPO / "scripts" / "gates_manifest.json"

sys.path.insert(0, str(REPO / "scripts"))
import verify_all  # noqa: E402  — the vitest gate is the source of truth

_PNPM = re.compile(r"^pnpm\s+--dir\s+mobile\s+run\s+test(?:\s+(.*))?$")
_VITEST = re.compile(r"^vitest\s+run(?:\s+(.*))?$")


def _flags(rest: str | None) -> frozenset[str]:
    """The flag set a command's trailing arguments name."""
    if rest is None:
        return frozenset()
    return frozenset(token for token in rest.split() if token.startswith("-"))


def _canonical(argv: list[str]) -> tuple[str, frozenset[str]]:
    """Canonical (runner, flags) for a test command, or ('', flags) if not one."""
    joined = " ".join(argv)
    match = _PNPM.match(joined)
    if match is not None:
        return "vitest", _flags(match.group(1))
    match = _VITEST.match(joined)
    if match is not None:
        return "vitest", _flags(match.group(1))
    return "", frozenset()


def _join_continuations(text: str) -> list[str]:
    """Logical command lines: a trailing backslash joins the next line."""
    logical: list[str] = []
    pending: str | None = None
    for line in text.splitlines():
        stripped = line.strip()
        if pending is None:
            if not stripped or stripped.startswith("#"):
                continue
            pending = stripped
        else:
            pending = f"{pending} {stripped}"
        if pending.endswith("\\"):
            pending = pending[:-1].rstrip()
            continue
        logical.append(pending)
        pending = None
    if pending is not None:
        logical.append(pending)
    return logical


def _suites(text: str) -> list[list[str]]:
    """Every candidate test command line in a home, as argument lists."""
    found: list[list[str]] = []
    for line in _join_continuations(text):
        tokens = line.split()
        if not tokens or tokens[0] not in {"pnpm", "vitest"}:
            continue
        found.append(tokens)
    return found


def check() -> int:
    manifest: dict[str, object] = json.loads(MANIFEST.read_text(encoding="utf-8"))
    config: dict[str, object] = manifest["release_suite"]  # type: ignore[assignment]
    source_gate: str = str(config["source_gate"])
    package_rel: str = str(config["package_manifest"])
    homes: list[str] = list(config["homes"])  # type: ignore[arg-type]

    gate = next((g for g in verify_all.GATES if g["name"] == source_gate), None)
    if gate is None:
        print(f"RELEASE-SUITE GATE: no `{source_gate}` gate in scripts/verify_all.py")
        return 1
    expected = _canonical(list(gate["cmd"]))
    if expected[0] == "":
        print(f"RELEASE-SUITE GATE: the `{source_gate}` gate is not a recognised test command")
        return 1

    package_manifest: Path = REPO / package_rel
    if not package_manifest.exists():
        print(f"RELEASE-SUITE GATE: package manifest {package_rel} is missing")
        return 1
    scripts: dict[str, object] = json.loads(
        package_manifest.read_text(encoding="utf-8")
    ).get("scripts", {})
    test_script = str(scripts.get("test", ""))
    if not test_script.startswith("vitest run"):
        print(
            f"RELEASE-SUITE GATE: {package_rel} scripts.test is {test_script!r}; "
            "the aggregate gate expects `vitest run`"
        )
        return 1

    violations: list[str] = []
    for home in homes:
        path: Path = REPO / home
        if not path.exists():
            violations.append(f"{home}: pinned file is missing — remove or fix the manifest entry")
            continue
        found = [
            command
            for command in _suites(path.read_text(encoding="utf-8"))
            if _canonical(command)[0] != ""
        ]
        if not found:
            violations.append(
                f"{home}: runs no `pnpm --dir mobile run test` — the release suite must "
                "re-run the aggregate's tests before signing"
            )
            continue
        for command in found:
            canonical = _canonical(command)
            if canonical != expected:
                flags = " ".join(sorted(canonical[1])) or "no flags"
                violations.append(
                    f"{home}: runs `{' '.join(command)}` but the `{source_gate}` gate runs "
                    f"`{' '.join(gate['cmd'])}` ({flags}) — the signed artifact must be gated "
                    "by the same suite the merge gate runs"
                )

    if violations:
        print("RELEASE-SUITE GATE: the release suite and the aggregate disagree")
        for violation in violations:
            print(f"  {violation}")
        return 1

    print(
        f"RELEASE-SUITE GATE: {len(homes)} release workflow(s) run the `{source_gate}` suite "
        f"(`{' '.join(gate['cmd'])}`)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(check())
