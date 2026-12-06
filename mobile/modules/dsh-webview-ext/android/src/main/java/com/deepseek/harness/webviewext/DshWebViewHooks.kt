package com.deepseek.harness.webviewext

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import java.util.Collections
import java.util.WeakHashMap

/**
 * Installs the module's three native hooks on every WebView the Activity mounts.
 *
 * `react-native-webview` gives JS no seam for any of them: the client cancels
 * every SSL error, the chrome client hides the permanent permission refusal, and
 * the download listener loses path-scoped cookies. The hooks therefore wrap the
 * installed clients and set a delegating download listener; the wrappers forward
 * every callback, so the plugin stays the owner of page behaviour and survives
 * its own upgrades.
 *
 * A WebView mounts inside React Native's own view tree, so a listener on the
 * decorView alone would never see it. The walk therefore observes every
 * ViewGroup it meets (React's scroll views own that listener for their children,
 * so they are skipped), and any newly added subtree is walked again: a WebView
 * added after the hook is installed is still wrapped before its first navigation
 * callback. `attachWebViewHooks()` exists as the deterministic finish line for
 * the same reason: it re-walks on demand after a page mounts.
 *
 * One plugin behaviour is not preservable through the wrapper: setting
 * `allowsProtectedMedia` re-applies itself with a type cast to
 * `RNCWebChromeClient`, so the flag no longer reaches the delegate after it is
 * wrapped. `allowsFullscreenVideo`/`hasOnOpenWindowEvent` rebuild the chrome
 * client outright, which drops the wrapper until the next refresh - the
 * activity-resume walk and `attachWebViewHooks()` restore it, and the shell does
 * not toggle those props after mount.
 */
