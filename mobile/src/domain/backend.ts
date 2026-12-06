/**
 * Backend vocabulary — one configured dsh host this client talks to.
 *
 * Backend configs live on the device (they decide WHICH host to talk to, so no
 * host can own them); `baseUrl` is the host's web base URL (`http://host:port`)
 * with every RPC and event path derived from it. This module is pure: parsing,
 * validation and the persisted document shape only, no platform or UI imports.
 */

/** Stable id of the build-time seed backend. */
export const kSeedBackendId = 'default'

/** One configured host. */
export interface BackendConfig {
  /** Stable identity (device-local; the seed backend keeps `default`). */
  readonly id: string
  /** Human label shown in switchers and group headers. */
  readonly label: string
  /** Base URL (`http://host:port`), normalized by {@link validateBaseUrl}. */
  readonly baseUrl: string
  /**
   * Whether the client keeps a live connection to this host. A disabled
   * backend stays configured (Settings still lists and edits it) but owns no
   * connection, controller, sidebar slice, or switcher entry; the active
   * backend is always enabled.
   */
  readonly enabled: boolean
  /**
   * Explicit user opt-in to accept this host's TLS certificate even when
   * system validation fails — the self-signed / internal-CA gateway case
   * Android's network security config cannot cover at runtime.
   */
  readonly trustHostCertificate: boolean
}

/**
 * Machine-readable reason a registry load, guard or persist failed.
 *
 * Every value is part of the state's public error contract: the UI maps a code
 * (plus an optional detail) to localized copy, so the code name is stable.
 */
export type BackendErrorCode =
  | 'invalidJson'
  | 'malformedEntry'
  | 'badBaseUrl'
  | 'emptyList'
  | 'readFailed'
  | 'writeFailed'
  | 'emptyLabel'
  | 'cannotRemoveLast'
  | 'removeActiveFirst'
  | 'unknownBackend'
  | 'backendDisabled'
  | 'duplicateId'

/** Options for {@link BackendError}. */
export interface BackendErrorOptions {
  /** The offending value (a raw URL, a backend id), for diagnostics and copy. */
  readonly detail?: string | null
  /** Developer-facing description; never shown to the user. */
  readonly message?: string
  /** The underlying failure. */
  readonly cause?: unknown
}

/**
 * A coded backend failure. `code` is the stable contract; `detail` names the
 * value that failed so a surface can render a precise message.
 */
export class BackendError extends Error {
  readonly code: BackendErrorCode
  readonly detail: string | null
  readonly cause: unknown

  constructor(code: BackendErrorCode, options: BackendErrorOptions = {}) {
    const detail = options.detail ?? null
    const message = options.message ?? code
    super(detail === null || detail === '' ? message : `${message} [detail: ${detail}]`)
    this.name = 'BackendError'
    this.code = code
    this.detail = detail
    this.cause = options.cause
  }

  /** The state's encoded form: `code` or `code:detail`. */
  toStateMessage(): string {
    return this.detail === null || this.detail === '' ? this.code : `${this.code}:${this.detail}`
  }
}

/** A URL with an http(s) scheme and a non-empty host. */
const kHttpBaseUrl = /^https?:\/\//i

/**
 * Parse and normalize one base URL.
 *
 * The result is what gets persisted and compared, so it is canonical: an
 * explicit default port is kept (the label names it), and the bare root path
 * (`/`) is dropped so `http://host:3080` and `http://host:3080/` are one value.
 *
 * @param raw - the candidate URL.
 * @returns the normalized URL string, or null when it is not an http(s) URL
 *   with a host.
 */
export function validateBaseUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '' || !kHttpBaseUrl.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.hostname === '') return null

  if (parsed.pathname === '/' && parsed.search === '' && parsed.hash === '') {
    return `${parsed.protocol}//${parsed.host}`
  }
  return parsed.toString()
}

/** The scheme's default port, matching the label rule Dart's `Uri.port` gives. */
function defaultPortForScheme(scheme: string): string {
  if (scheme === 'https:') return '443'
  if (scheme === 'http:') return '80'
  return ''
}

/**
 * The `host:port` label a freshly seeded backend gets.
 *
 * A default port is named explicitly (`example.com:80`), matching the Flutter
 * client's `Uri.port`, so a migrated device sees the same label after the RN
 * switch. An unparseable input returns the raw string rather than throwing.
 *
 * @param raw - the base URL.
 * @returns `host:port`, or `raw` when it cannot be parsed.
 */
export function hostPortLabel(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return raw
  }
  if (parsed.hostname === '') return raw
  const port = parsed.port === '' ? defaultPortForScheme(parsed.protocol) : parsed.port
  return port === '' ? parsed.hostname : `${parsed.hostname}:${port}`
}

/**
 * Build the seed backend a fresh install (or a fallback after a corrupt
 * document) starts from.
 *
 * @param seedBaseUrl - the build-time `DSH_BASE_URL`.
 * @returns id `default`, label `host:port`, enabled, no certificate opt-in.
 */
