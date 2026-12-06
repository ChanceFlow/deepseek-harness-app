#!/usr/bin/env python3
"""Gate: the two JSON dictionaries carry the same keys and every key is used.

Every user-visible shell string lives in `mobile/src/i18n/en.json` and
`zh.json` (both locales, one change). A key added to one file only compiles,
ships, and falls back to the other language at runtime, where nothing fails.
A key nobody references is dead weight that keeps the dictionaries out of
parity with the surface they describe.

The gate enforces:
  - identical key sets (both directions),
  - sorted keys in both files, so a diff stays reviewable,
  - identical `{{placeholder}}` sets per key,
  - every `en.json` key referenced by a file under the source root. i18next
    plural suffixes (`_zero`, `_one`, `_two`, `_few`, `_many`, `_other`) fold
    onto the base key, so `errorLogsCountBadge_one` is satisfied by a
    `t('errorLogsCountBadge', { count })` call site.

Configuration lives in gates_manifest.json (`i18n`).

Exit code 0 = CLEAN, 1 = violations found.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
MANIFEST: Path = REPO / "scripts" / "gates_manifest.json"

PLACEHOLDER: re.Pattern[str] = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")
QUOTED: re.Pattern[str] = re.compile(r"""['"]([A-Za-z0-9_]+)['"]""")


def load_dictionary(rel: str, violations: list[str]) -> dict[str, str]:
    """Load one locale file, reporting a missing or malformed file."""
    path: Path = REPO / rel
    if not path.exists():
        violations.append(f"{rel}: dictionary is missing — remove or fix the manifest entry")
        return {}
    try:
        payload: object = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        violations.append(f"{rel}: invalid JSON ({error})")
        return {}
    if not isinstance(payload, dict):
        violations.append(f"{rel}: dictionary must be a JSON object")
        return {}
    values: dict[str, str] = {}
    for key, value in payload.items():
        if not isinstance(value, str):
            violations.append(f"{rel}: value for '{key}' is not a string")
            continue
        values[str(key)] = value
    return values


def placeholders(value: str) -> set[str]:
    """Placeholder names in one dictionary value."""
    return set(PLACEHOLDER.findall(value))


def source_references(root: Path, skip: set[Path]) -> set[str]:
    """Every quoted identifier-like token used in source files under root."""
    found: set[str] = set()
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path in skip:
            continue
        if path.suffix not in {".ts", ".tsx"}:
            continue
        try:
            text: str = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        found.update(QUOTED.findall(text))
    return found


def check() -> int:
    manifest: dict[str, object] = json.loads(MANIFEST.read_text(encoding="utf-8"))
    config: dict[str, object] = manifest["i18n"]  # type: ignore[assignment]
    files: list[str] = list(config["json"])  # type: ignore[arg-type]
    source_root: Path = REPO / str(config["source_root"])
    plural_suffixes: list[str] = list(config.get("plural_suffixes", []))  # type: ignore[arg-type]

    if len(files) < 2:
        print("I18N-JSON GATE: the manifest must name at least two locales")
        return 1

    violations: list[str] = []
    dictionaries: dict[str, dict[str, str]] = {}
    for rel in files:
        dictionaries[rel] = load_dictionary(rel, violations)
    if violations:
        print("I18N-JSON GATE: violations found:")
        for violation in violations:
            print(f"  {violation}")
        return 1

    reference: str = files[0]
    reference_keys: set[str] = set(dictionaries[reference])
    for rel in files:
        keys: list[str] = list(dictionaries[rel])
        key_set: set[str] = set(keys)
        for key in sorted(reference_keys - key_set):
            violations.append(f"{rel}: missing key '{key}' present in {reference}")
        for key in sorted(key_set - reference_keys):
            violations.append(f"{reference}: missing key '{key}' present in {rel}")
        if keys != sorted(keys):
            first = next((i for i in range(1, len(keys)) if keys[i] < keys[i - 1]), None)
            if first is not None:
                violations.append(
                    f"{rel}: keys are not sorted ('{keys[first]}' follows "
                    f"'{keys[first - 1]}') — keep both dictionaries alphabetized"
                )
        for key in sorted(reference_keys & key_set):
            expected: set[str] = placeholders(dictionaries[reference][key])
            actual: set[str] = placeholders(dictionaries[rel][key])
            if actual != expected:
                violations.append(
                    f"{rel}: key '{key}' uses placeholders {sorted(actual)}, "
                    f"{reference} uses {sorted(expected)}"
                )

    if not source_root.is_dir():
        violations.append(f"{source_root.relative_to(REPO).as_posix()}: source root is missing")
    else:
        referenced: set[str] = source_references(
            source_root, {REPO / rel for rel in files}
        )
        suffix_pattern = re.compile(
            r"_(?:" + "|".join(re.escape(suffix) for suffix in plural_suffixes) + r")$"
        )
        for key in sorted(reference_keys):
            base: str = key
            if plural_suffixes and suffix_pattern.search(key):
                base = suffix_pattern.sub("", key)
            if base not in referenced:
                violations.append(
                    f"{files[0]}: key '{key}' is referenced by no file under "
                    f"{source_root.relative_to(REPO).as_posix()} — use it or delete it "
                    "from every locale"
                )

    if violations:
        print("I18N-JSON GATE: violations found:")
        for violation in violations:
            print(f"  {violation}")
        return 1
    print(
        f"I18N-JSON GATE: CLEAN ({len(reference_keys)} keys in {len(files)} locales, "
        f"all referenced)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(check())
