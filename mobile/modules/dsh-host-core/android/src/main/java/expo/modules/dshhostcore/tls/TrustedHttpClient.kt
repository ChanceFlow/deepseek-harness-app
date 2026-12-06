package expo.modules.dshhostcore.tls

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager

/** One request through the trusted client. */
data class TrustedFetchRequestModel(
  val url: String,
  val method: String,
  val headers: Map<String, String>,
  val body: String?,
  val trustedHost: String,
  val timeoutMs: Long?,
)

/** One response from the trusted client. */
data class TrustedFetchResponseModel(
  val status: Int,
  val headers: Map<String, String>,
  val body: String,
)

/**
 * HTTP over TLS that is isolated to one host at a time.
 *
 * Every client this class builds is keyed by the trusted host and carries that
 * host's exact-name `HostnameVerifier` plus a [TrustedHostX509TrustManager]
 * bound to the same name, so a socket can never present a certificate for, or
 * be verified as, another host. Redirects stay off: a redirect is the one way
 * a correctly-pinned request could otherwise be steered to a different origin.
 *
 * Only callers that observed `trustHostCertificate === true` reach this class;
 * it is not a general-purpose fetch.
 */
class TrustedHttpClient {
  /** One client per trusted host; the pin must not leak between hosts. */
  private val clients = ConcurrentHashMap<String, OkHttpClient>()

  @Throws(TrustedTlsException::class)
  fun fetch(request: TrustedFetchRequestModel): TrustedFetchResponseModel {
    if (!TrustedHosts.admits(request.url, request.trustedHost)) {
      throw TrustedTlsException(
        CODE_HOST_REFUSED,
        "The request URL does not name the trusted host.",
      )
    }
    val method = request.method.trim().uppercase()
    if (!METHOD_PATTERN.matches(method)) {
      throw TrustedTlsException(CODE_FETCH_INVALID, "The HTTP method is not valid.")
    }
    val callTimeout = (request.timeoutMs ?: DEFAULT_TIMEOUT_MS)
      .coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
    val client = clientFor(request.trustedHost)
      .newBuilder()
      .callTimeout(callTimeout, TimeUnit.MILLISECONDS)
      .build()
    val body = if (method == "GET" || method == "HEAD") {
      null
    } else {
      (request.body ?: "").toRequestBody(JSON_MEDIA_TYPE)
    }
    val builder = Request.Builder().url(requireUrl(request.url)).method(method, body)
    for ((name, value) in request.headers) {
      builder.addHeader(name, value)
    }
    client.newCall(builder.build()).execute().use { response ->
      return TrustedFetchResponseModel(
        status = response.code,
        headers = response.headers.toMultimap().mapValues { it.value.joinToString(", ") },
        body = readBody(response),
      )
    }
  }

  /**
   * A client for one WebSocket connection.
   *
   * Idle read timeouts are disabled (a long-lived socket is the point), and a
   * 20 s ping keeps NAT state alive without the caller having to.
   */
  fun webSocketClient(trustedHost: String): OkHttpClient =
    clientFor(trustedHost)
      .newBuilder()
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .callTimeout(0, TimeUnit.MILLISECONDS)
      .pingInterval(20, TimeUnit.SECONDS)
      .build()

  private fun clientFor(trustedHost: String): OkHttpClient {
    val key = TrustedHosts.normalized(trustedHost) ?: trustedHost
    return clients.getOrPut(key) { build(trustedHost) }
  }

  private fun build(trustedHost: String): OkHttpClient {
    val trustManager = TrustedHostX509TrustManager(trustedHost)
    val sslContext = SSLContext.getInstance("TLS").apply {
      init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
    }
    return OkHttpClient.Builder()
      .sslSocketFactory(sslContext.socketFactory, trustManager)
      .hostnameVerifier { hostname, _ -> TrustedHosts.matches(hostname, trustedHost) }
      .followRedirects(false)
      .followSslRedirects(false)
      .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      .readTimeout(DEFAULT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      .writeTimeout(DEFAULT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
      .build()
  }

  private fun requireUrl(raw: String): HttpUrl =
    raw.toHttpUrlOrNull()
      ?: throw TrustedTlsException(CODE_FETCH_INVALID, "The URL is not a valid http(s) URL.")

  /**
   * Reads at most [MAX_RESPONSE_BYTES] of the response so a hostile or broken
   * endpoint cannot exhaust the app's heap; the truncation is silent because
   * the body is decoded as text and the caller owns its own framing.
   */
  private fun readBody(response: Response): String {
    val source = response.body?.source() ?: return ""
    val buffer = Buffer()
    val read = source.read(buffer, MAX_RESPONSE_BYTES)
    if (read <= 0L) return ""
    return String(buffer.readByteArray(read), Charsets.UTF_8)
  }

  companion object {
    const val CODE_HOST_REFUSED = "trusted_host_refused"
    const val CODE_FETCH_INVALID = "trusted_fetch_invalid"

    private val METHOD_PATTERN = Regex("^[A-Z]+$")
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    private const val DEFAULT_TIMEOUT_MS = 30_000L
    private const val MIN_TIMEOUT_MS = 1_000L
    private const val MAX_TIMEOUT_MS = 120_000L
    private const val CONNECT_TIMEOUT_MS = 15_000L
    private const val MAX_RESPONSE_BYTES = 8L * 1024 * 1024
  }
}