export function seedBackendConfig(seedBaseUrl: string): BackendConfig {
  const baseUrl = validateBaseUrl(seedBaseUrl) ?? seedBaseUrl
  return {
    id: kSeedBackendId,
    label: hostPortLabel(seedBaseUrl),
    baseUrl,
    enabled: true,
    trustHostCertificate: false,
  }
}

/** One persisted registry document. */
export interface BackendRegistryDocument {
  readonly backends: readonly BackendConfig[]
  readonly activeId: string | null
}

/**
 * Decode one persisted registry document.
 *
 * This is exactly the Flutter `backends.json` decoder, so the first RN launch
 * after the switch migrates the file the previous app wrote:
 *
 * - a non-object root, or `backends` that is not an array, is `malformedEntry`
 * - an entry missing a string `id`/`label`/`baseUrl` is `malformedEntry`
 * - `enabled` is optional and defaults to true (documents written before the
 *   enable/disable feature decode as enabled); a non-boolean is malformed
 * - `trustHostCertificate` is optional and defaults to false; a non-boolean is
 *   malformed
 * - a `baseUrl` that is not an http(s) URL is `badBaseUrl`
 * - an empty list is `emptyList`
 * - a repeated id is `duplicateId` (one id keys one host; a duplicate would
 *   make every lookup ambiguous — Flutter's concrete controller never
 *   produced one, so only a hand-edited or corrupt file hits this)
 * - `activeId` is used only when it is a string
 *
 * @param raw - the document text.
 * @returns the decoded document.
 * @throws {BackendError} with the code for the first defect found.
 */
export function parseLegacyBackendsJson(raw: string): BackendRegistryDocument {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (error) {
    throw new BackendError('invalidJson', {
      message: 'backends.json: invalid JSON',
      cause: error,
    })
  }
  if (!isRecord(decoded)) {
    throw new BackendError('malformedEntry', { message: 'backends.json: root is not an object' })
  }

  const rawList = decoded.backends
  if (!Array.isArray(rawList)) {
    throw new BackendError('malformedEntry', {
      message: 'backends.json: backends is not an array',
    })
  }

  const backends: BackendConfig[] = []
  const seen = new Set<string>()
  for (const rawEntry of rawList) {
    const entry = asRecord(rawEntry)
    const id = entry?.id
    const label = entry?.label
    const baseUrl = entry?.baseUrl
    if (typeof id !== 'string' || typeof label !== 'string' || typeof baseUrl !== 'string') {
      throw new BackendError('malformedEntry', { message: 'backends.json: malformed entry' })
    }
    if (seen.has(id)) {
      throw new BackendError('duplicateId', {
        message: `backends.json: duplicate backend id "${id}"`,
        detail: id,
      })
    }
    seen.add(id)

    const enabled = entry?.enabled
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw new BackendError('malformedEntry', { message: 'backends.json: malformed entry' })
    }
    const trustHostCertificate = entry?.trustHostCertificate
    if (trustHostCertificate !== undefined && typeof trustHostCertificate !== 'boolean') {
      throw new BackendError('malformedEntry', { message: 'backends.json: malformed entry' })
    }

    const normalized = validateBaseUrl(baseUrl)
    if (normalized === null) {
      throw new BackendError('badBaseUrl', {
        message: `backends.json: bad baseUrl "${baseUrl}"`,
        detail: baseUrl,
      })
    }
    backends.push({
      id,
      label,
      baseUrl: normalized,
      enabled: enabled ?? true,
      trustHostCertificate: trustHostCertificate ?? false,
    })
  }

  if (backends.length === 0) {
    throw new BackendError('emptyList', { message: 'backends.json: empty backend list' })
  }

  const activeId = decoded.activeId
  return { backends, activeId: typeof activeId === 'string' ? activeId : null }
}

/**
 * Encode a registry document in the shape both this app and the Flutter client
 * read.
 *
 * @param document - the current registry.
 * @returns the JSON text.
 */
export function serializeBackendsJson(document: BackendRegistryDocument): string {
  return JSON.stringify({
    backends: document.backends.map((backend) => ({
      id: backend.id,
      label: backend.label,
      baseUrl: backend.baseUrl,
      enabled: backend.enabled,
      trustHostCertificate: backend.trustHostCertificate,
    })),
    activeId: document.activeId,
  })
}

/**
 * Whether one registry document's active id is usable.
 *
 * A dangling active id (the backend was removed on another surface) or one
 * pointing at a disabled backend falls back to the first enabled entry;
 * disabling every backend leaves no active backend.
 *
 * @param document - the decoded registry.
 * @returns the effective active id, or null when no backend is enabled.
 */
export function resolveActiveBackendId(document: BackendRegistryDocument): string | null {
  const active = document.backends.find(
    (backend) => backend.id === document.activeId && backend.enabled,
  )
  if (active !== undefined) return active.id
  return document.backends.find((backend) => backend.enabled)?.id ?? null
}

/** Whether a decoded JSON value is a plain object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow one unknown JSON value to a record without asserting its fields. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null
}
