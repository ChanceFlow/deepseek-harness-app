/**
 * Backend document decoding and URL validation, including the one-time
 * migration of the Flutter client's `backends.json`.
 */

import { describe, expect, it } from 'vitest'

import {
  BackendError,
  hostPortLabel,
  parseLegacyBackendsJson,
  resolveActiveBackendId,
  seedBackendConfig,
  serializeBackendsJson,
  validateBaseUrl,
  type BackendConfig,
} from '../../domain'

/** One valid entry in the persisted shape. */
function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'default',
    label: '127.0.0.1:3080',
    baseUrl: 'http://127.0.0.1:3080',
    enabled: true,
    trustHostCertificate: false,
    ...overrides,
  }
}

/** One persisted document around the given entries. */
function document(entries: unknown[], activeId: unknown = 'default'): string {
  return JSON.stringify({ backends: entries, activeId })
}

describe('validateBaseUrl', () => {
  it('accepts http and https URLs with a host', () => {
    expect(validateBaseUrl('http://127.0.0.1:3080')).toBe('http://127.0.0.1:3080')
    expect(validateBaseUrl('https://example.com')).toBe('https://example.com')
    expect(validateBaseUrl('  http://host:9/base  ')).toBe('http://host:9/base')
  })

  it('normalizes the bare root path away and keeps explicit ports', () => {
    expect(validateBaseUrl('http://host:3080/')).toBe('http://host:3080')
    expect(validateBaseUrl('HTTPS://Example.COM/')).toBe('https://example.com')
  })

  it('rejects anything that is not an http(s) URL with a host', () => {
    expect(validateBaseUrl('')).toBeNull()
    expect(validateBaseUrl('   ')).toBeNull()
    expect(validateBaseUrl('ftp://host')).toBeNull()
    expect(validateBaseUrl('not a url')).toBeNull()
    expect(validateBaseUrl('http://')).toBeNull()
    expect(validateBaseUrl('javascript:alert(1)')).toBeNull()
    // URL would resolve 'http:host' to a host; the URI authority is required.
    expect(validateBaseUrl('http:host')).toBeNull()
  })
})

describe('hostPortLabel and the seed backend', () => {
  it('names the default port explicitly, matching Dart Uri.port', () => {
    expect(hostPortLabel('http://example.com')).toBe('example.com:80')
    expect(hostPortLabel('https://example.com')).toBe('example.com:443')
    expect(hostPortLabel('http://127.0.0.1:3080')).toBe('127.0.0.1:3080')
    expect(hostPortLabel('not a url')).toBe('not a url')
  })

  it('seeds the default backend from the build URL', () => {
    const seed = seedBackendConfig('http://127.0.0.1:3080')
    expect(seed).toEqual({
      id: 'default',
      label: '127.0.0.1:3080',
      baseUrl: 'http://127.0.0.1:3080',
      enabled: true,
      trustHostCertificate: false,
    })
  })
})

describe('parseLegacyBackendsJson', () => {
  it('decodes the Flutter document, defaults and all', () => {
    const parsed = parseLegacyBackendsJson(
      document([
        entry({ trustHostCertificate: undefined, enabled: undefined }),
        entry({ id: 'b1', label: 'Build box', baseUrl: 'https://box:8443', enabled: false }),
      ]),
    )

    expect(parsed.backends).toEqual<BackendConfig[]>([
      {
        id: 'default',
        label: '127.0.0.1:3080',
        baseUrl: 'http://127.0.0.1:3080',
        enabled: true,
        trustHostCertificate: false,
      },
      {
        id: 'b1',
        label: 'Build box',
        baseUrl: 'https://box:8443',
        enabled: false,
        trustHostCertificate: false,
      },
    ])
    expect(parsed.activeId).toBe('default')
  })

  it('keeps a boolean trust opt-in and ignores unknown fields', () => {
    const parsed = parseLegacyBackendsJson(
      document([entry({ trustHostCertificate: true, extra: 'ignored' })]),
    )
    expect(parsed.backends[0]?.trustHostCertificate).toBe(true)
  })

  it('reports invalid JSON as invalidJson', () => {
    const error = caught(() => parseLegacyBackendsJson('{'))
    expect(error).toBeInstanceOf(BackendError)
    expect((error as BackendError).code).toBe('invalidJson')
  })

  it('reports a non-object root or non-array backends as malformedEntry', () => {
    expect(codeOf('[]')).toBe('malformedEntry')
    expect(codeOf('{"backends":{}}')).toBe('malformedEntry')
  })

  it('reports a missing or mistyped required field as malformedEntry', () => {
    expect(codeOf(document([{ id: 'a', label: 'a' }]))).toBe('malformedEntry')
    expect(codeOf(document([entry({ enabled: 'yes' })]))).toBe('malformedEntry')
    expect(codeOf(document([entry({ trustHostCertificate: 1 })]))).toBe('malformedEntry')
  })

  it('reports a bad base URL with its detail', () => {
    const error = caught(() =>
      parseLegacyBackendsJson(document([entry({ baseUrl: 'ftp://host' })])),
    )
    expect(error).toBeInstanceOf(BackendError)
    const coded = error as BackendError
    expect(coded.code).toBe('badBaseUrl')
    expect(coded.detail).toBe('ftp://host')
    expect(coded.toStateMessage()).toBe('badBaseUrl:ftp://host')
  })

  it('rejects an empty list and a duplicate id', () => {
    expect(codeOf('{"backends":[],"activeId":null}')).toBe('emptyList')
    expect(codeOf(document([entry(), entry()]))).toBe('duplicateId')
  })

  it('keeps activeId only when it is a string', () => {
    const parsed = parseLegacyBackendsJson(document([entry()], 42))
    expect(parsed.activeId).toBeNull()
    expect(parseLegacyBackendsJson(document([entry()], 'b1')).activeId).toBe('b1')
  })
})

describe('registry document round trip', () => {
  it('serializes the shape the Flutter client reads and decodes it again', () => {
    const documentValue = {
      backends: [
        {
          id: 'default',
          label: '127.0.0.1:3080',
          baseUrl: 'http://127.0.0.1:3080',
          enabled: true,
          trustHostCertificate: false,
        },
      ],
      activeId: 'default',
    }
    expect(parseLegacyBackendsJson(serializeBackendsJson(documentValue))).toEqual(documentValue)
  })

  it('resolves a dangling, disabled or missing active id to the first enabled', () => {
    const backends = [
      { ...baseBackend('a'), enabled: false },
      baseBackend('b'),
      baseBackend('c'),
    ]
    expect(resolveActiveBackendId({ backends, activeId: 'gone' })).toBe('b')
    expect(resolveActiveBackendId({ backends, activeId: 'a' })).toBe('b')
    expect(resolveActiveBackendId({ backends, activeId: 'c' })).toBe('c')
    expect(
      resolveActiveBackendId({ backends: backends.map((b) => ({ ...b, enabled: false })), activeId: 'b' }),
    ).toBeNull()
  })
})

/** The first error code thrown while decoding one document. */
function codeOf(raw: string): string {
  try {
    parseLegacyBackendsJson(raw)
    return 'none'
  } catch (error) {
    return error instanceof BackendError ? error.code : 'unknown'
  }
}

/** Run one thrower and return whatever it threw (null when it did not). */
function caught(run: () => unknown): unknown {
  try {
    run()
    return null
  } catch (error) {
    return error
  }
}

/** One minimal backend for active-id resolution tests. */
function baseBackend(id: string): BackendConfig {
  return {
    id,
    label: id,
    baseUrl: 'http://127.0.0.1:3080',
    enabled: true,
    trustHostCertificate: false,
  }
}
