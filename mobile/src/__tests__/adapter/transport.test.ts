/**
 * Carrier routing: the exact-host native transport versus the platform one.
 *
 * The upstream Connection client calls these seams; the assertions below are
 * about where bytes go: a trusted `https`/`wss` host may never touch the global
 * fetch/WebSocket, and every other host must.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ConnectionWebSocket } from '@deepseek-ai/dsh-client-connection/client'

import type {
  TrustedFetchRequest,
  TrustedFetchResponse,
  TrustedWebSocket,
  TrustedWsEvent,
} from '../../platform/contracts'
import {
  createDshConnection,
  createFetchCarrier,
  createWebSocketCarrier,
  normalizeBaseUrl,
  resolveDshRoute,
  resolveMuxSocketUrl,
  type SlowExchange,
} from '../../adapter/transport'
import { FakeMuxSocket } from './fixtures'

const connections: { readonly dispose: () => void }[] = []

afterEach(() => {
  for (const connection of connections.splice(0, connections.length)) connection.dispose()
})

function trustedBodyResponse(body: string, status = 200): TrustedFetchResponse {
  return { status, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body }
}

describe('route resolution', () => {
  it('resolves a document-relative route against the host root', () => {
    expect(normalizeBaseUrl('http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080/')
    expect(resolveDshRoute('http://127.0.0.1:3080/', 'api/session/list')).toBe(
      'http://127.0.0.1:3080/api/session/list',
    )
  })

  it('keeps a mounted gateway prefix', () => {
    expect(resolveDshRoute('https://host.example/dsh/', 'api/remote.mux')).toBe(
      'https://host.example/dsh/api/remote.mux',
    )
  })

  it('derives the mux socket URL for single-label, mounted and IPv6 hosts', () => {
    expect(resolveMuxSocketUrl('http://localhost:3080')).toBe(
      'ws://localhost:3080/api/remote.mux',
    )
    expect(resolveMuxSocketUrl('https://host.example/dsh')).toBe(
      'wss://host.example/dsh/api/remote.mux',
    )
    expect(resolveMuxSocketUrl('http://[::1]:3080')).toBe(
      'ws://[::1]:3080/api/remote.mux',
    )
  })
})

describe('createFetchCarrier', () => {
  it('routes an untrusted host through the platform fetch', async () => {
    let captured: { readonly url: string; readonly init: RequestInit } | undefined
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      captured = { url: String(input), init: init ?? {} }
      return new Response('{"items":[]}', { status: 200 })
    }
    const carrier = createFetchCarrier(
      { baseUrl: 'http://127.0.0.1:3080', trustHostCertificate: false },
      { fetchImpl },
    )
    const response = await carrier('api/session/list', { method: 'POST', body: '{"args":{}}' })
    expect(captured?.url).toBe('http://127.0.0.1:3080/api/session/list')
    expect(captured?.init.method).toBe('POST')
    expect(response.ok).toBe(true)
  })

  it('routes a trusted https host through the native trusted fetch and adapts the response', async () => {
    let trustedRequest: TrustedFetchRequest | undefined
    let platformCalls = 0
    const carrier = createFetchCarrier(
      { baseUrl: 'https://host.local:3080', trustHostCertificate: true },
      {
        fetchImpl: async () => {
          platformCalls += 1
          return new Response('{}', { status: 200 })
        },
        trustedFetchImpl: async (request) => {
          trustedRequest = request
          return trustedBodyResponse('{"answer":42}')
        },
      },
    )
    const response = await carrier('api/settings/describe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"args":{}}',
    })

    expect(platformCalls).toBe(0)
    expect(trustedRequest).toMatchObject({
      url: 'https://host.local:3080/api/settings/describe',
      method: 'POST',
      body: '{"args":{}}',
      trustHostCertificate: true,
    })
    expect(response.ok).toBe(true)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    await expect(response.json()).resolves.toEqual({ answer: 42 })
  })

  it('never trusts a plaintext http host even with the opt-in set', async () => {
    let trustedCalls = 0
    let platformCalls = 0
    const carrier = createFetchCarrier(
      { baseUrl: 'http://host.local:3080', trustHostCertificate: true },
      {
        fetchImpl: async () => {
          platformCalls += 1
          return new Response('{}', { status: 200 })
        },
        trustedFetchImpl: async () => {
          trustedCalls += 1
          return trustedBodyResponse('{}')
        },
      },
    )
    await carrier('api/session/list', { method: 'POST' })
    expect(platformCalls).toBe(1)
    expect(trustedCalls).toBe(0)
  })

  it('reports a slow or large RPC exchange', async () => {
    const slow: SlowExchange[] = []
    const body = 'x'.repeat(300 * 1024)
    const carrier = createFetchCarrier(
      { baseUrl: 'http://127.0.0.1:3080', trustHostCertificate: false },
      {
        fetchImpl: async () =>
          new Response(body, {
            status: 200,
            headers: { 'content-length': String(body.length) },
          }),
        onSlowExchange: (exchange) => {
          slow.push(exchange)
        },
      },
    )
    await carrier('api/session/list', { method: 'POST' })
    expect(slow).toEqual([
      {
        kind: 'rpc',
        route: 'api/session/list',
        bytes: 300 * 1024,
        elapsedMs: expect.any(Number),
      },
    ])
  })

  it('aborts the platform fetch at the configured deadline', async () => {
    const carrier = createFetchCarrier(
      { baseUrl: 'http://127.0.0.1:3080', trustHostCertificate: false },
      {
        requestTimeoutMs: 10,
        fetchImpl: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const error = new Error('The operation was aborted')
              error.name = 'AbortError'
              reject(error)
            })
          }),
      },
    )
    await expect(carrier('api/session/list', { method: 'POST' })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})

/** A native trusted socket the transport adapter can subscribe to. */
class FakeTrustedSocket implements TrustedWebSocket {
  readonly id = 'socket-1'
  readonly sent: string[] = []
  closed = false
  private readonly listeners = new Set<(event: TrustedWsEvent) => void>()

