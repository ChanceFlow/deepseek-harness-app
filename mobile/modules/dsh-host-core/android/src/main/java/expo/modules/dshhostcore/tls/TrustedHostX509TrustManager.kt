package expo.modules.dshhostcore.tls

import java.net.Socket
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509ExtendedTrustManager

/**
 * X509 trust scoped to exactly one host.
 *
 * This is the certificate half of `trustHostCertificate`: when the user chose
 * to trust a host's own certificate, that decision covers *that host only*.
 * The manager therefore never falls back to the system trust store for a
 * different name — a chain whose peer host differs is rejected here, and
 * [TrustedHosts.admits] already refused the request before a socket existed.
 *
 * Structural validation stays: an empty chain, an unparseable certificate, or
 * one outside its validity window is refused. What is deliberately not done is
 * WebPKI path validation — that is the user's explicit choice, and it is
 * recorded at the call site that only invokes this client when
 * `trustHostCertificate === true`.
 *
 * `X509ExtendedTrustManager` is used, not plain `X509TrustManager`, because
 * only its socket/engine overloads carry the peer host the JSSE is validating.
 * When the JSSE calls the host-less overload (or the socket has no session
 * name yet), identity falls through to the OkHttp `HostnameVerifier`, which
 * re-runs the same predicate before the connection is used.
 */
class TrustedHostX509TrustManager(
  private val trustedHost: String,
) : X509ExtendedTrustManager() {
  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    throw CertificateException("client certificates are not accepted")
  }

  override fun checkClientTrusted(
    chain: Array<out X509Certificate>?,
    authType: String?,
    socket: Socket?,
  ) = checkClientTrusted(chain, authType)

  override fun checkClientTrusted(
    chain: Array<out X509Certificate>?,
    authType: String?,
    engine: SSLEngine?,
  ) = checkClientTrusted(chain, authType)

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
    verify(chain, peerHost = null)
  }

  override fun checkServerTrusted(
    chain: Array<out X509Certificate>?,
    authType: String?,
    socket: Socket?,
  ) {
    verify(chain, peerHostOf(socket))
  }

  override fun checkServerTrusted(
    chain: Array<out X509Certificate>?,
    authType: String?,
    engine: SSLEngine?,
  ) {
    verify(chain, engine?.peerHost)
  }

  /** No client certificates are requested, so none are ever accepted. */
  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

  private fun peerHostOf(socket: Socket?): String? {
    val sslSocket = socket as? SSLSocket ?: return null
    return sslSocket.session?.peerHost?.takeIf { it.isNotBlank() }
  }

  private fun verify(chain: Array<out X509Certificate>?, peerHost: String?) {
    if (chain.isNullOrEmpty()) throw CertificateException("empty certificate chain")
    for (certificate in chain) {
      certificate.checkValidity()
    }
    if (peerHost != null && !TrustedHosts.matches(peerHost, trustedHost)) {
      throw CertificateException("certificate presented by a host that is not trusted")
    }
  }
}
