/**
 * Device-local key/value storage for the RN shell.
 *
 * MMKV v4 is the production engine: synchronous, process-lifetime, and the one
 * place the app persists device facts (the backend registry, UI preferences,
 * the notification ledger, the diagnostics rings). Tests inject an in-memory
 * adapter so every store runs as pure TypeScript with no native module.
 *
 * The whole public surface is a narrow interface instead of the MMKV type, so a
 * store never depends on Nitro or the native bridge.
 */

import { createMMKV } from 'react-native-mmkv'

/** The MMKV instance id the app's data lives under. */
export const kAppStorageId = 'dsh-mobile-v1'

/** The synchronous key/value contract every store codes against. */
export interface DshKeyValueStorage {
  /** The instance id, for diagnostics. */
  readonly id: string
  /** Reads one string; undefined when absent or stored as another type. */
  getString(key: string): string | undefined
  /** Reads one boolean; undefined when absent or stored as another type. */
  getBoolean(key: string): boolean | undefined
  /** Reads one number; undefined when absent or stored as another type. */
  getNumber(key: string): number | undefined
  /** Writes one primitive. */
  set(key: string, value: string | boolean | number): void
  /** Removes one key; true when it existed. */
  remove(key: string): boolean
  /** Whether the key exists. */
  contains(key: string): boolean
  /** Every stored key. */
  getAllKeys(): string[]
  /** Drops every key. */
  clearAll(): void
}

/** One storage value in a memory adapter's snapshot. */
export type MemoryStorageValue = string | boolean | number

/**
 * Build a test-only in-memory storage.
 *
 * @param initial - optional seed values.
 * @param id - the instance id reported to diagnostics.
 * @returns a storage whose data never leaves the process.
 */
export function createMemoryStorage(
  initial: Readonly<Record<string, MemoryStorageValue>> = {},
  id = 'dsh-mobile-memory',
): DshKeyValueStorage & { snapshot(): Record<string, MemoryStorageValue> } {
  const values = new Map<string, MemoryStorageValue>(Object.entries(initial))
  return {
    id,
    getString: (key) => {
      const value = values.get(key)
      return typeof value === 'string' ? value : undefined
    },
    getBoolean: (key) => {
      const value = values.get(key)
      return typeof value === 'boolean' ? value : undefined
    },
    getNumber: (key) => {
      const value = values.get(key)
      return typeof value === 'number' ? value : undefined
    },
    set: (key, value) => {
      if (key === '') throw new Error('Cannot set a value for an empty key')
      values.set(key, value)
    },
    remove: (key) => values.delete(key),
    contains: (key) => values.has(key),
    getAllKeys: () => [...values.keys()],
    clearAll: () => {
      values.clear()
    },
    snapshot: () => Object.fromEntries(values),
  }
}

let singleton: DshKeyValueStorage | undefined
let testOverride: DshKeyValueStorage | undefined

/**
 * The process-wide storage.
 *
 * Built lazily on first use so importing a store never touches Nitro. A native
 * failure (a build without MMKV, a corrupted instance) degrades to an in-memory
 * adapter: the app runs, and only cross-restart persistence is lost.
 */
export function getAppStorage(): DshKeyValueStorage {
  if (testOverride !== undefined) return testOverride
  if (singleton === undefined) singleton = createPersistentStorage()
  return singleton
}

/**
 * Replace the process storage for a test.
 *
 * @param storage - the memory adapter to use.
 */
export function setAppStorageForTesting(storage: DshKeyValueStorage): void {
  testOverride = storage
}

/** Drop a test override and lazily rebuild the real storage. */
export function resetAppStorageForTesting(): void {
  testOverride = undefined
  singleton = undefined
}

/** Build the production MMKV instance, with the memory fallback. */
function createPersistentStorage(): DshKeyValueStorage {
  try {
    return createMMKV({ id: kAppStorageId })
  } catch {
    return createMemoryStorage({}, `${kAppStorageId}-fallback`)
  }
}

/**
 * Read one JSON value from a storage instance.
 *
 * A corrupt or absent value answers null instead of throwing: persisted state
 * here is regenerable, so losing one document must never fail a surface.
 *
 * @param key - the storage key.
 * @param storage - the instance; defaults to the app storage.
 * @returns the decoded value, or null.
 */
export function readJsonValue(key: string, storage: DshKeyValueStorage = getAppStorage()): unknown {
  const raw = storage.getString(key)
  if (raw === undefined || raw === '') return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Write one JSON value synchronously.
 *
 * @param key - the storage key.
 * @param value - the JSON-encodable value; null removes the key.
 * @param storage - the instance; defaults to the app storage.
 * @returns true when the write landed.
 */
export function writeJsonValue(
  key: string,
  value: unknown,
  storage: DshKeyValueStorage = getAppStorage(),
): boolean {
  try {
    if (value === null || value === undefined) {
      storage.remove(key)
      return true
    }
    storage.set(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

/**
 * Read one string preference, with a fallback.
 *
 * @param key - the storage key.
 * @param fallback - value used when the key is absent.
 * @param storage - the instance; defaults to the app storage.
 * @returns the stored string or the fallback.
 */
export function readStringPreference(
  key: string,
  fallback: string,
  storage: DshKeyValueStorage = getAppStorage(),
): string {
  const value = storage.getString(key)
  return value === undefined ? fallback : value
}

/**
 * Read one boolean preference, with a fallback.
 *
 * @param key - the storage key.
 * @param fallback - value used when the key is absent or mistyped.
 * @param storage - the instance; defaults to the app storage.
 * @returns the stored boolean or the fallback.
 */
export function readBooleanPreference(
  key: string,
  fallback: boolean,
  storage: DshKeyValueStorage = getAppStorage(),
): boolean {
  const value = storage.getBoolean(key)
  return value === undefined ? fallback : value
}

/**
 * Write one boolean preference synchronously.
 *
 * @param key - the storage key.
 * @param value - the value.
 * @param storage - the instance; defaults to the app storage.
 * @returns true when the write landed.
 */
export function writeBooleanPreference(
  key: string,
  value: boolean,
  storage: DshKeyValueStorage = getAppStorage(),
): boolean {
  try {
    storage.set(key, value)
    return true
  } catch {
    return false
  }
}
