package expo.modules.dshhostcore.notifications

/**
 * Deterministic notification identity for a session's rows.
 *
 * An in-process id counter cannot address a notification a previous process
 * posted: an ongoing row survives app death in the shade, and the fresh
 * process would stack a duplicate instead of replacing it. Hashing the stable
 * `"$backendId/$sessionId"` key gives every process the same id, so a repost
 * replaces the stale row in place and a cancel reaches it.
 *
 * The tag carries the key string itself as the second identity axis, so a
 * cancel matched on `(id, tag)` hits the right row even if two sessions ever
 * share a hash. A session owns two identities: the ongoing/done row and the
 * pending-interaction row, whose tag appends `/pending` so resolving the
 * interaction cancels that row alone.
 *
 * This must stay byte-identical to the Flutter client's
 * `lib/notifications/notification_key.dart` (FNV-1a, offset basis
 * `0x811c9dc5`, prime `0x01000193`, UTF-8 bytes, masked to int32-positive):
 * a row posted by the old client is addressed by the same id here, which is
 * what makes the migration a replacement rather than a duplicate.
 */
object NotificationIdentity {
  /** The silent, low-importance channel hosting ongoing work rows. */
  const val WORKING_CHANNEL_ID = "working"

  /** The new-reply channel a completion notice rides. */
  const val TURNS_CHANNEL_ID = "turns"

  /** The single channel for every interaction that waits on the user. */
  const val PENDING_CHANNEL_ID = "pending"

  /** Tag of the ongoing/done row: the backend/session key verbatim. */
  fun workingTag(backendId: String, sessionId: String): String =
    "$backendId/$sessionId"

  /** Tag of the pending-interaction row, distinct from [workingTag]. */
  fun pendingTag(backendId: String, sessionId: String): String =
    workingTag(backendId, sessionId) + "/pending"

  /** Deterministic id of the ongoing/done row. */
  fun workingId(backendId: String, sessionId: String): Int =
    fnv1a(workingTag(backendId, sessionId))

  /** Deterministic id of the pending-interaction row. */
  fun pendingId(backendId: String, sessionId: String): Int =
    fnv1a(pendingTag(backendId, sessionId))

  /**
   * FNV-1a over [raw]'s UTF-8 bytes, masked to the positive int32 range so the
   * id never looks like an error sentinel in tooling.
   */
  fun fnv1a(raw: String): Int {
    var hash = FNV_OFFSET_BASIS
    for (byte in raw.toByteArray(Charsets.UTF_8)) {
      hash = hash xor (byte.toLong() and 0xFF)
      hash = (hash * FNV_PRIME) and INT32_MASK
    }
    return (hash and INT32_POSITIVE_MASK).toInt()
  }

  private const val FNV_OFFSET_BASIS = 0x811c9dc5L
  private const val FNV_PRIME = 0x01000193L
  private const val INT32_MASK = 0xFFFFFFFFL
  private const val INT32_POSITIVE_MASK = 0x7FFFFFFFL
}
