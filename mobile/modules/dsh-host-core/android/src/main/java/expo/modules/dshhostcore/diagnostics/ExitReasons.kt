package expo.modules.dshhostcore.diagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.PushbackInputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream

/**
 * The platform's record of why this process last died.
 *
 * A WebView renderer death can silently take the app process with it: Android
 * reports a kill from outside the app, the JS error hooks never run, and
 * Play Console does not even surface an unhandled renderer death. Android 11+
 * (API 30) keeps the last few [ApplicationExitInfo] records instead — the
 * reason constant, when the process died, the system's description, the
 * process identity, and a trace of the dying process. The reason and
 * description alone attribute a death; the bounded trace explains it, which is
 * what an ANR or native crash otherwise loses.
 *
 * Android reports exits for every process in the package, including the WebView
 * sandboxed renderer (`…:sandboxed_process*`), whose routine teardown is not
 * the app's death; the mapped record carries `isOwnProcess` so only the app's
 * own main process is ever attributed, and a trace is probed only for it. The
 * trace read is bounded (64 KiB) and filtered to the record's own pid or a
 * matching `Cmd line:` block, so a record that points at another process's
 * data contributes nothing.
 *
 * Both calls run on one daemon worker: the history query is a binder round
 * trip and a trace read can decompress a large stream, so neither may run on
 * the thread that answers JS.
 */
object ExitReasons {
  /** How many history entries to ask for; the platform caps the list too. */
  private const val MAX_REASONS = 10

  /** The hard cap on decompressed trace bytes. */
  private const val MAX_TRACE_BYTES = ExitTraceParser.MAX_TRACE_BYTES

  private const val WORKER_TIMEOUT_SECONDS = 10L

  /** One worker serializes history and trace reads behind the same queue. */
  private val worker: ExecutorService by lazy {
    Executors.newSingleThreadExecutor(object : ThreadFactory {
      override fun newThread(runnable: Runnable): Thread =
        Thread(runnable, "dsh-exit-reasons").apply { isDaemon = true }
    })
  }

  /** The mapped exit history, newest first; empty before API 30. */
  fun lastReasons(context: Context): List<Map<String, Any?>> =
    onWorker(emptyList()) { readReasons(context) }

  /** The bounded trace for the record matching [timestamp] and [pid]. */
  fun readTrace(context: Context, timestamp: Long, pid: Int): String? =
    onWorker(null) { readTraceOrNull(context, timestamp, pid) }

  private fun <T> onWorker(fallback: T, task: () -> T): T =
    try {
      worker.submit(task).get(WORKER_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    } catch (_: Exception) {
      // A refused or failing query means the history is unavailable; the
      // caller records nothing rather than treating the absence as a clean
      // exit.
      fallback
    }

  private fun readReasons(context: Context): List<Map<String, Any?>> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      ?: return emptyList()
    val ownName = context.packageName
    return manager.getHistoricalProcessExitReasons(ownName, 0, MAX_REASONS).map { info ->
      // The main process runs under the package name; sandboxed WebView
      // renderers carry a `…:sandboxed_process*` suffix.
      val own = info.processName == ownName
      mapOf(
        "timestamp" to info.timestamp,
        "reason" to info.reason,
        "description" to info.description,
        "importance" to info.importance,
        "status" to info.status,
        "processName" to info.processName,
        "pid" to info.pid,
        "isOwnProcess" to own,
        // A foreign record's trace is another process's data and must not
        // even be opened.
        "hasTrace" to (own && hasTrace(info)),
      )
    }
  }

  /**
   * Whether [info] exposes a trace stream that can be opened; only called for
   * the app's own record. Opening and closing is the only portable check.
   */
  private fun hasTrace(info: ApplicationExitInfo): Boolean =
    try {
      info.traceInputStream?.use { true } ?: false
    } catch (_: Throwable) {
      false
    }

  private fun readTraceOrNull(context: Context, timestamp: Long, pid: Int): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      ?: return null
    val info = manager.getHistoricalProcessExitReasons(context.packageName, 0, MAX_REASONS)
      .firstOrNull {
        it.timestamp == timestamp && it.pid == pid && it.processName == context.packageName
      } ?: return null
    return info.traceInputStream?.use { raw ->
      val text = readTraceText(raw) ?: return@use null
      ExitTraceParser.formatTrace(text.text, pid, context.packageName, text.truncated)
    }
  }

  /** The bounded text of a trace stream, whatever its encoding. */
  private class TraceText(val text: String, val truncated: Boolean)

  /**
   * Reads at most 64 KiB decompressed bytes and decodes them leniently as
   * UTF-8. An empty or binary answer (a protobuf tombstone on API 31+) is null
   * rather than megabytes of noise stored in a report.
   */
  private fun readTraceText(raw: InputStream): TraceText? {
    val stream = openMaybeGzip(raw)
    val (bytes, truncated) = readBounded(stream)
    if (bytes.isEmpty() || looksBinary(bytes)) return null
    return TraceText(String(bytes, Charsets.UTF_8), truncated)
  }

  /**
   * Wraps [raw] in a gzip stream when it starts with the gzip magic, leaving
   * an uncompressed stream byte-identical by pushing the peeked bytes back.
   */
  private fun openMaybeGzip(raw: InputStream): InputStream {
    val pushback = PushbackInputStream(BufferedInputStream(raw), 2)
    val magic = ByteArray(2)
    var read = 0
    while (read < magic.size) {
      val count = pushback.read(magic, read, magic.size - read)
      if (count < 0) break
      read += count
    }
    val gzipped = read == magic.size &&
      magic[0] == 0x1f.toByte() &&
      magic[1] == 0x8b.toByte()
    if (read > 0) pushback.unread(magic, 0, read)
    return if (gzipped) GZIPInputStream(pushback) else pushback
  }

  /**
   * Reads [stream] up to [MAX_TRACE_BYTES]; the second value is true when the
   * stream held more, which the caller marks explicitly.
   */
  private fun readBounded(stream: InputStream): Pair<ByteArray, Boolean> {
    val out = ByteArrayOutputStream()
    val buffer = ByteArray(8 * 1024)
    var truncated = false
    while (true) {
      val count = stream.read(buffer)
      if (count < 0) break
      val room = MAX_TRACE_BYTES - out.size()
      if (room <= 0) {
        truncated = true
        break
      }
      out.write(buffer, 0, minOf(count, room))
      if (count > room) {
        truncated = true
        break
      }
    }
    return out.toByteArray() to truncated
  }

  /**
   * Whether [bytes] look like a binary tombstone rather than text. A NUL byte
   * is decisive; a sparse tail of other control bytes keeps a mostly textual
   * trace readable.
   */
  private fun looksBinary(bytes: ByteArray): Boolean {
    val sample = minOf(bytes.size, 4096)
    var controls = 0
    for (index in 0 until sample) {
      val value = bytes[index].toInt() and 0xff
      if (value == 0) return true
      if (value < 0x09 || value in 0x0e..0x1f || value == 0x7f) controls++
    }
    return sample > 0 && controls * 10 > sample
  }
}
