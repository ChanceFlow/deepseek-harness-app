/**
 * Shared test fixtures for the domain/state/notification suites.
 *
 * Kept in the domain test tree because every layer folds the same two rows: a
 * `SessionSummary` roster entry and a `BackendConfig` registry entry. The
 * factories fill every required field so a test spells only the fact it cares
 * about.
 */

import type {
  BackendConfig,
  ErrorLogEntry,
  ProcessExitReason,
  SessionSummary,
} from '../../domain'

/** Build one roster row. */
export function sessionRow(
  overrides: Partial<SessionSummary> & { readonly id: string },
): SessionSummary {
  const { id, ...rest } = overrides
  return {
    id,
    title: '',
    workspaceContext: null,
    parentSessionId: null,
    archived: false,
    blank: false,
    running: false,
    completed: false,
    pendingInteraction: null,
    updatedAt: 0,
    ...rest,
  }
}

/** Build one configured backend. */
export function backendRow(
  overrides: Partial<BackendConfig> & { readonly id: string },
): BackendConfig {
  const { id, ...rest } = overrides
  return {
    id,
    label: id,
    baseUrl: 'http://127.0.0.1:3080',
    enabled: true,
    trustHostCertificate: false,
    ...rest,
  }
}

/** Build one error-log entry. */
export function errorLogRow(overrides: Partial<ErrorLogEntry> = {}): ErrorLogEntry {
  return {
    id: overrides.id ?? 'err_1',
    timestamp: overrides.timestamp ?? new Date('2026-12-06T00:00:00.000Z'),
    level: overrides.level ?? 'error',
    type: overrides.type ?? 'Error',
    message: overrides.message ?? 'boom',
    stackTrace: overrides.stackTrace ?? null,
    context: overrides.context ?? null,
    breadcrumbs: overrides.breadcrumbs ?? [],
    trace: overrides.trace ?? null,
    previousOperations: overrides.previousOperations ?? [],
  }
}

/** Build one Android process-exit record. */
export function exitReason(
  overrides: Partial<ProcessExitReason> = {},
): ProcessExitReason {
  return {
    timestamp: overrides.timestamp ?? Date.parse('2026-12-05T23:00:00.000Z'),
    reason: overrides.reason ?? 4,
    description: overrides.description ?? null,
    importance: overrides.importance ?? 100,
    status: overrides.status ?? 0,
    processName: overrides.processName ?? null,
    pid: overrides.pid === undefined ? 1234 : overrides.pid,
    hasTrace: overrides.hasTrace ?? true,
    isOwnProcess: overrides.isOwnProcess ?? true,
  }
}

/** Build one error-log level value unchanged (kept for fixture symmetry). */
