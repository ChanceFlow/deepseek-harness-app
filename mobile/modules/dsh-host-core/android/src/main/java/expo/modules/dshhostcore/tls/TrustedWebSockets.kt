package expo.modules.dshhostcore.tls

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.ConcurrentHashMap

/** One request to open a trusted socket. */
data class TrustedWsOpenRequestModel(
  val socketId: String,
  val url: String,
  val trustedHost: String,
  val headers: Map<String, String>?,
)

/**
 * WebSockets that go through the per-host trusted TLS client.
 *
 * The socket is addressed by a caller-chosen `socketId`, which is what every
 * event carries: the JS side may hold several hosts at once, and an event that
 * only said "message" could not be routed back to its connection. Each socket
 * is built from [TrustedHttpClient.webSocketClient], so it inherits that host's
 * exact-name pin and no-redirect policy.
 *
 * Nothing here retries: a failed socket reports `onTrustedWsError` and is
 * forgotten. Reconnection belongs to the client that owns the connection
 * state, where the backoff and the session handshake live.
 */
class TrustedWebSockets(
  private val client: TrustedHttpClient,
  private val emit: (eventName: String, payload: Map<String, Any?>) -> Unit,
) {
  private val sockets = ConcurrentHashMap<String, WebSocket>()

  /** Opens a socket; events stream through [emit] afterwards. */
  fun open(request: TrustedWsOpenRequestModel) {
    val socketId = request.socketId.trim()
    if (socketId.isEmpty()) {
      throw TrustedTlsException(CODE_INVALID, "A socketId is required.")
    }
    if (!TrustedHosts.admitsWebSocket(request.url, request.trustedHost)) {
      throw TrustedTlsException(CODE_REFUSED, "The socket URL does not name the trusted host.")
    }
    if (sockets.containsKey(socketId)) {
      throw TrustedTlsException(CODE_DUPLICATE, "A socket with this id is already open.")
    }
    val url = request.url.toHttpUrlOrNull()
      ?: throw TrustedTlsException(CODE_INVALID, "The URL is not a valid ws(s) URL.")
    val builder = Request.Builder().url(url)
    for ((name, value) in request.headers.orEmpty()) {
      builder.addHeader(name, value)
    }
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        emit(EVENT_OPEN, mapOf("socketId" to socketId))
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        emit(EVENT_MESSAGE, mapOf("socketId" to socketId, "data" to text))
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        sockets.remove(socketId)
        emit(
          EVENT_ERROR,
          mapOf(
            "socketId" to socketId,
            "message" to (t.message ?: t.javaClass.simpleName),
          ),
        )
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        sockets.remove(socketId)
        emit(
          EVENT_CLOSE,
          mapOf("socketId" to socketId, "code" to code, "reason" to reason),
        )
      }
    }
    sockets[socketId] = client.webSocketClient(request.trustedHost)
      .newWebSocket(builder.build(), listener)
  }

  /** Sends one text frame; a closed socket rejects instead of dropping it. */
  fun send(socketId: String, data: String) {
    val socket = sockets[socketId]
      ?: throw TrustedTlsException(CODE_NOT_OPEN, "No open trusted socket with this id.")
    if (!socket.send(data)) {
      throw TrustedTlsException(CODE_SEND_FAILED, "The socket refused the message.")
    }
  }

  /** Closes one socket; a socket already gone is not an error. */
  fun close(socketId: String, code: Int?, reason: String?) {
    val socket = sockets.remove(socketId) ?: return
    closeQuietly(socket, code ?: CLOSE_NORMAL, reason.orEmpty())
  }

  /** Closes every socket (module teardown, app destroyed). */
  fun closeAll() {
    val open = sockets.values.toList()
    sockets.clear()
    for (socket in open) {
      closeQuietly(socket, CLOSE_GOING_AWAY, "App destroyed")
    }
  }

  private fun closeQuietly(socket: WebSocket, code: Int, reason: String) {
    try {
      socket.close(code, reason)
    } catch (_: IllegalArgumentException) {
      // A reserved close code (1005/1006/1015) cannot be sent on the wire;
      // the socket is already being discarded, so the polite close is skipped.
      socket.cancel()
    }
  }

  companion object {
    /** A socket finished its handshake. */
    const val EVENT_OPEN = "onTrustedWsOpen"

    /** A text frame arrived. */
    const val EVENT_MESSAGE = "onTrustedWsMessage"

    /** The socket failed; it is no longer usable. */
    const val EVENT_ERROR = "onTrustedWsError"

    /** The socket closed, by either peer. */
    const val EVENT_CLOSE = "onTrustedWsClose"

    const val CODE_REFUSED = "trusted_ws_refused"
    const val CODE_INVALID = "trusted_ws_invalid"
    const val CODE_DUPLICATE = "trusted_ws_duplicate"
    const val CODE_NOT_OPEN = "trusted_ws_not_open"
    const val CODE_SEND_FAILED = "trusted_ws_send_failed"

    private const val CLOSE_NORMAL = 1000
    private const val CLOSE_GOING_AWAY = 1001
  }
}
