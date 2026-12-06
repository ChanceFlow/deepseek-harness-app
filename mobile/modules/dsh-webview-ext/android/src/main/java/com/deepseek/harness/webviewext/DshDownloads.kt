package com.deepseek.harness.webviewext

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.ContextCompat
import java.io.IOException
import java.net.URI
import java.net.URLDecoder
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Locale
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/** What a finished or failed download reports back to the module. */
internal interface DshDownloadReporter {
  fun reportSaved(url: String, fileName: String, location: String)

  fun reportEnqueued(url: String, fileName: String, location: String)

  fun reportFailed(url: String, fileName: String, reason: String)
}

/**
 * The page's downloads, with the three Android gaps closed.
 *
 * `react-native-webview`'s listener is unreliable for the DSH page: it asks the
 * cookie jar for `protocol://host` instead of the failing URL (a path-scoped
 * session cookie is lost), it hands everything to the system `DownloadManager`
 * (which rejects `blob:` URLs and refuses a self-signed certificate the user
 * explicitly trusted), and on API 28 and below it needs a storage grant it
 * never asks for. This handler asks for that grant, then dispatches by scheme:
 *
 * - `blob:` - streamed out of Blink by [DshBlobDownloadBridge];
 * - `data:` - decoded in Kotlin;
 * - trusted `https:` - fetched on a background thread through an exact-host
 *   `SSLContext`, because the system downloader cannot trust the certificate;
 * - every other `http(s)` - the system `DownloadManager` with full-URL cookies
 *   and the page's User-Agent.
 *
 * Every path gives the user a localized toast and emits
 * `onDownloadEnqueued` / `onDownloadFailed`.
 */
