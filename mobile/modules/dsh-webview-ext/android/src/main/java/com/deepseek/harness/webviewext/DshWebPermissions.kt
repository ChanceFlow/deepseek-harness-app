package com.deepseek.harness.webviewext

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener

/**
 * Serialized runtime-permission asks for the page's microphone and camera.
 *
 * `RNCWebChromeClient.onPermissionRequest` hands each ask straight to
 * `PermissionAwareActivity`, which reports only grant/deny: a refusal the user
 * chose and a refusal Android will never ask about again look identical to JS.
 * This queue keeps the two apart the way the Flutter shell did
 * (`MainActivity.kt`): a missing permission that was asked before and no longer
 * reports a rationale answers `permanentlyDenied` without opening a dialog that
 * would be immediately -- and silently -- denied.
 *
 * Asks are served one at a time in arrival order because the system owns one
 * permission dialog at a time; a second page's ask joins the queue instead of
 * being answered `false` before the user has denied anything.
 */
internal class DshWebPermissions(
  private val context: Context,
  private val activityProvider: () -> Activity?,
) {
  enum class Outcome(val jsValue: String) {
    GRANTED("granted"),
    DENIED("denied"),
    PERMANENTLY_DENIED("permanentlyDenied"),
    UNAVAILABLE("unavailable"),
  }

  private data class Ask(
    val permissions: List<String>,
    val callback: (Outcome) -> Unit,
  )

  private val queue = ArrayDeque<Ask>()
  private var active: Ask? = null
  private val mainHandler = Handler(Looper.getMainLooper())

  /**
   * The Android permission ask behind a page's `getUserMedia`.
   *
   * The callback runs on the main thread exactly once. An empty ask answers
   * `granted` (nothing to grant is not a failure).
   */
  fun request(permissions: List<String>, callback: (Outcome) -> Unit) {
    val wanted = permissions.distinct()
    if (wanted.isEmpty()) {
      callback(Outcome.GRANTED)
      return
    }
    val enqueue = {
      queue.addLast(Ask(wanted, callback))
      drain()
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      enqueue()
    } else {
      mainHandler.post(enqueue)
    }
  }

  /**
   * Ask for the legacy public-Downloads write grant on API 28 and below.
   *
   * The JS contract stays microphone/camera only; this entry point exists so
   * [DshDownloads] can write into the shared Downloads directory through the
   * same serialized, `permanentlyDenied`-aware queue as every other permission,
   * instead of firing an unmanaged request.
   */
  fun requestStorageWrite(callback: (Outcome) -> Unit) {
    request(listOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), callback)
  }

  /**
   * The listener handed to `PermissionAwareActivity` for the ask in flight.
   *
   * `true` tells the host Activity the result was consumed, which also drops
   * the listener so the next queued ask can install its own.
   */
  private val permissionsListener = PermissionListener { requestCode, permissions, grantResults ->
    if (requestCode != REQUEST_CODE) {
      false
    } else {
      val ask = active
      active = null
      if (ask != null) {
        resolve(ask, permissions, grantResults)
      }
      drain()
      true
    }
  }

  private fun resolve(ask: Ask, permissions: Array<String>, grantResults: IntArray) {
    val allGranted = grantResults.isNotEmpty() &&
      grantResults.all { it == PackageManager.PERMISSION_GRANTED }
    val outcome = when {
      allGranted -> Outcome.GRANTED
      // No permission in the ask reports a rationale: Android will not show the
      // dialog again, so only app settings can change the answer.
      permissions.none { permission -> canPromptAgain(permission) } -> Outcome.PERMANENTLY_DENIED
      else -> Outcome.DENIED
    }
    ask.callback(outcome)
  }

  /**
   * Start the next queued ask when none is active. Every ask is re-checked the
   * moment it becomes active: permissions granted in the meantime answer
   * `granted` with no dialog, and an ask the system will never re-prompt for
   * answers `permanentlyDenied` without calling requestPermissions at all.
   */
  private fun drain() {
    if (Looper.myLooper() != Looper.getMainLooper()) {
      mainHandler.post { drain() }
      return
    }
    if (active != null) {
      return
    }
    while (queue.isNotEmpty()) {
      val ask = queue.removeFirst()
      val missing = missingPermissions(ask.permissions)
      if (missing.isEmpty()) {
        ask.callback(Outcome.GRANTED)
        continue
      }
      if (willNeverPrompt(missing)) {
        ask.callback(Outcome.PERMANENTLY_DENIED)
        continue
      }
      val activity = activityProvider() as? PermissionAwareActivity
      if (activity == null) {
        ask.callback(Outcome.UNAVAILABLE)
        continue
      }
      active = ask
      try {
        activity.requestPermissions(missing.toTypedArray(), REQUEST_CODE, permissionsListener)
        recordAsked(missing)
      } catch (error: Exception) {
        // No dialog was started, so nothing will deliver a result for this ask.
        active = null
        ask.callback(Outcome.UNAVAILABLE)
        continue
      }
      // One dialog at a time; the listener drains the rest when it answers.
      return
    }
  }

  private fun missingPermissions(permissions: List<String>): List<String> =
    permissions.filter {
      ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
    }

  private fun canPromptAgain(permission: String): Boolean {
    val activity = activityProvider() ?: return true
    return ActivityCompat.shouldShowRequestPermissionRationale(activity, permission)
  }

  /**
   * Whether Android has already refused this ask for good: every missing
   * permission was asked before and none now reports a rationale.
   */
  private fun willNeverPrompt(missing: List<String>): Boolean {
    val asked = askedPermissions()
    return missing.all { it in asked } && missing.none { canPromptAgain(it) }
  }

  private fun preferences(): SharedPreferences =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun askedPermissions(): Set<String> =
    preferences().getStringSet(ASKED_KEY, emptySet()).orEmpty()

  private fun recordAsked(permissions: List<String>) {
    val store = preferences()
    val asked = store.getStringSet(ASKED_KEY, emptySet()).orEmpty().toMutableSet()
    if (asked.addAll(permissions)) {
      store.edit().putStringSet(ASKED_KEY, asked).apply()
    }
  }

  companion object {
    /** Unique among React Native's own permission request codes. */
    private const val REQUEST_CODE = 17491

    private const val PREFS_NAME = "dsh_web_permissions"
    private const val ASKED_KEY = "asked"

    /** JS resource name -> Android permission. */
    fun androidPermissionFor(resource: String): String? = when (resource) {
      "microphone" -> Manifest.permission.RECORD_AUDIO
      "camera" -> Manifest.permission.CAMERA
      else -> null
    }

    /** Android permission -> JS resource name. */
    fun resourceFor(permission: String): String? = when (permission) {
      Manifest.permission.RECORD_AUDIO -> "microphone"
      Manifest.permission.CAMERA -> "camera"
      else -> null
    }
  }
}
