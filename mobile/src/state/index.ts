/**
 * The device-local state layer: MMKV-backed Zustand stores for the backend
 * registry, UI preferences, the notification ledger and the diagnostic error
 * log.
 *
 * Every store is built by an exported factory so a pure unit test can inject
 * its own memory storage; the `use*Store` singletons are what the shell wires.
 */

import { kDshBaseUrl } from '../config'
import { useBackendRegistryStore } from './backend-registry-store'
import { usePreferencesStore } from './preferences-store'

export * from './backend-registry-store'
export * from './error-log-store'
export * from './notification-ledger-store'
export * from './preferences-store'
export * from './storage'

/**
 * Initialize the device-local stores the shell needs before its first render.
 *
 * The preferences apply the stored language to i18next, and the backend
 * registry loads (or migrates) the host list. Both are best-effort: a failure
 * leaves the defaults standing rather than blocking launch.
 *
 * @param seedBaseUrl - the build-time `DSH_BASE_URL`; defaults to the app's.
 */
export async function initializeStateStores(seedBaseUrl: string = kDshBaseUrl): Promise<void> {
  usePreferencesStore.getState().initialize()
  await useBackendRegistryStore.getState().initialize(seedBaseUrl)
}
