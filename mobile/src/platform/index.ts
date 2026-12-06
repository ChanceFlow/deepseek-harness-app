/**
 * The native-platform seam: typed contracts for the two Android modules, the
 * safe JS wrappers every other layer calls, and external-link handling.
 *
 * Import from this barrel rather than reaching for `expo`/React Native directly,
 * so a headless test and a build without a native module both behave as
 * documented no-ops.
 */

export * from './contracts'
export * from './external-navigation'
export * from './host-core'
export * from './webview-ext'
