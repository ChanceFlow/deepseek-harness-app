/**
 * Error-log vocabulary and the pure helpers a diagnostics report needs.
 *
 * Everything here is platform-free: entry formatting, process-exit attribution
 * (Android's `ApplicationExitInfo` history), trace bounding, and the markdown
 * shape the copy/export surfaces render. The collector's storage and hooks live
 * in the state layer; the platform bridge lives in the platform layer.
 */

/** Severity levels for captured errors and diagnostics. */
export type ErrorLogLevel = 'fatal' | 'error' | 'warning' | 'info'

/** Hard cap on the characters of an entry's trace a report renders. */
export const kMaxTraceChars = 64 * 1024

/** The line appended when a trace is cut at {@link kMaxTraceChars}. */
export const kTraceTruncationMarker = '[... trace truncated at 65536 bytes ...]'

/** The `type` prefix that marks an entry as a process-exit record. */
export const kProcessExitTypePrefix = 'process-exit:'

/** The description Android attaches when the user swipes the app out of Recents. */
export const kSwipeUpCleanDescription = 'SwipeUpClean'

/** The report label for one level. */
export function errorLogLevelLabel(level: ErrorLogLevel): 'FATAL' | 'ERROR' | 'WARN' | 'INFO' {
  switch (level) {
    case 'fatal':
      return 'FATAL'
    case 'error':
      return 'ERROR'
    case 'warning':
      return 'WARN'
    case 'info':
      return 'INFO'
  }
}

/**
 * Parse one stored/decode level name.
 *
 * @param raw - the stored value.
 * @returns the level; unrecognized values fall back to `error`.
 */
export function parseErrorLogLevel(raw: string | null | undefined): ErrorLogLevel {
  switch (raw?.toLowerCase()) {
    case 'fatal':
    case 'crash':
      return 'fatal'
    case 'warn':
    case 'warning':
      return 'warning'
    case 'info':
      return 'info'
    default:
      return 'error'
  }
}

/** A structured error record. */
export interface ErrorLogEntry {
  /** Unique identifier, e.g. `err_1724123456789_1`. */
  readonly id: string
  /** Time the error occurred. */
  readonly timestamp: Date
  /** Severity level. */
  readonly level: ErrorLogLevel
  /** Error classifier (e.g. `FlutterError`, `uncaught-async`, `SocketException`). */
  readonly type: string
  /** Human-readable error message. */
  readonly message: string
  /** Stack trace if captured. */
  readonly stackTrace: string | null
  /** Diagnostic metadata snapshot (active backend, session, route, etc.). */
  readonly context: Readonly<Record<string, unknown>> | null
  /** Ring buffer of recent breadcrumbs leading up to this error. */
  readonly breadcrumbs: readonly string[]
  /** The bounded system trace captured for this entry, if any. */
  readonly trace: string | null
  /**
   * The previous process's recent operations, oldest first. The collector
   * snapshots the operation ring it persisted for the previous run onto the
   * `process-exit:` entry.
   */
  readonly previousOperations: readonly string[]
}

