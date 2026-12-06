#!/usr/bin/env python3
"""TypeScript import-boundary gate for the React Native shell.

The anti-corruption boundary is one direction of dependency, and the dsh wire
packages stay behind the adapter. The RN tree splits the old Dart packages into
directories under `mobile/src/`, so the gate holds the equivalent rules:

  - `domain/` imports nothing outside its own directory tree: no React, React
    Native, Expo, Zustand, MMKV, `@deepseek-ai/*`, and none of the sibling
    `adapter/`, `state/`, `platform/`, `shell/`, `screens/` or `runtime/`.
  - `shell/`, `screens/`, `notifications/`, `state/`, `theme/` and `i18n/`
    never reach the wire layer (`adapter/` or `@deepseek-ai/*`).
  - Only `runtime/` and `adapter/` own the wire layer; a file anywhere else
    under `mobile/src/` that imports `adapter/` or `@deepseek-ai/*` fails.

`mobile/src/__tests__/` is outside the scan: a test may import either side of
the seam to build its fixture, and the production rule is what ships.

Exit code 0 = CLEAN, 1 = violations found (each printed with file:line).
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
SRC: Path = REPO / "mobile" / "src"

DOMAIN_DIR: Path = SRC / "domain"
RUNTIME_DIR: Path = SRC / "runtime"
ADAPTER_DIR: Path = SRC / "adapter"

# Sibling modules the pure domain layer may not reach for.
DOMAIN_FORBIDDEN_DIRS: tuple[Path, ...] = (
    ADAPTER_DIR,
    SRC / "state",
    SRC / "platform",
    SRC / "shell",
    SRC / "screens",
    SRC / "runtime",
)

# Package prefixes the pure domain layer may not import.
DOMAIN_FORBIDDEN_PACKAGES: tuple[str, ...] = (
    "react",
    "react-native",
    "zustand",
    "react-native-mmkv",
)
DOMAIN_FORBIDDEN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^expo(?:$|[-/])"),
    re.compile(r"^@deepseek-ai/"),
)

# Directories the wire-boundary rule names explicitly (the rest of src is held
# to the same rule by the global check below).
WIRE_CONSUMERS: tuple[str, ...] = (
    "shell",
    "screens",
    "notifications",
    "state",
    "theme",
    "i18n",
)

IMPORT_SPECIFIER: re.Pattern[str] = re.compile(
    r"""(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]"""
)


def relative_target(source: Path, specifier: str) -> Path | None:
    """Resolve a relative module specifier to a normalized path, else None."""
    if not specifier.startswith("."):
        return None
    return Path(os.path.normpath(source.parent / specifier))


def within(target: Path, directory: Path) -> bool:
    """Whether `target` is `directory` or lives under it."""
    return target == directory or directory in target.parents


def package_violation(specifier: str, banned: tuple[str, ...]) -> bool:
    """Whether a package specifier names a banned package or a subpath of one."""
    for name in banned:
        if specifier == name or specifier.startswith(f"{name}/"):
            return True
    return False


def source_files() -> list[Path]:
    """Production TypeScript sources under `mobile/src`, tests excluded."""
    files: list[Path] = []
    for path in sorted(SRC.rglob("*")):
        if not path.is_file() or path.suffix not in {".ts", ".tsx"}:
            continue
        if "__tests__" in path.parts:
            continue
        files.append(path)
    return files


def check() -> int:
    if not SRC.is_dir():
        print(f"TS-BOUNDARIES GATE: source root {SRC} does not exist")
        return 1

    violations: list[str] = []
    scanned: int = 0
    for path in source_files():
        rel: str = path.relative_to(REPO).as_posix()
        scanned += 1
        lines: list[str] = path.read_text(encoding="utf-8").splitlines()
        in_domain: bool = within(path, DOMAIN_DIR)
        may_import_wire: bool = within(path, RUNTIME_DIR) or within(path, ADAPTER_DIR)
        consumer: str | None = next(
            (name for name in WIRE_CONSUMERS if within(path, SRC / name)), None
        )
        owner: str = f"{consumer}/" if consumer is not None else "everything above the adapter"
        for number, line in enumerate(lines, start=1):
            for match in IMPORT_SPECIFIER.finditer(line):
                specifier: str = match.group(1)
                target: Path | None = relative_target(path, specifier)

                if in_domain:
                    if package_violation(specifier, DOMAIN_FORBIDDEN_PACKAGES) or any(
                        pattern.search(specifier) for pattern in DOMAIN_FORBIDDEN_PATTERNS
                    ):
                        violations.append(
                            f"{rel}:{number}: domain must not import `{specifier}` — "
                            "the domain layer is pure TypeScript"
                        )
                    if target is not None:
                        for forbidden in DOMAIN_FORBIDDEN_DIRS:
                            if within(target, forbidden):
                                violations.append(
                                    f"{rel}:{number}: domain must not import "
                                    f"`{specifier}` ({forbidden.name}/) — the domain layer "
                                    "imports only its own modules"
                                )
                                break

                if not may_import_wire and not in_domain:
                    if specifier.startswith("@deepseek-ai/"):
                        violations.append(
                            f"{rel}:{number}: {owner} must not import `{specifier}` — "
                            "only runtime/ and adapter/ own the wire layer"
                        )
                    if target is not None and within(target, ADAPTER_DIR):
                        violations.append(
                            f"{rel}:{number}: {owner} must not import `{specifier}` — "
                            "only runtime/ and adapter/ own the wire layer"
                        )

    if violations:
        print("TS-BOUNDARIES GATE: violations found:")
        for violation in violations:
            print(f"  {violation}")
        return 1
    print(f"TS-BOUNDARIES GATE: CLEAN ({scanned} files scanned)")
    return 0


if __name__ == "__main__":
    sys.exit(check())
