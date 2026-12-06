/**
 * The app's error log: synchronous in-memory capture with synchronous,
 * bounded MMKV persistence.
 *
 * The collector keeps three rings — entries (capped at 100), breadcrumbs (30)
 * and this run's operations (32) — plus the previous run's operation ring, which
 * is read once at creation and then deleted. That one-shot read is what lets the
 * next launch explain a process death that never reached the app layer: the
 * `process-exit:` entry carries the phases the dead process reached, even
 * though a release build strips symbols.
 *
 * Persistence is synchronous because MMKV is: a capture is on disk before the
 * call returns, which is the strongest durability the platform offers and keeps
 * the store free of a coalescing loop to test.
 */

import { Platform } from 'react-native'
import { createStore, type StoreApi } from 'zustand/vanilla'

import {
  kDshAppVersion,
  kDshBaseUrl,
  kDshBuildNumber,
  kDshSourceCommit,
  kDshSourceRepo,
} from '../config'
import {
  errorLogEntryFromJson,
  errorLogEntryToJson,
  formatErrorLogEntryMarkdown,
  type ErrorLogEntry,
  type ErrorLogLevel,
} from '../domain'
import type { ProcessExitSink } from '../platform'
import { getAppStorage, type DshKeyValueStorage } from './storage'

/** The storage key the persisted entries live under. */
export const kErrorLogsStorageKey = 'diagnostics.error_logs'

/** The storage key this run's operation ring lives under. */
export const kOperationsStorageKey = 'diagnostics.last_operations'

/** Hard cap on retained entries. */
export const kMaxErrorLogEntries = 100

/** Hard cap on retained breadcrumbs. */
export const kMaxErrorLogBreadcrumbs = 30

/** Hard cap on this run's operation ring. */
export const kMaxErrorLogOperations = 32

/** Options for one capture. */
export interface CaptureErrorOptions {
  /** The stack captured with the error, when any. */
  readonly stackTrace?: string | null
  /** Defaults to `error`. */
  readonly level?: ErrorLogLevel
  /** Classifier; defaults to the error's runtime type name. */
  readonly type?: string
  /** Diagnostic metadata snapshot. */
  readonly context?: Readonly<Record<string, unknown>> | null
  /** The bounded system trace (e.g. a process-exit ANR stack). */
  readonly trace?: string | null
  /** The previous run's operation ring, attached to a `process-exit:` entry. */
  readonly previousOperations?: readonly string[]
}

/** Options for {@link ErrorLogStoreState.formatExportReport}. */
export interface ExportReportOptions {
  /** The entries to render; defaults to the current log. */
  readonly entries?: readonly ErrorLogEntry[]
  /** The active host's base URL, when one is selected. */
  readonly activeBackendUrl?: string | null
  /** Clock override for tests. */
  readonly now?: Date
  /** Platform override for tests. */
  readonly platform?: { readonly os: string; readonly version: string | number }
}

/** The published error log and its actions. */
export interface ErrorLogStoreState {
  /** Captured entries, newest first. */
  readonly entries: readonly ErrorLogEntry[]
  /** The breadcrumb ring leading up to the newest capture. */
  readonly breadcrumbs: readonly string[]
  /** This run's operation ring, oldest first. */
  readonly operations: readonly string[]
  /**
   * The previous process's operation ring, oldest first, loaded once at
   * creation and deleted from storage so only the first launch after an abnormal
   * exit sees it.
   */
  readonly previousOperations: readonly string[]

  /** Capture one error; returns the recorded entry. */
  captureError(error: unknown, options?: CaptureErrorOptions): ErrorLogEntry
  /** Append a breadcrumb line to the ring. */
  addBreadcrumb(message: string, level?: ErrorLogLevel | 'info'): void
  /** Append one operation to the persisted ring. */
  addOperation(message: string): void
  /** Drop entries, breadcrumbs, operations and the previous run's ring. */
  clear(): void
  /** The markdown diagnostic report the copy/export surfaces render. */
  formatExportReport(options?: ExportReportOptions): string
  /** The collector as the process-exit recorder sees it. */
  processExitSink(): ProcessExitSink
}

/** Options for {@link createErrorLogStore}. */
export interface ErrorLogStoreOptions {
  /** The storage instance; defaults to the process storage. */
  readonly storage?: DshKeyValueStorage
  /** Clock override for tests. */
  readonly now?: () => Date
  /** Entry cap override. */
  readonly maxEntries?: number
  /** Breadcrumb cap override. */
  readonly maxBreadcrumbs?: number
  /** Operation cap override. */
  readonly maxOperations?: number
}

/** A Zustand store plus its store API, so tests can drive it without React. */
export type ErrorLogStore = StoreApi<ErrorLogStoreState>

