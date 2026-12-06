package com.deepseek.harness.webviewext

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.util.Log
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.URLUtil
import androidx.core.content.ContextCompat

/**
 * A cookie-aware `DownloadListener` for the page's downloads.
 *
 * react-native-webview's own listener builds the cookie lookup from
 * `protocol://host` only, so a host that scopes its session cookie to a path
 * hands the downloader an unauthenticated request and the user gets the login
 * page as a "download". This listener asks the cookie jar for the exact failing
 * URL, forwards the page's User-Agent, and enqueues the system
 * `DownloadManager` - the same shape the Flutter shell used
 * (`MainActivity.enqueueDownload`).
 *
 * API 29+ writes into the shared Downloads collection through MediaStore and
 * needs no permission. Below 29 the public directory needs
 * `WRITE_EXTERNAL_STORAGE`; when that grant is missing the file lands in the
 * app-specific external Downloads directory instead of failing the download.
 */
internal object DshDownloads {
  private const val TAG = "DshWebViewExt"
  private val invalidFileNameChars = Regex("[\\\\/%\"]")

  /** Build the listener the hooks attach to one WebView. */
  fun listener(
    context: Context,
    onEvent: (name: String, payload: Map<String, Any?>) -> Unit,
  ): DownloadListener = DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
    enqueue(
      context = context.applicationContext,
      url = url,
      userAgent = userAgent,
      contentDisposition = contentDisposition,
      mimeType = mimeType,
      onEvent = onEvent,
    )
  }

  private fun enqueue(
    context: Context,
    url: String,
    userAgent: String?,
    contentDisposition: String?,
    mimeType: String?,
    onEvent: (name: String, payload: Map<String, Any?>) -> Unit,
  ) {
    try {
      val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
        .replace(invalidFileNameChars, "_")
        .ifBlank { "download" }
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle(fileName)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      if (!mimeType.isNullOrEmpty()) {
        request.setMimeType(mimeType)
      }
      if (!userAgent.isNullOrEmpty()) {
        request.addRequestHeader("User-Agent", userAgent)
      }
      // The download request is a new request: it carries none of the page's
      // session unless the cookie for this exact URL travels with it.
      val cookie = CookieManager.getInstance().getCookie(url)
      if (!cookie.isNullOrEmpty()) {
        request.addRequestHeader("Cookie", cookie)
      }
      val location = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || canWritePublicStorage(context)) {
        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
        "${Environment.DIRECTORY_DOWNLOADS}/$fileName"
      } else {
        request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
        "${context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.absolutePath}/$fileName"
      }
      val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
        ?: throw IllegalStateException("DownloadManager is unavailable on this device")
      manager.enqueue(request)
      onEvent(
        "onDownloadEnqueued",
        mapOf("url" to url, "fileName" to fileName, "location" to location),
      )
    } catch (error: Exception) {
      Log.w(TAG, "Could not hand $url to DownloadManager", error)
      onEvent(
        "onDownloadFailed",
        mapOf(
          "url" to url,
          "fileName" to "",
          "location" to (error.message ?: error.javaClass.simpleName),
        ),
      )
    }
  }

  private fun canWritePublicStorage(context: Context): Boolean =
    ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.WRITE_EXTERNAL_STORAGE,
    ) == PackageManager.PERMISSION_GRANTED
}
