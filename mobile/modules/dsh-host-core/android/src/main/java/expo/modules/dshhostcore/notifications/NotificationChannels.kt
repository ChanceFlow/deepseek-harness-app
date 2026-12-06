package expo.modules.dshhostcore.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationManagerCompat

/** The app switches that decide whether a posted row is visible and audible. */
data class NotificationHealth(
  val appEnabled: Boolean,
  val replies: Boolean,
  val attention: Boolean,
)

/**
 * Creation and health of the three channels the module owns.
 *
 * The importance ladder is the point of the three ids: a running turn must be
 * silent (`working`, `IMPORTANCE_LOW` with no sound and no vibration), a
 * finished turn may chirp (`turns`, `DEFAULT`), and an approval or plan review
 * is the one thing allowed to heads-up (`pending`, `HIGH`). Android freezes
 * importance at channel creation, so this object only ever creates or renames;
 * it never tries to raise an importance the user lowered.
 */
object NotificationChannels {
  /** Creates the channels, or updates only their name and description. */
  fun createOrUpdate(context: Context, copy: ChannelCopy) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      ?: return
    manager.createNotificationChannel(
      NotificationChannel(
        NotificationIdentity.WORKING_CHANNEL_ID,
        copy.workingName,
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = copy.workingDescription
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      },
    )
    manager.createNotificationChannel(
      NotificationChannel(
        NotificationIdentity.TURNS_CHANNEL_ID,
        copy.turnsName,
        NotificationManager.IMPORTANCE_DEFAULT,
      ).apply {
        description = copy.turnsDescription
      },
    )
    manager.createNotificationChannel(
      NotificationChannel(
        NotificationIdentity.PENDING_CHANNEL_ID,
        copy.pendingName,
        NotificationManager.IMPORTANCE_HIGH,
      ).apply {
        description = copy.pendingDescription
      },
    )
  }

  /**
   * What the OS currently allows.
   *
   * A channel that does not exist yet reports open: the first post creates it
   * at the designed importance, so a missing channel is not a blocked one.
   * Below API 26 there are no channels and the app switch is the whole truth.
   */
  fun health(context: Context): NotificationHealth {
    val appEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
    return NotificationHealth(
      appEnabled = appEnabled,
      replies = channelOpen(context, NotificationIdentity.TURNS_CHANNEL_ID),
      attention = channelOpen(context, NotificationIdentity.PENDING_CHANNEL_ID),
    )
  }

  private fun channelOpen(context: Context, channelId: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      ?: return true
    val channel = manager.getNotificationChannel(channelId) ?: return true
    return channel.importance != NotificationManager.IMPORTANCE_NONE
  }
}