/**
 * Build one error log. Production exports the singleton `useErrorLogStore`;
 * tests build isolated instances over memory storage.
 *
 * Creation hydrates the persisted entries and consumes the previous run's
 * operation ring exactly once.
 *
 * @param options - storage and cap overrides.
 * @returns the store API.
 */
export function createErrorLogStore(options: ErrorLogStoreOptions = {}): ErrorLogStore {
  const storage = options.storage ?? getAppStorage()
  const now = options.now ?? (() => new Date())
  const maxEntries = options.maxEntries ?? kMaxErrorLogEntries
  const maxBreadcrumbs = options.maxBreadcrumbs ?? kMaxErrorLogBreadcrumbs
  const maxOperations = options.maxOperations ?? kMaxErrorLogOperations
  let idSequence = 0

  const restoredEntries = readPersistedEntries(storage, maxEntries)
  const previousOperations = consumePreviousOperations(storage, maxOperations)

  return createStore<ErrorLogStoreState>()((set, get) => {
    /** Writes the entry snapshot; an empty log removes the key. */
    const persistEntries = (entries: readonly ErrorLogEntry[]): void => {
      try {
        if (entries.length === 0) {
          storage.remove(kErrorLogsStorageKey)
          return
        }
        storage.set(kErrorLogsStorageKey, JSON.stringify(entries.map(errorLogEntryToJson)))
      } catch {
        // Best-effort: a disk failure must never surface on the capture caller.
      }
    }

    /** Writes the operation ring; an empty ring removes the key. */
    const persistOperations = (operations: readonly string[]): void => {
      try {
        if (operations.length === 0) {
          storage.remove(kOperationsStorageKey)
          return
        }
        storage.set(kOperationsStorageKey, JSON.stringify(operations))
      } catch {
        // Best-effort: a diagnostic trail must never throw.
      }
    }

    return {
      entries: restoredEntries,
      breadcrumbs: [],
      operations: [],
      previousOperations,

      captureError(error: unknown, captureOptions: CaptureErrorOptions = {}): ErrorLogEntry {
        const at = now()
        idSequence += 1
        const entry: ErrorLogEntry = {
          id: `err_${at.getTime()}_${idSequence}`,
          timestamp: at,
          level: captureOptions.level ?? 'error',
          type: captureOptions.type ?? classifyErrorType(error),
          message: stringifyError(error),
          stackTrace: captureOptions.stackTrace ?? null,
          context: captureOptions.context ?? null,
          breadcrumbs: [...get().breadcrumbs],
          trace: captureOptions.trace ?? null,
          previousOperations: [...(captureOptions.previousOperations ?? [])],
        }
        const entries = [entry, ...get().entries]
        if (entries.length > maxEntries) entries.length = maxEntries
        set({ entries })
        persistEntries(entries)
        return entry
      },

      addBreadcrumb(message: string, level: ErrorLogLevel | 'info' = 'info'): void {
        try {
          const line = `${clockLine(now())} [${level.toUpperCase()}] ${message}`
          const breadcrumbs = [...get().breadcrumbs, line]
          if (breadcrumbs.length > maxBreadcrumbs) {
            breadcrumbs.splice(0, breadcrumbs.length - maxBreadcrumbs)
          }
          set({ breadcrumbs })
        } catch {
          // Swallowed: a diagnostic trail must never throw.
        }
      },

      addOperation(message: string): void {
        try {
          const operations = [...get().operations, `${clockLine(now())} [OP] ${message}`]
          if (operations.length > maxOperations) {
            operations.splice(0, operations.length - maxOperations)
          }
          set({ operations })
          persistOperations(operations)
        } catch {
          // Swallowed: a diagnostic trail must never throw.
        }
      },

      clear(): void {
        set({ entries: [], breadcrumbs: [], operations: [], previousOperations: [] })
        try {
          storage.remove(kErrorLogsStorageKey)
          storage.remove(kOperationsStorageKey)
        } catch {
          // clear must never throw.
        }
      },

      formatExportReport(reportOptions: ExportReportOptions = {}): string {
        return formatErrorLogReport({
          entries: reportOptions.entries ?? get().entries,
          activeBackendUrl: reportOptions.activeBackendUrl ?? null,
          now: reportOptions.now ?? now(),
          platform: reportOptions.platform ?? {
            os: Platform.OS,
            version: String(Platform.Version),
          },
        })
      },

      processExitSink(): ProcessExitSink {
        return {
          get entries() {
            return get().entries
          },
          get previousOperations() {
            return get().previousOperations
          },
          addBreadcrumb: (message: string, level?: ErrorLogLevel): void => {
            get().addBreadcrumb(message, level ?? 'info')
          },
          captureError: (message: string, sinkOptions): void => {
            get().captureError(message, {
              level: sinkOptions.level,
              type: sinkOptions.type,
              context: sinkOptions.context,
              trace: sinkOptions.trace,
              previousOperations: sinkOptions.previousOperations,
            })
          },
        }
      },
    }
  })
}

