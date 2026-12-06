#!/usr/bin/env bash
# oxlint wrapper for lefthook's staged React Native files — the auto-fixing
# checkpoint mobile/ used to lack. The hook must lint the files the commit
# actually contains, not the whole tree: a pre-existing violation in an
# untouched file should not block an unrelated commit.
#
# Usage (from lefthook.yml):
#   bash scripts/git-hooks/oxlint-staged.sh {staged_files}
#
# Paths arrive relative to the repository root. `pnpm --dir mobile` runs the
# command with mobile/ as its working directory, where mobile/.oxlintrc.json
# lives, so the `mobile/` prefix is dropped here. `--fix` repairs what oxlint
# can; the lefthook job's `stage_fixed: true` stages those repairs, and any
# remaining diagnostic prints its file and rule and fails the commit.
set -euo pipefail

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pre-commit: pnpm is not on PATH — run 'pnpm --dir mobile install' once for this checkout" >&2
  exit 1
fi

files=()
for path in "$@"; do
  case "$path" in
    mobile/*) files+=("${path#mobile/}") ;;
    # Not a mobile file (the caller's glob should prevent this); a path
    # handed to oxlint from the wrong package root fails the whole run.
    *) ;;
  esac
done

[ "${#files[@]}" -gt 0 ] || exit 0

exec pnpm --dir mobile exec oxlint --fix "${files[@]}"
