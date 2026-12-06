/**
 * The app's i18next setup and locale resolution.
 *
 * The dictionaries are the shell's own copy: the keys the active WebView shell
 * renders (host settings, the host editor, error logs, notifications, keep-alive
 * and microphone banners) plus the reachability, battery-exemption and
 * iOS-background rows. The pre-WebView chat-screen keys are deliberately not
 * carried over.
 *
 * Initialization is synchronous (`initAsync: false`) so a background
 * notification composed before the first React render, and a unit test that
 * imports this module directly, both read a complete dictionary with no
 * pending-state flicker. `fallbackLng` is English and the device language is
 * the only source for the `system` preference.
 */

import i18n, { type Resource, type TOptions } from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './en.json';
import zh from './zh.json';

/** The locales the app ships. */
export type DshLocale = 'en' | 'zh';

/** The stored language preference: one locale, or follow the device. */
export type LocalePreference = 'system' | DshLocale;

/** Every shipped locale, in picker order. */
export const DSH_LOCALES: readonly DshLocale[] = ['en', 'zh'];

/** The fallback locale; every missing key resolves here. */
export const DEFAULT_LOCALE: DshLocale = 'en';

/** BCP 47 tags for platforms that format dates, numbers or accessibility copy. */
export const DSH_LOCALE_TAGS: Readonly<Record<DshLocale, string>> = {
  en: 'en',
  zh: 'zh-CN',
};

/** Every translation key, derived from the English dictionary. */
export type TranslationKey = keyof typeof en;

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: {
      translation: typeof en;
    };
  }
}

const enDictionary: Readonly<Record<string, string>> = en;
const zhDictionary: Readonly<Record<string, string>> = zh;

/** The translation resources handed to i18next. */
export const dshResources: Resource = {
  en: { translation: en },
  zh: { translation: zh },
};

/**
 * Reads the device language without a native module dependency, so the same
 * code path works in a headless notification worker and in Node tests.
 *
 * @returns The device's BCP 47 language tag, or `en` when none is readable.
 */
function readSystemLanguage(): string {
  try {
    const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
    if (typeof locale === 'string' && locale !== '') return locale;
  } catch {
    // Intl can be absent or throw on a stripped runtime; the default stands and
    // an explicit locale preference still wins.
  }
  return DEFAULT_LOCALE;
}

/**
 * Resolves a stored preference to a shipped locale.
 *
 * @param preference - The stored choice, or `system`.
 * @param systemLanguage - The device language tag; injectable for tests.
 * @returns The locale to paint.
 */
export function resolveLocale(
  preference: LocalePreference,
  systemLanguage: string = readSystemLanguage(),
): DshLocale {
  if (preference === 'en' || preference === 'zh') return preference;
  const tag = systemLanguage.trim().toLowerCase();
  return tag.startsWith('zh') ? 'zh' : 'en';
}

/**
 * Extracts the `{{name}}` placeholders from one translation value.
 *
 * @param value - One dictionary value.
 * @returns The placeholder names in first-appearance order.
 */
function placeholdersOf(value: string): string[] {
  return [...value.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((match) => match[1]);
}

/**
 * Renders a placeholder list for a drift message.
 *
 * @param values - Placeholder names.
 * @returns `{{host}}, {{id}}`, or `none`.
 */
function formatPlaceholders(values: string[]): string {
  return values.length === 0 ? 'none' : values.map((value) => `{{${value}}}`).join(', ');
}

/**
 * Fails loud at import when the two dictionaries drift: a key present in one
 * locale only, or a `{{placeholder}}` set that differs, would otherwise fall
 * back silently or render a raw placeholder in the other language.
 */
function assertDictionaryParity(): void {
  const enKeys = Object.keys(enDictionary);
  const zhKeys = Object.keys(zhDictionary);
  const zhKeySet = new Set(zhKeys);
  const enKeySet = new Set(enKeys);
  const missingInZh = enKeys.filter((key) => !zhKeySet.has(key));
  const missingInEn = zhKeys.filter((key) => !enKeySet.has(key));
  if (missingInZh.length > 0 || missingInEn.length > 0) {
    throw new Error(
      `i18n dictionaries diverged (missing in zh: ${missingInZh.join(', ') || 'none'}; ` +
        `missing in en: ${missingInEn.join(', ') || 'none'})`,
    );
  }
  for (const key of enKeys) {
    const enPlaceholders = placeholdersOf(enDictionary[key]).sort();
    const zhPlaceholders = placeholdersOf(zhDictionary[key]).sort();
    if (enPlaceholders.join(',') !== zhPlaceholders.join(',')) {
      throw new Error(
        `i18n placeholders diverged for '${key}' ` +
          `(en: ${formatPlaceholders(enPlaceholders)}; zh: ${formatPlaceholders(zhPlaceholders)})`,
      );
    }
  }
}

assertDictionaryParity();

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: dshResources,
    lng: resolveLocale('system'),
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: [...DSH_LOCALES],
    interpolation: { escapeValue: false },
    // Resources are bundled, so initialization completes before this module
    // returns; background copy and first render never see a loading state.
    initAsync: false,
    returnNull: false,
    react: { useSuspense: false },
  });
}

/**
 * The current locale, read from i18next rather than from the preference, so
 * callers see the language actually painted after resolution.
 *
 * @returns The active shipped locale.
 */
export function currentLocale(): DshLocale {
  const language = i18n.resolvedLanguage ?? i18n.language;
  return typeof language === 'string' && language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

/**
 * Applies one language preference to the live i18next instance.
 *
 * @param preference - The stored choice; `system` re-reads the device.
 * @returns The locale that is now active.
 */
export async function setLocale(preference: LocalePreference): Promise<DshLocale> {
  const locale = resolveLocale(preference);
  if (currentLocale() !== locale || i18n.language !== locale) {
    await i18n.changeLanguage(locale);
  }
  return locale;
}

/**
 * Translates one dictionary key outside React, for notification copy and other
 * headless call sites. React components should use `useTranslation()`.
 *
 * @param key - A key from the English dictionary.
 * @param options - i18next interpolation options (`{ host }`, `{ count }`, ...).
 * @returns The translated string in the active locale.
 */
export function t(key: TranslationKey, options?: TOptions): string {
  return options === undefined ? i18n.t(key) : i18n.t(key, options);
}

export { i18n };
export default i18n;
