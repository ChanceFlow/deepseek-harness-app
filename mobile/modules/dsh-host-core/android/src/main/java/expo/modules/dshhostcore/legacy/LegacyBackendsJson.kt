package expo.modules.dshhostcore.legacy

import android.content.Context
import java.io.File

/**
 * The Flutter client's `backends.json`, for the one-time registry migration.
 *
 * Flutter's `path_provider` documents directory is the app's private
 * `files/` sibling `app_flutter/`; the newer client wrote beside `files/`
 * itself. Both are inside the app's sandbox, so no storage permission is
 * involved and no other app can have written them.
 *
 * A missing or unreadable file answers null: there is nothing to migrate, and
 * the migration must not fail the startup that asks. An oversized file also
 * answers null — `backends.json` is a handful of host entries, and a
 * multi-megabyte file in its place is not a registry worth loading into the
 * JS heap.
 */
object LegacyBackendsJson {
  /** The largest file this reader accepts; a real registry is a few KiB. */
  private const val MAX_BYTES = 2L * 1024 * 1024

  /** The Flutter documents-directory candidate, then the legacy root copy. */
  fun read(context: Context): String? {
    val candidates = listOfNotNull(
      context.filesDir?.parentFile?.let { File(it, "app_flutter/backends.json") },
      context.filesDir?.let { File(it, "backends.json") },
    )
    for (file in candidates) {
      if (!file.isFile) continue
      val length = file.length()
      if (length <= 0L || length > MAX_BYTES) continue
      return try {
        file.readText(Charsets.UTF_8)
      } catch (_: Exception) {
        null
      }
    }
    return null
  }
}