internal class DshDownloads(
  private val webView: WebView,
  private val permissions: DshWebPermissions,
  private val onEvent: (String, Map<String, Any?>) -> Unit,
) : DshDownloadReporter {
  private val context: Context = webView.context.applicationContext
  private val mainHandler = Handler(Looper.getMainLooper())
  private val blobBridge = DshBlobDownloadBridge(webView, context, this)
  private var bridgeAttached = false

  /**
   * The listener this WebView keeps for its lifetime.
   *
   * Held as one instance so re-asserting it after `react-native-webview`
   * installs its own listener cannot leak a second handler.
   */
  val listener: DownloadListener = DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
    if (!url.isNullOrBlank()) {
      handleDownload(url, userAgent, contentDisposition, mimeType)
    }
  }

  /**
   * Attach the JavaScript bridge once, then re-assert the download listener.
   *
   * The re-assert runs on every walk because the plugin installs its listener
   * when the view is created and a recycled WebView would otherwise keep the
   * plugin's.
   */
  fun attach() {
    if (!bridgeAttached) {
      try {
        webView.addJavascriptInterface(blobBridge, DshBlobDownloadBridge.BRIDGE_NAME)
        bridgeAttached = true
      } catch (error: RuntimeException) {
        Log.w(TAG, "The blob download bridge could not be attached", error)
      }
    }
    webView.setDownloadListener(listener)
  }

  /** Drop the JavaScript bridge when the WebView leaves the tree. */
  fun detach() {
    try {
      webView.removeJavascriptInterface(DshBlobDownloadBridge.BRIDGE_NAME)
    } catch (error: RuntimeException) {
      Log.w(TAG, "The blob download bridge could not be detached", error)
    }
    bridgeAttached = false
  }

  override fun reportSaved(url: String, fileName: String, location: String) {
    showToast(if (isChinese()) "已保存到下载/$fileName" else "Saved to Downloads/$fileName")
    emit("onDownloadEnqueued", mapOf("url" to url, "fileName" to fileName, "location" to location))
  }

  override fun reportEnqueued(url: String, fileName: String, location: String) {
    emit("onDownloadEnqueued", mapOf("url" to url, "fileName" to fileName, "location" to location))
  }

  override fun reportFailed(url: String, fileName: String, reason: String) {
    showToast(if (isChinese()) "下载失败：$reason" else "Download failed: $reason")
    emit("onDownloadFailed", mapOf("url" to url, "fileName" to fileName, "location" to reason))
  }

  private fun handleDownload(
    url: String,
    userAgent: String?,
    contentDisposition: String?,
    mimeType: String?,
  ) {
    val fileName = guessFileName(url, contentDisposition, mimeType)
    showToast(if (isChinese()) "正在下载 $fileName" else "Downloading $fileName")
    val start: (Boolean) -> Unit = { writeGranted ->
      val publicStorage = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || writeGranted
      when {
        url.startsWith("blob:", ignoreCase = true) ->
          blobBridge.beginDownload(url, fileName, mimeType, publicStorage)

        url.startsWith("data:", ignoreCase = true) ->
          startDataDownload(url, fileName, mimeType, publicStorage)

        url.startsWith("http:", ignoreCase = true) || url.startsWith("https:", ignoreCase = true) ->
          startHttpDownload(url, userAgent, mimeType, fileName, publicStorage)

        else -> reportFailed(url, fileName, "unsupported download URL")
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || hasPublicStorageWrite()) {
      start(true)
      return
    }
    // API 28 and below can only reach the public Downloads directory with the
    // legacy grant; a refusal falls back to the app-specific directory instead
    // of failing the page's download.
    permissions.requestStorageWrite { outcome ->
      start(outcome == DshWebPermissions.Outcome.GRANTED)
    }
  }

  private fun startHttpDownload(
    url: String,
    userAgent: String?,
    mimeType: String?,
    fileName: String,
    publicStorage: Boolean,
  ) {
    val host = Uri.parse(url).host
    val cookie = CookieManager.getInstance().getCookie(url)
    if (url.startsWith("https:", ignoreCase = true) && host != null && DshTrustedHosts.isTrusted(host)) {
      // The system downloader validates the certificate itself and rejects the
      // user's explicit trust, so this one host is fetched by the module.
      startTrustedDownload(url, host, userAgent, cookie, fileName, mimeType, publicStorage)
      return
    }
    enqueueToDownloadManager(url, userAgent, cookie, fileName, mimeType, publicStorage)
  }

  private fun enqueueToDownloadManager(
    url: String,
    userAgent: String?,
    cookie: String?,
    fileName: String,
    mimeType: String?,
    publicStorage: Boolean,
  ) {
    try {
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle(fileName)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      mimeType?.takeIf { it.isNotBlank() }?.let { request.setMimeType(it) }
      userAgent?.takeIf { it.isNotBlank() }?.let { request.addRequestHeader("User-Agent", it) }
      cookie?.takeIf { it.isNotBlank() }?.let { request.addRequestHeader("Cookie", it) }
      val location = if (publicStorage) {
        request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
        "${Environment.DIRECTORY_DOWNLOADS}/$fileName"
      } else {
        request.setDestinationInExternalFilesDir(
          context,
          Environment.DIRECTORY_DOWNLOADS,
          fileName,
        )
        "${context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.absolutePath}/$fileName"
      }
      val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
        ?: throw IllegalStateException("DownloadManager is unavailable on this device")
      manager.enqueue(request)
      reportEnqueued(url, fileName, location)
    } catch (error: Exception) {
      reportFailed(url, fileName, error.message ?: "could not hand the download to the system")
    }
  }

  private fun startDataDownload(
    url: String,
    fileName: String,
    mimeType: String?,
    publicStorage: Boolean,
  ) {
    Thread {
      try {
        val decoded = decodeDataUrl(url)
        val finalMime = mimeType?.takeIf { it.isNotBlank() } ?: decoded.first
        val finalName = ensureExtension(fileName, finalMime)
        val location = decoded.second.inputStream().use { input ->
          DshDownloadStore.save(context, finalName, finalMime, publicStorage, input)
        }
        reportSaved(url, finalName, location)
      } catch (error: Exception) {
        reportFailed(url, fileName, error.message ?: "could not decode the download data")
      }
    }.start()
  }

  private fun startTrustedDownload(
    url: String,
    host: String,
    userAgent: String?,
    cookie: String?,
    fileName: String,
    mimeType: String?,
    publicStorage: Boolean,
  ) {
    Thread {
      try {
        val connection = buildTrustedConnection(url, host, userAgent, cookie)
        try {
          val status = connection.responseCode
          if (status !in 200..299) {
            throw IOException("HTTP $status")
          }
          val finalMime = mimeType?.takeIf { it.isNotBlank() }
            ?: connection.contentType?.substringBefore(';')
          val finalName = ensureExtension(fileName, finalMime)
          val location = connection.inputStream.use { input ->
            DshDownloadStore.save(context, finalName, finalMime, publicStorage, input)
          }
          reportSaved(url, finalName, location)
        } finally {
          connection.disconnect()
        }
      } catch (error: Exception) {
        reportFailed(url, fileName, error.message ?: "could not download from the trusted host")
      }
    }.start()
  }

  /**
   * An HTTPS connection that trusts exactly [host], and nothing else.
   *
   * The trust manager accepts the chain only while [host] is still in
   * [DshTrustedHosts]; the hostname verifier repeats the check, so a redirect to
   * another host fails instead of inheriting the override.
   */
  private fun buildTrustedConnection(
    url: String,
    host: String,
    userAgent: String?,
    cookie: String?,
  ): HttpsURLConnection {
    val connection = URI.create(url).toURL().openConnection() as? HttpsURLConnection
      ?: throw IOException("not an HTTPS URL")
    connection.sslSocketFactory = trustedSocketFactory(host)
    connection.hostnameVerifier = HostnameVerifier { hostname, _ ->
      hostname.equals(host, ignoreCase = true) && DshTrustedHosts.isTrusted(hostname)
    }
    connection.connectTimeout = 20_000
    connection.readTimeout = 0
    connection.instanceFollowRedirects = true
    userAgent?.takeIf { it.isNotBlank() }?.let { connection.setRequestProperty("User-Agent", it) }
    cookie?.takeIf { it.isNotBlank() }?.let { connection.setRequestProperty("Cookie", it) }
    return connection
  }

  private fun trustedSocketFactory(host: String): SSLSocketFactory {
    val trustManager = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("client certificates are not accepted")
      }

      override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        if (!DshTrustedHosts.isTrusted(host)) {
          throw CertificateException("$host is no longer trusted")
        }
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    val sslContext = SSLContext.getInstance("TLS")
    sslContext.init(null, arrayOf<X509TrustManager>(trustManager), null)
    return sslContext.socketFactory
  }

  private fun decodeDataUrl(url: String): Pair<String?, ByteArray> {
    val separator = url.indexOf(',')
    if (separator < 0) {
      throw IOException("malformed data URL")
    }
    val metadata = url.substring("data:".length, separator)
    val payload = url.substring(separator + 1)
    val mimeType = metadata.substringBefore(';').takeIf { it.isNotBlank() }
    val bytes = if (metadata.endsWith(";base64", ignoreCase = true)) {
      try {
        Base64.decode(payload, Base64.DEFAULT)
      } catch (error: IllegalArgumentException) {
        Base64.decode(payload, Base64.URL_SAFE)
      }
    } else {
      URLDecoder.decode(payload, "UTF-8").toByteArray(Charsets.UTF_8)
    }
    return mimeType to bytes
  }

  private fun guessFileName(
    url: String,
    contentDisposition: String?,
    mimeType: String?,
  ): String {
    val guessed = URLUtil.guessFileName(url, contentDisposition, mimeType)
      .replace(INVALID_FILE_NAME_CHARS, "_")
      .ifBlank { "download" }
    return ensureExtension(guessed, mimeType)
  }

  /** Give an extension-less name (blob/data downloads usually have none) its MIME suffix. */
  private fun ensureExtension(fileName: String, mimeType: String?): String {
    if (mimeType.isNullOrBlank() || fileName.contains('.')) {
      return fileName
    }
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType) ?: return fileName
    return "$fileName.$extension"
  }

  private fun hasPublicStorageWrite(): Boolean =
    ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.WRITE_EXTERNAL_STORAGE,
    ) == PackageManager.PERMISSION_GRANTED

  private fun showToast(message: String) {
    mainHandler.post {
      Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
    }
  }

  private fun emit(event: String, payload: Map<String, Any?>) {
    mainHandler.post { onEvent(event, payload) }
  }

  private fun isChinese(): Boolean =
    Locale.getDefault().language.lowercase(Locale.ROOT) == "zh"

  private companion object {
    const val TAG = "DshWebViewExt"
    val INVALID_FILE_NAME_CHARS = Regex("[\\\\/%\"]")
  }
}
