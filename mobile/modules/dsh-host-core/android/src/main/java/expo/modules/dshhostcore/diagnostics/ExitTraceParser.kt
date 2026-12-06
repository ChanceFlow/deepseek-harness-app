package expo.modules.dshhostcore.diagnostics

/**
 * Bounded, process-scoped reader for the trace text Android exposes in an
 * `ApplicationExitInfo`.
 *
 * A trace may hold blocks for several processes and may be a binary tombstone
 * rather than text; the caller decides which record is interesting, this
 * parser decides which bytes belong to that record. Only the block whose pid
 * matches the record, or whose `Cmd line:` names our package, is kept: a
 * text whose blocks none match is another process's trace and contributes
 * nothing, while a text without any block header (an older dump) keeps its
 * bounded head whole.
 *
 * The 64 KiB cap is applied to the kept text, not the raw stream, and a cut
 * appends [TRUNCATION_MARKER] exactly once so a report states truncation once.
 */
object ExitTraceParser {
  /** Hard cap on the trace bytes this parser returns. */
  const val MAX_TRACE_BYTES = 64 * 1024

  /** Appended when the trace was cut at [MAX_TRACE_BYTES]. */
  const val TRUNCATION_MARKER = "[... trace truncated at 65536 bytes ...]"

  /** The `----- pid <n> at <time> -----` line that opens an ANR trace block. */
  private val BLOCK_HEADER = Regex("^----- pid (\\d+) at .+ -----$")

  /** The `----- end <n> -----` line that closes an ANR trace block. */
  private val BLOCK_FOOTER = Regex("^----- end (\\d+) -----$")

  /** The trace line that names a block's process without its pid. */
  private const val CMD_LINE_PREFIX = "Cmd line: "

  /**
   * The trace text for [pid] or null when it holds no block of ours.
   *
   * @param text the bounded, decoded trace stream.
   * @param pid the exit record's pid.
   * @param packageName the app's package name, matched against `Cmd line:`.
   * @param truncated whether the stream already ended at the byte cap.
   */
  fun formatTrace(
    text: String,
    pid: Int,
    packageName: String,
    truncated: Boolean,
  ): String? {
    val blocks = parseBlocks(text)
    val body = if (blocks.isEmpty()) {
      text
    } else {
      val ours = blocks.filter { (blockPid, block) ->
        blockPid == pid || block.lineSequence().any {
          it.trim() == "$CMD_LINE_PREFIX$packageName"
        }
      }
      if (ours.isEmpty()) return null
      buildString {
        for ((_, block) in ours) append(block)
      }
    }
    val trimmed = body.trim()
    if (trimmed.isEmpty()) return null
    val capped = if (trimmed.length > MAX_TRACE_BYTES) {
      trimmed.substring(0, MAX_TRACE_BYTES)
    } else {
      trimmed
    }
    val cut = truncated || capped.length < trimmed.length
    return if (cut) "$capped\n$TRUNCATION_MARKER" else capped
  }

  /**
   * The `----- pid … -----` blocks of [text] as (pid, block) pairs, in order;
   * empty when the text has no block header.
   */
  fun parseBlocks(text: String): List<Pair<Int, String>> {
    val blocks = ArrayList<Pair<Int, String>>()
    var currentPid = -1
    var current = StringBuilder()
    for (rawLine in text.split('\n')) {
      val line = rawLine.trimEnd('\r')
      val header = BLOCK_HEADER.matchEntire(line)
      if (header != null) {
        if (currentPid >= 0) blocks.add(currentPid to current.toString())
        currentPid = header.groupValues[1].toIntOrNull() ?: -1
        current = StringBuilder()
        current.append(line).append('\n')
        continue
      }
      if (currentPid < 0) continue // Text before the first block.
      current.append(line).append('\n')
      if (BLOCK_FOOTER.matches(line)) {
        blocks.add(currentPid to current.toString())
        currentPid = -1
        current = StringBuilder()
      }
    }
    if (currentPid >= 0) blocks.add(currentPid to current.toString())
    return blocks
  }
}
