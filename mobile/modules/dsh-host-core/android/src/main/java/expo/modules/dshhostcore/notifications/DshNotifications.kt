package expo.modules.dshhostcore.notifications

import android.app.Activity
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import expo.modules.dshhostcore.R

/** One turn-completion or interaction notification. */
data class PostRequest(
  val kind: String,
  val backendId: String,
  val sessionId: String,
  val title: String,
  val body: String,
)

/** One ongoing/done work-row update. */
data class WorkRequest(
  val backendId: String,
  val sessionId: String,
  val title: String,
  val body: String,
  val state: String,
)

/**
 * The system-notification center: three channels, two deterministic rows per
 * session, and the tap that points back at a session.
 *
 * The rows are the Flutter client's, re-derived here because the archived
 * Notifee dependency is gone: a silent ongoing row while a session works,
 * replaced in place by a dismissible completion notice under the same
 * `(id, tag)` (the promotion the user sees as the row turning into news), and
 * a separate high-importance row for an approval or plan review. Posting the
 * same row again never alerts twice (`onlyAlertOnce`), and every row is
 * `VISIBILITY_PRIVATE` so the lock screen shows the app name, not the session.
 *
 * A tap carries `backendId` and `sessionId` as intent extras: a cold launch
 * answers `initializeNotifications` once, and a warm tap arrives through
 * [handleNewIntent], which emits `onNotificationTarget`. Extras are removed
 * once read so a recreation cannot navigate twice.
 */
