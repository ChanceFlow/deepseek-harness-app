import Foundation

/**
 * Deterministic notification identity for a session's rows.
 *
 * Android addresses a row by the `(id, tag)` pair; iOS has one string
 * `UNNotificationRequest` identifier, so it carries the tag verbatim. The two
 * tags must stay identical to the Android side and to the Flutter client's
 * `notification_key.dart`, which is what makes the working → done promotion a
 * replacement rather than a second row.
 */
enum DshNotificationIdentity {
  /// The silent channel hosting ongoing work rows (Android channel id).
  static let workingChannelId = "working"

  /// The new-reply channel a completion notice rides.
  static let turnsChannelId = "turns"

  /// The channel for interactions that wait on the user.
  static let pendingChannelId = "pending"

  static func workingTag(_ backendId: String, _ sessionId: String) -> String {
    "\(backendId)/\(sessionId)"
  }

  static func pendingTag(_ backendId: String, _ sessionId: String) -> String {
    workingTag(backendId, sessionId) + "/pending"
  }
}
