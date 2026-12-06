package com.deepseek.harness.webviewext

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID

/**
 * Reads a `blob:` download out of the page.
 *
 * Android's `DownloadManager` rejects `blob:` URLs ("Can only download
 * HTTP/HTTPS URIs"), and the bytes only exist inside Blink, so the page has to
 * hand them over. The bridge is a per-WebView `@JavascriptInterface`; its entry
 * points accept nothing without the single-use nonce issued when the
 * `DownloadListener` sees the blob URL. The nonce is consumed by the first
 * message and the transfer expires after a period without progress, so a page
 * script cannot inject bytes into another download.
 *
 * The fetch is one `evaluateJavascript` call: it creates no DOM node, no style
 * and no persistent fetch hook, reads the blob once, and streams fixed-size
 * Base64 chunks back over the bridge. Kotlin writes them to a cache file and
 * only then publishes through [DshDownloadStore], so a page that aborts halfway
 * leaves no half-written file in Downloads.
 */
internal class DshBlobDownloadBridge(
  private val webView: WebView,
  private val context: Context,
  private val reporter: DshDownloadReporter,
) {
  private data class Transfer(
    val nonce: String,
    val url: String,
    val fileName: String,
    val mimeType: String?,
    val publicStorage: Boolean,
    var accepted: Boolean = false,
    var file: File? = null,
    var output: FileOutputStream? = null,
    var lastActivityAt: Long = SystemClock.elapsedRealtime(),
  )

  private val lock = Any()
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pending: Transfer? = null

  /**
   * Issue a nonce for [url] and ask Blink to stream it back.
   *
   * Any transfer still in flight is abandoned: the page can only download one
   * blob at a time, and a second one means the first is no longer wanted.
   */
  fun beginDownload(url: String, fileName: String, mimeType: String?, publicStorage: Boolean) {
    val nonce = UUID.randomUUID().toString()
    synchronized(lock) {
      discardLocked()
      pending = Transfer(nonce, url, fileName, mimeType, publicStorage)
    }
    mainHandler.postDelayed({ expire(nonce) }, TRANSFER_TIMEOUT_MS)
    val script = buildFetchScript(url, nonce)
    mainHandler.post {
      try {
        webView.evaluateJavascript(script, null)
      } catch (error: RuntimeException) {
        fail(nonce, error.message ?: "the WebView could not start the blob download")
      }
    }
  }

  /** JS: the blob fetch is about to stream [size] bytes for [nonce]. */
  @JavascriptInterface
  fun begin(nonce: String, size: Int) {
    try {
      synchronized(lock) {
        val transfer = currentTransferLocked(nonce) ?: return
        if (transfer.accepted) {
          return
        }
        transfer.accepted = true
        transfer.lastActivityAt = SystemClock.elapsedRealtime()
        val temp = File.createTempFile(TEMP_PREFIX, TEMP_SUFFIX, context.cacheDir)
        transfer.file = temp
        transfer.output = FileOutputStream(temp)
      }
    } catch (error: Exception) {
      fail(nonce, error.message ?: "could not open the download file")
    }
  }

  /** JS: one Base64 chunk of the blob for [nonce]. */
  @JavascriptInterface
  fun chunk(nonce: String, base64: String) {
    var failure: String? = null
    synchronized(lock) {
      val transfer = currentTransferLocked(nonce) ?: return
      if (!transfer.accepted) {
        return
      }
      transfer.lastActivityAt = SystemClock.elapsedRealtime()
      try {
        val bytes = try {
          Base64.decode(base64, Base64.DEFAULT)
        } catch (error: IllegalArgumentException) {
          Base64.decode(base64, Base64.URL_SAFE)
        }
        val output = transfer.output ?: throw IOException("the transfer is not open")
        output.write(bytes)
      } catch (error: Exception) {
        failure = error.message ?: "could not write the download data"
      }
    }
    val reason = failure
    if (reason != null) {
      fail(nonce, reason)
    }
  }

  /** JS: the blob was fully streamed; publish the cached file. */
  @JavascriptInterface
  fun end(nonce: String) {
    val transfer: Transfer
    synchronized(lock) {
      val current = currentTransferLocked(nonce) ?: return
      if (!current.accepted) {
        return
      }
      pending = null
      closeLocked(current)
      transfer = current
    }
    Thread { publish(transfer) }.start()
  }

  /** JS: the fetch or the stream failed; report [message] instead of waiting. */
  @JavascriptInterface
  fun fail(nonce: String, message: String) {
    val transfer: Transfer
    synchronized(lock) {
      val current = pending ?: return
      if (current.nonce != nonce) {
        return
      }
      pending = null
      closeLocked(current)
      deleteLocked(current)
      transfer = current
    }
    reporter.reportFailed(
      transfer.url,
      transfer.fileName,
      message.ifBlank { "the page could not read the download" },
    )
  }

  private fun publish(transfer: Transfer) {
    val file = transfer.file
    if (file == null) {
      reporter.reportFailed(transfer.url, transfer.fileName, "the download data was never opened")
      return
    }
    try {
      val location = file.inputStream().use { input ->
        DshDownloadStore.save(
          context = context,
          fileName = transfer.fileName,
          mimeType = transfer.mimeType,
          publicStorage = transfer.publicStorage,
          input = input,
        )
      }
      reporter.reportSaved(transfer.url, transfer.fileName, location)
    } catch (error: Exception) {
      reporter.reportFailed(
        transfer.url,
        transfer.fileName,
        error.message ?: "could not save the download",
      )
    } finally {
      file.delete()
    }
  }

  private fun expire(nonce: String) {
    val transfer: Transfer
    synchronized(lock) {
      val current = pending ?: return
      if (current.nonce != nonce) {
        return
      }
      if (SystemClock.elapsedRealtime() - current.lastActivityAt < TRANSFER_TIMEOUT_MS) {
        mainHandler.postDelayed({ expire(nonce) }, TRANSFER_TIMEOUT_MS)
        return
      }
      pending = null
      closeLocked(current)
      deleteLocked(current)
      transfer = current
    }
    reporter.reportFailed(
      transfer.url,
      transfer.fileName,
      "the page did not finish the download in time",
    )
  }

  /** The transfer for [nonce] when it is still the active, unexpired one. */
  private fun currentTransferLocked(nonce: String): Transfer? {
    val current = pending ?: return null
    if (current.nonce != nonce) {
      return null
    }
    if (SystemClock.elapsedRealtime() - current.lastActivityAt > TRANSFER_TIMEOUT_MS) {
      return null
    }
    return current
  }

  private fun discardLocked() {
    val current = pending ?: return
    pending = null
    closeLocked(current)
    deleteLocked(current)
  }

  private fun closeLocked(transfer: Transfer) {
    try {
      transfer.output?.close()
    } catch (error: IOException) {
      Log.w(TAG, "Could not close the blob download stream", error)
    }
    transfer.output = null
  }

  private fun deleteLocked(transfer: Transfer) {
    transfer.file?.delete()
    transfer.file = null
  }

  /**
   * The one-shot fetcher. `blob:` bytes are only readable from the page's own
   * origin, so the script runs there and streams Base64 chunks over the bridge.
   */
  private fun buildFetchScript(url: String, nonce: String): String = """
    (function () {
      var bridge = window.$BRIDGE_NAME;
      var url = ${JSONObject.quote(url)};
      var nonce = ${JSONObject.quote(nonce)};
      if (!bridge) {
        return;
      }
      fetch(url).then(function (response) {
        return response.arrayBuffer();
      }).then(function (buffer) {
        var bytes = new Uint8Array(buffer);
        var chunkSize = $CHUNK_SIZE_BYTES;
        bridge.begin(nonce, bytes.length);
        for (var offset = 0; offset < bytes.length; offset += chunkSize) {
          var slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
          var binary = '';
          for (var index = 0; index < slice.length; index++) {
            binary += String.fromCharCode(slice[index]);
          }
          bridge.chunk(nonce, btoa(binary));
        }
        bridge.end(nonce);
      }).catch(function (error) {
        bridge.fail(nonce, String(error && error.message ? error.message : error));
      });
    })();
  """.trimIndent()

  companion object {
    /** The `@JavascriptInterface` name the injected fetcher calls. */
    const val BRIDGE_NAME = "__dshBlobDownload"

    private const val TAG = "DshWebViewExt"
    private const val TRANSFER_TIMEOUT_MS = 5 * 60 * 1000L
    private const val TEMP_PREFIX = "dsh-blob-"
    private const val TEMP_SUFFIX = ".part"

    /** Bytes per bridge message; 3 * 4096 keeps Base64 at a round 16 KiB. */
    private const val CHUNK_SIZE_BYTES = 12_288
  }
}
