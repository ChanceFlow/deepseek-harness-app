import AVFoundation
import Foundation

/// A page resource the shell can ask iOS for.
enum DshWebPermission: String {
  case microphone
  case camera

  var mediaType: AVMediaType {
    switch self {
    case .microphone:
      return .audio
    case .camera:
      return .video
    }
  }
}

/// The outcome of one runtime-permission ask.
///
/// `permanentlyDenied` means the system will not prompt again; only the app's
/// settings screen can change the answer. `unavailable` means the platform has
/// no path to a grant at all (screen-time restrictions, a missing capture
/// device, or a non-`notDetermined` status the user cannot influence).
enum DshWebPermissionOutcome: String {
  case granted
  case denied
  case permanentlyDenied = "permanentlyDenied"
  case unavailable
}

/// Serialized camera/microphone asks for the page's `getUserMedia`.
///
/// Android's queue exists to see one system dialog at a time and to remember
/// which asks Android will never re-prompt for. iOS serializes the dialogs
/// itself, but the same one-at-a-time contract is kept here so a page's ask and
/// the module's own `requestWebPermissions` ask cannot interleave, and a status
/// iOS already decided (`denied`) is reported as permanent instead of hanging
/// on a prompt that will never appear.
final class DshWebPermissionRequester {
  static let shared = DshWebPermissionRequester()

  private struct Ask {
    let permissions: [DshWebPermission]
    let callback: (DshWebPermissionOutcome) -> Void
  }

  private let queue = DispatchQueue(label: "com.deepseek.harness.webviewext.permissions")
  private var pending: [Ask] = []
  private var isDraining = false

  /// Ask for the given resources; the callback runs on the main thread once.
  func request(_ permissions: [DshWebPermission], callback: @escaping (DshWebPermissionOutcome) -> Void) {
    queue.async {
      self.pending.append(Ask(permissions: permissions, callback: callback))
      self.drainLocked()
    }
  }

  private func drainLocked() {
    guard !isDraining, !pending.isEmpty else {
      return
    }
    isDraining = true
    let ask = pending.removeFirst()
    resolve(ask.permissions, outcomes: []) { [weak self] outcome in
      guard let self = self else {
        return
      }
      self.queue.async {
        self.isDraining = false
        DispatchQueue.main.async {
          ask.callback(outcome)
        }
        self.drainLocked()
      }
    }
  }

  /// Resolve the ask resource by resource so the system shows one prompt at a time.
  private func resolve(
    _ remaining: [DshWebPermission],
    outcomes: [DshWebPermissionOutcome],
    completion: @escaping (DshWebPermissionOutcome) -> Void
  ) {
    guard let permission = remaining.first else {
      completion(Self.combine(outcomes))
      return
    }
    let rest = Array(remaining.dropFirst())
    requestSingle(permission) { outcome in
      self.resolve(rest, outcomes: outcomes + [outcome], completion: completion)
    }
  }

  private func requestSingle(
    _ permission: DshWebPermission,
    completion: @escaping (DshWebPermissionOutcome) -> Void
  ) {
    switch AVCaptureDevice.authorizationStatus(for: permission.mediaType) {
    case .authorized:
      completion(.granted)
    case .denied:
      // Once the user denies capture, iOS never presents the system dialog again.
      completion(.permanentlyDenied)
    case .restricted:
      completion(.unavailable)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: permission.mediaType) { granted in
        completion(granted ? .granted : .permanentlyDenied)
      }
    @unknown default:
      completion(.unavailable)
    }
  }

  /// Combine per-resource outcomes the way one ask is reported to the page.
  private static func combine(_ outcomes: [DshWebPermissionOutcome]) -> DshWebPermissionOutcome {
    if outcomes.isEmpty {
      return .granted
    }
    if outcomes.allSatisfy({ $0 == .granted }) {
      return .granted
    }
    if outcomes.contains(.unavailable) {
      return .unavailable
    }
    if outcomes.contains(.permanentlyDenied) {
      return .permanentlyDenied
    }
    return .denied
  }
}
