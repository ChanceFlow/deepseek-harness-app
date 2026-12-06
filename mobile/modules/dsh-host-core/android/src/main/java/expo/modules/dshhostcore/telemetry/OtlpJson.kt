package expo.modules.dshhostcore.telemetry

/**
 * The OTLP/HTTP JSON body for one log record.
 *
 * The Flutter client reports through `DebugTelemetry`: a log record whose
 * `severityText` is the upper-cased level and, for a named event, whose
 * `eventName` carries the name. This encoder writes the same shape so native
 * events land in the same SigNoz stream as Dart ones, with the same resource
 * keys (`service.name`, `source.commit`, …) that the dashboards group by.
 *
 * The payload is built by hand instead of through the OpenTelemetry Android
 * SDK. The module only emits logs; the `io.opentelemetry.android` artifact is
 * an alpha BOM that drags in RUM/session instrumentation and pins its own
 * OTel API generation, while this module must stay a thin, conflict-free
 * library in the app's dependency graph. The wire format below is the stable
 * OTLP 1.x JSON contract, and `enabled == false` never builds a client at all.
 */
object OtlpJson {
  /** Scope name of the native emitter; distinct from the Dart service name. */
  private const val SCOPE_NAME = "dsh.host.core"

  private const val SCOPE_VERSION = "1.0.0"

  /** The JSON body for one log record of [payload]. */
  fun payload(
    resourceAttributes: Map<String, String>,
    body: String,
    severityNumber: Int,
    severityText: String,
    eventName: String?,
    attributes: Map<String, Any?>,
    timeUnixNano: Long,
  ): String {
    val resource = resourceAttributes.entries.joinToString(",") { (key, value) ->
      attribute(key, value)
    }
    val fields = StringBuilder()
    fields.append("\"timeUnixNano\":\"").append(timeUnixNano).append("\",")
    fields.append("\"observedTimeUnixNano\":\"").append(timeUnixNano).append("\",")
    fields.append("\"severityNumber\":").append(severityNumber).append(",")
    fields.append("\"severityText\":").append(string(severityText)).append(",")
    if (!eventName.isNullOrBlank()) {
      fields.append("\"eventName\":").append(string(eventName)).append(",")
    }
    fields.append("\"body\":{\"stringValue\":").append(string(body)).append("},")
    fields.append("\"attributes\":[")
    fields.append(
      attributes.entries.joinToString(",") { (key, value) -> attribute(key, value) },
    )
    fields.append("]")
    return buildString {
      append("{\"resourceLogs\":[{")
      append("\"resource\":{\"attributes\":[").append(resource).append("]},")
      append("\"scopeLogs\":[{")
      append("\"scope\":{\"name\":").append(string(SCOPE_NAME))
      append(",\"version\":").append(string(SCOPE_VERSION)).append("},")
      append("\"logRecords\":[{").append(fields).append("}]")
      append("}]")
      append("}]}")
    }
  }

  /**
   * OTel severity number for [level], matching the Flutter client's mapping:
   * unknown levels report as INFO rather than being dropped.
   */
  fun severityNumber(level: String): Int = when (level.trim().lowercase()) {
    "trace" -> 1
    "debug" -> 5
    "warn", "warning" -> 13
    "error" -> 17
    "fatal" -> 21
    else -> 9
  }

  /** The recorded `severityText`: the level upper-cased, as Dart emits it. */
  fun severityText(level: String): String = level.trim().uppercase()

  /** A JSON string literal around [value]. */
  fun string(value: String): String = "\"" + escape(value) + "\""

  /** JSON string escaping: quotes, backslashes and the control range. */
  fun escape(value: String): String {
    val out = StringBuilder(value.length + 8)
    for (char in value) {
      when (char) {
        '"' -> out.append("\\\"")
        '\\' -> out.append("\\\\")
        '\n' -> out.append("\\n")
        '\r' -> out.append("\\r")
        '\t' -> out.append("\\t")
        else -> if (char.code < 0x20) {
          out.append("\\u").append(char.code.toString(16).padStart(4, '0'))
        } else {
          out.append(char)
        }
      }
    }
    return out.toString()
  }

  private fun attribute(key: String, value: Any?): String =
    "{\"key\":" + string(key) + ",\"value\":" + attributeValue(value) + "}"

  /**
   * One OTLP `AnyValue`.
   *
   * Integers travel as `intValue` strings because OTLP JSON serializes 64-bit
   * integers as strings; doubles stay numbers and booleans stay booleans.
   */
  private fun attributeValue(value: Any?): String = when (value) {
    null -> "{\"stringValue\":\"\"}"
    is Boolean -> "{\"boolValue\":$value}"
    is Byte, is Short, is Int, is Long -> "{\"intValue\":\"$value\"}"
    is Float, is Double -> "{\"doubleValue\":$value}"
    else -> "{\"stringValue\":" + string(value.toString()) + "}"
  }
}
