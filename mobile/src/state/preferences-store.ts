/**
 * Device-local UI preferences — interface language, the OLED appearance
 * override, the notification seats, and the one-shot permission rationale.
 *
 * The host knows nothing about these choices; each is a device fact and lives
 * in the app storage under its Flutter-era key (`app.localePreference`,
 * `app.oledAppearance`, `app.notify.*`,
 * `app.notificationPermissionPrompted`), so a migrated device and a fresh one
 * read one vocabulary. Absent notification keys mean the default `true`.
 */

import { createStore, type StoreApi } from 'zustand/vanilla'

import type { AppNotificationKind } from '../domain'
import { setLocale, type LocalePreference } from '../i18n'
import {
  getAppStorage,
  readBooleanPreference,
  readStringPreference,
  writeBooleanPreference,
  type DshKeyValueStorage,
} from './storage'

/** KV key for the interface language choice. */
export const kAppLocalePreferenceKey = 'app.localePreference'

/** KV key for the device-local OLED appearance flag. */
export const kOledAppearanceKey = 'app.oledAppearance'

/** KV key for the master notification switch. */
export const kAppNotifyEnabledKey = 'app.notify.enabled'

/** KV key for the "new replies" seat (finished turns). */
export const kAppNotifyRepliesKey = 'app.notify.replies'

/** KV key for the "failures and stops" seat. */
export const kAppNotifyFailuresKey = 'app.notify.failures'

/** KV key for the "needs your input" seat (approvals and plan reviews). */
export const kAppNotifyAttentionKey = 'app.notify.attention'

/** Local-state key: whether the rationale has already been shown. */
export const kNotificationPermissionPromptedKey = 'app.notificationPermissionPrompted'

/** The notification seats, all on by default. */
export interface NotificationPreferences {
  /** Master switch: off silences every kind without discarding the seats. */
  readonly enabled: boolean
  /** Finished turns — a new reply in a session the user is not reading. */
  readonly replies: boolean
  /** Turns that failed or were stopped. */
  readonly failures: boolean
  /** Approvals and plan reviews — the host is waiting on the user. */
  readonly attention: boolean
}

/** The all-on defaults an untouched device uses. */
export const kDefaultNotificationPreferences: NotificationPreferences = Object.freeze({
  enabled: true,
  replies: true,
  failures: true,
  attention: true,
})

/**
 * Whether an event of `kind` may be delivered.
 *
 * The master switch wins: off refuses every kind even when its own seat is on.
 *
 * @param preferences - the seats.
 * @param kind - the event kind.
 * @returns true when the kind may surface.
 */
export function allowsNotification(
  preferences: NotificationPreferences,
  kind: AppNotificationKind,
): boolean {
  if (!preferences.enabled) return false
  switch (kind) {
    case 'selectedTurnComplete':
    case 'otherTurnComplete':
      return preferences.replies
    case 'turnFailed':
    case 'turnStopped':
      return preferences.failures
    case 'approvalRequested':
    case 'planReviewRequested':
      return preferences.attention
  }
}

/** The published preferences and their persistence actions. */
export interface PreferencesStoreState {
  /** The stored language choice, or `system` when none was pinned. */
  readonly localePreference: LocalePreference
  /** The device-local OLED override (off unless the user turned it on). */
  readonly oledEnabled: boolean
  /** The notification seats. */
  readonly notifications: NotificationPreferences
  /** Whether this device has already seen the notification rationale. */
  readonly notificationPermissionPrompted: boolean

  /** Re-apply the stored language choice to i18next (call once at launch). */
  initialize(): void
  /** Persist and immediately apply one language choice. */
  setLocalePreference(preference: LocalePreference): void
  /** Persist the OLED override. */
  setOledEnabled(enabled: boolean): void
  /** Persist the master notification switch, keeping the seats. */
  setNotificationsEnabled(enabled: boolean): void
  /** Persist the "new replies" seat. */
  setNotificationReplies(enabled: boolean): void
  /** Persist the "failures and stops" seat. */
  setNotificationFailures(enabled: boolean): void
  /** Persist the "needs your input" seat. */
  setNotificationAttention(enabled: boolean): void
  /** Record that the notification rationale has been shown. */
  markNotificationPermissionPrompted(): void
  /** Whether an event of `kind` may surface. */
  allowsNotification(kind: AppNotificationKind): boolean
}

