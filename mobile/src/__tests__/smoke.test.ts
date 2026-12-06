/**
 * Smoke test for the generated dsh upstream surface.
 *
 * The dsh wire packages come from the pinned `reference/deepseek-harness`
 * submodule as TypeScript sources, so `scripts/prepare_upstream.mjs` bundles
 * the client entrypoints into `.dsh-upstream/runtime/` and emits matching
 * declarations. This file proves both halves line up: the Vitest alias resolves
 * the real bundle, the TypeScript paths resolve its declarations, and the
 * Connection controller can be installed, started against a stub generation
 * source, and stopped again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  installConnection,
  RpcId,
  type ClientConnectionRpc,
  type ConnectionHandle,
  type ConnectionHostInfo,
} from '@deepseek-ai/dsh-client-connection/client'
import {
  parseRemoteStreamClientMessage,
  parseRemoteStreamServerMessage,
  REMOTE_STREAM_MUX_PATH,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'

/**
 * Build the Cordis surface `installConnection` touches: it only calls
 * `ctx.provide('connection', handle)` at install time.
 * @returns the stub context plus the installed service map.
 */
function fakeContext(): {
  context: Parameters<typeof installConnection>[0]
  services: Map<string, unknown>
} {
  const services = new Map<string, unknown>()
  const context = {
    provide(name: string, service: unknown): void {
      services.set(name, service)
    },
  } as unknown as Parameters<typeof installConnection>[0]
  return { context, services }
}

/**
 * A generation source that reports ready once, then stays pending until the
 * controller aborts the generation.
 * @param host - Host facts delivered with the generation.
 * @returns the source callback.
 */
function readySource(host: ConnectionHostInfo) {
  return (signal: AbortSignal, reportReady: (host: ConnectionHostInfo) => void): Promise<void> => {
    reportReady(host)
    return new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('generation aborted')) }, { once: true })
    })
  }
}

describe('upstream dsh wire packages', () => {
  it('instantiates the Connection controller from the generated client bundle', async () => {
    const { context, services } = fakeContext()
    installConnection(context, {
      // A page authority, so the loopback surface is computable without a socket.
      location: { hostname: '127.0.0.1' },
      // The controller never calls this stub before a generation is ready.
      transport: { rpc: {} as ClientConnectionRpc },
    })

    expect(RpcId('smoke-rpc')).toBe('smoke-rpc')

    const handle = services.get('connection') as ConnectionHandle
    expect(handle.isLoopback).toBe(true)
    expect(handle.state.getSnapshot()).toBeUndefined()

    const host: ConnectionHostInfo = { home: '/home/dsh' }
    handle.registerGenerationSource(readySource(host))
    const loop = handle.start({})

    await vi.waitFor(() => { expect(handle.state.getSnapshot()).toBe('connected') })
    expect(handle.generation.getSnapshot()).toEqual({ id: 1, host })

    loop.stop()
    expect(handle.state.getSnapshot()).toBeUndefined()
    expect(handle.generation.getSnapshot()).toBeUndefined()
  })

  it('validates Gateway Remote stream frames', () => {
    expect(REMOTE_STREAM_MUX_PATH).toBe('/api/remote.mux')

    expect(parseRemoteStreamClientMessage(JSON.stringify({
      type: 'open',
      streamId: 'stream-1',
      endpoint: '$events',
      payload: {},
    }))).toEqual({ type: 'open', streamId: 'stream-1', endpoint: '$events', payload: {} })

    expect(parseRemoteStreamServerMessage(JSON.stringify({
      type: 'error',
      streamId: 'stream-1',
      error: { code: 'ERR_SMOKE', message: 'smoke', details: {} },
    }))).toMatchObject({ type: 'error', streamId: 'stream-1' })

    expect(() => parseRemoteStreamServerMessage('{')).toThrow('not JSON')
  })
})

describe('runtime build config', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('reads DSH values from the environment when no Expo config is embedded', async () => {
    vi.stubEnv('DSH_BASE_URL', 'http://probe.invalid:9')
    vi.stubEnv('DSH_TELEMETRY_ENABLED', 'true')
    vi.resetModules()

    const config = await import('../config')

    expect(config.kDshBaseUrl).toBe('http://probe.invalid:9')
    expect(config.kDebugTelemetryEnabled).toBe(true)
  })
})
