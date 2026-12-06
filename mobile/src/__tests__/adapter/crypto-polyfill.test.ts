/**
 * The Web Crypto facade the upstream Connection client needs on Hermes.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { installWebCryptoPolyfill } from '../../adapter/crypto-polyfill'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('installWebCryptoPolyfill', () => {
  it('installs a getRandomValues facade when the runtime has no crypto', () => {
    vi.stubGlobal('crypto', undefined)
    const calls: Uint8Array[] = []
    installWebCryptoPolyfill((bytes) => {
      calls.push(bytes)
      bytes.fill(0xab)
    })

    const bytes = new Uint8Array(4)
    const returned = globalThis.crypto.getRandomValues(bytes)
    expect(returned).toBe(bytes)
    expect(Array.from(bytes)).toEqual([0xab, 0xab, 0xab, 0xab])
    expect(calls).toHaveLength(1)
  })

  it('fills a wider typed array through a byte view of the same buffer', () => {
    vi.stubGlobal('crypto', undefined)
    installWebCryptoPolyfill((bytes) => {
      bytes.forEach((_value, index) => {
        bytes[index] = index + 1
      })
    })
    const words = new Uint32Array(2)
    globalThis.crypto.getRandomValues(words)
    expect(Array.from(new Uint8Array(words.buffer))).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('is idempotent and leaves an existing implementation untouched', () => {
    function identity<T extends ArrayBufferView | null>(array: T): T {
      return array
    }
    const existing = {
      getRandomValues: vi.fn<typeof identity>(identity),
    }
    vi.stubGlobal('crypto', existing)
    const fill = vi.fn<(bytes: Uint8Array) => void>()
    installWebCryptoPolyfill(fill)

    expect(globalThis.crypto).toBe(existing)
    expect(fill).not.toHaveBeenCalled()
    globalThis.crypto.getRandomValues(new Uint8Array(2))
    expect(existing.getRandomValues).toHaveBeenCalledTimes(1)
  })

  it('adds the method to an existing crypto object that lacks it', () => {
    const existing: { randomUUID?: () => string } = {}
    vi.stubGlobal('crypto', existing)
    installWebCryptoPolyfill((bytes) => {
      bytes.fill(7)
    })
    expect(globalThis.crypto).toBe(existing)
    const bytes = new Uint8Array(3)
    globalThis.crypto.getRandomValues(bytes)
    expect(Array.from(bytes)).toEqual([7, 7, 7])
  })
})
