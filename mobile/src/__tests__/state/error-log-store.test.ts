/**
 * The error log: bounded rings, synchronous persistence, the one-shot previous
 * operation ring, process-exit attribution through the collector sink and the
 * markdown export.
 */

import { describe, expect, it } from 'vitest'

import {
  createErrorLogStore,
  formatErrorLogReport,
  kErrorLogsStorageKey,
  kOperationsStorageKey,
} from '../../state/error-log-store'
import { createMemoryStorage } from '../../state/storage'
import { errorLogRow } from '../domain/fixtures'

/** A deterministic clock for breadcrumb/operation lines. */
function fixedClock(): () => Date {
  return () => new Date(2026, 11, 6, 12, 34, 56, 789)
}

describe('creation and hydration', () => {
  it('loads persisted entries newest first and caps the list', () => {
    const storage = createMemoryStorage({
      [kErrorLogsStorageKey]: JSON.stringify([
        { id: 'e1', timestamp: '2026-12-06T00:00:00.000Z', level: 'error', type: 'A', message: 'one' },
        { id: 'e2', timestamp: '2026-12-06T00:00:01.000Z', level: 'warning', type: 'B', message: 'two' },
      ]),
    })
    const store = createErrorLogStore({ storage, maxEntries: 1 })
    const state = store.getState()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]?.id).toBe('e1')
  })

  it('consumes the previous operation ring exactly once', () => {
    const operations = Array.from({ length: 40 }, (_, index) => `op-${index}`)
    const storage = createMemoryStorage({
      [kOperationsStorageKey]: JSON.stringify(operations),
    })

    const first = createErrorLogStore({ storage })
    expect(first.getState().previousOperations).toHaveLength(32)
    expect(first.getState().previousOperations[0]).toBe('op-8')
    expect(first.getState().previousOperations[31]).toBe('op-39')
    // One-shot: the file belongs to the process that died.
    expect(storage.contains(kOperationsStorageKey)).toBe(false)

    const second = createErrorLogStore({ storage })
    expect(second.getState().previousOperations).toEqual([])
  })

  it('treats absent or corrupt persisted state as empty', () => {
    const store = createErrorLogStore({
      storage: createMemoryStorage({
        [kErrorLogsStorageKey]: '{oops',
        [kOperationsStorageKey]: '["ok", 4]',
      }),
    })
    expect(store.getState().entries).toEqual([])
    expect(store.getState().previousOperations).toEqual(['ok'])
  })
})

describe('captureError', () => {
  it('captures a typed error with the current breadcrumbs and persists it', () => {
    const storage = createMemoryStorage()
    const store = createErrorLogStore({ storage, now: fixedClock() })
    store.getState().addBreadcrumb('launch', 'info')

    const entry = store.getState().captureError(new TypeError('bad value'), {
      stackTrace: '  at frame  ',
      context: { route: 'home' },
    })

    expect(entry).toMatchObject({
      level: 'error',
      type: 'TypeError',
      message: 'TypeError: bad value',
      stackTrace: '  at frame  ',
      context: { route: 'home' },
      trace: null,
    })
    expect(entry.breadcrumbs).toHaveLength(1)
    expect(entry.breadcrumbs[0]).toContain('[INFO] launch')
    expect(store.getState().entries[0]).toBe(entry)

    const persisted = JSON.parse(storage.getString(kErrorLogsStorageKey) ?? '[]')
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({ type: 'TypeError', message: 'TypeError: bad value' })
  })

  it('classifies strings, plain objects and explicit overrides', () => {
    const store = createErrorLogStore({
      storage: createMemoryStorage(),
      now: fixedClock(),
    })
    expect(store.getState().captureError('plain').type).toBe('String')
    expect(store.getState().captureError({}).type).toBe('Object')
    expect(
      store.getState().captureError(new Error('x'), { level: 'fatal', type: 'custom' }),
    ).toMatchObject({ level: 'fatal', type: 'custom' })
  })

  it('caps the ring at the configured bound and keeps the newest first', () => {
    const store = createErrorLogStore({
      storage: createMemoryStorage(),
      maxEntries: 2,
      now: fixedClock(),
    })
    store.getState().captureError('one')
    store.getState().captureError('two')
    store.getState().captureError('three')
    expect(store.getState().entries.map((entry) => entry.message)).toEqual(['three', 'two'])
  })

  it('gives every capture a unique id', () => {
    const store = createErrorLogStore({ storage: createMemoryStorage(), now: fixedClock() })
    const first = store.getState().captureError('a')
    const second = store.getState().captureError('b')
    expect(first.id).not.toBe(second.id)
  })
})

