/**
 * Device-local backend registry — the persisted list of configured dsh hosts
 * plus which one the chat surface presents.
 *
 * Zustand over MMKV, with the Flutter controller's semantics preserved:
 * guarded mutations fail loud into `errorMessage` (never silently mutate), a
 * successful mutation clears it, writes are synchronous, and the active backend
 * is always enabled. `initialize` migrates a device that already ran the
 * Flutter client by reading its `backends.json` through the native bridge the
 * first time the MMKV document is absent.
 */

import { createStore, type StoreApi } from 'zustand/vanilla'

import {
  BackendError,
  kSeedBackendId,
  parseLegacyBackendsJson,
  resolveActiveBackendId,
  seedBackendConfig,
  serializeBackendsJson,
  validateBaseUrl,
  type BackendConfig,
  type BackendRegistryDocument,
} from '../domain'
import { readLegacyBackendsJson as readLegacyBackendsJsonFromBridge } from '../platform'
import { getAppStorage, type DshKeyValueStorage } from './storage'

/** The MMKV key the registry document lives under. */
export const kBackendsStorageKey = 'backends.v1'

/** The published registry state and its guarded actions. */
export interface BackendRegistryStoreState {
  /** Whether the initial load (persisted document or seed) has completed. */
  readonly initialized: boolean
  /** Whether `initialize` is in flight. */
  readonly loading: boolean
  /** Every configured backend, in configuration order. */
  readonly backends: readonly BackendConfig[]
  /** The presented backend id; null when no backend is enabled. */
  readonly activeId: string | null
  /**
   * Why the last registry mutation was refused or failed to persist, encoded as
   * `code` or `code:detail`; null after any successful mutation.
   */
  readonly errorMessage: string | null

  /**
   * Load the persisted document, migrating the Flutter client's
   * `backends.json` when no MMKV document exists yet, else seeding from the
   * build-time base URL.
   *
   * @param seedBaseUrl - the build-time `DSH_BASE_URL`.
   */
  initialize(seedBaseUrl: string): Promise<void>
  /** Append a backend with a freshly minted id. */
  addBackend(label: string, baseUrl: string, trustHostCertificate?: boolean): void
  /** Rename one backend. */
  renameBackend(backendId: string, label: string): void
  /** Replace one backend's base URL. */
  updateBackendUrl(backendId: string, baseUrl: string): void
  /** Turn one backend's connection on or off. */
  setBackendEnabled(backendId: string, enabled: boolean): void
  /** Opt one host in or out of accepting an unverifiable TLS certificate. */
  setBackendTrustHostCertificate(backendId: string, trust: boolean): void
  /** Make one enabled backend the presented one. */
  selectBackend(backendId: string): void
  /** Remove one non-active backend; the list never drops below one. */
  removeBackend(backendId: string): void
  /** Clear a refusal once its surface has rendered it. */
  clearError(): void
}

/** Options for {@link createBackendRegistryStore}. */
export interface BackendRegistryStoreOptions {
  /** The storage instance; defaults to the process storage. */
  readonly storage?: DshKeyValueStorage
  /** The legacy reader; defaults to the native bridge. */
  readonly readLegacyBackendsJson?: () => Promise<string | null>
}

/** A Zustand store plus its store API, so tests can drive it without React. */
export type BackendRegistryStore = StoreApi<BackendRegistryStoreState>

/**
 * Build one registry store. Production exports the singleton
 * `useBackendRegistryStore`; tests build isolated instances over memory
 * storage.
 *
 * @param options - storage and legacy-reader overrides.
 * @returns the store API.
 */
