package com.deepseek.harness.webviewext

import android.app.Application
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Expo module that owns the shell's WebView policy.
 *
 * It exists for the three facts `react-native-webview` does not expose to JS:
 * the per-host certificate opt-in, whether a camera/microphone refusal is
 * permanent, and a download that carries the page's session cookie. The hooks
 * install natively on the Activity's WebViews (see [DshWebViewHooks]) so a page
 * is covered even when it is the first thing the app renders; the async
 * functions only set policy and re-walk the tree on demand.
 */
class DshWebViewExtModule : Module() {
  private var hooks: DshWebViewHooks? = null
  private var permissions: DshWebPermissions? = null

  override fun definition() = ModuleDefinition {
    Name("DshWebViewExt")

    Events("onWebPermissionBlocked", "onDownloadEnqueued", "onDownloadFailed")

    OnCreate {
      val context = appContext.reactContext ?: appContext.currentActivity
      val application = context?.applicationContext as? Application
      if (application == null) {
        Log.w(TAG, "No application context yet; the native WebView hooks are not installed")
        return@OnCreate
      }
      DshTrustedHosts.attach(application)
      val queue = DshWebPermissions(application) { appContext.currentActivity }
      val webViewHooks = DshWebViewHooks(application, queue, object : DshWebViewHooks.Listener {
        override fun onPermissionOutcome(
          androidPermissions: List<String>,
          outcome: DshWebPermissions.Outcome,
        ) {
          if (outcome != DshWebPermissions.Outcome.PERMANENTLY_DENIED) {
            return
          }
          for (permission in androidPermissions) {
            val resource = DshWebPermissions.resourceFor(permission) ?: continue
            sendEvent("onWebPermissionBlocked", mapOf("resource" to resource))
          }
        }

        override fun onDownloadEvent(name: String, payload: Map<String, Any?>) {
          sendEvent(name, payload)
        }
      })
      permissions = queue
      hooks = webViewHooks
      webViewHooks.install()
      webViewHooks.refresh(appContext.currentActivity)
    }

    OnDestroy {
      hooks?.dispose()
      hooks = null
      permissions = null
    }

    // Exact hostnames the user opted into; the native copy is persisted so a
    // restored WebView applies the decision before JS runs again.
    AsyncFunction("setTrustedHosts") { hosts: List<String> ->
      val application = appContext.reactContext?.applicationContext
      if (application != null) {
        DshTrustedHosts.attach(application)
      }
      DshTrustedHosts.replace(hosts)
      hooks?.refresh(appContext.currentActivity)
    }

    AsyncFunction("requestWebPermissions") { resources: List<String>, promise: Promise ->
      val queue = permissions
      if (queue == null) {
        promise.resolve(DshWebPermissions.Outcome.UNAVAILABLE.jsValue)
        return@AsyncFunction
      }
      val androidPermissions = resources.map { resource ->
        DshWebPermissions.androidPermissionFor(resource)
          ?: throw IllegalArgumentException(
            "Unknown web permission '$resource'; expected 'microphone' or 'camera'",
          )
      }
      queue.request(androidPermissions) { outcome -> promise.resolve(outcome.jsValue) }
    }

    AsyncFunction("attachWebViewHooks") {
      hooks?.refresh(appContext.currentActivity)
    }
  }

  private companion object {
    const val TAG = "DshWebViewExt"
  }
}
