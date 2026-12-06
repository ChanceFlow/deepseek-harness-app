#!/usr/bin/env python3
"""Gate: the Android manifests declare what the shell's audio, notifications
and keep-alive paths need.

Three declarations fail silently when dropped:

* `RECORD_AUDIO` / `MODIFY_AUDIO_SETTINGS` — the page's `getUserMedia` rejects
  with `NotReadableError "Could not start audio source"` only on a phone, where
  Chromium's `AudioManagerAndroid` needs the permission to select the
  communication device. The Expo config plugin is the only writer of the
  generated project's permissions, so the gate reads the plugin.

* `POST_NOTIFICATIONS` / `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` — Android 13+
  gates the notification row on the runtime permission, and the battery
  exemption dialog is exported only to callers holding that permission. Both
  are declared by the plugin.

* `android.hardware.microphone` — a required feature silently narrows installs
  to devices that have a microphone; the plugin declares it optional
  (`android:required="false"`).

The keep-alive service lives in the native module's own manifest, which Expo
autolinking merges into the app: `DshKeepAliveService` must declare both
`specialUse` (API 34+) and `dataSync` (API 29–33) foreground-service types.

When `mobile/android/app/src/main/AndroidManifest.xml` exists (a developer's
`expo prebuild` output), the gate parses it too, so a template that drops a
permission or makes the microphone required fails here instead of on a device.

Exit code 0 = every declaration is present, 1 = a declaration is missing,
malformed, or a manifest cannot be read.
"""

from __future__ import annotations

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

REPO: Path = Path(__file__).resolve().parent.parent
PLUGIN: Path = REPO / "mobile" / "plugins" / "withDshAndroidBuild.ts"
HOST_CORE_MANIFEST: Path = (
    REPO / "mobile" / "modules" / "dsh-host-core" / "android" / "src" / "main" / "AndroidManifest.xml"
)
APP_MANIFEST: Path = (
    REPO / "mobile" / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
)
ANDROID_NS: str = "{http://schemas.android.com/apk/res/android}"
KEEP_ALIVE_SERVICE: str = "expo.modules.dshhostcore.keepalive.DshKeepAliveService"

# The declaration each permission prevents a silent failure for.
REQUIRED_PERMISSIONS: dict[str, str] = {
    "android.permission.RECORD_AUDIO": "the page's capture ask cannot be granted without it",
    "android.permission.MODIFY_AUDIO_SETTINGS": (
        "Chromium's AudioManagerAndroid needs it to select the communication "
        "device; without it capture returns NotReadableError"
    ),
    "android.permission.POST_NOTIFICATIONS": (
        "Android 13+ hides the notification row without the runtime permission"
    ),
    "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS": (
        "the battery-exemption dialog reports false instead of opening"
    ),
}
MICROPHONE_FEATURE: str = "android.hardware.microphone"
FEATURE_OPTIONAL: re.Pattern[str] = re.compile(
    r"""['"]android:required['"]\s*:\s*['"]false['"]"""
)


def rel(path: Path) -> str:
    """Repository-relative label for gate output."""
    try:
        return path.relative_to(REPO).as_posix()
    except ValueError:
        return str(path)


def string_entries(block: str) -> set[str]:
    """The single-quoted string literals in a TypeScript array block (comments ignored)."""
    stripped = re.sub(r"//.*", "", block)
    return set(re.findall(r"'([^']*)'", stripped))