export function createBackendRegistryStore(
  options: BackendRegistryStoreOptions = {},
): BackendRegistryStore {
  const storage = options.storage ?? getAppStorage()
  const readLegacy = options.readLegacyBackendsJson ?? readLegacyBackendsJsonFromBridge
  let idCounter = 0

  return createStore<BackendRegistryStoreState>()((set, get) => {
    /** Encodes one failure into the state's stable message form. */
    const fail = (code: BackendError['code'], detail?: string): void => {
      set({
        errorMessage: detail === undefined || detail === '' ? code : `${code}:${detail}`,
      })
    }

    /** Persists the current document and clears the error on success. */
    const persist = (
      backends: readonly BackendConfig[],
      activeId: string | null,
    ): boolean => {
      try {
        storage.set(kBackendsStorageKey, serializeBackendsJson({ backends, activeId }))
        set({ errorMessage: null })
        return true
      } catch {
        set({ errorMessage: 'writeFailed' })
        return false
      }
    }

    /** Mints an id no configured backend holds. */
    const mintId = (): string => {
      const taken = new Set(get().backends.map((backend) => backend.id))
      let id = `b${idCounter++}`
      while (taken.has(id)) id = `b${idCounter++}`
      return id
    }

    return {
      initialized: false,
      loading: false,
      backends: [],
      activeId: null,
      errorMessage: null,

      async initialize(seedBaseUrl: string): Promise<void> {
        if (get().initialized || get().loading) return
        set({ loading: true })

        let document: BackendRegistryDocument | null = null
        let loadError: BackendError | null = null
        let migrated = false
        const stored = storage.getString(kBackendsStorageKey)
        if (stored !== undefined && stored !== '') {
          try {
            document = parseLegacyBackendsJson(stored)
          } catch (error) {
            loadError = toBackendError(error, 'readFailed')
          }
        } else {
          let legacy: string | null = null
          try {
            legacy = await readLegacy()
          } catch {
            legacy = null
          }
          if (legacy !== null && legacy.trim() !== '') {
            try {
              document = parseLegacyBackendsJson(legacy)
              migrated = true
            } catch (error) {
              loadError = toBackendError(error, 'readFailed')
            }
          }
        }

        if (document === null) {
          // A corrupt document never blocks the app: fall back to the seed and
          // report the defect on the state. The corrupt bytes stay put until
          // the next successful mutation rewrites them.
          const seed = seedBackendConfig(seedBaseUrl)
          set({
            initialized: true,
            loading: false,
            backends: [seed],
            activeId: seed.id,
            errorMessage: loadError === null ? null : loadError.toStateMessage(),
          })
          return
        }

        const activeId = resolveActiveBackendId(document)
        set({
          initialized: true,
          loading: false,
          backends: document.backends,
          activeId,
          errorMessage: null,
        })
        // Adopting the Flutter document writes it in the RN store immediately,
        // so the same migration never runs twice.
        if (migrated) persist(document.backends, activeId)
      },

      addBackend(label: string, baseUrl: string, trustHostCertificate = false): void {
        const normalized = validateBaseUrl(baseUrl)
        if (normalized === null) {
          fail('badBaseUrl', baseUrl)
          return
        }
        const trimmed = label.trim()
        if (trimmed === '') {
          fail('emptyLabel')
          return
        }
        const backend: BackendConfig = {
          id: mintId(),
          label: trimmed,
          baseUrl: normalized,
          enabled: true,
          trustHostCertificate,
        }
        const backends = [...get().backends, backend]
        set({ backends })
        persist(backends, get().activeId)
      },

      renameBackend(backendId: string, label: string): void {
        const trimmed = label.trim()
        if (trimmed === '') {
          fail('emptyLabel')
          return
        }
        const backends = get().backends.map((backend) =>
          backend.id === backendId ? { ...backend, label: trimmed } : backend,
        )
        set({ backends })
        persist(backends, get().activeId)
      },

      updateBackendUrl(backendId: string, baseUrl: string): void {
        const normalized = validateBaseUrl(baseUrl)
        if (normalized === null) {
          fail('badBaseUrl', baseUrl)
          return
        }
        const backends = get().backends.map((backend) =>
          backend.id === backendId ? { ...backend, baseUrl: normalized } : backend,
        )
        set({ backends })
        persist(backends, get().activeId)
      },

      setBackendEnabled(backendId: string, enabled: boolean): void {
        const index = get().backends.findIndex((backend) => backend.id === backendId)
        if (index < 0) {
          fail('unknownBackend', backendId)
          return
        }
        const current = get().backends[index]
        if (current === undefined || current.enabled === enabled) return

        const backends = get().backends.map((backend) =>
          backend.id === backendId ? { ...backend, enabled } : backend,
        )
        let activeId = get().activeId
        if (!enabled && activeId === backendId) {
          // Disabling the active backend moves the chat surface to the next
          // enabled backend; disabling the last enabled one leaves none.
          activeId = backends.find((backend) => backend.enabled)?.id ?? null
        } else if (enabled && activeId === null) {
          // Enabling a backend while none is active activates it: a disabled
          // list has no chat surface to preserve.
          activeId = backendId
        }
        set({ backends, activeId })
        persist(backends, activeId)
      },

      setBackendTrustHostCertificate(backendId: string, trust: boolean): void {
        const index = get().backends.findIndex((backend) => backend.id === backendId)
        if (index < 0) {
          fail('unknownBackend', backendId)
          return
        }
        const current = get().backends[index]
        if (current === undefined || current.trustHostCertificate === trust) return
        const backends = get().backends.map((backend) =>
          backend.id === backendId ? { ...backend, trustHostCertificate: trust } : backend,
        )
        set({ backends })
        persist(backends, get().activeId)
      },

      selectBackend(backendId: string): void {
        const target = get().backends.find((backend) => backend.id === backendId)
        if (target === undefined) {
          fail('unknownBackend', backendId)
          return
        }
        if (!target.enabled) {
          fail('backendDisabled')
          return
        }
        if (backendId === get().activeId) return
        set({ activeId: backendId })
        persist(get().backends, backendId)
      },

      removeBackend(backendId: string): void {
        if (get().backends.length <= 1) {
          fail('cannotRemoveLast')
          return
        }
        if (backendId === get().activeId) {
          fail('removeActiveFirst')
          return
        }
        const backends = get().backends.filter((backend) => backend.id !== backendId)
        set({ backends })
        persist(backends, get().activeId)
      },

      clearError(): void {
        if (get().errorMessage === null) return
        set({ errorMessage: null })
      },
    }
  })
}