/** Formats a local clock timestamp `YYYY-MM-DD HH:mm:ss.SSS`. */
export function formatErrorLogTimestamp(timestamp: Date): string {
  const two = (value: number): string => value.toString().padStart(2, '0')
  const year = timestamp.getFullYear().toString()
  const month = two(timestamp.getMonth() + 1)
  const day = two(timestamp.getDate())
  const hours = two(timestamp.getHours())
  const minutes = two(timestamp.getMinutes())
  const seconds = two(timestamp.getSeconds())
  const millis = timestamp.getMilliseconds().toString().padStart(3, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}.${millis}`
}

/** The readable form of a system trace: trimmed, and cut at the cap. */
export function renderableTrace(trace: string): string {
  const trimmed = trace.trim()
  if (trimmed.length <= kMaxTraceChars) return trimmed
  const head = trimmed.slice(0, kMaxTraceChars)
  return head.includes(kTraceTruncationMarker) ? head : `${head}\n${kTraceTruncationMarker}`
}

/** Whether a trace already lost evidence (cut at the cap, or marked cut). */
export function isTraceTruncated(trace: string): boolean {
  return trace.length > kMaxTraceChars || trace.includes(kTraceTruncationMarker)
}

/**
 * Encode one entry for persistence.
 *
 * @param entry - the entry.
 * @returns the JSON-safe record.
 */
export function errorLogEntryToJson(entry: ErrorLogEntry): Record<string, unknown> {
  const json: Record<string, unknown> = {
    id: entry.id,
    timestamp: entry.timestamp.toISOString(),
    level: entry.level,
    type: entry.type,
    message: entry.message,
  }
  if (entry.stackTrace !== null) json.stackTrace = entry.stackTrace
  if (entry.context !== null) json.context = entry.context
  if (entry.breadcrumbs.length > 0) json.breadcrumbs = entry.breadcrumbs
  if (entry.trace !== null) json.trace = entry.trace
  if (entry.previousOperations.length > 0) json.previousOperations = entry.previousOperations
  return json
}

/**
 * Decode one persisted entry tolerantly: a missing or mistyped field falls back
 * to a documented default, so one damaged record never discards the usable
 * records beside it.
 *
 * @param raw - one decoded JSON value.
 * @returns the entry.
 */
export function errorLogEntryFromJson(raw: unknown): ErrorLogEntry {
  const record = isRecord(raw) ? raw : {}
  const rawTimestamp = record.timestamp
  const parsed = typeof rawTimestamp === 'string' ? Date.parse(rawTimestamp) : Number.NaN
  return {
    id: typeof record.id === 'string' ? record.id : 'err_unknown',
    timestamp: Number.isFinite(parsed) ? new Date(parsed) : new Date(),
    level: parseErrorLogLevel(typeof record.level === 'string' ? record.level : undefined),
    type: typeof record.type === 'string' ? record.type : 'Unknown',
    message: typeof record.message === 'string' ? record.message : '',
    stackTrace: typeof record.stackTrace === 'string' ? record.stackTrace : null,
    context: isRecord(record.context) ? record.context : null,
    breadcrumbs: stringList(record.breadcrumbs),
    trace: typeof record.trace === 'string' ? record.trace : null,
    previousOperations: stringList(record.previousOperations),
  }
}

/** One entry's markdown block, the shape the copy surfaces render. */
export function formatErrorLogEntryMarkdown(entry: ErrorLogEntry): string {
  const lines: string[] = []
  lines.push(`### [${errorLogLevelLabel(entry.level)}] ${entry.type}`)
  lines.push(`- **Time**: ${formatErrorLogTimestamp(entry.timestamp)}`)
  lines.push(`- **Message**: ${entry.message}`)
  if (entry.context !== null && Object.keys(entry.context).length > 0) {
    lines.push('- **Context**:')
    for (const [key, value] of Object.entries(entry.context)) {
      lines.push(`  - \`${key}\`: ${formatContextValue(value)}`)
    }
  }
  if (entry.breadcrumbs.length > 0) {
    lines.push('- **Recent Breadcrumbs**:')
    for (const line of entry.breadcrumbs) lines.push(`  - \`${line}\``)
  }
  if (entry.stackTrace !== null && entry.stackTrace.trim() !== '') {
    lines.push('- **Stack Trace**:')
    lines.push('```')
    lines.push(entry.stackTrace.trim())
    lines.push('```')
  }
  if (entry.trace !== null && entry.trace.trim() !== '') {
    lines.push('- **System Trace**:')
    lines.push('```')
    lines.push(renderableTrace(entry.trace))
    lines.push('```')
  }
  if (entry.previousOperations.length > 0) {
    lines.push('- **Previous Run Operations**:')
    lines.push('```')
    lines.push(...entry.previousOperations)
    lines.push('```')
  }
  return `${lines.join('\n')}\n`
}

/** One entry read back from Android's `ApplicationExitInfo` history. */
export interface ProcessExitReason {
  /** When the process died, UTC epoch milliseconds; 0 when unknown. */
  readonly timestamp: number
  /** The `ApplicationExitInfo` reason constant. */
  readonly reason: number
  /** The system's description of the exit, when it has one. */
  readonly description: string | null
  /** The process's importance immediately before it died. */
  readonly importance: number
  /** The exit status (`ApplicationExitInfo.getStatus`). */
  readonly status: number
  /** The dead process's name, when the system records one. */
  readonly processName: string | null
  /** The dead process's pid, when the platform reports one. */
  readonly pid: number | null
  /** Whether the platform reports a readable trace stream for this record. */
  readonly hasTrace: boolean
  /** Whether the record belongs to this app's own main process. */
  readonly isOwnProcess: boolean
}

/**
 * Decode one platform exit record tolerantly.
 *
 * This seam is best-effort diagnostic evidence, not a wire contract: a missing
 * or mistyped field becomes a documented default instead of throwing, so one
 * malformed record never discards the usable records beside it.
 *
 * @param raw - one value from the platform answer.
 * @returns the record, or null for a non-object value.
 */
export function parseProcessExitReason(raw: unknown): ProcessExitReason | null {
  if (!isRecord(raw)) return null
  return {
    timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : 0,
    reason: typeof raw.reason === 'number' ? raw.reason : 0,
    description: typeof raw.description === 'string' ? raw.description : null,
    importance: typeof raw.importance === 'number' ? raw.importance : 0,
    status: typeof raw.status === 'number' ? raw.status : 0,
    processName: typeof raw.processName === 'string' ? raw.processName : null,
    pid: typeof raw.pid === 'number' ? raw.pid : null,
    hasTrace: raw.hasTrace === true,
    isOwnProcess: raw.isOwnProcess !== false,
  }
}

