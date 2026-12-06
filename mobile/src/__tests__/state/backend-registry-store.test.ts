/**
 * The backend registry store: seed/legacy load, migration, every guarded
 * mutation, synchronous persistence and the success-clears-error rule.
 */

import { describe, expect, it, vi } from 'vitest'

import {
  kBackendsStorageKey,
  createBackendRegistryStore,
  selectActiveBackend,
  selectEnabledBackends,
} from '../../state/backend-registry-store'
import { createMemoryStorage, type DshKeyValueStorage } from '../../state/storage'
import { backendRow } from '../domain/fixtures'

const kSeedUrl = 'http://127.0.0.1:3080'

/** A registry document in the Flutter shape. */
function legacyDocument(): string {
  return JSON.stringify({
    backends: [
      {
        id: 'default',
        label: 'Laptop',
        baseUrl: 'http://127.0.0.1:3080',
        enabled: true,
        trustHostCertificate: false,
      },
      {
        id: 'b1',
        label: 'Build box',
        baseUrl: 'https://box:8443',
        enabled: true,
        trustHostCertificate: true,
      },
    ],
    activeId: 'b1',
  })
}

/** One initialized store over a memory adapter. */
async function initializedStore(options: {
  storage?: DshKeyValueStorage
  legacy?: string | null
} = {}) {
  const storage = options.storage ?? createMemoryStorage()
  const readLegacyBackendsJson = vi.fn<() => Promise<string | null>>(
    async () => options.legacy ?? null,
  )
  const store = createBackendRegistryStore({ storage, readLegacyBackendsJson })
  await store.getState().initialize(kSeedUrl)
  return { store, storage, readLegacyBackendsJson }
}

describe('initialize', () => {
  it('seeds the default backend on a fresh device', async () => {
    const { store, storage, readLegacyBackendsJson } = await initializedStore()
    const state = store.getState()

    expect(state.initialized).toBe(true)
    expect(state.loading).toBe(false)
    expect(state.backends).toEqual([
      {
        id: 'default',
        label: '127.0.0.1:3080',
        baseUrl: kSeedUrl,
        enabled: true,
        trustHostCertificate: false,
      },
    ])
    expect(state.activeId).toBe('default')
    expect(state.errorMessage).toBeNull()
    expect(readLegacyBackendsJson).toHaveBeenCalledTimes(1)
    // Loading never writes: a corrupt/absent document stays untouched.
    expect(storage.contains(kBackendsStorageKey)).toBe(false)
  })

  it('migrates the Flutter backends.json and persists it once', async () => {
    const storage = createMemoryStorage()
    const { store, readLegacyBackendsJson } = await initializedStore({
      storage,
      legacy: legacyDocument(),
    })

    const state = store.getState()
    expect(state.backends.map((backend) => backend.id)).toEqual(['default', 'b1'])
    expect(state.activeId).toBe('b1')
    expect(state.errorMessage).toBeNull()

    const persisted = storage.getString(kBackendsStorageKey)
    expect(persisted).toBeDefined()
    expect(JSON.parse(persisted ?? '{}')).toMatchObject({ activeId: 'b1' })

    // The next launch reads the migrated document and never re-migrates.
    const secondLegacy = vi.fn<() => Promise<string | null>>(async () => legacyDocument())
    const second = createBackendRegistryStore({
      storage,
      readLegacyBackendsJson: secondLegacy,
    })
    await second.getState().initialize(kSeedUrl)
    expect(secondLegacy).not.toHaveBeenCalled()
    expect(second.getState().backends).toHaveLength(2)
    expect(readLegacyBackendsJson).toHaveBeenCalledTimes(1)
  })

  it('falls back to the seed with the code when the stored document is corrupt', async () => {
    const storage = createMemoryStorage({ [kBackendsStorageKey]: '{"backends":' })
    const { store, readLegacyBackendsJson } = await initializedStore({ storage })

    const state = store.getState()
    expect(state.backends).toHaveLength(1)
    expect(state.activeId).toBe('default')
    expect(state.errorMessage).toBe('invalidJson')
    // A corrupt MMKV document is never silently overwritten at load.
    expect(storage.getString(kBackendsStorageKey)).toBe('{"backends":')
    expect(readLegacyBackendsJson).not.toHaveBeenCalled()
  })

  it('reports a corrupt legacy document the same way', async () => {
    const { store } = await initializedStore({ legacy: '{"backends":{},"activeId":null}' })
    expect(store.getState().errorMessage).toBe('malformedEntry')
    expect(store.getState().backends[0]?.id).toBe('default')
  })

  it('ignores a second initialize call', async () => {
    const { store, readLegacyBackendsJson } = await initializedStore({
      legacy: legacyDocument(),
    })
    await store.getState().initialize(kSeedUrl)
    expect(readLegacyBackendsJson).toHaveBeenCalledTimes(1)
  })
})