/** The app-wide error log. */
export const useErrorLogStore: ErrorLogStore = createErrorLogStore()

/**
 * Render the markdown diagnostic report.
 *
 * The shape mirrors the Flutter collector's export: a system-information
 * header, then one `---`-separated block per entry, newest first.
 *
 * @param options - entries and build facts to render.
 * @returns the report text.
 */
export function formatErrorLogReport(options: {
  readonly entries: readonly ErrorLogEntry[]
  readonly activeBackendUrl?: string | null
  readonly now: Date
  readonly platform: { readonly os: string; readonly version: string | number }
}): string {
  const lines: string[] = []
  lines.push('# DSH Mobile Error & Diagnostic Report')
  lines.push('')
  lines.push('## System Information')
  lines.push(`- **Report Generated**: ${options.now.toISOString()}`)
  lines.push(`- **App Version**: ${kDshAppVersion} (${kDshBuildNumber})`)
  lines.push(`- **Source Commit**: ${kDshSourceCommit}`)
  lines.push(`- **Source Repo**: ${kDshSourceRepo}`)
  lines.push(`- **Default Base URL**: ${kDshBaseUrl}`)
  if (options.activeBackendUrl !== undefined && options.activeBackendUrl !== null) {
    const active = options.activeBackendUrl
    if (active !== '') lines.push(`- **Active Host**: ${active}`)
  }
  lines.push(`- **Operating System**: ${options.platform.os} ${options.platform.version}`)
  lines.push(`- **Total Recorded Errors**: ${options.entries.length}`)
  lines.push('')

  if (options.entries.length === 0) {
    lines.push('*(No error logs recorded)*')
    return lines.join('\n')
  }

  lines.push('## Error Log Records')
  lines.push('')
  for (const entry of options.entries) {
    lines.push('---')
    lines.push(formatErrorLogEntryMarkdown(entry).trimEnd())
  }
  return lines.join('\n')
}

/**
 * A local clock line `HH:MM:SS.mmm` shared by breadcrumbs and operations.
 *
 * @param date - the instant.
 * @returns the formatted clock.
 */
export function clockLine(date: Date): string {
  const two = (value: number): string => value.toString().padStart(2, '0')
  const millis = date.getMilliseconds().toString().padStart(3, '0')
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${millis}`
}

/** Read the persisted entries, tolerantly and capped. */
function readPersistedEntries(
  storage: DshKeyValueStorage,
  maxEntries: number,
): ErrorLogEntry[] {
  const raw = storage.getString(kErrorLogsStorageKey)
  if (raw === undefined || raw === '') return []
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(decoded)) return []
  const entries = decoded.slice(0, maxEntries).map(errorLogEntryFromJson)
  return entries
}

/**
 * Read the previous run's operation ring and delete it: the file describes the
 * process that died, so the run that consumes it must remove it. Absence or
 * damage is no evidence, not a failure.
 */
function consumePreviousOperations(
  storage: DshKeyValueStorage,
  maxOperations: number,
): string[] {
  let restored: string[] = []
  try {
    const raw = storage.getString(kOperationsStorageKey)
    if (raw !== undefined && raw !== '') {
      const decoded: unknown = JSON.parse(raw)
      if (Array.isArray(decoded)) {
        const lines = decoded.filter((item): item is string => typeof item === 'string')
        restored = lines.length > maxOperations ? lines.slice(lines.length - maxOperations) : lines
      }
    }
  } catch {
    restored = []
  } finally {
    try {
      storage.remove(kOperationsStorageKey)
    } catch {
      // One-shot consumption failed; the next launch may repeat the evidence.
    }
  }
  return restored
}

/** The classifier for an unknown thrown value, mirroring `runtimeType`. */
function classifyErrorType(error: unknown): string {
  if (error instanceof Error) return error.name === '' ? 'Error' : error.name
  if (typeof error === 'string') return 'String'
  if (typeof error === 'number') return 'Number'
  if (typeof error === 'boolean') return 'Boolean'
  if (typeof error === 'symbol') return 'Symbol'
  if (typeof error === 'bigint') return 'BigInt'
  if (error === null) return 'Null'
  if (error === undefined) return 'Undefined'
  const constructor = (error as { constructor?: { name?: unknown } }).constructor
  if (constructor !== undefined && typeof constructor.name === 'string' && constructor.name !== '') {
    return constructor.name
  }
  return 'Object'
}

/** `String(error)`, safe even for an object with no prototype. */
function stringifyError(error: unknown): string {
  try {
    return String(error)
  } catch {
    return '[unstringifiable error]'
  }
}
