package com.deepseek.harness.webviewext

import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.util.Log
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView

/**
 * The page's real [WebChromeClient] with `onPermissionRequest` routed through
 * [DshWebPermissions].
 *
 * `RNCWebChromeClient` also asks the host Activity for camera/microphone, but it
 * cannot tell JS that Android will never prompt again, so the shell keeps
 * offering a microphone button whose dialog Android silently refuses. This
 * wrapper runs the same serialized, `permanentlyDenied`-aware queue the rest of
 * the shell uses, then grants or denies the request and reports the outcome
 * through [onCapturedPermissionOutcome].
 *
 * Only capture resources are handled here. Any other resource set (for example
 * protected media) is forwarded to the delegate untouched, so the plugin's own
 * DRM path keeps its behaviour. Every other callback is forwarded verbatim -
 * most importantly `onProgressChanged` (the loading state), `onCreateWindow`
 * (target=_blank), `onShowFileChooser`, `onShowCustomView`/`onHideCustomView`,
 * and `onGeolocationPermissionsShowPrompt`.
 */
@Suppress("DEPRECATION")
internal class DshPermissionWebChromeClient(
  private val delegate: WebChromeClient,
  private val permissions: DshWebPermissions,
  private val onCapturedPermissionOutcome: (androidPermissions: List<String>, outcome: DshWebPermissions.Outcome) -> Unit,
) : WebChromeClient() {
  override fun onPermissionRequest(request: PermissionRequest?) {
    request ?: return
    val resources = request.resources?.toList().orEmpty()
    val capturesAudio = resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
    val capturesVideo = resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
    val onlyCaptureResources = resources.all {
      it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
    }
    if ((!capturesAudio && !capturesVideo) || !onlyCaptureResources) {
      // Shielded media and future resources keep the plugin's own semantics.
      delegate.onPermissionRequest(request)
      return
    }
    val androidPermissions = buildList {
      if (capturesAudio) add(android.Manifest.permission.RECORD_AUDIO)
      if (capturesVideo) add(android.Manifest.permission.CAMERA)
    }
    permissions.request(androidPermissions) { outcome ->
      when (outcome) {
        DshWebPermissions.Outcome.GRANTED -> request.grant(resources.toTypedArray())
        else -> request.deny()
      }
      onCapturedPermissionOutcome(androidPermissions, outcome)
      if (outcome == DshWebPermissions.Outcome.PERMANENTLY_DENIED) {
        Log.w(TAG, "Android will not prompt again for $androidPermissions; the page's capture request was denied")
      }
    }
  }

  override fun onPermissionRequestCanceled(request: PermissionRequest?) {
    delegate.onPermissionRequestCanceled(request)
  }

  override fun onCreateWindow(
    view: WebView?,
    isDialog: Boolean,
    isUserGesture: Boolean,
    resultMsg: Message?,
  ): Boolean = delegate.onCreateWindow(view, isDialog, isUserGesture, resultMsg)

  override fun onCloseWindow(window: WebView?) {
    delegate.onCloseWindow(window)
  }

  override fun onRequestFocus(view: WebView?) {
    delegate.onRequestFocus(view)
  }

  override fun onJsAlert(
    view: WebView?,
    url: String?,
    message: String?,
    result: JsResult?,
  ): Boolean = delegate.onJsAlert(view, url, message, result)

  override fun onJsConfirm(
    view: WebView?,
    url: String?,
    message: String?,
    result: JsResult?,
  ): Boolean = delegate.onJsConfirm(view, url, message, result)

  override fun onJsPrompt(
    view: WebView?,
    url: String?,
    message: String?,
    defaultValue: String?,
    result: JsPromptResult?,
  ): Boolean = delegate.onJsPrompt(view, url, message, defaultValue, result)

  override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean =
    delegate.onConsoleMessage(consoleMessage)

  override fun onProgressChanged(view: WebView?, newProgress: Int) {
    delegate.onProgressChanged(view, newProgress)
  }

  override fun onReceivedIcon(view: WebView?, icon: Bitmap?) {
    delegate.onReceivedIcon(view, icon)
  }

  override fun onReceivedTitle(view: WebView?, title: String?) {
    delegate.onReceivedTitle(view, title)
  }

  override fun onReceivedTouchIconUrl(view: WebView?, url: String?, precomposed: Boolean) {
    delegate.onReceivedTouchIconUrl(view, url, precomposed)
  }

  override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
    delegate.onShowCustomView(view, callback)
  }

  override fun onShowCustomView(
    view: View?,
    requestedOrientation: Int,
    callback: CustomViewCallback?,
  ) {
    delegate.onShowCustomView(view, requestedOrientation, callback)
  }

  override fun onHideCustomView() {
    delegate.onHideCustomView()
  }

  override fun onShowFileChooser(
    webView: WebView?,
    filePathCallback: ValueCallback<Array<Uri>>?,
    fileChooserParams: FileChooserParams?,
  ): Boolean = delegate.onShowFileChooser(webView, filePathCallback, fileChooserParams)

  override fun onGeolocationPermissionsShowPrompt(
    origin: String?,
    callback: GeolocationPermissions.Callback?,
  ) {
    delegate.onGeolocationPermissionsShowPrompt(origin, callback)
  }

  override fun onGeolocationPermissionsHidePrompt() {
    delegate.onGeolocationPermissionsHidePrompt()
  }

  override fun getDefaultVideoPoster(): Bitmap? = delegate.defaultVideoPoster

  override fun getVideoLoadingProgressView(): View? = delegate.videoLoadingProgressView

  private companion object {
    const val TAG = "DshWebViewExt"
  }
}
