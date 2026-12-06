/**
 * Reachability classification over the real upstream caller and a scripted
 * fetch carrier.
 *
 * Each fake answer is the shape the probe would meet on a device: the JSON-RPC
 * envelope for a healthy host, HTTP statuses for auth/wrong-surface hosts,
 * carrier rejections for TLS and network failures, and a hung carrier for the
 * deadline.
 */

import { describe, expect, it } from 'vitest'

import { DshReachabilityProbe } from '../../adapter/reachability-probe'

type FetchLike = typeof globalThis.fetch

function envelope(request: RequestInit, result: unknown, status = 200): Response {
  const decoded = JSON.parse(String(request.body)) as { rpcId: string }
  return new Response(
    JSON.stringify({
      type: 'server-response',
      rpcId: decoded.rpcId,
      result,
    }),
    { status, headers: { 'content-type': 'application/json' } },
  )
}

function okFetch(value: unknown = { writable: true, hasDocument: true, namespaces: [] }): FetchLike {
  return async (_input, init = {}) => envelope(init, { ok: true, value })
}

function probeWith(fetchImpl: FetchLike, timeoutMs?: number): DshReachabilityProbe {
  return new DshReachabilityProbe(
    timeoutMs === undefined ? { fetchImpl } : { fetchImpl, timeoutMs },
  )
}

describe('DshReachabilityProbe', () => {
  it('classifies a well-formed 200 result as reachable', async () => {
    const result = await probeWith(okFetch()).probe('http://127.0.0.1:3080', {
      trustHostCertificate: false,
    })
    expect(result).toEqual({
      outcome: 'reachable',
      httpStatus: null,
      rpcErrorCode: null,
      ambiguity: 'none',
      reachable: true,
    })
  })

  it('classifies a well-formed ok:false envelope as reachable with its code', async () => {
    const fetchImpl: FetchLike = async (_input, init = {}) =>
      envelope(init, {
        ok: false,
        error: { code: 'gateway/arguments-invalid', message: 'bad args', details: {} },
      })
    const result = await probeWith(fetchImpl).probe('http://127.0.0.1:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({
      outcome: 'reachable',
      rpcErrorCode: 'gateway/arguments-invalid',
      reachable: true,
    })
  })

  it.each([
    [401, 'authenticationRequired'],
    [404, 'notDshSurface'],
    [502, 'unexpectedResponse'],
  ] as const)('classifies HTTP %i as %s', async (status, outcome) => {
    const fetchImpl: FetchLike = async () => new Response('{}', { status })
    const result = await probeWith(fetchImpl).probe('http://127.0.0.1:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({ outcome, httpStatus: status, reachable: false })
  })

  it('classifies a certificate failure as certificateNotTrusted with no ambiguity', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('Network request failed: net::ERR_CERT_AUTHORITY_INVALID')
    }
    const result = await probeWith(fetchImpl).probe('https://self-signed.local:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({
      outcome: 'certificateNotTrusted',
      ambiguity: 'none',
    })
  })

  it('marks an unnamed TLS handshake failure with the documented ambiguity', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('TLS handshake failed')
    }
    const result = await probeWith(fetchImpl).probe('https://host.local:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({
      outcome: 'certificateNotTrusted',
      ambiguity: 'tlsHandshakeUnspecified',
    })
  })

  it('classifies a plain network rejection as unreachable', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('Network request failed')
    }
    const result = await probeWith(fetchImpl).probe('http://127.0.0.1:9', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({ outcome: 'unreachable', httpStatus: null })
  })

  it('classifies a 2xx body that is not a JSON-RPC envelope as unexpectedResponse', async () => {
    const fetchImpl: FetchLike = async () =>
      new Response('<html>not the gateway</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    const result = await probeWith(fetchImpl).probe('http://127.0.0.1:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({ outcome: 'unexpectedResponse', httpStatus: null })
  })

  it('returns unreachable when the deadline elapses on a hung carrier', async () => {
    const fetchImpl: FetchLike = () => new Promise<Response>(() => {})
    const result = await probeWith(fetchImpl, 20).probe('http://127.0.0.1:3080', {
      trustHostCertificate: false,
    })
    expect(result).toMatchObject({ outcome: 'unreachable', reachable: false })
  })

  it('routes a trusted https probe through the native trusted fetch', async () => {
    let trustedRequest: { url: string; trustHostCertificate?: boolean } | undefined
    let platformCalls = 0
    const probe = new DshReachabilityProbe({
      fetchImpl: async () => {
        platformCalls += 1
        return new Response('{}', { status: 200 })
      },
      trustedFetchImpl: async (request) => {
        trustedRequest = request
        const decoded = JSON.parse(String(request.body)) as { rpcId: string }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: 'server-response',
            rpcId: decoded.rpcId,
            result: { ok: true, value: { writable: true, hasDocument: true, namespaces: [] } },
          }),
        }
      },
    })
    const result = await probe.probe('https://host.local:3080', { trustHostCertificate: true })
    expect(result.outcome).toBe('reachable')
    expect(trustedRequest).toMatchObject({
      url: 'https://host.local:3080/api/settings/describe',
      method: 'POST',
      trustHostCertificate: true,
    })
    expect(platformCalls).toBe(0)
  })

  it('treats an invalid base URL as an unrecognized failure instead of throwing', async () => {
    const result = await probeWith(okFetch()).probe('not a url', { trustHostCertificate: false })
    expect(result).toMatchObject({ outcome: 'unknown', ambiguity: 'unrecognizedFailure' })
  })
})
