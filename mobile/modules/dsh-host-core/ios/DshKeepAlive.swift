import UIKit

/**
 * Holds an iOS background-task assertion so the app keeps a grace window after
 * it leaves the foreground.
 *
 * iOS grants roughly 30 seconds of background execution to an app that asks
 * through `beginBackgroundTask`; that window is what lets an in-flight turn
 * finish its WebSocket exchange and post its notification before the system
 * suspends the process. There is no long-lived equivalent of Android's
 * foreground service — a suspended app cannot keep the socket — so the
 * assertion is renewed by the caller around work in flight, and the expiration
 * handler ends it cleanly.
 */
final class DshKeepAlive {
  private var taskIdentifier: UIBackgroundTaskIdentifier = .invalid

  /// Begins the grace window; answers whether the system granted one. Must run
  /// on the main thread.
  func start() -> Bool {
    end()
    var identifier: UIBackgroundTaskIdentifier = .invalid
    identifier = UIApplication.shared.beginBackgroundTask(withName: "dsh.keepalive") {
      // Expiration runs on the main thread; the app is about to be suspended.
      self.end()
    }
    taskIdentifier = identifier
    return identifier != .invalid
  }

  /// Ends the grace window; safe when none is held.
  func end() {
    let identifier = taskIdentifier
    taskIdentifier = .invalid
    if identifier != .invalid {
      UIApplication.shared.endBackgroundTask(identifier)
    }
  }
}