  subscribe(listener: (event: TrustedWsEvent) => void): () => void {
    this.listeners.add(listener)
    // The real wrapper replays events buffered before the first subscriber;
    // `open` is always one of them.
    listener({ type: 'open', socketId: this.id })
    return () => {
      this.listeners.delete(listener)
    }
  }

  async send(data: string): Promise<void> {
    this.sent.push(data)
  }

  async close(): Promise<void> {
    this.closed = true
    this.emit({ type: 'closed', socketId: this.id, code: 1000, reason: 'test' })
  }

  emit(event: TrustedWsEvent): void {
    for (const listener of this.listeners) listener(event)
  }
}

describe('createWebSocketCarrier', () => {
  it('routes a trusted wss URL through the native trusted socket', async () => {
    const socket = new FakeTrustedSocket()
    const options: { url: string; trustHostCertificate?: boolean }[] = []
    const carrier = createWebSocketCarrier(
      { baseUrl: 'https://host.local:3080', trustHostCertificate: true },
      {
        connectTrustedWebSocketImpl: async (request) => {
          options.push(request)
          return socket
        },
      },
    )

    const ws: ConnectionWebSocket = carrier('wss://host.local:3080/api/remote.mux')
    const messages: string[] = []
    ws.addEventListener('message', (event) => {
      messages.push(String(event.data))
    })
    await vi.waitFor(() => {
      expect(ws.readyState).toBe(1)
    })
    expect(options).toEqual([
      { url: 'wss://host.local:3080/api/remote.mux', trustHostCertificate: true },
    ])

    ws.send('ping')
    await vi.waitFor(() => {
      expect(socket.sent).toEqual(['ping'])
    })

    socket.emit({ type: 'message', socketId: 'socket-1', data: '{"type":"item"}', binary: false })
    expect(messages).toEqual(['{"type":"item"}'])

    ws.close(1000, 'done')
    await vi.waitFor(() => {
      expect(ws.readyState).toBe(3)
    })
    expect(socket.closed).toBe(true)
  })

  it('uses the platform WebSocket for an untrusted host', () => {
    const socket = new FakeMuxSocket()
    const urls: string[] = []
    const carrier = createWebSocketCarrier(
      { baseUrl: 'http://host.local:3080', trustHostCertificate: true },
      {
        webSocketFactory: (url) => {
          urls.push(url)
          return socket as unknown as ConnectionWebSocket
        },
      },
    )
    carrier('ws://host.local:3080/api/remote.mux')
    expect(urls).toEqual(['ws://host.local:3080/api/remote.mux'])
  })
})

describe('createDshConnection', () => {
  it('installs the upstream service and posts the Typert envelope through the trusted carrier', async () => {
    let trustedRequest: TrustedFetchRequest | undefined
    const connection = createDshConnection({
      baseUrl: 'https://host.local:3080',
      trustHostCertificate: true,
      trustedFetchImpl: async (request) => {
        trustedRequest = request
        const decoded = JSON.parse(String(request.body)) as { rpcId: string }
        return trustedBodyResponse(
          JSON.stringify({
            type: 'server-response',
            rpcId: decoded.rpcId,
            result: { ok: true, value: { items: [] } },
          }),
        )
      },
    })
    connections.push({ dispose: () => connection.handle.reconnect() })

    const result = await connection.rpc('session/list')
    expect(result).toEqual({ ok: true, value: { items: [] } })
    expect(trustedRequest?.url).toBe('https://host.local:3080/api/session/list')
    const body = JSON.parse(String(trustedRequest?.body)) as {
      type: string
      method: string
      payload: unknown
    }
    expect(body.type).toBe('client-request')
    expect(body.method).toBe('session/list')
    expect(body.payload).toEqual({ args: {} })
  })

  it('resolves the mux socket URL beneath the host mount', () => {
    const socket = new FakeMuxSocket()
    const urls: string[] = []
    const connection = createDshConnection({
      baseUrl: 'http://127.0.0.1:3080',
      trustHostCertificate: false,
      webSocketFactory: (url) => {
        urls.push(url)
        return socket as unknown as ConnectionWebSocket
      },
    })
    connection.openMuxSocket()
    expect(urls).toEqual(['ws://127.0.0.1:3080/api/remote.mux'])
  })

  it('opens the mux through the native trusted socket for a trusted https host', async () => {
    const socket = new FakeTrustedSocket()
    const options: { url: string; trustHostCertificate?: boolean }[] = []
    const connection = createDshConnection({
      baseUrl: 'https://localhost:3080',
      trustHostCertificate: true,
      connectTrustedWebSocketImpl: async (request) => {
        options.push(request)
        return socket
      },
    })
    const ws = connection.openMuxSocket()
    await vi.waitFor(() => {
      expect(ws.readyState).toBe(1)
    })
    expect(options).toEqual([
      { url: 'wss://localhost:3080/api/remote.mux', trustHostCertificate: true },
    ])
  })
})
