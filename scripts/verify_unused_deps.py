#!/usr/bin/env python3
"""Unused-dependency gate for the React Native workspace.

`mobile/package.json` is the one dependency graph: a package declared in
`dependencies` or `devDependencies` that no file under `mobile/` imports and no
build config names is dead weight in the install, the lockfile and (for an
Expo module) the autolinked native project. This is the cheap, high-value
subset of knip's dependency scan.

Semantics:
  - A dependency is used when an import/require/mock specifier under
    `mobile/` names it (or a subpath of it), or when a quoted token in a build
    config (Babel, Metro, Expo, Vitest, tsconfig, a module's
    `expo-module.config.json`) names it. Expo autolinks a module from
    `package.json` alone, so a config-listed plugin counts.
  - `node_modules/`, `.dsh-upstream/`, `.expo/`, `android/`, `ios/`, `dist/`
    and `coverage/` are outside the scan: generated code is not a call site.
  - Build-tool and runtime-peer entries that are consumed by the toolchain,
    Babel transform output or another package's peer graph live in
    `gates_manifest.json` (`unused_deps.allowlist`, one reviewed reason each).
  - An allowlist entry no longer declared by the manifest is a stale entry and
    fails, so the list cannot outlive the dependency.

Exit code 0 = CLEAN, 1 = unused dependencies or stale allowlist entries.
"""

from __future__ import annotations

import fnmatch
import json
import re
import sys
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
MANIFEST: Path = REPO / "scripts" / "gates_manifest.json"

SKIP_DIR_NAMES: set[str] = {
    ".git",
    ".dsh-upstream",
    ".expo",
    "android",
    "ios",
    "dist",
    "coverage",
    "node_modules",
    "build",
}
SCAN_SUFFIXES: set[str] = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"}
SPECIFIER: re.Pattern[str] = re.compile(
    r"""(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bmock\s*\(\s*)['"]([^'"]+)['"]"""
)
QUOTED: re.Pattern[str] = re.compile(r"""['"]([^'"]+)['"]""")
CONFIG_NAMES: set[str] = {
    "app.config.ts",
    "babel.config.js",
    "metro.config.js",
    "tsconfig.json",
    "vitest.config.ts",
    "pnpm-workspace.yaml",
}


def package_of(specifier: str) -> str | None:
    """The npm package a module specifier resolves to, or None for a relative."""
    if specifier.startswith((".", "/")) or specifier.startswith("node:"):
        return None
    parts = specifier.split("/")
    if specifier.startswith("@") and len(parts) >= 2:
        return "/".join(parts[:2])
    return parts[0]


def scan_files(root: Path, package_manifest: Path) -> list[Path]:
    """Source and config files that can name a dependency."""
    files: list[Path] = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        if SKIP_DIR_NAMES & set(path.parts):
            continue
        if path == package_manifest or path.name == "pnpm-lock.yaml":
            continue
        if path.suffix in SCAN_SUFFIXES:
            files.append(path)
    return files


def used_dependencies(root: Path, package_manifest: Path) -> set[str]:
    """Package names named by an import/mock or by a build-config literal."""
    used: set[str] = set()
    for path in scan_files(root, package_manifest):
        try:
            text: str = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for specifier in SPECIFIER.findall(text):
            name = package_of(specifier)
            if name is not None:
                used.add(name)
        if path.name in CONFIG_NAMES or path.name == "expo-module.config.json":
            for token in QUOTED.findall(text):
                name = package_of(token)
                if name is not None:
                    used.add(name)
    return used


def allowlisted(name: str, allowlist: dict[str, str]) -> bool:
    """Whether a name matches an allowlist entry (glob for `@types/*`)."""
    return any(
        name == pattern or (pattern.endswith("*") and fnmatch.fnmatch(name, pattern))
        for pattern in allowlist
    )


def check() -> int:
    manifest: dict[str, object] = json.loads(MANIFEST.read_text(encoding="utf-8"))
    config: dict[str, object] = manifest["unused_deps"]  # type: ignore[assignment]
    package_manifest: Path = REPO / str(config["package"])
    root: Path = REPO / str(config["root"])
    allowlist: dict[str, str] = dict(config.get("allowlist", {}))  # type: ignore[arg-type]

    if not package_manifest.exists():
        print(f"UNUSED DEPS: {package_manifest.relative_to(REPO).as_posix()} is missing")
        return 1
    payload: dict[str, object] = json.loads(package_manifest.read_text(encoding="utf-8"))
    declared: dict[str, str] = {}
    for section in ("dependencies", "devDependencies"):
        entries: object = payload.get(section, {})
        if not isinstance(entries, dict):
            continue
        for name in entries:
            declared[str(name)] = section

    used: set[str] = used_dependencies(root, package_manifest)
    failures: list[str] = []
    for name in sorted(declared):
        if name in used or allowlisted(name, allowlist):
            continue
        failures.append(
            f"{name} (declared in {declared[name]}, never imported and named by no config)"
        )
    for pattern in sorted(allowlist):
        matched = [
            name
            for name in declared
            if name == pattern or (pattern.endswith("*") and fnmatch.fnmatch(name, pattern))
        ]
        if not matched:
            failures.append(
                f"{pattern} is in unused_deps.allowlist but no longer declared — remove the entry"
            )

    if not failures:
        print(
            f"UNUSED DEPS: CLEAN ({len(declared)} packages, "
            f"{len(used)} imported/config-named, {len(allowlist)} allowlisted)"
        )
        return 0
    print("UNUSED DEPS: violations found")
    for failure in sorted(failures):
        print(f"  - {failure}")
    return 1


if __name__ == "__main__":
    sys.exit(check())
