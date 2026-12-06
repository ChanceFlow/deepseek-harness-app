/**
 * NetworkReconnectBinder policy: one reconnect per 2s window, only for
 * availability hints, and a disposable subscription.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  kNetworkHintWindowMs,
  NetworkReconnectBinder,
  type NetworkAvailabilitySource,
} from '../../notifications/network-reconnect'

/** A manually driven availability source. */
class FakeSource implements NetworkAvailabilitySource {
  readonly listeners = new Set<(available: boolean) => void>()

  subscribe(listener: (available: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(available: boolean): void {
    for (const listener of Array.from(this.listeners)) listener(available)
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('NetworkReconnectBinder', () => {
  it('exports a 2s coalescing window', () => {
    expect(kNetworkHintWindowMs).toBe(2000)
  })

  it('reconnects on the first availability hint and coalesces the burst', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    const reconnectAll = vi.fn<() => void>()
    const binder = new NetworkReconnectBinder({ source, reconnectAll })

    expect(binder.isListening).toBe(false)
    binder.start()
    expect(binder.isListening).toBe(true)

    source.emit(true)
    source.emit(true)
    expect(reconnectAll).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(kNetworkHintWindowMs - 1)
    source.emit(true)
    expect(reconnectAll).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    source.emit(true)
    expect(reconnectAll).toHaveBeenCalledTimes(2)
    binder.dispose()
  })

  it('ignores unavailability hints', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    const reconnectAll = vi.fn<() => void>()
    const binder = new NetworkReconnectBinder({ source, reconnectAll })
    binder.start()

    source.emit(false)
    expect(reconnectAll).not.toHaveBeenCalled()
    binder.dispose()
  })

  it('drops hints that arrive before start', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    const reconnectAll = vi.fn<() => void>()
    const binder = new NetworkReconnectBinder({ source, reconnectAll })

    source.emit(true)
    expect(reconnectAll).not.toHaveBeenCalled()
    binder.start()
    source.emit(true)
    expect(reconnectAll).toHaveBeenCalledTimes(1)
    binder.dispose()
  })

  it('is idempotent and disposes safely twice', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    const reconnectAll = vi.fn<() => void>()
    const binder = new NetworkReconnectBinder({ source, reconnectAll })

    binder.start()
    binder.start()
    expect(source.listeners.size).toBe(1)

    binder.dispose()
    expect(binder.isListening).toBe(false)
    expect(source.listeners.size).toBe(0)
    binder.dispose()
    vi.advanceTimersByTime(kNetworkHintWindowMs * 2)
  })

  it('keeps listening when the reconnect action throws', () => {
    vi.useFakeTimers()
    const source = new FakeSource()
    let calls = 0
    const binder = new NetworkReconnectBinder({
      source,
      reconnectAll: () => {
        calls += 1
        throw new Error('generation already torn down')
      },
    })
    binder.start()
    source.emit(true)
    expect(calls).toBe(1)
    vi.advanceTimersByTime(kNetworkHintWindowMs)
    source.emit(true)
    expect(calls).toBe(2)
    binder.dispose()
  })
})
