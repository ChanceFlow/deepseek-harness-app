import CoreFoundation
import Foundation

/**
 * Native events exported over OTLP/HTTP, in the same shape the Dart client
 * reports.
 *
 * `enabled == false` initializes nothing: no endpoint, no request — a build
 * with telemetry off sends zero network traffic. The payload is built as a
 * Swift dictionary and serialized by `JSONSerialization`, so the wire format
 * cannot be broken by a hand-written escape; one serial queue keeps exports
 * ordered, and every failure is swallowed because telemetry must never break
 * the app.
 */
final class DshTelemetry {
  private let scopeName = "dsh.host.core"
  private let scopeVersion = "1.0.0"
  private let exportTimeoutSeconds: TimeInterval = 10
  private let queue = DispatchQueue(label: "dsh.otlp")

  private var active = false
  private var endpoint: URL?
  private var resource: [[String: Any]] = []

  func initialize(_ config: TelemetryConfigRecord) {
    guard config.enabled, let url = Self.logsURL(config.endpoint) else {
      active = false
      endpoint = nil
      resource = []
      return
    }
    endpoint = url
    resource = Self.resourceAttributes(config)
    active = true
  }

  func record(name: String, level: String, message: String, attributes: [String: Any]) {
    guard active else {
      return
    }
    guard let endpoint = self.endpoint else {
      return
    }
    let resource = self.resource
    let timeNanos = String(Int64(Date().timeIntervalSince1970 * 1_000_000_000))
    var logRecord: [String: Any] = [
      "timeUnixNano": timeNanos,
      "observedTimeUnixNano": timeNanos,
      "severityNumber": Self.severityNumber(level),
      "severityText": level.trimmingCharacters(in: .whitespaces).uppercased(),
      "body": ["stringValue": message],
      "attributes": attributes.map { Self.attribute($0.key, $0.value) }
    ]
    let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedName.isEmpty {
      logRecord["eventName"] = trimmedName
    }
    let payload: [String: Any] = [
      "resourceLogs": [[
        "resource": ["attributes": resource],
        "scopeLogs": [[
          "scope": ["name": scopeName, "version": scopeVersion],
          "logRecords": [logRecord]
        ]]
      ]]
    ]
    queue.async {
      guard let data = try? JSONSerialization.data(withJSONObject: payload) else {
        return
      }
      var request = URLRequest(url: endpoint)
      request.httpMethod = "POST"
      request.timeoutInterval = self.exportTimeoutSeconds
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = data
      URLSession.shared.dataTask(with: request) { _, _, _ in
        // Export is best-effort: a collector outage is not an app event.
      }.resume()
    }
  }

  func shutdown() {
    active = false
    endpoint = nil
  }

  private static func logsURL(_ raw: String) -> URL? {
    var base = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while base.hasSuffix("/") {
      base.removeLast()
    }
    guard !base.isEmpty else {
      return nil
    }
    let suffix = base.hasSuffix("/v1/logs") ? "" : "/v1/logs"
    return URL(string: base + suffix)
  }

  /// The resource keys the Dart client reports, so native and JS events land in
  /// one service stream. Blank values are omitted rather than sent as "".
  private static func resourceAttributes(_ config: TelemetryConfigRecord) -> [[String: Any]] {
    var attributes: [[String: Any]] = []
    func add(_ key: String, _ value: String?) {
      guard let value, !value.trimmingCharacters(in: .whitespaces).isEmpty else {
        return
      }
      attributes.append(["key": key, "value": ["stringValue": value]])
    }
    add("service.name", config.serviceName)
    add("service.version", config.serviceVersion)
    add("deployment.environment", "dev")
    add("build.number", config.buildNumber)
    add("device.platform", "ios")
    add("source.repo", config.repo)
    add("source.commit", config.commit)
    return attributes
  }

  private static func attribute(_ key: String, _ value: Any) -> [String: Any] {
    let encoded: [String: Any]
    if let number = value as? NSNumber {
      if CFGetTypeID(number) == CFBooleanGetTypeID() {
        encoded = ["boolValue": number.boolValue]
      } else if number.doubleValue == number.doubleValue.rounded() {
        encoded = ["intValue": String(number.int64Value)]
      } else {
        encoded = ["doubleValue": number.doubleValue]
      }
    } else if let string = value as? String {
      encoded = ["stringValue": string]
    } else {
      encoded = ["stringValue": "\(value)"]
    }
    return ["key": key, "value": encoded]
  }

  /// OTel severity number for `level`, matching the Dart mapping; unknown
  /// levels report as INFO rather than being dropped.
  private static func severityNumber(_ level: String) -> Int {
    switch level.trimmingCharacters(in: .whitespaces).lowercased() {
    case "trace":
      return 1
    case "debug":
      return 5
    case "warn", "warning":
      return 13
    case "error":
      return 17
    case "fatal":
      return 21
    default:
      return 9
    }
  }
}
