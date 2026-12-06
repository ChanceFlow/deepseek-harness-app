import Foundation
import UIKit
import UserNotifications
import ExpoModulesCore

/**
 * The system-notification center: two deterministic rows per session, the tap
 * that points back at a session, and the authorization state.
 *
 * The rows are the Android module's, expressed with the iOS APIs: a silent
 * ongoing row while a session works, replaced under the same identifier by a
 * completion notice when the turn ends, plus a separate row for an approval or
 * plan review. iOS has no channel importance ladder and no non-dismissible
 * notification, so `working` rows are silent and grouped by
 * `threadIdentifier`; the promotion is still a replacement, which is what the
 * user sees as one row turning into news.
 *
 * Taps carry `backendId` and `sessionId` in `userInfo`. A tap that arrives
 * before JS booted is stored and answered once by `initialize`; a tap that
 * arrives afterwards emits `onNotificationTarget` directly. That split is what
 * makes a cold launch navigate exactly once.
 */
final class DshNotifications: NSObject, UNUserNotificationCenterDelegate {
  private enum Keys {
    static let pendingTarget = "dsh.hostcore.pendingTarget"
    static let backendId = "backendId"
    static let sessionId = "sessionId"
  }

  private let emit: (String, [String: Any?]) -> Void
  private let defaults = UserDefaults.standard
  private var initialized = false
  private var coldStartResolved = false
  private var coldStartTarget: [String: Any]?

  init(emit: @escaping (String, [String: Any?]) -> Void) {
    self.emit = emit
    super.init()
  }

  /**
   * Installs the notification delegate and reads a stored launch target once.
   *
   * Called from module creation, before JS asks: the delegate should be set as
   * early as possible so a cold-launch tap is delivered to it, and the stored
   * target is the fallback when the response arrives before JS could listen.
   */
  func captureColdStartTarget() {
    if coldStartResolved {
      return
    }
    coldStartResolved = true
    UNUserNotificationCenter.current().delegate = self
    coldStartTarget = readStoredTarget()
  }

  /** Applies the locale copy (iOS has no named channels to rename) and
   *  answers the launch target, or nil when this launch was not a tap. */
  func initialize(locale: NotificationLocaleRecord) -> [String: Any]? {
    initialized = true
    captureColdStartTarget()
    let target = coldStartTarget
    coldStartTarget = nil
    return target
  }

  func updateLocale(locale: NotificationLocaleRecord) {
    // iOS names no channels: the row text itself is localized at post time.
  }

  func requestPermission(promise: Promise) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) {
      granted, error in
      if let error {
        promise.reject("notification_permission_failed", error.localizedDescription)
        return
      }
      promise.resolve(granted)
    }
  }

  func channelHealth(promise: Promise) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      let enabled = Self.isAuthorized(settings.authorizationStatus)
      // iOS has one app-wide switch; both channel answers follow it.
      promise.resolve([
        "appEnabled": enabled,
        "replies": enabled,
        "attention": enabled
      ])
    }
  }

  func openNotificationSettings(channelId: String?, promise: Promise) {
    open(urlString: UIApplication.openNotificationSettingsURLString, promise: promise)
  }

  func openAppSettings(promise: Promise) {
    open(urlString: UIApplication.openSettingsURLString, promise: promise)
  }

  /** Posts a turn completion (turns row) or an interaction (pending row). */
  func post(request: NotificationPostRecord) {
    let needsAttention = request.kind == Kind.approval || request.kind == Kind.planReview
    let identifier = needsAttention
      ? DshNotificationIdentity.pendingTag(request.backendId, request.sessionId)
      : DshNotificationIdentity.workingTag(request.backendId, request.sessionId)
    let content = content(
      backendId: request.backendId,
      sessionId: request.sessionId,
      title: request.title,
      body: request.body,
      silent: false
    )
    replace(identifier: identifier, content: content)
  }

  /**
   * Arms, updates or promotes the session's ongoing row.
   *
   * `working`/`waiting` are the same silent row; `done` replaces it with a
   * dismissible completion notice under the same identifier, so the promotion
   * never stacks a second row.
   */
  func showWork(request: WorkNotificationRecord) {
    let done = request.state == WorkState.done
    let identifier = DshNotificationIdentity.workingTag(request.backendId, request.sessionId)
    let content = content(
      backendId: request.backendId,
      sessionId: request.sessionId,
      title: request.title,
      body: request.body,
      silent: !done
    )
    replace(identifier: identifier, content: content)
  }

  func cancelWork(backendId: String, sessionId: String) {
    remove(identifier: DshNotificationIdentity.workingTag(backendId, sessionId))
  }

  func cancelPending(backendId: String, sessionId: String) {
    remove(identifier: DshNotificationIdentity.pendingTag(backendId, sessionId))
  }

  // MARK: - UNUserNotificationCenterDelegate

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let userInfo = response.notification.request.content.userInfo
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
          let backendId = userInfo[Keys.backendId] as? String,
          let sessionId = userInfo[Keys.sessionId] as? String else {
      completionHandler()
      return
    }
    let target: [String: Any] = [Keys.backendId: backendId, Keys.sessionId: sessionId]
    if initialized {
      emit("onNotificationTarget", [Keys.backendId: backendId, Keys.sessionId: sessionId])
    } else {
      // JS has not booted yet: the stored target is answered by `initialize`.
      store(target: target)
    }
    completionHandler()
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  // MARK: - Row helpers

  private func content(
    backendId: String,
    sessionId: String,
    title: String,
    body: String,
    silent: Bool
  ) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = silent ? nil : UNNotificationSound.default
    // Grouping keeps one host's rows together in Notification Center, the
    // same way the Android side groups by `host:<backendId>`.
    content.threadIdentifier = "host:\(backendId)"
    content.userInfo = [Keys.backendId: backendId, Keys.sessionId: sessionId]
    return content
  }

  private func replace(identifier: String, content: UNMutableNotificationContent) {
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: [identifier])
    center.removePendingNotificationRequests(withIdentifiers: [identifier])
    let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
    center.add(request) { _ in
      // Delivery failures are not an app event; health reports the switch.
    }
  }

  private func remove(identifier: String) {
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: [identifier])
    center.removePendingNotificationRequests(withIdentifiers: [identifier])
  }

  private func store(target: [String: Any]) {
    guard let backendId = target[Keys.backendId] as? String,
          let sessionId = target[Keys.sessionId] as? String else {
      return
    }
    defaults.set(
      [Keys.backendId: backendId, Keys.sessionId: sessionId],
      forKey: Keys.pendingTarget
    )
  }

  private func readStoredTarget() -> [String: Any]? {
    guard let stored = defaults.dictionary(forKey: Keys.pendingTarget) as? [String: String],
          let backendId = stored[Keys.backendId],
          let sessionId = stored[Keys.sessionId] else {
      return nil
    }
    defaults.removeObject(forKey: Keys.pendingTarget)
    return [Keys.backendId: backendId, Keys.sessionId: sessionId]
  }

  private func open(urlString: String, promise: Promise) {
    guard let url = URL(string: urlString) else {
      promise.resolve(false)
      return
    }
    UIApplication.shared.open(url, options: [:]) { opened in
      promise.resolve(opened)
    }
  }

  private static func isAuthorized(_ status: UNAuthorizationStatus) -> Bool {
    switch status {
    case .authorized, .provisional, .ephemeral:
      return true
    default:
      return false
    }
  }

  private enum Kind {
    static let approval = "approvalRequested"
    static let planReview = "planReviewRequested"
  }

  private enum WorkState {
    static let done = "done"
  }
}
