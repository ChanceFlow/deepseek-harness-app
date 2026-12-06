/**
 * The pure domain layer: backend registry vocabulary, connection phases,
 * session rows and turn outcomes, the host-pool policy, notification folds, the
 * resume-sync gate and error-log/process-exit attribution.
 *
 * Nothing in this barrel imports React Native, Expo, the dsh wire packages,
 * Zustand, MMKV, or the adapter — every module here runs in a plain Node test.
 */

export * from './backend'
export * from './connection'
export * from './error-log'
export * from './host-pool'
export * from './notification-fold'
export * from './resume-sync-gate'
export * from './session'