def check_plugin(violations: list[str]) -> None:
    """Hold the Expo config plugin to the generated manifest contract."""
    if not PLUGIN.exists():
        violations.append(f"{rel(PLUGIN)}: config plugin is missing")
        return
    text: str = PLUGIN.read_text(encoding="utf-8")
    # The constants are hand-wrapped across lines; locate each named array.
    arrays: dict[str, set[str]] = {}
    for name in ("REQUIRED_PERMISSIONS", "OPTIONAL_FEATURES"):
        match = re.search(
            r"const\s+" + name + r"\s*=\s*\[(.*?)\]\s*as\s+const",
            text,
            re.DOTALL,
        )
        if match is None:
            violations.append(f"{rel(PLUGIN)}: `{name}` array is missing — extend the gate")
            continue
        arrays[name] = string_entries(match.group(1))

    declared_permissions: set[str] = arrays.get("REQUIRED_PERMISSIONS", set())
    for permission, reason in REQUIRED_PERMISSIONS.items():
        if permission not in declared_permissions:
            violations.append(
                f"{rel(PLUGIN)}: missing `{permission}` in REQUIRED_PERMISSIONS — {reason}"
            )

    optional_features: set[str] = arrays.get("OPTIONAL_FEATURES", set())
    if MICROPHONE_FEATURE not in optional_features:
        violations.append(
            f"{rel(PLUGIN)}: missing `{MICROPHONE_FEATURE}` in OPTIONAL_FEATURES — "
            "a device without a microphone could not install"
        )
    if FEATURE_OPTIONAL.search(text) is None:
        violations.append(
            f"{rel(PLUGIN)}: no `android:required: 'false'` feature transform — "
            "an optional feature would be merged as required"
        )


def check_host_core_manifest(violations: list[str]) -> None:
    """The module manifest must declare the keep-alive service and both types."""
    if not HOST_CORE_MANIFEST.exists():
        violations.append(f"{rel(HOST_CORE_MANIFEST)}: module manifest is missing")
        return
    try:
        root: ET.Element = ET.parse(HOST_CORE_MANIFEST).getroot()
    except (OSError, ET.ParseError) as error:
        violations.append(f"{rel(HOST_CORE_MANIFEST)}: cannot parse ({error})")
        return
    services: list[ET.Element] = [
        element
        for element in root.findall("application/service")
        if element.get(f"{ANDROID_NS}name") == KEEP_ALIVE_SERVICE
    ]
    if not services:
        violations.append(
            f"{rel(HOST_CORE_MANIFEST)}: missing <service "
            f"android:name=\"{KEEP_ALIVE_SERVICE}\"/>"
        )
        return
    service: ET.Element = services[0]
    types: set[str] = {
        part.strip()
        for part in (service.get(f"{ANDROID_NS}foregroundServiceType") or "").split("|")
        if part.strip()
    }
    for service_type in ("specialUse", "dataSync"):
        if service_type not in types:
            violations.append(
                f"{rel(HOST_CORE_MANIFEST)}: {KEEP_ALIVE_SERVICE} declares "
                f"foregroundServiceType {sorted(types)} — missing `{service_type}`"
            )


def check_app_manifest(violations: list[str]) -> None:
    """Parse a generated app manifest when a prebuild has written one."""
    if not APP_MANIFEST.exists():
        return
    try:
        root: ET.Element = ET.parse(APP_MANIFEST).getroot()
    except (OSError, ET.ParseError) as error:
        violations.append(f"{rel(APP_MANIFEST)}: cannot parse ({error})")
        return
    declared: set[str | None] = {
        element.get(f"{ANDROID_NS}name") for element in root.findall("uses-permission")
    }
    for permission in REQUIRED_PERMISSIONS:
        if permission not in declared:
            violations.append(
                f"{rel(APP_MANIFEST)}: missing <uses-permission "
                f"android:name=\"{permission}\"/>"
            )
    features: dict[str | None, str | None] = {
        element.get(f"{ANDROID_NS}name"): element.get(f"{ANDROID_NS}required")
        for element in root.findall("uses-feature")
    }
    if MICROPHONE_FEATURE not in features:
        violations.append(
            f"{rel(APP_MANIFEST)}: missing <uses-feature "
            f"android:name=\"{MICROPHONE_FEATURE}\" android:required=\"false\"/>"
        )
    elif features[MICROPHONE_FEATURE] != "false":
        violations.append(
            f"{rel(APP_MANIFEST)}: {MICROPHONE_FEATURE} has "
            f"android:required=\"{features[MICROPHONE_FEATURE]}\"; it must be \"false\""
        )


def check() -> int:
    violations: list[str] = []
    check_plugin(violations)
    check_host_core_manifest(violations)
    check_app_manifest(violations)

    if violations:
        print("ANDROID-MANIFEST GATE: violations found:")
        for violation in violations:
            print(f"  {violation}")
        return 1
    print("ANDROID-MANIFEST GATE: CLEAN")
    return 0


if __name__ == "__main__":
    sys.exit(check())
