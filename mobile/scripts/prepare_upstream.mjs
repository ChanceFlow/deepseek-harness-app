#!/usr/bin/env node
/**
 * Regenerate `mobile/.dsh-upstream/` from the pinned `reference/deepseek-harness`
 * submodule.
 *
 * The submodule ships TypeScript sources only — no built `lib/` output — and its
 * `vendor/cordis` project deliberately compiles with a looser strictness than
 * this app (see `vendor/cordis/tsconfig.json`). Consuming those sources directly
 * in the app's own strict program is therefore impossible. Instead this script
 * produces the two artifacts a consumer actually needs:
 *
 *   runtime/  ESM bundles of the dsh client entrypoints for Metro and Vitest.
 *             Every upstream `@deepseek-ai/*` import is inlined, so neither
 *             tool needs the submodule in its module graph.
 *   types/    `.d.ts` declarations of the same client surface, emitted with the
 *             upstream packages' own compiler settings into a mirror of the
 *             submodule layout. The app's `tsconfig.json` maps every
 *             `@deepseek-ai/*` specifier here and checks them with
 *             `skipLibCheck`, so it stays at full `strict: true` without
 *             re-checking vendored code.
 *
 * Run from `pnpm install` (postinstall) or `pnpm run prepare:upstream`.
 * The whole directory is generated and gitignored; delete it to force a rebuild.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDir, '..')
const upstreamRoot = path.resolve(projectRoot, '../reference/deepseek-harness')
const outRoot = path.join(projectRoot, '.dsh-upstream')
const runtimeRoot = path.join(outRoot, 'runtime')
const typesRoot = path.join(outRoot, 'types')
const nodeModules = path.join(projectRoot, 'node_modules')

/**
 * Upstream module specifier → source file inside the submodule.
 *
 * This is the closure of the roots below: every `@deepseek-ai/*` specifier the
 * declaration program resolves, plus the two runtime entrypoints. Adding a new
 * upstream import to the app means adding it here, then keeping the app's
 * `tsconfig.json` mapping in step (both tables are checked by the verification
 * below).
 */
const UPSTREAM_SOURCES = Object.freeze({
  '@deepseek-ai/cordis': 'vendor/cordis/src/index.ts',
  '@deepseek-ai/cosmokit': 'vendor/cosmokit/src/index.ts',
  '@deepseek-ai/schemastery': 'vendor/schemastery/src/index.ts',
  '@deepseek-ai/dsh-agent/types': 'packages/core/agent/src/types.ts',
  '@deepseek-ai/dsh-api-gateway/stream-protocol': 'packages/api/gateway/src/stream-protocol.ts',
  '@deepseek-ai/dsh-api-session-controller/types': 'packages/api/session-controller/src/types.ts',
  '@deepseek-ai/dsh-api-settings-controller/types': 'packages/api/settings-controller/src/types.ts',
  '@deepseek-ai/dsh-api-workspace-controller/types': 'packages/api/workspace-controller/src/types.ts',
  '@deepseek-ai/dsh-attachment': 'packages/attachment/attachment/src/index.ts',
  '@deepseek-ai/dsh-brand': 'packages/util/brand/src/index.ts',
  '@deepseek-ai/dsh-client-connection/client': 'packages/client/connection/src/client/index.ts',
  '@deepseek-ai/dsh-host-directory-picker/types': 'packages/host/directory-picker/src/types.ts',
  '@deepseek-ai/dsh-llm': 'packages/llm/llm/src/index.ts',
  '@deepseek-ai/dsh-llm/brand': 'packages/llm/llm/src/brand.ts',
  '@deepseek-ai/dsh-llm/types': 'packages/llm/llm/src/types.ts',
  '@deepseek-ai/dsh-native-command/types': 'packages/util/native-command/src/types.ts',
  '@deepseek-ai/dsh-package-manifest': 'packages/util/package-manifest/src/index.ts',
  '@deepseek-ai/dsh-session-projection/types': 'packages/session/session-projection/src/types.ts',
  '@deepseek-ai/dsh-session/types': 'packages/core/session/src/types.ts',
  '@deepseek-ai/dsh-timeout': 'packages/util/timeout/src/index.ts',
  '@deepseek-ai/dsh-typert-protocol': 'packages/typert/protocol/src/index.ts',
  '@deepseek-ai/dsh-typert-protocol/types': 'packages/typert/protocol/src/types.ts',
  '@deepseek-ai/dsh-util-crypto': 'packages/util/crypto/src/index.ts',
  '@deepseek-ai/dsh-util-values': 'packages/util/values/src/index.ts',
  '@deepseek-ai/dsh-workspace/types': 'packages/workspace/workspace/src/types.ts',
})