class DshNotifications(
  private val context: Context,
  private val activityProvider: () -> Activity?,
  private val emit: (eventName: String, payload: Map<String, Any?>) -> Unit,
) {
  @Volatile
  private var copy: ChannelCopy = ChannelCopy.DEFAULT

  /** The launch target captured before JS asked, if any. */
  @Volatile
  private var pendingColdStart: Map<String, Any?>? = null

  /**
   * Whether this process already looked for its launch target.
   *
   * The exact-once rule matters: `initializeNotifications` and the first
   * activity resume can both run during startup, and a second read could turn
   * a plain launch into a phantom deep link.
   */
  @Volatile
  private var coldStartResolved = false

  private val manager: NotificationManagerCompat
    get() = NotificationManagerCompat.from(context)

  /**
   * Creates the channels and answers the tap that launched this process, or
   * null when the app was not launched from a notification.
   */
  fun initialize(channelCopy: ChannelCopy): Map<String, Any?>? {
    copy = channelCopy
    NotificationChannels.createOrUpdate(context, channelCopy)
    captureColdStartTarget()
    val target = pendingColdStart
    pendingColdStart = null
    return target
  }

  /**
   * Reads the launch target once per process.
   *
   * Called from module creation, from the first activity resume, and from
   * `initialize`. The activity may not exist yet when the module is created, so
   * an unavailable activity leaves the read armed instead of consuming it: the
   * next callback or the first JS call resolves it. A resolved launch without
   * a payload is a plain launch and must not be re-read.
   */
  fun captureColdStartTarget() {
    if (coldStartResolved) return
    val activity = activityProvider() ?: return
    val intent = activity.intent
    if (intent == null) {
      coldStartResolved = true
      return
    }
    pendingColdStart = targetOf(intent)
    clearTarget(intent)
    coldStartResolved = true
  }

  /** Applies new localized channel names without touching their importance. */
  fun updateLocale(channelCopy: ChannelCopy) {
    copy = channelCopy
    NotificationChannels.createOrUpdate(context, channelCopy)
  }

  fun channelHealth(): NotificationHealth = NotificationChannels.health(context)

  /** Posts a turn completion (the turns channel) or an interaction (pending). */
  fun post(request: PostRequest) {
    ensureChannels()
    val needsAttention = request.kind == KIND_APPROVAL || request.kind == KIND_PLAN_REVIEW
    val channelId = if (needsAttention) {
      NotificationIdentity.PENDING_CHANNEL_ID
    } else {
      NotificationIdentity.TURNS_CHANNEL_ID
    }
    val id = if (needsAttention) {
      NotificationIdentity.pendingId(request.backendId, request.sessionId)
    } else {
      NotificationIdentity.workingId(request.backendId, request.sessionId)
    }
    val tag = if (needsAttention) {
      NotificationIdentity.pendingTag(request.backendId, request.sessionId)
    } else {
      NotificationIdentity.workingTag(request.backendId, request.sessionId)
    }
    val builder = baseBuilder(
      channelId = channelId,
      backendId = request.backendId,
      sessionId = request.sessionId,
      title = request.title,
      body = request.body,
      requestCode = id,
    )
      .setCategory(
        if (needsAttention) {
          NotificationCompat.CATEGORY_REMINDER
        } else {
          NotificationCompat.CATEGORY_MESSAGE
        },
      )
      .setPriority(
        if (needsAttention) {
          NotificationCompat.PRIORITY_HIGH
        } else {
          NotificationCompat.PRIORITY_DEFAULT
        },
      )
      .setOngoing(false)
      .setAutoCancel(true)
      .setOnlyAlertOnce(true)
    notifySafely(id, tag, builder)
  }

  /**
   * Arms or promotes the session's ongoing row.
   *
   * `working` and `waiting` are the same silent, non-dismissible row on the
   * working channel; `done` re-posts the same `(id, tag)` on the turns channel
   * as a dismissible, auto-cancelling notice, so the promotion replaces the
   * row in place instead of stacking a second one.
   */
  fun showWork(request: WorkRequest) {
    ensureChannels()
    val done = request.state == STATE_DONE
    val channelId = if (done) {
      NotificationIdentity.TURNS_CHANNEL_ID
    } else {
      NotificationIdentity.WORKING_CHANNEL_ID
    }
    val id = NotificationIdentity.workingId(request.backendId, request.sessionId)
    val tag = NotificationIdentity.workingTag(request.backendId, request.sessionId)
    val builder = baseBuilder(
      channelId = channelId,
      backendId = request.backendId,
      sessionId = request.sessionId,
      title = request.title,
      body = request.body,
      requestCode = id,
    )
      .setCategory(
        if (done) {
          NotificationCompat.CATEGORY_MESSAGE
        } else {
          NotificationCompat.CATEGORY_SERVICE
        },
      )
      .setPriority(
        if (done) {
          NotificationCompat.PRIORITY_DEFAULT
        } else {
          NotificationCompat.PRIORITY_LOW
        },
      )
      .setOngoing(!done)
      .setAutoCancel(done)
      .setOnlyAlertOnce(true)
    notifySafely(id, tag, builder)
  }

  /** Cancels the session's ongoing/done row by its `(tag, id)`. */
  fun cancelWork(backendId: String, sessionId: String) {
    manager.cancel(
      NotificationIdentity.workingTag(backendId, sessionId),
      NotificationIdentity.workingId(backendId, sessionId),
    )
  }

  /** Cancels the session's pending-interaction row, leaving work alone. */
  fun cancelPending(backendId: String, sessionId: String) {
    manager.cancel(
      NotificationIdentity.pendingTag(backendId, sessionId),
      NotificationIdentity.pendingId(backendId, sessionId),
    )
  }

  /** Handles a warm tap (the launch activity's `onNewIntent`). */
  fun handleNewIntent(intent: Intent) {
    val target = targetOf(intent) ?: return
    clearTarget(intent)
    emit(EVENT_TARGET, target)
  }

  /** Opens the app's notification settings, scoped to a channel when possible. */
  fun openNotificationSettings(channelId: String?): Boolean {
    val intent = if (!channelId.isNullOrBlank() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
      }
    } else {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
    }
    return startActivity(intent)
  }

  /** Opens this app's system settings page. */
  fun openAppSettings(): Boolean {
    val intent = Intent(
      Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
      Uri.parse("package:${context.packageName}"),
    )
    return startActivity(intent)
  }

  private fun ensureChannels() {
    NotificationChannels.createOrUpdate(context, copy)
  }

  /**
   * The shared row skeleton: identity icon, private lock-screen visibility,
   * expanded text, per-host grouping, and the tap that names the session.
   */
  private fun baseBuilder(
    channelId: String,
    backendId: String,
    sessionId: String,
    title: String,
    body: String,
    requestCode: Int,
  ): NotificationCompat.Builder =
    NotificationCompat.Builder(context, channelId)
      .setSmallIcon(R.drawable.ic_stat_dsh)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setGroup("host:$backendId")
      .setContentIntent(contentIntent(backendId, sessionId, requestCode))

  /**
   * The tap destination: the app's own launch activity carrying the session.
   *
   * A launcher intent is the only destination that is correct for both a cold
   * start and a warm tap; `FLAG_UPDATE_CURRENT` keeps the extras of the newest
   * tap on the shared pending intent, and the request code is the row identity
   * so two sessions never overwrite each other's payload.
   */
  private fun contentIntent(
    backendId: String,
    sessionId: String,
    requestCode: Int,
  ): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: return null
    launch.putExtra(EXTRA_BACKEND_ID, backendId)
    launch.putExtra(EXTRA_SESSION_ID, sessionId)
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(
      context,
      requestCode,
      launch,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  /**
   * Posts the row. A revoked permission is the one failure worth swallowing
   * here: the chat surface that raised the notification must never see it, and
   * [channelHealth] is how the UI reports the switch is off.
   */
  private fun notifySafely(id: Int, tag: String, builder: NotificationCompat.Builder) {
    try {
      // NotificationManagerCompat orders these (tag, id): the tag is the row's
      // second identity axis, the id its deterministic hash.
      manager.notify(tag, id, builder.build())
    } catch (_: SecurityException) {
      // Notifications are disabled for the app; the row cannot exist.
    }
  }

  private fun startActivity(intent: Intent): Boolean {
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      context.startActivity(intent)
      true
    } catch (_: ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }

  private fun targetOf(intent: Intent): Map<String, Any?>? {
    val backendId = intent.getStringExtra(EXTRA_BACKEND_ID)?.takeIf { it.isNotEmpty() }
      ?: return null
    val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)?.takeIf { it.isNotEmpty() }
      ?: return null
    return mapOf("backendId" to backendId, "sessionId" to sessionId)
  }

  private fun clearTarget(intent: Intent) {
    intent.removeExtra(EXTRA_BACKEND_ID)
    intent.removeExtra(EXTRA_SESSION_ID)
  }

  companion object {
    /** Emitted when a warm tap names a session. */
    const val EVENT_TARGET = "onNotificationTarget"

    /** Notification kind: an approval waits on the user. */
    const val KIND_APPROVAL = "approvalRequested"

    /** Notification kind: a plan review waits on the user. */
    const val KIND_PLAN_REVIEW = "planReviewRequested"

    /** Work state: the session is replying. */
    const val STATE_WORKING = "working"

    /** Work state: the session waits for the user. */
    const val STATE_WAITING = "waiting"

    /** Work state: the turn finished and the row becomes a notice. */
    const val STATE_DONE = "done"

    /** Intent extra naming the host a tapped row belongs to. */
    const val EXTRA_BACKEND_ID = "dsh.hostcore.backendId"

    /** Intent extra naming the session a tapped row belongs to. */
    const val EXTRA_SESSION_ID = "dsh.hostcore.sessionId"
  }
}
