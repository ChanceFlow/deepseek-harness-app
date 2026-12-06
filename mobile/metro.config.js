/**
 * Metro config for the DSH mobile shell.
 *
 * The dsh client packages live in the `reference/deepseek-harness` submodule as
 * TypeScript sources with no built output, and their vendored `cordis` project
 * compiles with looser strictness than this app. `scripts/prepare_upstream.mjs`
 * therefore bundles the two runtime entrypoints into `.dsh-upstream/runtime/`
 * (and emits matching declarations for the typecheck). Metro points the two
 * `@deepseek-ai/*` runtime specifiers at those generated bundles; app code that
 * imports the type-only subpaths never reaches Metro because Babel strips
 * `import type` first.
 */
const fs = require('node:fs')
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const runtimeRoot = path.join(projectRoot, '.dsh-upstream/runtime')

/** Runtime specifier → generated ESM bundle. */
const kUpstreamRuntime = {
  '@deepseek-ai/dsh-client-connection/client': path.join(
    runtimeRoot,
    'dsh-client-connection-client.mjs',
  ),
  '@deepseek-ai/dsh-api-gateway/stream-protocol': path.join(
    runtimeRoot,
    'dsh-api-gateway-stream-protocol.mjs',
  ),
}

for (const [specifier, bundle] of Object.entries(kUpstreamRuntime)) {
  if (!fs.existsSync(bundle)) {
    throw new Error(
      `[metro] missing generated bundle for ${specifier}: ${bundle}\n`
      + 'Run `pnpm run prepare:upstream` (it also runs on install) to regenerate .dsh-upstream/.',
    )
  }
}

const config = getDefaultConfig(projectRoot)

// Redirect only the generated dsh runtime entries; everything else (Expo,
// React Native, zod) resolves through node_modules as usual.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const bundle = kUpstreamRuntime[moduleName]
  if (bundle !== undefined) {
    return { type: 'sourceFile', filePath: bundle }
  }
  return context.resolveRequest(context, moduleName, platform)
}

module.exports = config
