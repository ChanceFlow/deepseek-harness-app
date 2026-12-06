import Foundation

/// The exact hostnames whose certificate the page may trust.
///
/// The user's opt-in is per backend, so the rule is exact-host: a
/// `.example.com` entry never covers `a.example.com`, and every host that was
/// not explicitly listed stays strict. Values are normalized to a lowercased
/// hostname, so a full URL and the bare host a WebView reports compare equal.
///
/// The decision is mirrored into `UserDefaults` because a WebView restored by
/// the app asks for its server trust decision before the JS layer had a chance
/// to call `setTrustedHosts` again.
final class DshTrustedHostsStore {
  static let shared = DshTrustedHostsStore()

  private let lock = NSLock()
  private let defaults: UserDefaults
  private let storageKey = "dsh.webview-ext.trusted-hosts"
  private var hosts: Set<String> = []

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    let stored = defaults.stringArray(forKey: storageKey) ?? []
    self.hosts = Set(stored.compactMap(Self.normalize))
  }

  /// Replace the trusted set and persist it.
  func replace(with rawHosts: [String]) {
    let normalized = Set(rawHosts.compactMap(Self.normalize))
    lock.lock()
    hosts = normalized
    lock.unlock()
    defaults.set(Array(normalized).sorted(), forKey: storageKey)
  }

  /// Whether the exact hostname is in the current trusted set.
  func isTrusted(host: String?) -> Bool {
    guard let host = host?.lowercased(), !host.isEmpty else {
      return false
    }
    lock.lock()
    defer { lock.unlock() }
    return hosts.contains(host)
  }

  /// Reduce user/JS input to the hostname it names, or nil when it names none.
  static func normalize(_ raw: String) -> String? {
    let trimmed = raw
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !trimmed.isEmpty else {
      return nil
    }
    let urlString = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
    guard let host = URLComponents(string: urlString)?.host?.lowercased(), !host.isEmpty else {
      return nil
    }
    return host
  }
}
