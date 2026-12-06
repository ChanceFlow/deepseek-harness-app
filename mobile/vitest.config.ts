/**
 * Vitest config for the DSH mobile shell.
 *
 * Runs real React Native JavaScript through `vitest-native` (its native
 * engine), so app code, React Native's own components and the dsh wire
 * packages share one module graph. Expo SDK 58 pairs with React Native 0.88,
 * and the app targets Android first, so the platform is pinned to `android`.
 *
 * The dsh client runtime is the generated ESM bundle from
 * `scripts/prepare_upstream.mjs` — the submodule ships TypeScript sources only,
 * and reusing Metro's bundle keeps both tools on one implementation. Type-only
 * `@deepseek-ai/*` imports are erased before resolution; `tsconfig.json` maps
 * them to the generated declarations next to the bundles.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { reactNative } from 'vitest-native'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))
const runtimeRoot = path.join(projectRoot, '.dsh-upstream/runtime')

export default defineConfig({
  plugins: [reactNative({ engine: 'native', platform: 'android' })],
  resolve: {
    alias: [
      {
        find: /^@deepseek-ai\/dsh-client-connection\/client$/,
        replacement: path.join(runtimeRoot, 'dsh-client-connection-client.mjs'),
      },
      {
        find: /^@deepseek-ai\/dsh-api-gateway\/stream-protocol$/,
        replacement: path.join(runtimeRoot, 'dsh-api-gateway-stream-protocol.mjs'),
      },
    ],
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./vitest.setup.ts'],
    restoreMocks: true,
    // Cap worker concurrency so cold Babel transforms of large ESM dependencies
    // (such as lucide-react-native) never starve worker memory/CPU budgets.
    maxWorkers: 4,
  },
})
