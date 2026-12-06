/**
 * Appearance preference — the host `ui-theme` namespace over the settings
 * plane.
 *
 * The three host preferences live in the host user-settings document's
 * `ui-theme` namespace under `preference` (`light`/`dark`/`system`), exactly as
 * the reference web client persists them
 * (`reference/.../client/ui-theme/src/theme-settings.ts`). Reads ride
 * `settings/describe`; writes ride `settings/mutate` with the revision the last
 * describe reported as the CAS guard — the same rule the Flutter
 * `ThemePreferenceController` applies.
 *
 * `SettingsThemeClient` owns the optimistic selection: the preference flips on
 * the tap so the theme changes immediately, and a refused or stale write snaps
 * it back and reports `failed`.
 */

import type { DshRpcCaller } from './rpc'
import { DshRpcError, unwrapRpcResult } from './rpc'
import {
  asRecord,
  optionalNumber,
  requireArray,
  requireBoolean,
  requireObject,
} from './wire'
import { DSH_RPC_ENDPOINTS } from './wire-endpoints'

/** The settings namespace the host theme preference lives in. */
export const THEME_SETTINGS_NAMESPACE = 'ui-theme'

/** The field carrying the selected built-in theme preference. */
export const THEME_PREFERENCE_FIELD = 'preference'

/** The host's closed preference union. */
export type ThemePreference = 'light' | 'dark' | 'system'

/** Every accepted host preference, in the host's declared order. */
export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system']

/** One resolved read of the host appearance namespace. */
export interface ThemeSettingsSnapshot {
  /** The persisted host preference; `system` while unread or unknown. */
  readonly preference: ThemePreference
  /** The `ui-theme` revision the describe reported (the write's CAS guard). */
  readonly revision: number | null
  /** Whether the host exposed the `ui-theme.preference` field. */
  readonly exposed: boolean
  /** Whether the host accepts settings writes at all. */
  readonly writable: boolean
}

/** What one settings write changed. */
export interface ThemeSettingsWrite {
  /** The preference the host now reports. */
  readonly preference: ThemePreference
  /** The namespace's new revision. */
  readonly revision: number | null
  /** Whether the new namespace value exposes the preference field. */
  readonly exposed: boolean
}

/** The resolved appearance state the appearance surface renders. */
export interface ThemePreferenceState extends ThemeSettingsSnapshot {
  /** A describe is in flight. */
  readonly loading: boolean
  /** A write is in flight. */
  readonly saving: boolean
  /** The last read or write failed; the row offers a retry. */
  readonly failed: boolean
}

/** The state before any read. */
export const kInitialThemePreferenceState: ThemePreferenceState = Object.freeze({
  preference: 'system',
  revision: null,
  exposed: false,
  writable: false,
  loading: false,
  saving: false,
  failed: false,
})

/**
 * Read the appearance namespace.
 *
 * @param rpc - the backend's unary endpoint caller.
 * @param signal - optional caller cancellation.
 * @returns the host's resolved appearance facts.
 * @throws {DshRpcError} when the host refuses `settings/describe`.
 * @throws {WireDecodeError} when the described document is malformed.
 */
export async function readThemeSettings(
  rpc: DshRpcCaller,
  signal?: AbortSignal,
): Promise<ThemeSettingsSnapshot> {
  const value = unwrapRpcResult(
    await rpc<unknown>(DSH_RPC_ENDPOINTS.settingsDescribe, {}, signal),
  )
  const document = requireObject(value, 'value')
  const writable = requireBoolean(document, 'writable')
  const namespaces = requireArray(document, 'namespaces')

  let namespace: Record<string, unknown> | null = null
  for (let index = 0; index < namespaces.length; index++) {
    const candidate = requireObject(namespaces[index], `namespaces[${index}]`)
    if (candidate.ns === THEME_SETTINGS_NAMESPACE) {
      namespace = candidate
      break
    }
  }
  if (namespace === null) {
    return { preference: 'system', revision: null, exposed: false, writable }
  }

  const namespaceValue = asRecord(namespace.value)
  const exposed = namespaceValue !== null && Object.hasOwn(namespaceValue, THEME_PREFERENCE_FIELD)
  return {
    preference: decodePreference(namespaceValue) ?? 'system',
    revision: optionalNumber(namespace, 'revision'),
    exposed,
    writable,
  }
}

