# Project Skills

Project-scoped Agent Skills for this repository. Loaded automatically by the
harness from `.agents/skills/` (the standard agents-spec location) when working
inside this repo.

## Repository Skills

| Skill | Purpose |
|---|---|
| [`react-native-expo`](react-native-expo/SKILL.md) | Engineering guide for this repository's React Native 0.88 / Expo 58 client: React components, Reanimated worklets, Expo config plugins, native modules, Vitest (`vitest-native` + RNTL), MMKV/Zustand stores, and Android prebuild/APK workflows |

The `dsh-close-out` and `dsh-wire-parity` skills are **local-only**:
`.gitignore` excludes their directories, so they exist in a developer's
checkout and never in a clone. They are named in backticks rather than linked
for that reason — a link to an ignored path resolves here and breaks
everywhere else.
