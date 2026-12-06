/**
 * Web Crypto availability for the upstream dsh client.
 *
 * `@deepseek-ai/dsh-client-connection/client` mints every RPC correlation id
 * with `crypto.getRandomValues()`. React Native's Hermes runtime ships no
 * `crypto` global, so the upstream call would throw before the first request
 * leaves the device. `expo-crypto` owns the platform CSPRNG (Android
 * `SecureRandom`, iOS `SecRandomCopyBytes`), so it becomes the fill source for
 * a standard `crypto.getRandomValues` facade.
 *
 * The install is idempotent: a runtime that already exposes the method (Node,
 * Vitest, a future Hermes with Web Crypto) keeps its implementation untouched.
 */

import { getRandomValues as nativeGetRandomValues } from 'expo-crypto'

/** Fills `bytes` in place; the seam tests replace with a deterministic source. */
export type RandomFill = (bytes: Uint8Array) => void

/** The default fill source: expo-crypto's native CSPRNG. */
export const expoCryptoRandomFill: RandomFill = (bytes) => {
  nativeGetRandomValues(bytes)
}

/** `crypto.getRandomValues`, typed structurally (the RN global types differ per runtime). */
type GetRandomValues = <T extends ArrayBufferView | null>(array: T) => T

/**
 * Build a Web Crypto-compatible `getRandomValues` over one fill source.
 *
 * Every integer typed array is filled through a `Uint8Array` view of the same
 * buffer, so `Uint32Array` / `BigInt64Array` callers observe the same
 * little-endian byte fill the browser API produces.
 *
 * @param fill - the byte source.
 * @returns the Web Crypto-compatible method.
 */
function createGetRandomValues(fill: RandomFill): GetRandomValues {
  return ((array: ArrayBufferView | null) => {
    if (array === null) {
      throw new TypeError('crypto.getRandomValues: an ArrayBufferView is required')
    }
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    fill(bytes)
    return array
  }) as GetRandomValues
}

/**
 * Ensure `globalThis.crypto.getRandomValues` exists.
 *
 * Called by every composition that reaches the upstream Connection client:
 * `createDshConnection` (the live socket) and the reachability probe (which
 * mints its own RPC ids through the same upstream caller).
 *
 * @param fill - optional byte source; defaults to expo-crypto's native CSPRNG.
 */
export function installWebCryptoPolyfill(fill: RandomFill = expoCryptoRandomFill): void {
  const existing = globalThis.crypto
  if (existing !== undefined && typeof existing.getRandomValues === 'function') {
    return
  }

  const getRandomValues = createGetRandomValues(fill)
  if (existing !== undefined) {
    Object.defineProperty(existing, 'getRandomValues', {
      value: getRandomValues,
      configurable: true,
      writable: true,
    })
    return
  }

  Object.defineProperty(globalThis, 'crypto', {
    value: { getRandomValues },
    configurable: true,
    writable: true,
  })
}
