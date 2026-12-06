/**
 * Entry point of the local `DshHostCore` Expo module.
 *
 * The module is requested optionally: the app loads it in production and in
 * development builds, while unit tests and the web bundle run without a native
 * side. Every helper below therefore treats `null` as "native unavailable" and
 * returns a harmless value instead of throwing, which keeps call sites free of
 * platform checks.
 *
 * App wiring: `import DshHostCore, { addDshHostCoreListener } from
 * 'dsh-host-core'` (or the relative path `modules/dsh-host-core`). The module
 * is autolinked from this directory as an Expo local module (`./modules` is
 * Expo Autolinking's `nativeModulesDir`), so adding it needs no
 * `package.json` dependency.
 */
import { requireOptionalNativeModule } from 'expo'
import type { EventSubscription } from 'expo'

import type {
  DshHostCoreEvents,
  DshHostCoreModule,
} from './src/DshHostCore.types'

/**
 * The native module, or `null` when this binary does not carry it.
 *
 * Never `requireNativeModule`: a missing module is a supported state (tests,
 * web, an OTA bundle ahead of its native build), not a startup error.
 */
const DshHostCore: DshHostCoreModule | null =
  requireOptionalNativeModule<DshHostCoreModule>('DshHostCore')

export default DshHostCore

export * from './src/DshHostCore.types'

/** Whether the native module is present in this binary. */
export function isDshHostCoreAvailable(): boolean {
  return DshHostCore !== null
}

/**
 * Subscribes to one native event through the module's own emitter.
 *
 * @param eventName - one of the names in {@link DshHostCoreEvents}.
 * @param listener - called with the event payload; synchronous.
 * @returns the subscription, or `null` when the native module is absent (a
 * caller that stores no subscription must not crash on `null`).
 */
export function addDshHostCoreListener<EventName extends keyof DshHostCoreEvents>(
  eventName: EventName,
  listener: DshHostCoreEvents[EventName],
): EventSubscription | null {
  return DshHostCore?.addListener(eventName, listener) ?? null
}

/** Removes one listener previously added through the module. */
export function removeDshHostCoreListener<
  EventName extends keyof DshHostCoreEvents,
>(
  eventName: EventName,
  listener: DshHostCoreEvents[EventName],
): void {
  DshHostCore?.removeListener(eventName, listener)
}
