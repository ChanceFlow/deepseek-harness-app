package expo.modules.dshhostcore.diagnostics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The trace parser decides which bytes of a shared ANR dump belong to this
 * app: a block of another process must contribute nothing, a dump without
 * blocks keeps its bounded head, and every cut states itself once.
 */
class ExitTraceParserTest {
  private val packageName = "com.example.dsh"

  private val twoBlocks = listOf(
    "----- pid 4242 at 2026-12-06 01:00:00 -----",
    "Cmd line: $packageName",
    "main: waiting",
    "",
    "----- end 4242 -----",
    "----- pid 9999 at 2026-12-06 01:00:01 -----",
    "Cmd line: $packageName:sandboxed_process0",
    "renderer: gone",
    "",
    "----- end 9999 -----",
    "",
  ).joinToString("\n")

  @Test
  fun `only the block of the requested pid is kept`() {
    val trace = ExitTraceParser.formatTrace(twoBlocks, 4242, packageName, false)
    assertTrue(trace!!.contains("main: waiting"))
    assertTrue(trace.contains("----- pid 4242"))
    assertTrue(!trace.contains("renderer: gone"))
  }

  @Test
  fun `a dump with only foreign blocks contributes no trace`() {
    val foreign = listOf(
      "----- pid 7 at 2026-12-06 01:00:00 -----",
      "Cmd line: com.other.app",
      "foreign: running",
      "",
      "----- end 7 -----",
      "",
    ).joinToString("\n")
    assertNull(ExitTraceParser.formatTrace(foreign, 8, packageName, false))
  }

  @Test
  fun `a requested pid keeps its block beside the package block`() {
    // The module only asks for a record it already attributed to this process,
    // so the renderer's pid is not requested in production; when it is, the
    // parser answers with that pid's block plus the block whose `Cmd line:`
    // names the package.
    val trace = ExitTraceParser.formatTrace(twoBlocks, 9999, packageName, false)
    assertNotNull(trace)
    assertTrue(trace!!.contains("renderer: gone"))
    assertTrue(trace.contains("main: waiting"))
  }

  @Test
  fun `a block is ours when its command line names the package`() {
    val text = listOf(
      "----- pid 7 at 2026-12-06 01:00:00 -----",
      "Cmd line: $packageName",
      "signal 11",
      "----- end 7 -----",
      "",
    ).joinToString("\n")
    // The record's pid differs, but the block's Cmd line names our process.
    val trace = ExitTraceParser.formatTrace(text, 8, packageName, false)
    assertEquals("----- pid 7 at 2026-12-06 01:00:00 -----\nCmd line: $packageName\nsignal 11\n----- end 7 -----", trace)
  }

  @Test
  fun `a dump without block headers keeps its bounded head`() {
    assertEquals("single line dump", ExitTraceParser.formatTrace("single line dump", 42, packageName, false))
    assertNull(ExitTraceParser.formatTrace("   \n  ", 42, packageName, false))
    assertNull(ExitTraceParser.formatTrace("", 42, packageName, false))
  }

  @Test
  fun `a stream cut at the cap states the truncation once`() {
    val trace = ExitTraceParser.formatTrace("text", 42, packageName, true)
    assertEquals("text\n${ExitTraceParser.TRUNCATION_MARKER}", trace)
  }

  @Test
  fun `kept text is capped at 64 KiB and marked`() {
    val oversized = "x".repeat(ExitTraceParser.MAX_TRACE_BYTES + 1024)
    val trace = ExitTraceParser.formatTrace(oversized, 42, packageName, false)!!
    assertEquals(
      ExitTraceParser.MAX_TRACE_BYTES + 1 + ExitTraceParser.TRUNCATION_MARKER.length,
      trace.length,
    )
    assertEquals("x".repeat(ExitTraceParser.MAX_TRACE_BYTES), trace.substringBefore('\n'))
    assertTrue(trace.endsWith(ExitTraceParser.TRUNCATION_MARKER))
  }

  @Test
  fun `crlf dumps parse like lf dumps`() {
    val text = twoBlocks.replace("\n", "\r\n")
    val blocks = ExitTraceParser.parseBlocks(text)
    assertEquals(2, blocks.size)
    assertEquals(4242, blocks[0].first)
    assertEquals(9999, blocks[1].first)
  }
}
