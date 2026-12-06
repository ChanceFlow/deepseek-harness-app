/**
 * Session vocabulary — the roster row every shell surface folds, plus the
 * turn-outcome facts a completion notification announces.
 *
 * The row is intentionally flat: it carries what the shell draws and what the
 * notification folds compare, never dsh wire shapes. `workspaceContext` and
 * `displaySessionTitle` reproduce the Flutter client's label rules so a
 * migrated device sees identical titles and disambiguators.
 */

/** An interaction a session is waiting on the user for. */
export type SessionPendingInteraction = 'approval' | 'planReview' | 'question'

/** One row of the host's session roster, as the shell needs it. */
export interface SessionSummary {
  /** Stable session id. */
  readonly id: string
  /** Durable title; empty when the session has none yet. */
  readonly title: string
  /**
   * The workspace label when it adds information the title does not carry
   * (two sessions titled the same are only told apart by it). Null when the
   * session has no workspace path or the path's basename IS the title.
   */
  readonly workspaceContext: string | null
  /** The session that spawned this one as a subagent child; null for roots. */
  readonly parentSessionId: string | null
  /** Archived sessions stay in the roster but are not notification subjects. */
  readonly archived: boolean
  /** A placeholder session with no turn yet (never a work or notice subject). */
  readonly blank: boolean
  /** Whether a turn is executing right now. */
  readonly running: boolean
  /**
   * Whether the latest turn finished and the user has not opened the session
   * since; the done-notice arm.
   */
  readonly completed: boolean
  /** The interaction the session is blocked on, when any. */
  readonly pendingInteraction: SessionPendingInteraction | null
  /** Last roster touch, epoch milliseconds. */
  readonly updatedAt: number
  /**
   * The raw workspace basename.
   *
   * {@link displaySessionTitle} needs it to reproduce the Flutter fallback
   * chain when `title` is empty: `workspaceContext` is null in exactly that
   * case (the basename equals the title it would repeat), so it cannot serve
   * as the fallback. Optional so a row can be built from the required fields
   * alone.
   */
  readonly workspaceLabel?: string | null
}

/** Path separators a workspace path may use on either platform. */
const kPathSeparators = /[/\\]/

/**
 * The last non-empty segment of a workspace path.
 *
 * @param path - the workspace path, or null.
 * @returns the basename, or null when the path is absent or has no segment.
 */
export function workspaceLabel(path: string | null): string | null {
  if (path === null) return null
  const segments = path.split(kPathSeparators)
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]?.trim() ?? ''
    if (segment !== '') return segment
  }
  return null
}

/**
 * The title the shell paints for one session: the durable title first, then the
 * workspace basename, then the raw id — the same rule the Web client uses.
 *
 * @param session - the roster row.
 * @returns the non-empty display title.
 */
export function displaySessionTitle(session: SessionSummary): string {
  const title = session.title.trim()
  if (title !== '') return title
  const label = session.workspaceLabel?.trim() ?? ''
  if (label !== '') return label
  const context = session.workspaceContext?.trim() ?? ''
  if (context !== '') return context
  return session.id
}

/**
 * The disambiguator for one session: its workspace basename when it differs
 * from the display title, else null.
 *
 * @param title - the durable title (may be empty).
 * @param workspacePath - the session's workspace path, or null.
 * @returns the workspace label, or null when repeating it would crowd the row.
 */
export function workspaceContextFor(title: string, workspacePath: string | null): string | null {
  const label = workspaceLabel(workspacePath)
  if (label === null) return null
  const durable = title.trim() !== '' ? title.trim() : label
  return label === durable ? null : label
}

/** How a session's latest turn ended. */
export type TurnOutcome = 'completed' | 'failed' | 'stopped'

/** What the notification path announces about the turn that just ended. */
export interface TurnOutcomeFacts {
  /** The terminal outcome. */
  readonly outcome: TurnOutcome
  /**
   * The reply's opening line: newest text-bearing assistant message of the
   * turn, first non-fence line, trimmed, at most 80 characters. Null when the
   * turn left no assistant text.
   */
  readonly replyPreview: string | null
}

/** Longest preview {@link clipReplyPreview} returns before the ellipsis. */
export const kReplyPreviewLimit = 80

/** A markdown fence opener or closer: three or more backticks or tildes. */
const kFenceLine = /^(?:`{3,}|~{3,})/

/** Marks a cut preview. */
const kEllipsis = '…'

/**
 * First line of a reply, trimmed, at most {@link kReplyPreviewLimit}
 * characters — the exact rule `turn_outcome_probe.dart` applies.
 *
 * Leading and trailing whitespace lines are dropped by the trim, and a trivial
 * enclosing code fence is stripped, so a reply that is one fenced block
 * previews its first code line rather than the backticks. Null when every
 * remaining line is blank or a fence.
 *
 * @param text - the assistant message text.
 * @returns the preview line, or null.
 */
export function clipReplyPreview(text: string): string | null {
  const lines = text.trim().split('\n')
  let last = lines.length - 1
  if (last > 0 && kFenceLine.test((lines[0] ?? '').trim())) {
    // A closing fence in the final line closes the block the opener began.
    if (kFenceLine.test((lines[last] ?? '').trim())) last--
  }
  for (let index = 0; index <= last; index++) {
    const line = (lines[index] ?? '').trim()
    if (line === '' || kFenceLine.test(line)) continue
    return clipLine(line)
  }
  return null
}

/**
 * Cap one line at the preview limit, marking the cut and never splitting a
 * surrogate pair.
 *
 * @param line - a non-empty trimmed line.
 * @returns the line, or its clipped form with an ellipsis.
 */
function clipLine(line: string): string {
  if (line.length <= kReplyPreviewLimit) return line
  let end = kReplyPreviewLimit - 1
  const lastUnit = line.charCodeAt(end - 1)
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--
  return `${line.slice(0, end).trimEnd()}${kEllipsis}`
}
