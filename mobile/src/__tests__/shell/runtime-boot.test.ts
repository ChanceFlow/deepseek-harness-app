/**
 * The launch sequence and the global crash capture.
 *
 * Boot is a process singleton; these tests drive it against an in-memory store so
 * a failed assertion cannot leak the handler or the seeded registry into the next
 * file. The global hooks are installed on a fake `ErrorUtils`, exactly the way
 * React Native exposes them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The React Native global handler shape. */
type Handler = (error: unknown, isFatal?: boolean) => void

/** A fake global `ErrorUtils`. */
interface FakeErrorUtils {
  getGlobalHandler(): Handler
  setGlobalHandler(handler: Handler): void
}

/** The globals the capture installs on. */
interface CaptureGlobals {
  ErrorUtils?: FakeErrorUtils
  onunhandledrejection?: ((event: unknown) => void) | null
}

const globalRecord = globalThis as unknown as CaptureGlobals

let originalErrorUtils: FakeErrorUtils | undefined
let originalRejection: ((event: unknown) => void) | null | undefined

beforeEach(() => {
  originalErrorUtils = globalRecord.ErrorUtils
  originalRejection = globalRecord.onunhandledrejection
  globalRecord.onunhandledrejection = undefined
  vi.resetModules()
})

afterEach(() => {
  globalRecord.ErrorUtils = originalErrorUtils
  globalRecord.onunhandledrejection = originalRejection
})

/** Install the capture and answer the handler it registered. */
async function installCapture(previous: Handler): Promise<Handler> {
  let installed: Handler | null = null
  globalRecord.ErrorUtils = {
    getGlobalHandler: () => previous,
    setGlobalHandler: (handler) => {
      installed = handler
    },
  }
  const boot = await import('../../runtime/boot')
  boot.resetRuntimeBootForTesting()
  expect(boot.installGlobalErrorCapture({ force: true })).toBe(true)
  if (installed === null) throw new Error('capture did not install a handler')
  return installed
}

describe('installGlobalErrorCapture', () => {
  it('captures a fatal error, then chains the previous handler', async () => {
    const previous = vi.fn<Handler>()
    const installed = await installCapture(previous)

    installed(new Error('kaboom'), true)

    expect(previous).toHaveBeenCalledTimes(1)
    expect(previous).toHaveBeenCalledWith(expect.any(Error), true)

    const { useErrorLogStore } = await import('../../state/error-log-store')
    const entry = useErrorLogStore
      .getState()
      .entries.find((candidate) => candidate.type === 'RNGlobalFatalError')
    expect(entry).toBeDefined()
    expect(entry?.level).toBe('fatal')
    expect(entry?.message).toContain('kaboom')
    expect(entry?.context?.fatal).toBe(true)
  })

  it('captures a rejection through the property hook and chains the old one', async () => {
    const previousRejection = vi.fn<(event: unknown) => void>()
    globalRecord.onunhandledrejection = previousRejection
    const installed = await installCapture(vi.fn<Handler>())

    const rejection = globalRecord.onunhandledrejection
    expect(typeof rejection).toBe('function')
    rejection?.({ reason: new Error('rejected') })

    expect(previousRejection).toHaveBeenCalledTimes(1)
    const { useErrorLogStore } = await import('../../state/error-log-store')
    const entry = useErrorLogStore
      .getState()
      .entries.find((candidate) => candidate.type === 'RNUnhandledRejection')
    expect(entry).toBeDefined()
    expect(entry?.level).toBe('error')
    expect(entry?.message).toContain('rejected')

    // Installing twice without force is a no-op.
    const boot = await import('../../runtime/boot')
    expect(boot.installGlobalErrorCapture()).toBe(false)
    expect(installed).toBeDefined()
  })
})

describe('bootstrapDshRuntime', () => {
  it('runs once, initializes the stores and records the startup breadcrumb', async () => {
    const { createMemoryStorage, setAppStorageForTesting } = await import('../../state/storage')
    setAppStorageForTesting(createMemoryStorage())

    const boot = await import('../../runtime/boot')
    boot.resetRuntimeBootForTesting()
    expect(boot.isRuntimeBooted()).toBe(false)

    const first = boot.bootstrapDshRuntime()
    const second = boot.bootstrapDshRuntime()
    expect(second).toBe(first)
    expect(boot.isRuntimeBooted()).toBe(true)
    await first

    const { useBackendRegistryStore } = await import('../../state/backend-registry-store')
    const registry = useBackendRegistryStore.getState()
    expect(registry.initialized).toBe(true)
    expect(registry.backends).toHaveLength(1)
    expect(registry.backends[0]?.id).toBe('default')
    expect(registry.activeId).toBe('default')

    const { useErrorLogStore } = await import('../../state/error-log-store')
    expect(
      useErrorLogStore.getState().operations.some((line) => line.includes('runtime startup complete')),
    ).toBe(true)
    // The real ErrorUtils was left chained with the runtime handler.
    expect(globalRecord.ErrorUtils).toBeDefined()
  })

  it('never rejects even when a boot step fails', async () => {
    const { createMemoryStorage, setAppStorageForTesting } = await import('../../state/storage')
    const storage = createMemoryStorage()
    storage.set = () => {
      throw new Error('disk is gone')
    }
    setAppStorageForTesting(storage)

    const boot = await import('../../runtime/boot')
    boot.resetRuntimeBootForTesting()
    await expect(boot.bootstrapDshRuntime()).resolves.toBeUndefined()
  })
})
