package expo.modules.dshhostcore.telemetry

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The hand-written OTLP payload is the one place native telemetry could send
 * malformed JSON; the checks here pin the shape a collector must accept.
 */
class OtlpJsonTest {
  @Test
  fun `severity follows the Dart mapping`() {
    assertEquals(9, OtlpJson.severityNumber("info"))
    assertEquals(13, OtlpJson.severityNumber("warn"))
    assertEquals(17, OtlpJson.severityNumber("ERROR"))
    assertEquals(21, OtlpJson.severityNumber("fatal"))
    assertEquals(5, OtlpJson.severityNumber("debug"))
    assertEquals(9, OtlpJson.severityNumber("custom"))
    assertEquals("WARN", OtlpJson.severityText("warn"))
  }

  @Test
  fun `json escaping covers quotes, backslashes and controls`() {
    assertEquals("a\\\"b", OtlpJson.escape("a\"b"))
    assertEquals("a\\\\b", OtlpJson.escape("a\\b"))
    assertEquals("line\\nnext", OtlpJson.escape("line\nnext"))
    assertEquals("tab\\there", OtlpJson.escape("tab\there"))
    assertEquals("\\u0001", OtlpJson.escape("\u0001"))
  }

  @Test
  fun `payload carries resource, scope, body and typed attributes`() {
    val payload = OtlpJson.payload(
      resourceAttributes = mapOf("service.name" to "dsh-mobile"),
      body = "turn finished",
      severityNumber = 9,
      severityText = "INFO",
      eventName = "turn.finished",
      attributes = mapOf(
        "count" to 42,
        "ratio" to 1.5,
        "ok" to true,
        "label" to "s-1",
      ),
      timeUnixNano = 1_700_000_000_000_000_000L,
    )
    assertTrue(payload.startsWith("{\"resourceLogs\":[{"))
    assertTrue(payload.contains("\"key\":\"service.name\",\"value\":{\"stringValue\":\"dsh-mobile\"}"))
    assertTrue(payload.contains("\"severityNumber\":9"))
    assertTrue(payload.contains("\"severityText\":\"INFO\""))
    assertTrue(payload.contains("\"eventName\":\"turn.finished\""))
    assertTrue(payload.contains("\"body\":{\"stringValue\":\"turn finished\"}"))
    assertTrue(payload.contains("\"intValue\":\"42\""))
    assertTrue(payload.contains("\"doubleValue\":1.5"))
    assertTrue(payload.contains("\"boolValue\":true"))
    assertTrue(payload.endsWith("}]}]}]}"))
    // Balanced enough for a structural sanity check: no unescaped newline.
    assertFalse(payload.contains("\n"))
  }

  @Test
  fun `an unnamed event omits eventName`() {
    val payload = OtlpJson.payload(
      resourceAttributes = emptyMap(),
      body = "message",
      severityNumber = 9,
      severityText = "INFO",
      eventName = null,
      attributes = emptyMap(),
      timeUnixNano = 1L,
    )
    assertFalse(payload.contains("\"eventName\""))
    assertTrue(payload.contains("\"attributes\":[]"))
  }
}