describe('guarded mutations', () => {
  it('adds a backend with the minted id and normalized URL', async () => {
    const { store } = await initializedStore()
    store.getState().addBackend('  Build box  ', ' https://box:8443/ ', true)

    const state = store.getState()
    expect(state.backends).toHaveLength(2)
    expect(state.backends[1]).toEqual({
      id: 'b0',
      label: 'Build box',
      baseUrl: 'https://box:8443',
      enabled: true,
      trustHostCertificate: true,
    })
    expect(state.errorMessage).toBeNull()
  })

  it('refuses a bad URL or empty label and keeps the list unchanged', async () => {
    const { store } = await initializedStore()

    store.getState().addBackend('Box', 'ftp://box')
    expect(store.getState().errorMessage).toBe('badBaseUrl:ftp://box')
    expect(store.getState().backends).toHaveLength(1)

    store.getState().addBackend('   ', kSeedUrl)
    expect(store.getState().errorMessage).toBe('emptyLabel')
    expect(store.getState().backends).toHaveLength(1)

    // A later success clears the refusal.
    store.getState().addBackend('Box', 'https://box:8443')
    expect(store.getState().errorMessage).toBeNull()
  })

  it('renames and updates URLs, persisting the change', async () => {
    const { store, storage } = await initializedStore()
    store.getState().addBackend('Box', 'https://box:8443')
    store.getState().renameBackend('b0', '  Build box ')
    store.getState().updateBackendUrl('b0', 'https://box:9443')

    const backend = store.getState().backends[1]
    expect(backend?.label).toBe('Build box')
    expect(backend?.baseUrl).toBe('https://box:9443')
    const persisted = JSON.parse(storage.getString(kBackendsStorageKey) ?? '{}')
    expect(persisted.backends[1]).toMatchObject({
      label: 'Build box',
      baseUrl: 'https://box:9443',
    })

    store.getState().renameBackend('b0', '')
    expect(store.getState().errorMessage).toBe('emptyLabel')
    store.getState().updateBackendUrl('b0', 'nope')
    expect(store.getState().errorMessage).toBe('badBaseUrl:nope')
  })

  it('refuses to remove the last or the active backend', async () => {
    const { store } = await initializedStore()
    store.getState().removeBackend('default')
    expect(store.getState().errorMessage).toBe('cannotRemoveLast')

    store.getState().addBackend('Box', 'https://box:8443')
    store.getState().removeBackend('default')
    expect(store.getState().errorMessage).toBe('removeActiveFirst')
    expect(store.getState().backends).toHaveLength(2)

    store.getState().selectBackend('b0')
    store.getState().removeBackend('default')
    expect(store.getState().errorMessage).toBeNull()
    expect(store.getState().backends.map((backend) => backend.id)).toEqual(['b0'])
  })

  it('refuses to select an unknown or disabled backend', async () => {
    const { store } = await initializedStore()
    store.getState().addBackend('Box', 'https://box:8443')
    store.getState().setBackendEnabled('b0', false)

    store.getState().selectBackend('nope')
    expect(store.getState().errorMessage).toBe('unknownBackend:nope')

    store.getState().selectBackend('b0')
    expect(store.getState().errorMessage).toBe('backendDisabled')
    expect(store.getState().activeId).toBe('default')
  })

  it('moves the active id when the active backend is disabled', async () => {
    const { store } = await initializedStore()
    store.getState().addBackend('Box', 'https://box:8443')
    store.getState().selectBackend('b0')

    store.getState().setBackendEnabled('b0', false)
    expect(store.getState().activeId).toBe('default')

    store.getState().setBackendEnabled('default', false)
    expect(store.getState().activeId).toBeNull()
    expect(selectActiveBackend(store.getState())).toBeNull()
    expect(selectEnabledBackends(store.getState())).toEqual([])

    // Enabling while nothing is active activates it.
    store.getState().setBackendEnabled('b0', true)
    expect(store.getState().activeId).toBe('b0')
  })

  it('toggles the certificate opt-in and guards unknown ids', async () => {
    const { store } = await initializedStore()
    store.getState().setBackendTrustHostCertificate('default', true)
    expect(store.getState().backends[0]?.trustHostCertificate).toBe(true)

    store.getState().setBackendTrustHostCertificate('nope', true)
    expect(store.getState().errorMessage).toBe('unknownBackend:nope')
  })

  it('reports a failed persist as writeFailed without dropping the mutation', async () => {
    const storage = createMemoryStorage()
    const store = createBackendRegistryStore({
      storage: {
        ...storage,
        set: () => {
          throw new Error('disk full')
        },
      },
      readLegacyBackendsJson: async () => null,
    })
    await store.getState().initialize(kSeedUrl)

    store.getState().addBackend('Box', 'https://box:8443')
    expect(store.getState().errorMessage).toBe('writeFailed')
    // The reference publishes the mutation and surfaces the persistence
    // failure; the in-memory list keeps the row the user just added.
    expect(store.getState().backends).toHaveLength(2)
  })

  it('exposes the active/enabled selectors over plain state', async () => {
    const { store } = await initializedStore()
    store.getState().addBackend('Box', 'https://box:8443')
    store.getState().setBackendEnabled('b0', false)

    expect(selectActiveBackend(store.getState())?.id).toBe('default')
    expect(selectEnabledBackends(store.getState())).toEqual([
      backendRow({ id: 'default', label: '127.0.0.1:3080', baseUrl: kSeedUrl }),
    ])
  })
})
