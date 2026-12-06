/**
 * Deterministic Android notification identity for a session's rows.
 *
 * An in-process id counter cannot address notifications a previous process
 * posted: the ongoing row survives app death in the shade, but a fresh process
 * cannot update or cancel it, stranding an orphan. Hashing the stable
 * `"$backendId/$sessionId"` key gives every process the same id, so the startup
 * reconcile replaces the stale row in place (or cancels it) instead of stacking
 * a duplicate. The tag carries the key string itself as the second identity
 * axis: a cancel matched on (id, tag) hits the right row even if two sessions
 * ever share a hash.
 *
 * A session owns two identities: the ongoing/done row and the
 * pending-interaction row. They are separate rows with separate ids, so
 * resolving the interaction cancels the pending row without touching the
 * ongoing one.
 */

/** The ongoing/done notification tag: the backend/session key verbatim. */
export function workingNotificationTag(backendId: string, sessionId: string): string {
  return `${backendId}/${sessionId}`
}

/**
 * The pending-interaction notification tag.
 *
 * The `/pending` suffix keeps it distinct from the ongoing row's tag, so the
 * two rows can coexist for the same session and a cancel targets exactly one.
 */
export function pendingNotificationTag(backendId: string, sessionId: string): string {
  return `${backendId}/${sessionId}/pending`
}

/** The deterministic ongoing/done notification id. */
export function workingNotificationId(backendId: string, sessionId: string): number {
  return fnv1aPositiveInt32(workingNotificationTag(backendId, sessionId))
}

/** The deterministic pending-interaction notification id. */
export function pendingNotificationId(backendId: string, sessionId: string): number {
  return fnv1aPositiveInt32(pendingNotificationTag(backendId, sessionId))
}

/**
 * FNV-1a (32-bit, offset basis `0x811c9dc5`, prime `0x01000193`) over the
 * UTF-8 bytes of `raw`, masked to the positive int32 range so the id never
 * looks like an error sentinel in tooling.
 *
 * `Math.imul` keeps the 32-bit product exact where a plain `*` would lose
 * precision above 2^53.
 */
function fnv1aPositiveInt32(raw: string): number {
  let hash = 0x811c9dc5
  for (const byte of utf8Bytes(raw)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  }
  return hash & 0x7fffffff
}

/** The UTF-8 bytes of a string, without depending on `TextEncoder`. */
function utf8Bytes(raw: string): number[] {
  const bytes: number[] = []
  for (let index = 0; index < raw.length; index++) {
    let code = raw.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < raw.length) {
      const next = raw.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        index++
      }
    }
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return bytes
}
