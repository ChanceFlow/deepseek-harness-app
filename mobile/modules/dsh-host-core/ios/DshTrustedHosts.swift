import Foundation

/**
 * The exact-host rule shared by the trusted HTTP client and its WebSocket
 * sibling.
 *
 * The client exists to honour a per-host `trustHostCertificate` decision, so
 * the decision must never widen to another origin: the URL guard refuses a
 * foreign host before a request is made, and the `URLSession` delegate accepts
 * the server trust only when `protectionSpace.host` is exactly that name.
 * Normalization is deliberately minimal (case, the DNS root dot, IPv6
 * brackets); suffix or subdomain matching is how a pin becomes arbitrary trust.
 */
enum DshTrustedHosts {
  static func normalized(_ host: String?) -> String? {
    guard var value = host?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
      return nil
    }
    value = value.lowercased()
    if value.count > 2, value.hasPrefix("["), value.hasSuffix("]") {
      value = String(value.dropFirst().dropLast())
    }
    if value.hasSuffix(".") {
      value = String(value.dropLast())
    }
    return value.isEmpty ? nil : value
  }

  static func matches(_ requestHost: String?, _ trustedHost: String?) -> Bool {
    guard let request = normalized(requestHost), let trusted = normalized(trustedHost) else {
      return false
    }
    return request == trusted
  }

  /// Whether [url] is an http(s) URL for exactly the trusted host.
  static func admits(_ url: URL?, trustedHost: String?) -> Bool {
    guard let url, matches(url.host, trustedHost) else {
      return false
    }
    // A URL carrying credentials is refused outright: it is a common way to
    // make one host look like another, and no dsh host needs URL credentials.
    guard url.user == nil, url.password == nil else {
      return false
    }
    guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
      return false
    }
    return true
  }

  /// Whether [url] is a ws(s) URL for exactly the trusted host.
  static func admitsWebSocket(_ url: URL?, trustedHost: String?) -> Bool {
    guard let url, matches(url.host, trustedHost) else {
      return false
    }
    guard url.user == nil, url.password == nil else {
      return false
    }
    guard let scheme = url.scheme?.lowercased(), scheme == "wss" || scheme == "ws" else {
      return false
    }
    return true
  }
}