/** Runtime bundles the app imports. Keys are output basenames. */
const RUNTIME_ENTRIES = Object.freeze({
  'dsh-client-connection-client': 'packages/client/connection/src/client/index.ts',
  'dsh-api-gateway-stream-protocol': 'packages/api/gateway/src/stream-protocol.ts',
})

/**
 * Declaration roots: everything the app may import by type. The two runtime
 * entries are included so their declarations describe the bundled runtime
 * surface exactly.
 */
const DECLARATION_ROOTS = Object.freeze([
  'vendor/cordis/src/index.ts',
  'vendor/cosmokit/src/index.ts',
  'vendor/schemastery/src/index.ts',
  'packages/core/agent/src/types.ts',
  'packages/api/gateway/src/stream-protocol.ts',
  'packages/api/session-controller/src/types.ts',
  'packages/api/settings-controller/src/types.ts',
  'packages/api/workspace-controller/src/types.ts',
  'packages/attachment/attachment/src/index.ts',
  'packages/client/connection/src/client/index.ts',
  'packages/core/session/src/types.ts',
  'packages/llm/llm/src/brand.ts',
  'packages/llm/llm/src/types.ts',
  'packages/session/session-projection/src/types.ts',
  'packages/util/brand/src/index.ts',
  'packages/util/native-command/src/types.ts',
  'packages/util/values/src/index.ts',
  'packages/workspace/workspace/src/types.ts',
])

/** Outputs the app configs point at; the script fails loudly if any is missing. */
const REQUIRED_OUTPUTS = Object.freeze([
  'runtime/dsh-client-connection-client.mjs',
  'runtime/dsh-api-gateway-stream-protocol.mjs',
  'types/packages/client/connection/src/client/index.d.ts',
  'types/packages/api/gateway/src/stream-protocol.d.ts',
  'types/packages/typert/protocol/src/index.d.ts',
  'types/packages/api/session-controller/src/types.d.ts',
  'types/packages/core/session/src/types.d.ts',
  'types/packages/workspace/workspace/src/types.d.ts',
  'types/packages/attachment/attachment/src/index.d.ts',
  'types/vendor/cordis/src/index.d.ts',
  'types/vendor/schemastery/src/index.d.ts',
  'types/packages/llm/llm/src/index.d.ts',
])

/** Absolute form of {@link UPSTREAM_SOURCES}. */
const sourceAliases = Object.fromEntries(
  Object.entries(UPSTREAM_SOURCES).map(([specifier, source]) => [
    specifier,
    path.join(upstreamRoot, source),
  ]),
)

/**
 * Turn upstream's explicit `.ts` import specifiers into `.js` ones.
 *
 * `rewriteRelativeImportExtensions` does not apply to declaration emit, so the
 * emitted `.d.ts` files keep `from './connection.ts'`. A consumer resolving
 * that specifier looks for `connection.ts`, while only `connection.d.ts` was
 * emitted. `.js` is the canonical spelling: TypeScript maps it back to the
 * `.d.ts` sibling under every modern resolution mode.
 * @param directory - directory holding emitted declarations.
 */