describe('breadcrumbs and operations', () => {
  it('caps the breadcrumb ring at 30 with a timestamped level tag', () => {
    const store = createErrorLogStore({ storage: createMemoryStorage(), now: fixedClock() })
    for (let index = 0; index < 35; index++) store.getState().addBreadcrumb(`crumb-${index}`)

    const breadcrumbs = store.getState().breadcrumbs
    expect(breadcrumbs).toHaveLength(30)
    expect(breadcrumbs[0]).toBe('12:34:56.789 [INFO] crumb-5')
    expect(breadcrumbs[29]).toBe('12:34:56.789 [INFO] crumb-34')

    store.getState().addBreadcrumb('warned', 'warning')
    expect(store.getState().breadcrumbs[30]).toBeUndefined()
    expect(store.getState().breadcrumbs[29]).toBe('12:34:56.789 [WARNING] warned')
  })

  it('caps and persists the operation ring', () => {
    const storage = createMemoryStorage()
    const store = createErrorLogStore({ storage, now: fixedClock() })
    for (let index = 0; index < 40; index++) store.getState().addOperation(`op-${index}`)

    expect(store.getState().operations).toHaveLength(32)
    expect(store.getState().operations[31]).toBe('12:34:56.789 [OP] op-39')
    expect(JSON.parse(storage.getString(kOperationsStorageKey) ?? '[]')).toHaveLength(32)

    // A restart promotes the ring to previousOperations.
    const restarted = createErrorLogStore({ storage })
    expect(restarted.getState().previousOperations).toEqual(store.getState().operations)
  })
})

describe('clear and export', () => {
  it('drops every ring and both storage keys', () => {
    const storage = createMemoryStorage({
      [kOperationsStorageKey]: '["old"]',
    })
    const store = createErrorLogStore({ storage, now: fixedClock() })
    store.getState().captureError('boom')
    store.getState().addBreadcrumb('crumb')
    store.getState().addOperation('op')

    store.getState().clear()
    expect(store.getState()).toMatchObject({
      entries: [],
      breadcrumbs: [],
      operations: [],
      previousOperations: [],
    })
    expect(storage.contains(kErrorLogsStorageKey)).toBe(false)
    expect(storage.contains(kOperationsStorageKey)).toBe(false)
  })

  it('renders the markdown diagnostic report', () => {
    const store = createErrorLogStore({ storage: createMemoryStorage(), now: fixedClock() })
    const empty = store.getState().formatExportReport({
      activeBackendUrl: 'http://127.0.0.1:3080',
      now: new Date('2026-12-06T00:00:00.000Z'),
      platform: { os: 'android', version: '36' },
    })
    expect(empty).toContain('# DSH Mobile Error & Diagnostic Report')
    expect(empty).toContain('- **Report Generated**: 2026-12-06T00:00:00.000Z')
    expect(empty).toContain('- **Active Host**: http://127.0.0.1:3080')
    expect(empty).toContain('- **Operating System**: android 36')
    expect(empty).toContain('- **Total Recorded Errors**: 0')
    expect(empty).toContain('*(No error logs recorded)*')
    expect(empty).not.toContain('## Error Log Records')

    store.getState().captureError('first', { level: 'fatal', type: 'Boom' })
    store.getState().captureError('second')
    const report = store.getState().formatExportReport({
      activeBackendUrl: null,
      now: new Date('2026-12-06T00:00:00.000Z'),
      platform: { os: 'android', version: '36' },
    })
    expect(report).toContain('- **Total Recorded Errors**: 2')
    expect(report).toContain('## Error Log Records')
    expect(report.match(/^---$/gm)).toHaveLength(2)
    expect(report).not.toContain('Active Host')
  })

  it('formats a pure report from injected entries', () => {
    const report = formatErrorLogReport({
      entries: [errorLogRow({ message: 'from fixture' })],
      activeBackendUrl: '',
      now: new Date('2026-12-06T00:00:00.000Z'),
      platform: { os: 'android', version: '36' },
    })
    expect(report).toContain('from fixture')
    expect(report).not.toContain('Active Host')
  })
})

describe('process-exit sink', () => {
  it('exposes the store through the platform sink contract', () => {
    const store = createErrorLogStore({
      storage: createMemoryStorage({ [kOperationsStorageKey]: '["phase-1"]' }),
      now: fixedClock(),
    })
    const sink = store.getState().processExitSink()
    expect(sink.entries).toEqual([])
    expect(sink.previousOperations).toEqual(['phase-1'])

    sink.addBreadcrumb('previous exit', 'warning')
    sink.captureError('Previous process exit: anr', {
      level: 'fatal',
      type: 'process-exit:anr',
      context: { reason: 6 },
      trace: 'stack',
      previousOperations: sink.previousOperations,
    })

    const entry = store.getState().entries[0]
    expect(entry).toMatchObject({
      level: 'fatal',
      type: 'process-exit:anr',
      trace: 'stack',
      previousOperations: ['phase-1'],
    })
    expect(entry?.breadcrumbs[0]).toContain('previous exit')
  })
})
