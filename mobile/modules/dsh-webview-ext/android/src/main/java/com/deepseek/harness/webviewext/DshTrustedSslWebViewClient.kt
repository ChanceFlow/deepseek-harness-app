package com.deepseek.harness.webviewext

import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.util.Log
import android.view.KeyEvent
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * The page's real [WebViewClient] with one added decision: a certificate error
 * for an exact hostname the user opted into is proceeded past, everything else
 * is handed to the delegate unchanged.
 *
 * `RNCWebViewClient` cancels every SSL error, so a self-signed gateway is
 * unreachable even after the user turned the host's trust switch on. The
 * delegate stays the owner of page behaviour - load callbacks, error events,
 * the renderer-death guard, subresource errors - so the wrapper only intercepts
 * this one callback and forwards the rest verbatim. It works on both
 * architectures and on every `react-native-webview` version because it only
 * touches `android.webkit` types.
 */
@Suppress("DEPRECATION")
internal class DshTrustedSslWebViewClient(
  private val delegate: WebViewClient,
) : WebViewClient() {
  override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler?, error: SslError?) {
    val host = error?.url?.let { failingUrl -> Uri.parse(failingUrl).host }
    if (host != null && DshTrustedHosts.isTrusted(host)) {
      Log.i(TAG, "Proceeding past the system TLS rejection for the user-trusted host $host")
      handler?.proceed()
      return
    }
    delegate.onReceivedSslError(view, handler, error)
  }

  override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
    delegate.onPageStarted(view, url, favicon)
  }

  override fun onPageFinished(view: WebView?, url: String?) {
    delegate.onPageFinished(view, url)
  }

  override fun onPageCommitVisible(view: WebView?, url: String?) {
    delegate.onPageCommitVisible(view, url)
  }

  override fun onLoadResource(view: WebView?, url: String?) {
    delegate.onLoadResource(view, url)
  }

  override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
    delegate.doUpdateVisitedHistory(view, url, isReload)
  }

  override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean =
    delegate.shouldOverrideUrlLoading(view, url)

  override fun shouldOverrideUrlLoading(
    view: WebView?,
    request: WebResourceRequest?,
  ): Boolean = delegate.shouldOverrideUrlLoading(view, request)

  override fun shouldInterceptRequest(
    view: WebView?,
    url: String?,
  ): WebResourceResponse? = delegate.shouldInterceptRequest(view, url)

  override fun shouldInterceptRequest(
    view: WebView?,
    request: WebResourceRequest?,
  ): WebResourceResponse? = delegate.shouldInterceptRequest(view, request)

  override fun onReceivedError(
    view: WebView?,
    errorCode: Int,
    description: String?,
    failingUrl: String?,
  ) {
    delegate.onReceivedError(view, errorCode, description, failingUrl)
  }

  override fun onReceivedError(
    view: WebView?,
    request: WebResourceRequest?,
    error: WebResourceError?,
  ) {
    delegate.onReceivedError(view, request, error)
  }

  override fun onReceivedHttpError(
    view: WebView?,
    request: WebResourceRequest?,
    errorResponse: WebResourceResponse?,
  ) {
    delegate.onReceivedHttpError(view, request, errorResponse)
  }

  override fun onFormResubmission(view: WebView?, dontResend: Message?, resend: Message?) {
    delegate.onFormResubmission(view, dontResend, resend)
  }

  override fun onReceivedHttpAuthRequest(
    view: WebView?,
    handler: HttpAuthHandler?,
    host: String?,
    realm: String?,
  ) {
    delegate.onReceivedHttpAuthRequest(view, handler, host, realm)
  }

  override fun onReceivedClientCertRequest(view: WebView?, request: ClientCertRequest?) {
    delegate.onReceivedClientCertRequest(view, request)
  }

  override fun onReceivedLoginRequest(
    view: WebView?,
    realm: String?,
    account: String?,
    args: String?,
  ) {
    delegate.onReceivedLoginRequest(view, realm, account, args)
  }

  override fun onScaleChanged(view: WebView?, oldScale: Float, newScale: Float) {
    delegate.onScaleChanged(view, oldScale, newScale)
  }

  override fun onUnhandledKeyEvent(view: WebView?, event: KeyEvent?) {
    delegate.onUnhandledKeyEvent(view, event)
  }

  override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean =
    delegate.onRenderProcessGone(view, detail)

  private companion object {
    const val TAG = "DshWebViewExt"
  }
}
