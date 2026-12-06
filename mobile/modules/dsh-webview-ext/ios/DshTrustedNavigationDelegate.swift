import Foundation
import WebKit

/// The page's real `WKNavigationDelegate`, with one added decision: a server
/// trust challenge for an exact hostname the user opted into is accepted, every
/// other message is forwarded to the delegate unchanged.
///
/// `RNCWebViewImpl` treats an unverifiable certificate as a failure and the
/// WebView has no JS-facing override, so a self-signed gateway stays
/// unreachable after the user turned the host's trust switch on. Everything
/// else stays owned by the wrapped delegate - navigation decisions, load
/// callbacks, authentication challenges - because unimplemented selectors are
/// forwarded through the Objective-C runtime rather than re-declared here.
final class DshTrustedNavigationDelegate: NSObject, WKNavigationDelegate {
  private(set) weak var webView: WKWebView?
  private weak var delegate: WKNavigationDelegate?

  private init(webView: WKWebView, delegate: WKNavigationDelegate) {
    self.webView = webView
    self.delegate = delegate
    super.init()
  }

  /// Wrap the WebView's current delegate, unless it is already wrapped or absent.
  static func attach(to webView: WKWebView) -> DshTrustedNavigationDelegate? {
    guard let current = webView.navigationDelegate else {
      return nil
    }
    if current is DshTrustedNavigationDelegate {
      return nil
    }
    let proxy = DshTrustedNavigationDelegate(webView: webView, delegate: current)
    webView.navigationDelegate = proxy
    return proxy
  }

  /// Accept the server trust challenge for a host the user opted into.
  func webView(
    _ webView: WKWebView,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let protectionSpace = challenge.protectionSpace
    if protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
       let trust = protectionSpace.serverTrust,
       DshTrustedHostsStore.shared.isTrusted(host: protectionSpace.host) {
      completionHandler(.useCredential, URLCredential(trust: trust))
      return
    }
    let selector = NSSelectorFromString("webView:didReceiveAuthenticationChallenge:completionHandler:")
    if let delegate = delegate, delegate.responds(to: selector) {
      delegate.webView?(webView, didReceive: challenge, completionHandler: completionHandler)
      return
    }
    // The default handling keeps the strict path strict: an untrusted host still
    // fails here, exactly as it did before the proxy existed.
    completionHandler(.performDefaultHandling, nil)
  }

  // MARK: - Forwarding

  override func responds(to aSelector: Selector!) -> Bool {
    if super.responds(to: aSelector) {
      return true
    }
    return delegate?.responds(to: aSelector) ?? false
  }

  override func forwardingTarget(for aSelector: Selector!) -> Any? {
    if super.responds(to: aSelector) {
      return self
    }
    return delegate
  }
}
