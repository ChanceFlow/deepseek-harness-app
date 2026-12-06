/**
 * The preferences store: defaults, hydration, synchronous persistence, the
 * immediate i18n switch and the write-failure revert.
 */

import { describe, expect, it, vi } from 'vitest'

import {
  allowsNotification,
  createPreferencesStore,
  kAppLocalePreferenceKey,
  kAppNotifyAttentionKey,
  kAppNotifyEnabledKey,
  kAppNotifyFailuresKey,
  kAppNotifyRepliesKey,
  kNotificationPermissionPromptedKey,
  kOledAppearanceKey,
} from '../../state/preferences-store'
import { createMemoryStorage, type DshKeyValueStorage } from '../../state/storage'

describe('defaults and hydration', () => {
  it('starts with every notification seat on and system language', () => {
    const store = createPreferencesStore({
      storage: createMemoryStorage(),
      applyLocale: () => undefined,
    })
    const state = store.getState()
    expect(state.localePreference).toBe('system')
    expect(state.oledEnabled).toBe(false)
    expect(state.notifications).toEqual({
      enabled: true,
      replies: true,
      failures: true,
      attention: true,
    })
    expect(state.notificationPermissionPrompted).toBe(false)
  })

  it('adopts stored values and ignores an unknown stored locale', () => {
    const store = createPreferencesStore({
      storage: createMemoryStorage({
        [kAppLocalePreferenceKey]: 'zh',
        [kOledAppearanceKey]: true,
        [kAppNotifyEnabledKey]: false,
        [kAppNotifyRepliesKey]: false,
        [kNotificationPermissionPromptedKey]: true,
      }),
      applyLocale: () => undefined,
    })
    expect(store.getState()).toMatchObject({
      localePreference: 'zh',
      oledEnabled: true,
      notificationPermissionPrompted: true,
      notifications: { enabled: false, replies: false, failures: true, attention: true },
    })

    const invalid = createPreferencesStore({
      storage: createMemoryStorage({ [kAppLocalePreferenceKey]: 'fr' }),
      applyLocale: () => undefined,
    })
    expect(invalid.getState().localePreference).toBe('system')
  })

  it('re-applies the stored locale on initialize', () => {
    const applyLocale = vi.fn<(preference: string) => Promise<unknown>>()
    const store = createPreferencesStore({
      storage: createMemoryStorage({ [kAppLocalePreferenceKey]: 'en' }),
      applyLocale,
    })
    store.getState().initialize()
    expect(applyLocale).toHaveBeenCalledWith('en')
  })
})

describe('locale preference', () => {
  it('persists and applies the choice immediately', () => {
    const applyLocale = vi.fn<(preference: string) => Promise<unknown>>()
    const storage = createMemoryStorage()
    const store = createPreferencesStore({ storage, applyLocale })

    store.getState().setLocalePreference('zh')
    expect(store.getState().localePreference).toBe('zh')
    expect(storage.getString(kAppLocalePreferenceKey)).toBe('zh')
    expect(applyLocale).toHaveBeenCalledWith('zh')

    store.getState().setLocalePreference('zh')
    expect(applyLocale).toHaveBeenCalledTimes(1)
  })

  it('reverts when the write fails', () => {
    const storage = failingWrites()
    const applyLocale = vi.fn<(preference: string) => Promise<unknown>>()
    const store = createPreferencesStore({ storage, applyLocale })
    store.getState().setLocalePreference('zh')
    expect(store.getState().localePreference).toBe('system')
    expect(applyLocale).not.toHaveBeenCalled()
  })
})

describe('notification seats', () => {
  it('persists each seat under its Flutter key', () => {
    const storage = createMemoryStorage()
    const store = createPreferencesStore({ storage, applyLocale: () => undefined })

    store.getState().setNotificationsEnabled(false)
    store.getState().setNotificationReplies(false)
    store.getState().setNotificationFailures(false)
    store.getState().setNotificationAttention(false)

    expect(storage.getBoolean(kAppNotifyEnabledKey)).toBe(false)
    expect(storage.getBoolean(kAppNotifyRepliesKey)).toBe(false)
    expect(storage.getBoolean(kAppNotifyFailuresKey)).toBe(false)
    expect(storage.getBoolean(kAppNotifyAttentionKey)).toBe(false)
    expect(store.getState().notifications).toEqual({
      enabled: false,
      replies: false,
      failures: false,
      attention: false,
    })
  })

  it('reverts a seat whose write fails', () => {
    const store = createPreferencesStore({
      storage: failingWrites(),
      applyLocale: () => undefined,
    })
    store.getState().setNotificationReplies(false)
    expect(store.getState().notifications.replies).toBe(true)
  })

  it('gates every kind through the master switch and its own seat', () => {
    const allOn = {
      enabled: true,
      replies: true,
      failures: true,
      attention: true,
    }
    for (const kind of [
      'selectedTurnComplete',
      'otherTurnComplete',
      'turnFailed',
      'turnStopped',
      'approvalRequested',
      'planReviewRequested',
    ] as const) {
      expect(allowsNotification(allOn, kind)).toBe(true)
    }
    expect(allowsNotification({ ...allOn, replies: false }, 'otherTurnComplete')).toBe(false)
    expect(allowsNotification({ ...allOn, replies: false }, 'turnFailed')).toBe(true)
    expect(allowsNotification({ ...allOn, failures: false }, 'turnStopped')).toBe(false)
    expect(allowsNotification({ ...allOn, attention: false }, 'approvalRequested')).toBe(false)
    expect(allowsNotification({ ...allOn, enabled: false }, 'approvalRequested')).toBe(false)

    const store = createPreferencesStore({
      storage: createMemoryStorage({ [kAppNotifyAttentionKey]: false }),
      applyLocale: () => undefined,
    })
    expect(store.getState().allowsNotification('planReviewRequested')).toBe(false)
    expect(store.getState().allowsNotification('otherTurnComplete')).toBe(true)
  })
})

describe('OLED and the permission rationale', () => {
  it('persists the OLED override and reverts a failed write', () => {
    const storage = createMemoryStorage()
    const store = createPreferencesStore({ storage, applyLocale: () => undefined })
    store.getState().setOledEnabled(true)
    expect(store.getState().oledEnabled).toBe(true)
    expect(storage.getBoolean(kOledAppearanceKey)).toBe(true)

    const failing = createPreferencesStore({
      storage: failingWrites(),
      applyLocale: () => undefined,
    })
    failing.getState().setOledEnabled(true)
    expect(failing.getState().oledEnabled).toBe(false)
  })

  it('records the one-shot rationale', () => {
    const storage = createMemoryStorage()
    const store = createPreferencesStore({ storage, applyLocale: () => undefined })
    store.getState().markNotificationPermissionPrompted()
    expect(store.getState().notificationPermissionPrompted).toBe(true)
    expect(storage.getBoolean(kNotificationPermissionPromptedKey)).toBe(true)

    store.getState().markNotificationPermissionPrompted()
    expect(store.getState().notificationPermissionPrompted).toBe(true)
  })
})

/** A storage whose writes always fail. */
function failingWrites(): DshKeyValueStorage {
  return {
    ...createMemoryStorage(),
    set: () => {
      throw new Error('disk full')
    },
  }
}