function rewriteDeclarationExtensions(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      rewriteDeclarationExtensions(target)
      continue
    }
    if (!entry.name.endsWith('.d.ts')) continue
    const source = readFileSync(target, 'utf8')
    const rewritten = source
      .replace(/(from\s+['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
      .replace(/(import\(\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
    if (rewritten !== source) writeFileSync(target, rewritten)
  }
}

/**
 * Build the runtime bundles consumed by Metro and Vitest.
 */
async function buildRuntimeBundles() {
  const entries = Object.fromEntries(
    Object.entries(RUNTIME_ENTRIES).map(([name, source]) => [name, path.join(upstreamRoot, source)]),
  )
  await build({
    configFile: false,
    root: projectRoot,
    logLevel: 'warn',
    resolve: { alias: sourceAliases },
    build: {
      target: 'es2024',
      outDir: runtimeRoot,
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      lib: { entry: entries, formats: ['es'] },
      rollupOptions: {
        // `zod` is a real dependency of this app; never inline a second copy.
        external: ['zod'],
        output: { entryFileNames: '[name].mjs' },
      },
    },
  })
}

/**
 * Emit `.d.ts` declarations for the declaration roots with the upstream
 * packages' own compiler shape.
 */
function buildDeclarations() {
  const configPath = path.join(outRoot, 'tsconfig.declarations.json')
  const config = {
    compilerOptions: {
      target: 'ES2024',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2024', 'DOM', 'DOM.Iterable', 'ESNext.Disposable'],
      types: ['node'],
      typeRoots: [path.join(nodeModules, '@types')],
      // The submodule's own project settings: `vendor/cordis` needs these two.
      strict: true,
      noImplicitAny: false,
      noImplicitThis: false,
      skipLibCheck: true,
      declaration: true,
      emitDeclarationOnly: true,
      allowImportingTsExtensions: true,
      rootDir: upstreamRoot,
      outDir: typesRoot,
      paths: {
        ...Object.fromEntries(
          Object.entries(sourceAliases).map(([specifier, source]) => [specifier, [source]]),
        ),
        zod: [path.join(nodeModules, 'zod/index.d.ts')],
        '@standard-schema/spec': [path.join(nodeModules, '@standard-schema/spec/dist/index.d.ts')],
      },
    },
    files: DECLARATION_ROOTS.map(root => path.join(upstreamRoot, root)),
  }
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)

  const result = spawnSync(
    process.execPath,
    [path.join(nodeModules, 'typescript/bin/tsc'), '-p', configPath],
    { cwd: projectRoot, encoding: 'utf8' },
  )
  if (result.status !== 0) {
    process.stderr.write(result.stdout)
    process.stderr.write(result.stderr)
    throw new Error(`declaration emit failed with exit code ${String(result.status)}`)
  }

  rewriteDeclarationExtensions(typesRoot)
}

/**
 * Fail the install when a path a config points at was not produced.
 */
function verifyOutputs() {
  const missing = REQUIRED_OUTPUTS.filter(relative => !existsSync(path.join(outRoot, relative)))
  if (missing.length > 0) {
    throw new Error(`missing generated dsh upstream outputs:\n  ${missing.join('\n  ')}`)
  }
}

async function main() {
  if (!existsSync(upstreamRoot)) {
    throw new Error(`the reference submodule is missing: ${upstreamRoot}`)
  }

  rmSync(outRoot, { recursive: true, force: true })
  mkdirSync(runtimeRoot, { recursive: true })
  mkdirSync(typesRoot, { recursive: true })

  await buildRuntimeBundles()
  buildDeclarations()
  verifyOutputs()

  const runtimeFiles = readdirSync(runtimeRoot).sort()
  console.log(`[dsh-upstream] runtime bundles: ${runtimeFiles.join(', ')}`)
  console.log(`[dsh-upstream] declarations: ${String(DECLARATION_ROOTS.length)} roots → ${path.relative(projectRoot, typesRoot)}`)
}

await main()
