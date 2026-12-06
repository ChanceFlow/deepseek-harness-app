/**
 * KeepAliveCoordinator policy: one start per work window, a 30s linger after
 * the last settle, a serialized apply loop, background-refusal recovery on
 * resume, and the headless "unsupported" path.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  KeepAliveCoordinator,
  kKeepAliveLingerMs,
} from '../../notifications/keep-alive-coordinator'
import {
  KeepAliveUnsupportedError,
  type KeepAliveNotificationCopy,
  type KeepAliveService,
} from '../../platform/contracts'

const kCopy: KeepAliveNotificationCopy = {
  title: 'Staying connected',
  text: 'Work is running',
  channelName: 'Background connection',
  channelDescription: 'Keeps the connection open',
}

/** A controllable keep-alive service. */
class FakeService implements KeepAliveService {
  readonly starts: KeepAliveNotificationCopy[] = []
  stops = 0
  failNextStart: unknown = null
  failStop: unknown = null

  async start(copy: KeepAliveNotificationCopy): Promise<void> {
    if (this.failNextStart !== null) {
      const failure = this.failNextStart
      this.failNextStart = null
      throw failure
    }
    this.starts.push(copy)
  }

  async stop(): Promise<void> {
    this.stops += 1
    if (this.failStop !== null) {
      const failure = this.failStop
      this.failStop = null
      throw failure
    }
  }
}

/** Flush the coordinator's promise chain. */
async function flush(): Promise<void> {
  for (let index = 0; index < 5; index++) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('KeepAliveCoordinator', () => {
  it('exports the 30s linger', () => {
    expect(kKeepAliveLingerMs).toBe(30_000)
  })

  it('starts once and resolves the copy at start time', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const copy = vi.fn<() => KeepAliveNotificationCopy>(() => kCopy)
    const coordinator = new KeepAliveCoordinator({ service, copy })

    coordinator.update({ workInFlight: true })
    await flush()
    expect(service.starts).toEqual([kCopy])
    expect(coordinator.isRunning).toBe(true)
    expect(copy).toHaveBeenCalledTimes(1)

    coordinator.update({ workInFlight: true })
    await flush()
    expect(service.starts).toHaveLength(1)
    await coordinator.dispose()
  })

  it('keeps the service through the linger and stops it after 30s', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const coordinator = new KeepAliveCoordinator({ service, copy: () => kCopy })

    coordinator.update({ workInFlight: true })
    await flush()
    coordinator.update({ workInFlight: false })
    await flush()

    await vi.advanceTimersByTimeAsync(kKeepAliveLingerMs - 1)
    expect(service.stops).toBe(0)
    expect(coordinator.isRunning).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(service.stops).toBe(1)
    expect(coordinator.isRunning).toBe(false)
    await coordinator.dispose()
  })

  it('cancels a pending linger when work resumes inside it', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const coordinator = new KeepAliveCoordinator({ service, copy: () => kCopy })

    coordinator.update({ workInFlight: true })
    await flush()
    coordinator.update({ workInFlight: false })
    await vi.advanceTimersByTimeAsync(10_000)
    coordinator.update({ workInFlight: true })
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()

    expect(service.stops).toBe(0)
    expect(service.starts).toHaveLength(1)
    expect(coordinator.isRunning).toBe(true)
    await coordinator.dispose()
  })

  it('serializes a rapid start/settle/start burst into one start', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const coordinator = new KeepAliveCoordinator({ service, copy: () => kCopy })

    coordinator.update({ workInFlight: true })
    coordinator.update({ workInFlight: false })
    coordinator.update({ workInFlight: true })
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()

    expect(service.starts).toHaveLength(1)
    expect(service.stops).toBe(0)
    await coordinator.dispose()
  })

  it('emits work-in-flight transitions only', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const coordinator = new KeepAliveCoordinator({ service, copy: () => kCopy })
    const seen: boolean[] = []
    const unsubscribe = coordinator.subscribeWorkInFlight((value) => seen.push(value))

    coordinator.update({ workInFlight: false })
    coordinator.update({ workInFlight: true })
    coordinator.update({ workInFlight: true })
    coordinator.update({ workInFlight: false })
    expect(seen).toEqual([true, false])
    expect(coordinator.hasWorkInFlight).toBe(false)
    unsubscribe()
    await coordinator.dispose()
  })

  it('recovers a background-refused start when the app returns to front', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    service.failNextStart = new Error('ForegroundServiceStartNotAllowedException')
    const failures: unknown[] = []
    const coordinator = new KeepAliveCoordinator({
      service,
      copy: () => kCopy,
      onFailure: (error) => failures.push(error),
    })

    coordinator.update({ workInFlight: true })
    await flush()
    expect(service.starts).toHaveLength(0)
    expect(coordinator.isRunning).toBe(false)
    expect(failures).toHaveLength(1)

    coordinator.onAppForegrounded()
    await flush()
    expect(service.starts).toHaveLength(1)
    expect(coordinator.isRunning).toBe(true)
    await coordinator.dispose()
  })

  it('retries a refused start on the next fact change', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    service.failNextStart = new Error('refused')
    const coordinator = new KeepAliveCoordinator({ service, copy: () => kCopy })

    coordinator.update({ workInFlight: true })
    await flush()
    coordinator.onAppForegrounded()
    await flush()
    expect(service.starts).toHaveLength(1)
    await coordinator.dispose()
  })

  it('never retries where no host implements the foreground service', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    service.failNextStart = new KeepAliveUnsupportedError()
    const failures: unknown[] = []
    const coordinator = new KeepAliveCoordinator({
      service,
      copy: () => kCopy,
      onFailure: (error) => failures.push(error),
    })

    coordinator.update({ workInFlight: true })
    await flush()
    expect(failures).toEqual([])
    expect(coordinator.isRunning).toBe(false)

    coordinator.onAppForegrounded()
    coordinator.update({ workInFlight: false })
    coordinator.update({ workInFlight: true })
    await flush()
    expect(service.starts).toHaveLength(0)
    await coordinator.dispose()
  })

  it('reports a stop failure, still reports stopped, and disposes once', async () => {
    vi.useFakeTimers()
    const service = new FakeService()
    const failures: unknown[] = []
    const coordinator = new KeepAliveCoordinator({
      service,
      copy: () => kCopy,
      onFailure: (error) => failures.push(error),
    })
    coordinator.update({ workInFlight: true })
    await flush()
    service.failStop = new Error('stop refused')
    coordinator.update({ workInFlight: false })
    await vi.advanceTimersByTimeAsync(kKeepAliveLingerMs)
    await flush()

    expect(failures).toHaveLength(1)
    expect(coordinator.isRunning).toBe(false)

    await coordinator.dispose()
    await coordinator.dispose()
    expect(service.stops).toBe(2)
  })
})
