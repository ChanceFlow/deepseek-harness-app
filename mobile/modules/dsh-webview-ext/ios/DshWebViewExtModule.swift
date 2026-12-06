import ExpoModulesCore
import UIKit

/// Expo module that owns the shell's WebView policy.
///
/// The Android side hooks the page's native WebView directly; iOS has no view
/// tree hook that runs before the first navigation, so the module wraps the
/// `WKNavigationDelegate` of every mounted `WKWebView` instead. Both platforms
/// expose the same three calls and the same three events.
public class DshWebViewExtModule: Module {
  /// Proxies are weakly referenced by their WebView, so the module keeps them alive.
  private var proxies: [DshTrustedNavigationDelegate] = []

  public func definition() -> ModuleDefinition {
    Name("DshWebViewExt")

    Events("onWebPermissionBlocked", "onDownloadEnqueued", "onDownloadFailed")

    OnCreate {
      self.attachHooksToMountedWebViews()
    }

    // Exact hostnames the user opted into; the native copy is persisted so a
    // restored WebView applies the decision before JS runs again.
    Function("setTrustedHosts") { (hosts: [String]) in
      DshTrustedHostsStore.shared.replace(with: hosts)
      self.attachHooksToMountedWebViews()
    }

    // One ask for the page's microphone/camera; the outcome distinguishes a
    // refusal from the refusal iOS will never prompt about again.
    AsyncFunction("requestWebPermissions") { (resources: [String], promise: Promise) in
      let permissions = try resources.map { raw -> DshWebPermission in
        guard let permission = DshWebPermission(rawValue: raw) else {
          throw InvalidWebPermissionException(raw)
        }
        return permission
      }
      DshWebPermissionRequester.shared.request(permissions) { outcome in
        if outcome == .permanentlyDenied {
          for permission in permissions {
            self.sendEvent("onWebPermissionBlocked", ["resource": permission.rawValue])
          }
        }
        promise.resolve(outcome.rawValue)
      }
    }

    AsyncFunction("attachWebViewHooks") { (promise: Promise) in
      self.attachHooksToMountedWebViews()
      promise.resolve(nil)
    }
  }

  /// Wrap every mounted WKWebView's navigation delegate on the main thread.
  private func attachHooksToMountedWebViews() {
    DispatchQueue.main.async {
      for webView in Self.mountedWebViews() {
        if let proxy = DshTrustedNavigationDelegate.attach(to: webView) {
          self.proxies.append(proxy)
        }
      }
      // A WebView that went away takes its proxy with it; drop the strong copy.
      self.proxies.removeAll { $0.webView == nil }
    }
  }

  private static func mountedWebViews() -> [WKWebView] {
    var webViews: [WKWebView] = []
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene else {
        continue
      }
      for window in windowScene.windows {
        collectWebViews(in: window, into: &webViews)
      }
    }
    return webViews
  }

  private static func collectWebViews(in view: UIView, into webViews: inout [WKWebView]) {
    if let webView = view as? WKWebView {
      webViews.append(webView)
      return
    }
    for subview in view.subviews {
      collectWebViews(in: subview, into: &webViews)
    }
  }
}

private final class InvalidWebPermissionException: Exception {
  private let resource: String

  init(_ resource: String) {
    self.resource = resource
    super.init()
  }

  override var reason: String {
    "Unknown web permission '\(resource)'; expected 'microphone' or 'camera'"
  }
}
