package expo.modules.dshhostcore.notifications

/**
 * The user-facing text of the three channels this module owns.
 *
 * Android treats a channel id as identity: importance and sound are fixed once
 * the channel exists, and only `name` and `description` can be updated later.
 * The ids therefore never change and the localized copy arrives as data, which
 * is what makes an in-app language switch reach the system settings page
 * without any migration.
 */
data class ChannelCopy(
  val workingName: String,
  val workingDescription: String,
  val turnsName: String,
  val turnsDescription: String,
  val pendingName: String,
  val pendingDescription: String,
) {
  companion object {
    /**
     * English defaults used before the first `initializeNotifications` and by
     * a post that races it. They name the channel's job, never a session.
     */
    val DEFAULT = ChannelCopy(
      workingName = "Working",
      workingDescription = "Silent progress for sessions that are working or waiting.",
      turnsName = "Replies",
      turnsDescription = "A turn finished, failed, or stopped.",
      pendingName = "Needs your input",
      pendingDescription = "An approval or plan review is waiting on you.",
    )
  }
}
