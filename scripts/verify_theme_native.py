#!/usr/bin/env python3
"""Gate: the React Native shell takes its colors from the palette and its
corner radii from the named scale.

A hard-coded color survives an appearance change in silence — nothing throws,
the surface just stops matching the palette in one mode, and a review diff
shows a plausible hex. Under the scanned roots every color comes from
`useDshTheme().palette` (the pin's alias table); `mobile/src/theme/` is where
those values live and is deliberately outside the scan.

A hard-coded corner radius is the same failure one step over: the number reads
as a local choice and the surface stops matching the scale beside it. Every
radius comes from `DshRadius.*` (`mobile/src/theme/theme.ts`).

Rejected in scanned files: hex color literals (`#RGB`, `#RGBA`, `#RRGGBB`,
`#RRGGBBAA`), `rgb(...)` / `rgba(...)` strings, CSS color keywords other than
`transparent`, and a numeric literal assigned to `borderRadius`. Comments are
ignored: prose may name a color, code may not.

The gate also runs the generated-token drift check
(`node mobile/scripts/sync_theme_tokens.mjs --check`): the palette tables in
`tokens.generated.ts` are derived from the pinned reference's CSS, and the
check fails when the pin moves without a regeneration.

Configuration lives in gates_manifest.json (`theme`).
Exit code 0 = CLEAN, 1 = violations found.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
MANIFEST: Path = REPO / "scripts" / "gates_manifest.json"

HEX_COLOR: re.Pattern[str] = re.compile(
    r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])"
)
RGB_COLOR: re.Pattern[str] = re.compile(r"\brgba?\s*\(")
COLOR_KEYWORD: re.Pattern[str] = re.compile(
    r"""['"](black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|transparent)['"]"""
)
NUMERIC_RADIUS: re.Pattern[str] = re.compile(r"\bborderRadius\b\s*:\s*-?\d")


def strip_comments(text: str) -> str:
    """Remove `//` and `/* ... */` comments without touching string literals.

    Newlines are preserved (and comment characters become spaces) so every
    reported line number matches the source file.
    """
    out: list[str] = []
    index: int = 0
    length: int = len(text)
    quote: str | None = None
    while index < length:
        char: str = text[index]
        if quote is not None:
            out.append(char)
            if char == "\\" and index + 1 < length:
                out.append(text[index + 1])
                index += 2
                continue
            if char == quote:
                quote = None
            index += 1
            continue
        if char in {"'", '"', "`"}:
            quote = char
            out.append(char)
            index += 1
            continue
        if text.startswith("//", index):
            end: int = text.find("\n", index)
            end = length if end == -1 else end
            out.append(" " * (end - index))
            index = end
            continue
        if text.startswith("/*", index):
            end = text.find("*/", index + 2)
            end = length if end == -1 else end + 2
            out.append("".join("\n" if c == "\n" else " " for c in text[index:end]))
            index = end
            continue
        out.append(char)
        index += 1
    return "".join(out)


def line_of(text: str, position: int) -> int:
    """One-based line number of a character offset."""
    return text.count("\n", 0, position) + 1


def scanned_files(root: Path) -> list[Path]:
    """The TypeScript files a scan target names (a file or a directory tree)."""
    if root.is_file():
        return [root]
    return sorted(
        path
        for path in root.rglob("*")
        if path.is_file() and path.suffix in {".ts", ".tsx"}
    )


def check_sources(config: dict[str, object], violations: list[str]) -> int:
    allowed: set[str] = set(config.get("allow", []))  # type: ignore[arg-type]
    scanned: int = 0
    for entry in config["scan"]:  # type: ignore[index]
        root: Path = REPO / str(entry)
        if not root.exists():
            violations.append(
                f"{entry}: scanned target does not exist — remove or fix the manifest entry"
            )
            continue
        for path in scanned_files(root):
            rel: str = path.relative_to(REPO).as_posix()
            scanned += 1
            text: str = strip_comments(path.read_text(encoding="utf-8"))
            for label, pattern in (
                ("hex color literal", HEX_COLOR),
                ("rgb()/rgba() color", RGB_COLOR),
            ):
                for match in pattern.finditer(text):
                    violations.append(
                        f"{rel}:{line_of(text, match.start())}: {label} "
                        f"`{match.group(0).strip()}` — read the color from "
                        "`useDshTheme().palette`"
                    )
            for match in COLOR_KEYWORD.finditer(text):
                if match.group(1) in allowed:
                    continue
                violations.append(
                    f"{rel}:{line_of(text, match.start())}: raw color keyword "
                    f"`{match.group(0)}` — read the color from "
                    "`useDshTheme().palette` (only `transparent` is allowed)"
                )
            for match in NUMERIC_RADIUS.finditer(text):
                violations.append(
                    f"{rel}:{line_of(text, match.start())}: hardcoded corner radius "
                    f"`{match.group(0)}` — use a `DshRadius.*` step"
                )
    return scanned


def check_tokens(config: dict[str, object], violations: list[str]) -> None:
    """Run the generated-token drift check from the manifest."""
    command: list[str] = [str(part) for part in config["sync_check"]]  # type: ignore[index]
    executable: str | None = shutil.which(command[0])
    if executable is None:
        violations.append(
            f"`{command[0]}` is not on PATH — the token drift check cannot run"
        )
        return
    try:
        result: subprocess.CompletedProcess[str] = subprocess.run(
            [executable, *command[1:]],
            cwd=REPO,
            capture_output=True,
            text=True,
            check=False,
            timeout=300,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        violations.append(f"token drift check could not run ({error})")
        return
    if result.returncode != 0:
        detail: str = (result.stderr or result.stdout).strip()
        violations.append(
            "mobile/src/theme/tokens.generated.ts has drifted from the pinned "
            "reference CSS — run `node mobile/scripts/sync_theme_tokens.mjs`"
            + (f" ({detail.splitlines()[-1]})" if detail else "")
        )


def check() -> int:
    manifest: dict[str, object] = json.loads(MANIFEST.read_text(encoding="utf-8"))
    config: dict[str, object] = manifest["theme"]  # type: ignore[assignment]

    violations: list[str] = []
    scanned: int = check_sources(config, violations)
    check_tokens(config, violations)

    if violations:
        print("THEME GATE: violations found:")
        for violation in violations:
            print(f"  {violation}")
        return 1
    print(f"THEME GATE: CLEAN ({scanned} files scanned, tokens up to date)")
    return 0


if __name__ == "__main__":
    sys.exit(check())