/** Options for {@link createPreferencesStore}. */
export interface PreferencesStoreOptions {
  /** The storage instance; defaults to the process storage. */
  readonly storage?: DshKeyValueStorage
  /** Applies one language choice; defaults to the i18n module. */
  readonly applyLocale?: (preference: LocalePreference) => Promise<unknown> | unknown
}

/** A Zustand store plus its store API, so tests can drive it without React. */
export type PreferencesStore = StoreApi<PreferencesStoreState>

/**
 * Build one preferences store. Production exports the singleton
 * `usePreferencesStore`; tests build isolated instances over memory storage.
 *
 * @param options - storage and locale-applier overrides.
 * @returns the store API.
 */
export function createPreferencesStore(options: PreferencesStoreOptions = {}): PreferencesStore {
  const storage = options.storage ?? getAppStorage()
  const applyLocale =
    options.applyLocale ??
    ((preference: LocalePreference): Promise<unknown> => setLocale(preference))

  const storedLocale = readStringPreference(kAppLocalePreferenceKey, 'system', storage)
  const localePreference: LocalePreference =
    storedLocale === 'en' || storedLocale === 'zh' ? storedLocale : 'system'

  return createStore<PreferencesStoreState>()((set, get) => {
    /** Applies one seat and persists it, reverting when the write fails. */
    const commit = (
      key: string,
      next: NotificationPreferences,
    ): void => {
      const before = get().notifications
      if (notificationPreferencesEqual(before, next)) return
      set({ notifications: next })
      if (!writeBooleanPreference(key, next[key.split('.').pop() as keyof NotificationPreferences], storage)) {
        set({ notifications: before })
      }
    }

    return {
      localePreference,
      oledEnabled: readBooleanPreference(kOledAppearanceKey, false, storage),
      notifications: {
        enabled: readBooleanPreference(kAppNotifyEnabledKey, true, storage),
        replies: readBooleanPreference(kAppNotifyRepliesKey, true, storage),
        failures: readBooleanPreference(kAppNotifyFailuresKey, true, storage),
        attention: readBooleanPreference(kAppNotifyAttentionKey, true, storage),
      },
      notificationPermissionPrompted: readBooleanPreference(
        kNotificationPermissionPromptedKey,
        false,
        storage,
      ),

      initialize(): void {
        // The stored choice is authoritative; the device language resolves it
        // when the preference is `system`.
        void applyLocale(get().localePreference)
      },

      setLocalePreference(preference: LocalePreference): void {
        if (preference === get().localePreference) return
        const before = get().localePreference
        set({ localePreference: preference })
        try {
          storage.set(kAppLocalePreferenceKey, preference)
        } catch {
          set({ localePreference: before })
          return
        }
        // Notification copy and headless surfaces resolve the active language
        // from i18next, so the switch lands before the next render frame.
        void applyLocale(preference)
      },

      setOledEnabled(enabled: boolean): void {
        if (enabled === get().oledEnabled) return
        const before = get().oledEnabled
        set({ oledEnabled: enabled })
        if (!writeBooleanPreference(kOledAppearanceKey, enabled, storage)) {
          set({ oledEnabled: before })
        }
      },

      setNotificationsEnabled(enabled: boolean): void {
        commit(kAppNotifyEnabledKey, { ...get().notifications, enabled })
      },

      setNotificationReplies(enabled: boolean): void {
        commit(kAppNotifyRepliesKey, { ...get().notifications, replies: enabled })
      },

      setNotificationFailures(enabled: boolean): void {
        commit(kAppNotifyFailuresKey, { ...get().notifications, failures: enabled })
      },

      setNotificationAttention(enabled: boolean): void {
        commit(kAppNotifyAttentionKey, { ...get().notifications, attention: enabled })
      },

      markNotificationPermissionPrompted(): void {
        if (get().notificationPermissionPrompted) return
        set({ notificationPermissionPrompted: true })
        if (!writeBooleanPreference(kNotificationPermissionPromptedKey, true, storage)) {
          set({ notificationPermissionPrompted: false })
        }
      },

      allowsNotification(kind: AppNotificationKind): boolean {
        return allowsNotification(get().notifications, kind)
      },
    }
  })
}

/** The app-wide preferences. */
export const usePreferencesStore: PreferencesStore = createPreferencesStore()

/** Whether two notification seat sets are equal. */
function notificationPreferencesEqual(
  left: NotificationPreferences,
  right: NotificationPreferences,
): boolean {
  return (
    left.enabled === right.enabled &&
    left.replies === right.replies &&
    left.failures === right.failures &&
    left.attention === right.attention
  )
}
