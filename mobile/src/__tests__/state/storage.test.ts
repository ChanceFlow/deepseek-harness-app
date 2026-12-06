/**
 * The key/value storage seam: the memory adapter's typed reads/writes and the
 * JSON/preference helpers every store shares.
 */

import { afterEach, describe, expect, it } from 'vitest'

import {
  createMemoryStorage,
  getAppStorage,
  kAppStorageId,
  readBooleanPreference,
  readJsonValue,
  readStringPreference,
  resetAppStorageForTesting,
  setAppStorageForTesting,
  writeBooleanPreference,
  writeJsonValue,
} from '../../state/storage'

afterEach(() => {
  resetAppStorageForTesting()
})

describe('createMemoryStorage', () => {
  it('implements the typed key/value contract', () => {
    const storage = createMemoryStorage({ text: 'hello', flag: true, count: 3 })

    expect(storage.getString('text')).toBe('hello')
    expect(storage.getBoolean('flag')).toBe(true)
    expect(storage.getNumber('count')).toBe(3)
    // Typed reads never coerce across types.
    expect(storage.getString('flag')).toBeUndefined()
    expect(storage.getNumber('text')).toBeUndefined()
    expect(storage.getBoolean('missing')).toBeUndefined()
    expect(storage.contains('text')).toBe(true)
    expect(storage.getAllKeys().sort()).toEqual(['count', 'flag', 'text'])
  })

  it('writes, removes and clears like the native store', () => {
    const storage = createMemoryStorage()
    expect(() => storage.set('', 'x')).toThrow('empty key')

    storage.set('a', 1)
    expect(storage.getNumber('a')).toBe(1)
    expect(storage.remove('a')).toBe(true)
    expect(storage.remove('a')).toBe(false)

    storage.set('b', true)
    expect(storage.snapshot()).toEqual({ b: true })
    storage.clearAll()
    expect(storage.getAllKeys()).toEqual([])
  })

  it('keeps the process storage available and swap-injectable', () => {
    expect(getAppStorage().id).toBe(kAppStorageId)

    const injected = createMemoryStorage({ x: 'y' })
    setAppStorageForTesting(injected)
    expect(getAppStorage()).toBe(injected)

    resetAppStorageForTesting()
    expect(getAppStorage().id).toBe(kAppStorageId)
  })
})

describe('storage helpers', () => {
  it('reads and writes JSON, treating damage as absence', () => {
    const storage = createMemoryStorage()
    expect(readJsonValue('k', storage)).toBeNull()

    writeJsonValue('k', { a: [1, 2] }, storage)
    expect(readJsonValue('k', storage)).toEqual({ a: [1, 2] })

    writeJsonValue('k', null, storage)
    expect(storage.contains('k')).toBe(false)

    storage.set('k', '{not json')
    expect(readJsonValue('k', storage)).toBeNull()
  })

  it('reads preferences with defaults and writes booleans', () => {
    const storage = createMemoryStorage()
    expect(readStringPreference('s', 'system', storage)).toBe('system')
    expect(readBooleanPreference('b', true, storage)).toBe(true)

    storage.set('s', 'zh')
    expect(readStringPreference('s', 'system', storage)).toBe('zh')

    writeBooleanPreference('b', false, storage)
    expect(readBooleanPreference('b', true, storage)).toBe(false)
  })

  it('reports a failed write instead of throwing', () => {
    const storage = createMemoryStorage()
    storage.set = () => {
      throw new Error('disk full')
    }
    expect(writeJsonValue('k', 1, storage)).toBe(false)
    expect(writeBooleanPreference('b', true, storage)).toBe(false)
  })
})
