import Foundation
import ExpoModulesCore

/**
 * One trusted WebSocket connection.
 *
 * The task is its own `URLSession` delegate, so it can report the handshake
 * (`didOpenWithProtocol`), the peer's close frame, and the TLS challenge that
 * pins the host. `receive` is a pull loop: each delivered frame schedules the
 * next read until the connection ends.
 */
final class DshWebSocketConnection: NSObject, URLSessionWebSocketDelegate {
  private let socketId: String
  private let trustedHost: String
  private let url: URL
  private let headers: [String: String]
  private let emit: (String, [String: Any?]) -> Void
  private let onEnded: (String) -> Void

  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var ended = false

  init(
    socketId: String,
    trustedHost: String,
    url: URL,
    headers: [String: String],
    emit: @escaping (String, [String: Any?]) -> Void,
    onEnded: @escaping (String) -> Void
  ) {
    self.socketId = socketId
    self.trustedHost = trustedHost
    self.url = url
    self.headers = headers
    self.emit = emit
    self.onEnded = onEnded
    super.init()
  }

  func start() {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.timeoutIntervalForRequest = 30
    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    var urlRequest = URLRequest(url: url)
    for (name, value) in headers {
      urlRequest.setValue(value, forHTTPHeaderField: name)
    }
    let task = session.webSocketTask(with: urlRequest)
    self.session = session
    self.task = task
    task.resume()
    receiveNext()
  }

  func send(_ text: String) throws {
    guard let task else {
      throw DshTrustedException(
        code: "trusted_ws_not_open",
        message: "No open trusted socket with this id."
      )
    }
    task.send(.string(text)) { [weak self] error in
      guard let self, let error else {
        return
      }
      self.emit("onTrustedWsError", ["socketId": self.socketId, "message": error.localizedDescription])
    }
  }

  func close(code: Int?, reason: String?) {
    let closeCode = code.flatMap { URLSessionWebSocketTask.CloseCode(rawValue: $0) } ?? .goingAway
    task?.cancel(with: closeCode, reason: reason?.data(using: .utf8))
    finish()
  }

  private func receiveNext() {
    task?.receive { [weak self] result in
      guard let self else {
        return
      }
      switch result {
      case .success(let message):
        switch message {
        case .string(let text):
          self.emit("onTrustedWsMessage", ["socketId": self.socketId, "data": text])
        case .data(let data):
          let text = String(data: data, encoding: .utf8) ?? ""
          self.emit("onTrustedWsMessage", ["socketId": self.socketId, "data": text])
        @unknown default:
          break
        }
        self.receiveNext()
      case .failure(let error):
        self.emit("onTrustedWsError", ["socketId": self.socketId, "message": error.localizedDescription])
        self.finish()
      }
    }
  }

  private func finish() {
    if ended {
      return
    }
    ended = true
    session?.invalidateAndCancel()
    session = nil
    task = nil
    onEnded(socketId)
  }

  // MARK: - URLSessionWebSocketDelegate

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    emit("onTrustedWsOpen", ["socketId": socketId])
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    let reasonText = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    emit(
      "onTrustedWsClose",
      ["socketId": socketId, "code": closeCode.rawValue, "reason": reasonText]
    )
    finish()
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
 * WebSockets that go through the per-host trusted TLS client.
 *
 * A caller-chosen `socketId` names the connection, and every event carries it:
 * the JS side may hold several hosts at once, and an event that only said
 * "message" could not be routed back. Failures are reported, never retried —
 * reconnection belongs to the client that owns the connection state.
 */
final class DshTrustedWebSockets {
  private let emit: (String, [String: Any]) -> Void
  private let lock = NSLock()
  private var connections: [String: DshWebSocketConnection] = [:]

  init(emit: @escaping (String, [String: Any?]) -> Void) {
    self.emit = emit
  }

  func open(_ request: TrustedWsOpenRecord) throws {
    let socketId = request.socketId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !socketId.isEmpty else {
      throw DshTrustedException(code: "trusted_ws_invalid", message: "A socketId is required.")
    }
    guard let url = URL(string: request.url),
          DshTrustedHosts.admitsWebSocket(url, trustedHost: request.trustedHost) else {
      throw DshTrustedException(
        code: "trusted_ws_refused",
        message: "The socket URL does not name the trusted host."
      )
    }
    let duplicate = withLock { connections[socketId] != nil }
    guard !duplicate else {
      throw DshTrustedException(
        code: "trusted_ws_duplicate",
        message: "A socket with this id is already open."
      )
    }
    let connection = DshWebSocketConnection(
      socketId: socketId,
      trustedHost: request.trustedHost,
      url: url,
      headers: request.headers ?? [:],
      emit: emit,
      onEnded: { [weak self] id in
        self?.remove(id)
      }
    )
    withLock {
      connections[socketId] = connection
    }
    connection.start()
  }

  func send(_ socketId: String, _ data: String) throws {
    guard let connection = withLock({ connections[socketId] }) else {
      throw DshTrustedException(
        code: "trusted_ws_not_open",
        message: "No open trusted socket with this id."
      )
    }
    try connection.send(data)
  }

  func close(_ socketId: String, code: Int?, reason: String?) {
    let connection = withLock { connections.removeValue(forKey: socketId) }
    connection?.close(code: code, reason: reason)
  }

  func closeAll() {
    let open = withLock { Array(connections.values) }
    withLock {
      connections.removeAll()
    }
    for connection in open {
      connection.close(code: 1001, reason: "App destroyed")
    }
  }

  private func remove(_ socketId: String) {
    _ = withLock {
      connections.removeValue(forKey: socketId)
    }
  }

  private func withLock<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }
}
