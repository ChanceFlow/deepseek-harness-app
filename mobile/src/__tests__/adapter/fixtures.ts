/**
 * Test doubles for the adapter suite.
 *
 * `FakeMuxSocket` is a `ConnectionWebSocket` the test drives frame by frame;
 * `FakeRpc` is a Connection unary caller with scripted endpoint answers. The
 * adapter's transport seams accept both, so every test exercises the real
 * upstream fold and the real frame parser without a network.
 */

import type {
  ClientConnectionRpc,
  ConnectionRpcResult,
  ConnectionWebSocket,
  ConnectionWebSocketFactory,
} from '@deepseek-ai/dsh-client-connection/client'

/** One socket listener as the fake stores it. */
type SocketListener = (event: { readonly data?: unknown }) => void

/** A `ConnectionWebSocket` driven directly by the test. */
export class FakeMuxSocket {
  readyState = 0
  readonly sent: string[] = []

  private readonly listeners = new Map<
    string,
    { readonly listener: SocketListener; readonly once: boolean }[]
  >()

  addEventListener(
    event: string,
    listener: SocketListener,
    options?: { readonly once?: boolean },
  ): void {
    const entries = this.listeners.get(event) ?? []
    entries.push({ listener, once: options?.once === true })
    this.listeners.set(event, entries)
  }

  removeEventListener(event: string, listener: SocketListener): void {
    const entries = this.listeners.get(event)
    if (entries === undefined) return
    const index = entries.findIndex((entry) => entry.listener === listener)
    if (index >= 0) entries.splice(index, 1)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.emit('close', {})
  }

  /** Deliver the socket's open event. */
  open(): void {
    this.readyState = 1
    this.emit('open', {})
  }

  /** Deliver one text frame (objects are encoded as JSON). */
  message(value: unknown): void {
    this.emit('message', { data: typeof value === 'string' ? value : JSON.stringify(value) })
  }

  /** Deliver the socket's error event. */
  fail(): void {
    this.emit('error', {})
  }

  /** The sent frames decoded as JSON. */
  sentJson(): unknown[] {
    return this.sent.map((text) => JSON.parse(text) as unknown)
  }

  private emit(event: string, payload: { readonly data?: unknown }): void {
    const entries = this.listeners.get(event)
    if (entries === undefined) return
    for (const entry of entries.slice()) {
      if (entry.once) {
        const index = entries.indexOf(entry)
        if (index >= 0) entries.splice(index, 1)
      }
      entry.listener(payload)
    }
  }
}

/** One recorded unary call. */
export interface RecordedCall {
  readonly channel: string
  readonly endpoint: string
  readonly payload: unknown
  readonly signal: AbortSignal | undefined
}

/** Handler signature for {@link FakeRpc}. */
export type RpcHandler = (
  endpoint: string,
  payload: unknown,
) => ConnectionRpcResult<unknown> | Promise<ConnectionRpcResult<unknown>>

/** A scripted Connection unary caller. */
export class FakeRpc implements ClientConnectionRpc {
  readonly calls: RecordedCall[] = []
  private handler: RpcHandler

  constructor(handler: RpcHandler) {
    this.handler = handler
  }

  setHandler(handler: RpcHandler): void {
    this.handler = handler
  }

  async call(
    channel: string,
    endpoint: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<ConnectionRpcResult<unknown>> {
    this.calls.push({ channel, endpoint, payload, signal })
    return this.handler(endpoint, payload)
  }
}

/** A successful endpoint answer. */
export function rpcOk(value: unknown): ConnectionRpcResult<unknown> {
  return { ok: true, value }
}

/** A refused endpoint answer. */
export function rpcError(
  code: string,
  message: string,
  details: object = {},
): ConnectionRpcResult<unknown> {
  return { ok: false, error: { code, message, details } }
}

/** The payload args of one recorded call, when it carries the Typert wrapper. */
export function callArgs(call: RecordedCall): Record<string, unknown> {
  const payload = call.payload
  if (typeof payload !== 'object' || payload === null) return {}
  const args = (payload as { args?: unknown }).args
  if (typeof args !== 'object' || args === null) return {}
  return args as Record<string, unknown>
}

/** One fake socket factory that records every socket it hands out. */
export function socketFactory(sockets: FakeMuxSocket[]): ConnectionWebSocketFactory {
  return () => {
    const socket = new FakeMuxSocket()
    sockets.push(socket)
    return socket as unknown as ConnectionWebSocket
  }
}
