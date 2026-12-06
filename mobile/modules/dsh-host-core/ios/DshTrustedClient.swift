import Foundation
import ExpoModulesCore

/// A refusal from the trusted-TLS client, with a stable code the caller can
/// branch on (`trusted_host_refused`, `trusted_fetch_invalid`, ...).
final class DshTrustedException: Exception {
  init(code: String, message: String) {
    super.init(name: "TrustedTls", description: message, code: code)
  }
}

/// `startKeepAlive` was refused; the caller shows its own notice.
final class DshStartRefusedException: Exception {
  init(message: String) {
    super.init(name: "KeepAlive", description: message, code: "start_refused")
  }
}

/**
 * The TLS policy shared by the trusted data and WebSocket tasks.
 *
 * The user opted into trusting one host's certificate; that decision covers
 * the *named host only*. A challenge from any other name is cancelled here,
 * before any credential is offered, and [DshTrustedHosts.admits] already
 * refused a URL naming another origin. Redirects are never followed for the
 * same reason: a redirect is the way a correctly-pinned request could
 * otherwise be steered to a different host.
 */
enum DshTrustedTls {
  static func handle(
    _ challenge: URLAuthenticationChallenge,
    trustedHost: String,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard DshTrustedHosts.matches(challenge.protectionSpace.host, trustedHost) else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let serverTrust = challenge.protectionSpace.serverTrust else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    // Path validation against the system trust store is deliberately skipped:
    // the host was pinned by name above, and this is the user's explicit
    // `trustHostCertificate` decision for that one host.
    completionHandler(.useCredential, URLCredential(trust: serverTrust))
  }
}

/// The session delegate of every trusted request: exact-host trust, and no
/// redirects.
final class DshTrustedSessionDelegate: NSObject, URLSessionTaskDelegate {
  private let trustedHost: String

  init(trustedHost: String) {
    self.trustedHost = trustedHost
    super.init()
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    DshTrustedTls.handle(challenge, trustedHost: trustedHost, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    DshTrustedTls.handle(challenge, trustedHost: trustedHost, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

/**
 * HTTP over TLS that is isolated to one host at a time.
 *
 * Each call builds its own ephemeral session with a delegate bound to the
 * trusted host, so no cookie, cache or credential can leak from a previous
 * host. The call blocks on a semaphore: Expo already runs an `AsyncFunction`
 * off the JS thread, and the answer is one response body.
 */
enum DshTrustedClient {
  private static let maxResponseBytes = 8 * 1024 * 1024
  private static let defaultTimeoutMs: Double = 30_000

  static func fetch(_ request: TrustedFetchRequestRecord) throws -> [String: Any] {
    guard let url = URL(string: request.url),
          DshTrustedHosts.admits(url, trustedHost: request.trustedHost) else {
      throw DshTrustedException(
        code: "trusted_host_refused",
        message: "The request URL does not name the trusted host."
      )
    }
    let method = request.method.trimmingCharacters(in: .whitespaces).uppercased()
    guard !method.isEmpty,
          method.range(of: "^[A-Z]+$", options: .regularExpression) != nil else {
      throw DshTrustedException(code: "trusted_fetch_invalid", message: "The HTTP method is not valid.")
    }
    let timeoutSeconds = max(1.0, min(120.0, (request.timeoutMs ?? defaultTimeoutMs) / 1000.0))

    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = timeoutSeconds
    configuration.timeoutIntervalForResource = timeoutSeconds
    configuration.httpShouldSetCookies = false
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData

    let delegate = DshTrustedSessionDelegate(trustedHost: request.trustedHost)
    let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)

    var urlRequest = URLRequest(url: url)
    urlRequest.httpMethod = method
    urlRequest.timeoutInterval = timeoutSeconds
    for (name, value) in request.headers ?? [:] {
      urlRequest.setValue(value, forHTTPHeaderField: name)
    }
    if method != "GET" && method != "HEAD" {
      urlRequest.httpBody = (request.body ?? "").data(using: .utf8)
      if urlRequest.value(forHTTPHeaderField: "Content-Type") == nil {
        urlRequest.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
      }
    }

    let semaphore = DispatchSemaphore(value: 0)
    var status = 0
    var headers: [String: String] = [:]
    var bodyText = ""
    var failure: Error?

    let task = session.dataTask(with: urlRequest) { data, response, error in
      failure = error
      if let http = response as? HTTPURLResponse {
        status = http.statusCode
        for (key, value) in http.allHeaderFields {
          headers["\(key)"] = "\(value)"
        }
      }
      if let data {
        let capped = data.count > maxResponseBytes ? data.prefix(maxResponseBytes) : data
        bodyText = String(data: capped, encoding: .utf8) ?? ""
      }
      semaphore.signal()
    }
    task.resume()
    let waitResult = semaphore.wait(timeout: .now() + timeoutSeconds + 5)
    session.invalidateAndCancel()

    if waitResult == .timedOut {
      throw DshTrustedException(
        code: "trusted_fetch_timeout",
        message: "The request did not complete in time."
      )
    }
    if let failure {
      throw DshTrustedException(
        code: "trusted_fetch_failed",
        message: failure.localizedDescription
      )
    }
    return ["status": status, "headers": headers, "body": bodyText]
  }
}