/**
 * The name of an `ApplicationExitInfo` reason constant.
 *
 * An unknown constant keeps its number (`reason-<n>`) rather than guessing a
 * meaning; the vocabulary covers every constant Android 16 defines.
 */
export function processExitReasonName(reason: number): string {
  switch (reason) {
    case 0:
      return 'unknown'
    case 1:
      return 'exit-self'
    case 2:
      return 'signaled'
    case 3:
      return 'low-memory'
    case 4:
      return 'crash'
    case 5:
      return 'crash-native'
    case 6:
      return 'anr'
    case 7:
      return 'initialization-failure'
    case 8:
      return 'permission-change'
    case 9:
      return 'excessive-resource-usage'
    case 10:
      return 'user-requested'
    case 11:
      return 'user-stopped'
    case 12:
      return 'dependency-died'
    case 13:
      return 'other'
    case 14:
      return 'freezer'
    case 15:
      return 'package-state-change'
    case 16:
      return 'package-updated'
    default:
      return `reason-${reason}`
  }
}

/**
 * Whether an exit is a death the user or the system did not ask for.
 *
 * Exit-self (1), user-requested (10), user-stopped (11),
 * package-state-change (15) and package-updated (16) are deliberate. A task
 * removal the user performed arrives as other (13) with the
 * {@link kSwipeUpCleanDescription} description and is deliberate for the same
 * reason. Every other reason — a crash, a low-memory kill, an ANR, a native
 * crash, any other other-exit — is abnormal and worth a record.
 */
export function isAbnormalExit(exit: ProcessExitReason): boolean {
  switch (exit.reason) {
    case 1:
    case 10:
    case 11:
    case 15:
    case 16:
      return false
    case 13:
      return !isSwipeUpClean(exit)
    default:
      return true
  }
}

/** Whether the exit describes the user swiping the task out of Recents. */
function isSwipeUpClean(exit: ProcessExitReason): boolean {
  return (exit.description ?? '').trim().toLowerCase() === kSwipeUpCleanDescription.toLowerCase()
}

/**
 * The log level for a recorded exit.
 *
 * A low-memory kill, a signal and the catch-all "other" are warnings: the
 * process was ended from outside, not necessarily broken. A native crash, an
 * ANR and an initialization failure are fatal: the process died before the app
 * layer could report anything. The remaining reasons are errors.
 */
export function exitReasonLevel(reason: number): ErrorLogLevel {
  switch (reason) {
    case 2:
    case 3:
    case 13:
      return 'warning'
    case 5:
    case 6:
    case 7:
      return 'fatal'
    default:
      return 'error'
  }
}

/**
 * The newest abnormal exit that has no record yet, or null.
 *
 * Only own-process records are candidates: a package's exit history also holds
 * its WebView sandboxed renderer processes, whose routine teardown is not this
 * app's death. `recorded` is the collector's current entries, including the
 * ones restored from disk. The cutoff is the newest entry whose type starts with
 * {@link kProcessExitTypePrefix}: an exit timestamp at or before it was already
 * attributed, so only a strictly newer exit is new evidence. That rule keeps
 * every launch from re-recording the same historical records, because the
 * record's own timestamp is when this app wrote it — always later than the exit
 * it describes.
 *
 * @param reasons - the platform's exit history.
 * @param recorded - the entries the collector already holds.
 * @returns the newest unattributed abnormal exit, or null.
 */
export function newestUnreportedExit(
  reasons: readonly ProcessExitReason[],
  recorded: readonly ErrorLogEntry[],
): ProcessExitReason | null {
  let lastReported: number | null = null
  for (const entry of recorded) {
    if (!entry.type.startsWith(kProcessExitTypePrefix)) continue
    const at = entry.timestamp.getTime()
    if (lastReported === null || at > lastReported) lastReported = at
  }

  let newest: ProcessExitReason | null = null
  for (const exit of reasons) {
    // A package's history also holds its WebView sandboxed-process exits; a
    // renderer teardown is not this app's death and must never win here.
    if (!exit.isOwnProcess) continue
    if (!isAbnormalExit(exit)) continue
    if (lastReported !== null && exit.timestamp <= lastReported) continue
    if (newest === null || exit.timestamp > newest.timestamp) newest = exit
  }
  return newest
}

/** Whether a decoded JSON value is a plain object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The string members of a decoded JSON array; anything else is dropped. */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** Renders one context value for a markdown report. */
function formatContextValue(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(value)
    case 'undefined':
      return 'undefined'
    default:
      try {
        return JSON.stringify(value) ?? String(value)
      } catch {
        return String(value)
      }
  }
}