internal class DshWebViewHooks(
  private val application: Application,
  private val permissions: DshWebPermissions,
  private val listener: Listener,
) {
  /** The module's JS-facing side of the hooks. */
  interface Listener {
    fun onPermissionOutcome(
      androidPermissions: List<String>,
      outcome: DshWebPermissions.Outcome,
    )

    fun onDownloadEvent(name: String, payload: Map<String, Any?>)
  }

  private val mainHandler = Handler(Looper.getMainLooper())

  private val observedGroups: MutableSet<ViewGroup> =
    Collections.newSetFromMap(WeakHashMap<ViewGroup, Boolean>())

  // API 24-25 has no WebView.getWebViewClient()/getWebChromeClient(), so the
  // installed wrapper cannot be read back; these maps remember it instead.
  private val wrappedSslClients: MutableMap<WebView, DshTrustedSslWebViewClient> = WeakHashMap()
  private val wrappedChromeClients: MutableMap<WebView, DshPermissionWebChromeClient> = WeakHashMap()
  // One handler per WebView: it owns the listener instance and the blob bridge,
  // and re-attaching must not create a second copy.
  private val downloadHandlers: MutableMap<WebView, DshDownloads> = WeakHashMap()

  private val hierarchyListener = object : ViewGroup.OnHierarchyChangeListener {
    override fun onChildViewAdded(parent: View?, child: View?) {
      if (child != null) {
        walk(child)
      }
    }

    override fun onChildViewRemoved(parent: View?, child: View?) {
      if (child is WebView) {
        forget(child)
      }
    }
  }

  private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
      refresh(activity)
    }

    override fun onActivityStarted(activity: Activity) = Unit

    override fun onActivityResumed(activity: Activity) {
      refresh(activity)
    }

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivityStopped(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit
  }

  /** Register the lifecycle seam. Idempotent for the process. */
  fun install() {
    application.registerActivityLifecycleCallbacks(lifecycleCallbacks)
  }

  /** Stop observing activities. Called when the module is destroyed. */
  fun dispose() {
    try {
      application.unregisterActivityLifecycleCallbacks(lifecycleCallbacks)
    } catch (error: IllegalStateException) {
      Log.w(TAG, "The lifecycle callbacks were already unregistered", error)
    }
    observedGroups.clear()
    wrappedSslClients.clear()
    wrappedChromeClients.clear()
    downloadHandlers.values.forEach { handler -> handler.detach() }
    downloadHandlers.clear()
  }

  /** Walk the Activity's view tree on the main thread. Safe to call repeatedly. */
  fun refresh(activity: Activity?) {
    if (activity == null) {
      return
    }
    if (Looper.myLooper() != Looper.getMainLooper()) {
      mainHandler.post { refresh(activity) }
      return
    }
    val root = activity.window?.decorView as? ViewGroup ?: return
    walk(root)
  }

  private fun walk(view: View) {
    if (view is WebView) {
      wrap(view)
      return
    }
    if (view is ViewGroup) {
      ensureHierarchyListener(view)
      for (index in 0 until view.childCount) {
        walk(view.getChildAt(index))
      }
    }
  }

  private fun ensureHierarchyListener(group: ViewGroup) {
    // React's scroll views install their own hierarchy listener on themselves to
    // react to children changing; replacing it would break their scroll events.
    if (group.javaClass.name.startsWith(RN_SCROLL_VIEW_PREFIX)) {
      return
    }
    if (!observedGroups.add(group)) {
      return
    }
    group.setOnHierarchyChangeListener(hierarchyListener)
  }

  private fun wrap(webView: WebView) {
    wrapSslClient(webView)
    wrapChromeClient(webView)
    installDownloadListener(webView)
  }

  private fun wrapSslClient(webView: WebView) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O && wrappedSslClients.containsKey(webView)) {
      return
    }
    val current = currentWebViewClient(webView) ?: return
    if (current is DshTrustedSslWebViewClient) {
      return
    }
    val wrapper = DshTrustedSslWebViewClient(current)
    webView.webViewClient = wrapper
    wrappedSslClients[webView] = wrapper
  }

  private fun wrapChromeClient(webView: WebView) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O && wrappedChromeClients.containsKey(webView)) {
      return
    }
    val current = currentWebChromeClient(webView) ?: return
    if (current is DshPermissionWebChromeClient) {
      return
    }
    val wrapper = DshPermissionWebChromeClient(current, permissions, listener::onPermissionOutcome)
    webView.webChromeClient = wrapper
    wrappedChromeClients[webView] = wrapper
  }

  private fun installDownloadListener(webView: WebView) {
    val handler = downloadHandlers.getOrPut(webView) {
      DshDownloads(webView, permissions, listener::onDownloadEvent)
    }
    // Re-assert on every walk: react-native-webview installs its own listener
    // when the view is created, and a recycled WebView would otherwise keep it.
    handler.attach()
  }

  private fun forget(webView: WebView) {
    wrappedSslClients.remove(webView)
    wrappedChromeClients.remove(webView)
    downloadHandlers.remove(webView)?.detach()
  }

  /**
   * The client currently installed on the WebView.
   *
   * `WebView.getWebViewClient()` is API 26+. Below that, `RNCWebView` keeps the
   * real client behind a package-private getter; it is application code, so
   * reflection there is not subject to the hidden-API blocklist. A WebView that
   * exposes neither (an older non-RNC WebView) is left unwrapped rather than
   * having the plugin's client replaced by a wrapper that would drop its
   * behaviour.
   */
  private fun currentWebViewClient(webView: WebView): WebViewClient? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      return webView.webViewClient
    }
    return reflectedCall(webView, "getRNCWebViewClient") as? WebViewClient
  }

  private fun currentWebChromeClient(webView: WebView): WebChromeClient? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      return webView.webChromeClient
    }
    return reflectedCall(webView, "getWebChromeClient") as? WebChromeClient
  }

  private fun reflectedCall(target: Any, methodName: String): Any? = try {
    val method = target.javaClass.getDeclaredMethod(methodName)
    method.isAccessible = true
    method.invoke(target)
  } catch (error: Throwable) {
    Log.d(TAG, "Could not read $methodName from ${target.javaClass.name}", error)
    null
  }

  private companion object {
    const val TAG = "DshWebViewExt"

    /** `ReactScrollView`, `ReactHorizontalScrollView`, and `ReactNestedScrollView`. */
    const val RN_SCROLL_VIEW_PREFIX = "com.facebook.react.views.scroll."
  }
}