/** The app-wide backend registry. */
export const useBackendRegistryStore: BackendRegistryStore = createBackendRegistryStore()

/**
 * The active backend's config; null before the store loads, when every backend
 * is disabled, or when the id dangles.
 *
 * @param state - the registry state.
 * @returns the active config, or null.
 */
export function selectActiveBackend(state: BackendRegistryStoreState): BackendConfig | null {
  return state.backends.find((backend) => backend.id === state.activeId) ?? null
}

/**
 * The connected slice of the registry: every surface that talks to hosts
 * (keep-alive, sidebar slices, switchers, notification centers) reads this
 * list; Settings' host-management sheet reads `backends` whole so a disabled
 * backend stays reachable for re-enabling.
 *
 * @param state - the registry state.
 * @returns the enabled backends, in configuration order.
 */
export function selectEnabledBackends(state: BackendRegistryStoreState): readonly BackendConfig[] {
  return state.backends.filter((backend) => backend.enabled)
}

/**
 * The seed backend's config without loading a store (used by tests and the
 * settings preview).
 *
 * @param seedBaseUrl - the build-time base URL.
 * @returns the seed config.
 */
export function seedBackendFor(seedBaseUrl: string): BackendConfig {
  return seedBackendConfig(seedBaseUrl)
}

/** Normalize a caught value to a coded backend error. */
function toBackendError(error: unknown, fallbackCode: BackendError['code']): BackendError {
  if (error instanceof BackendError) return error
  return new BackendError(fallbackCode, { cause: error })
}

/** The stable seed id, re-exported for surfaces that compare against it. */
export { kSeedBackendId }
