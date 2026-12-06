/**
 * Project-owned Vitest setup, loaded after vitest-native's injected setup file.
 *
 * vitest-native owns React Native's test globals ( `__DEV__`,
 * `requestAnimationFrame`, the `react-native` mock boundary), RNTL's automatic
 * cleanup and the RNTL/animated matchers. This file only pins the environment
 * the DSH tests are allowed to observe.
 */
export {}

/**
 * Debug telemetry is opt-in. A test run must never emit spans because the
 * developer's shell exported `DSH_TELEMETRY_ENABLED`; a test that needs the
 * telemetry path sets the variable itself before importing the module that
 * reads it (`src/config.ts` reads at import time).
 */
process.env.DSH_TELEMETRY_ENABLED = 'false'