/**
 * Write one appearance preference with the described revision as the CAS guard.
 *
 * @param rpc - the backend's unary endpoint caller.
 * @param preference - the selected host preference.
 * @param expectedRevision - the revision the last describe reported; null writes unconditionally.
 * @param signal - optional caller cancellation.
 * @returns the namespace facts after the write.
 * @throws {DshRpcError} carrying `settings/conflict` when the revision moved.
 */
export async function writeThemeSetting(
  rpc: DshRpcCaller,
  preference: ThemePreference,
  expectedRevision: number | null,
  signal?: AbortSignal,
): Promise<ThemeSettingsWrite> {
  const args: Record<string, unknown> = {
    ns: THEME_SETTINGS_NAMESPACE,
    ops: [{ op: 'set', path: [THEME_PREFERENCE_FIELD], value: preference }],
  }
  if (expectedRevision !== null) args.expectedRevision = expectedRevision
  const value = unwrapRpcResult(
    await rpc<unknown>(DSH_RPC_ENDPOINTS.settingsMutate, args, signal),
  )
  const namespace = requireObject(value, 'value')
  const namespaceValue = asRecord(namespace.value)
  return {
    preference: decodePreference(namespaceValue) ?? preference,
    revision: optionalNumber(namespace, 'revision'),
    exposed: namespaceValue !== null && Object.hasOwn(namespaceValue, THEME_PREFERENCE_FIELD),
  }
}

/**
 * Resolve one stored wire value to the closed preference union.
 *
 * @param value - the `ui-theme` namespace value object, when present.
 * @returns the known preference, or null.
 */
function decodePreference(value: Record<string, unknown> | null): ThemePreference | null {
  const stored = value?.[THEME_PREFERENCE_FIELD]
  return THEME_PREFERENCES.find((preference) => preference === stored) ?? null
}

/** One listener of the appearance state. */
export type ThemePreferenceListener = (state: ThemePreferenceState) => void

/**
 * UDF controller over the host `ui-theme` namespace.
 *
 * Reads on construction, publishes every change, writes the preference with the
 * described revision as CAS guard, confirms with a fresh describe, and reverts
 * an optimistic selection when the host refuses it.
 */
export class SettingsThemeClient {
  private readonly rpc: DshRpcCaller
  private readonly listeners = new Set<ThemePreferenceListener>()
  private state: ThemePreferenceState = kInitialThemePreferenceState
  private disposed = false

  /**
   * @param rpc - the backend's unary endpoint caller.
   */
  constructor(rpc: DshRpcCaller) {
    this.rpc = rpc
    void this.refresh()
  }

  /** The current appearance state. */
  getState(): ThemePreferenceState {
    return this.state
  }

  /**
   * Observe state replacements.
   *
   * @param listener - invoked after each change.
   * @returns the disposer removing the listener.
   */
  subscribe(listener: ThemePreferenceListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Re-describe the namespace and adopt what the host reports. */
  async refresh(): Promise<void> {
    if (this.disposed) return
    this.publish({ ...this.state, loading: true, failed: false })
    try {
      const snapshot = await readThemeSettings(this.rpc)
      if (this.disposed) return
      this.publish({
        ...snapshot,
        loading: false,
        saving: false,
        failed: false,
      })
    } catch {
      if (this.disposed) return
      this.publish({ ...this.state, loading: false, failed: true })
    }
  }

  /**
   * Persist one preference.
   *
   * The selection updates optimistically — the app theme flips with the tap —
   * and reverts when the host refuses the write.
   *
   * @param preference - the selected host preference.
   */
  async select(preference: ThemePreference): Promise<void> {
    const before = this.state
    if (this.disposed || preference === before.preference || before.saving) return
    this.publish({ ...before, preference, saving: true, failed: false })
    try {
      await writeThemeSetting(this.rpc, preference, before.revision)
      await this.refresh()
    } catch {
      if (this.disposed) return
      this.publish({ ...before, saving: false, failed: true })
    }
  }

  /** Stop publishing; an in-flight read or write is ignored when it settles. */
  dispose(): void {
    this.disposed = true
    this.listeners.clear()
  }

  /**
   * Whether one thrown write is the stale-revision refusal, so a caller can
   * distinguish "re-read and retry" from a plain failure.
   *
   * @param error - the thrown value.
   * @returns true for `settings/conflict`.
   */
  static isConflict(error: unknown): error is DshRpcError {
    return error instanceof DshRpcError && error.code === 'settings/conflict'
  }

  private publish(next: ThemePreferenceState): void {
    this.state = next
    for (const listener of this.listeners) {
      try {
        listener(next)
      } catch {
        // A surface listener must never break the controller's state machine.
      }
    }
  }
}
