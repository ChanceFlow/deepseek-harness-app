package expo.modules.dshhostcore.tls

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The exact-host rule is the security boundary of the trusted client: this
 * suite pins the accepted spellings and, more importantly, the near misses
 * that must stay refused (suffixes, userinfo, wrong scheme, blank names).
 */
class TrustedHostsTest {
  @Test
  fun `the same host is admitted regardless of scheme or port`() {
    assertTrue(TrustedHosts.admits("https://10.0.2.2:3080/rpc", "10.0.2.2"))
    assertTrue(TrustedHosts.admits("http://127.0.0.1:3080/health", "127.0.0.1"))
    assertTrue(TrustedHosts.admits("https://host.example/api?x=1", "host.example"))
  }

  @Test
  fun `a different host is refused`() {
    assertFalse(TrustedHosts.admits("https://evil.example/rpc", "host.example"))
    assertFalse(TrustedHosts.admits("https://other.example:3080/rpc", "host.example"))
    assertFalse(TrustedHosts.admits("https://10.0.2.3:3080/rpc", "10.0.2.2"))
  }

  @Test
  fun `a subdomain or suffix never inherits the trust`() {
    assertFalse(TrustedHosts.admits("https://host.example.evil.example/", "host.example"))
    assertFalse(TrustedHosts.admits("https://sub.host.example/", "host.example"))
    assertFalse(TrustedHosts.matches("a.host.example.", "host.example"))
    assertFalse(TrustedHosts.matches("evilhost.example", "host.example"))
  }

  @Test
  fun `userinfo cannot dress one host up as another`() {
    // The URI parser reports evil.example as the host, and the userinfo check
    // refuses the URL even when the host field would have matched.
    assertFalse(TrustedHosts.admits("https://host.example@evil.example/", "host.example"))
    assertFalse(TrustedHosts.admits("https://user:secret@host.example/", "host.example"))
  }

  @Test
  fun `case and the DNS root dot do not change identity`() {
    assertTrue(TrustedHosts.matches("HOST.Example.", "host.example"))
    assertTrue(TrustedHosts.matches("host.example", "HOST.EXAMPLE."))
  }

  @Test
  fun `ipv6 brackets normalize away`() {
    assertTrue(TrustedHosts.matches("[::1]", "::1"))
    assertTrue(TrustedHosts.admits("https://[::1]:3080/", "::1"))
  }

  @Test
  fun `blank names never match`() {
    assertFalse(TrustedHosts.matches(null, null))
    assertFalse(TrustedHosts.matches("", ""))
    assertFalse(TrustedHosts.matches("host", null))
    assertFalse(TrustedHosts.admits("https:///path", "host"))
  }

  @Test
  fun `websocket schemes are ws and wss only`() {
    assertTrue(TrustedHosts.admitsWebSocket("wss://host.example/mux", "host.example"))
    assertTrue(TrustedHosts.admitsWebSocket("ws://10.0.2.2:3080/mux", "10.0.2.2"))
    assertFalse(TrustedHosts.admitsWebSocket("https://host.example/mux", "host.example"))
    assertFalse(TrustedHosts.admitsWebSocket("wss://other.example/mux", "host.example"))
    assertFalse(TrustedHosts.admitsWebSocket("wss://user:secret@host.example/mux", "host.example"))
  }
}
