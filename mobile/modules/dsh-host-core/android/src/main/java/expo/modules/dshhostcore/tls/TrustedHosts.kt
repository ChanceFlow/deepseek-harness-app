package expo.modules.dshhostcore.tls

import java.util.Locale

/**
 * The exact-host rule that the trusted TLS client and its WebSocket sibling
 * enforce.
 *
 * The whole point of this client is that it is *isolated to one host*: it is
 * only reached when the user turned `trustHostCertificate` on for that host,
 * and it must never widen that permission to any other origin. Every layer
 * therefore compares the same normalized name:
 *
 * 1. the URL guard rejects a request whose `host` differs, before connecting;
 * 2. [TrustedHostX509TrustManager] receives the peer host through
 *    `X509ExtendedTrustManager`'s socket/engine overloads and rejects a chain
 *    presented by any other name;
 * 3. the OkHttp `HostnameVerifier` re-checks the same predicate.
 *
 * Normalization is deliberately minimal — case, an IPv6 bracket pair, and the
 * DNS root dot — because anything more (suffix matching, wildcards, trailing
 * subdomains) is how a host pin turns into an arbitrary-host trust.
 */
object TrustedHosts {
  /**
   * Canonical form of a host name, or null when it cannot name a host.
   *
   * `null`, blank, and a bare IPv6 bracket pair carry no host and are refused
   * rather than normalized into one.
   */
  fun normalized(host: String?): String? {
    val trimmed = host?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    var value = trimmed.lowercase(Locale.ROOT)
    if (value.length > 2 && value.startsWith("[") && value.endsWith("]")) {
      value = value.substring(1, value.length - 1)
    }
    if (value.endsWith(".")) value = value.dropLast(1)
    return if (value.isEmpty()) null else value
  }

  /** Whether [requestHost] is exactly the host the caller trusted. */
  fun matches(requestHost: String?, trustedHost: String?): Boolean {
    val request = normalized(requestHost) ?: return false
    val trusted = normalized(trustedHost) ?: return false
    return request == trusted
  }

  /**
   * Whether a URL may go through the trusted client for this host.
   *
   * A URL carrying `user:password@` is refused outright: it is a common way to
   * make a display name look like one host while the connection goes to
   * another, and no dsh host needs URL credentials.
   */
  fun admits(url: String?, trustedHost: String?): Boolean {
    if (!matches(hostOf(url), trustedHost)) return false
    val parsed = runCatching { java.net.URI(url) }.getOrNull() ?: return false
    if (parsed.rawUserInfo != null) return false
    val scheme = parsed.scheme?.lowercase(Locale.ROOT)
    return scheme == "https" || scheme == "http"
  }

  /** Whether a WebSocket URL may go through the trusted client. */
  fun admitsWebSocket(url: String?, trustedHost: String?): Boolean {
    if (!matches(hostOf(url), trustedHost)) return false
    val parsed = runCatching { java.net.URI(url) }.getOrNull() ?: return false
    if (parsed.rawUserInfo != null) return false
    val scheme = parsed.scheme?.lowercase(Locale.ROOT)
    return scheme == "wss" || scheme == "ws"
  }

  /** The host of [url] as `java.net.URI` names it, or null when unparseable. */
  fun hostOf(url: String?): String? =
    runCatching { java.net.URI(url) }.getOrNull()?.host
}
