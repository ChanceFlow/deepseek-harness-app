/**
 * Process-exit attribution and trace bounding: which historical exits become
 * records, at what level, and how a bounded trace is rendered.
 */

import { describe, expect, it } from 'vitest'

import {
  errorLogEntryFromJson,
  errorLogEntryToJson,
  exitReasonLevel,
  formatErrorLogEntryMarkdown,
  isAbnormalExit,
  isTraceTruncated,
  kMaxTraceChars,
  kProcessExitTypePrefix,
  kTraceTruncationMarker,
  newestUnreportedExit,
  parseProcessExitReason,
  processExitReasonName,
  renderableTrace,
} from '../../domain'
import { errorLogRow, exitReason } from './fixtures'

describe('processExitReasonName', () => {
  it('names every Android 16 constant and keeps unknown numbers', () => {
    expect(processExitReasonName(0)).toBe('unknown')
    expect(processExitReasonName(4)).toBe('crash')
    expect(processExitReasonName(6)).toBe('anr')
    expect(processExitReasonName(13)).toBe('other')
    expect(processExitReasonName(16)).toBe('package-updated')
    expect(processExitReasonName(99)).toBe('reason-99')
  })
})

describe('isAbnormalExit', () => {
  it('treats deliberate stops as expected', () => {
    for (const reason of [1, 10, 11, 15, 16]) {
      expect(isAbnormalExit(exitReason({ reason }))).toBe(false)
    }
  })

  it('ignores SwipeUpClean on REASON_OTHER but keeps any other other-exit', () => {
    expect(isAbnormalExit(exitReason({ reason: 13, description: 'SwipeUpClean' }))).toBe(false)
    expect(isAbnormalExit(exitReason({ reason: 13, description: '  swipeupclean ' }))).toBe(false)
    expect(isAbnormalExit(exitReason({ reason: 13, description: 'something else' }))).toBe(true)
    expect(isAbnormalExit(exitReason({ reason: 13, description: null }))).toBe(true)
  })

  it('treats crashes, ANRs, low memory and unknown reasons as abnormal', () => {
    for (const reason of [2, 3, 4, 5, 6, 7, 8, 9, 12, 14, 99]) {
      expect(isAbnormalExit(exitReason({ reason }))).toBe(true)
    }
  })
})

describe('exitReasonLevel', () => {
  it('warns for outside ends, fatals for pre-Dart deaths, errors otherwise', () => {
    expect(exitReasonLevel(2)).toBe('warning')
    expect(exitReasonLevel(3)).toBe('warning')
    expect(exitReasonLevel(13)).toBe('warning')
    expect(exitReasonLevel(5)).toBe('fatal')
    expect(exitReasonLevel(6)).toBe('fatal')
    expect(exitReasonLevel(7)).toBe('fatal')
    expect(exitReasonLevel(4)).toBe('error')
    expect(exitReasonLevel(15)).toBe('error')
  })
})

describe('newestUnreportedExit', () => {
  it('picks the newest abnormal own-process exit', () => {
    const reasons = [
      exitReason({ timestamp: 1000, reason: 4, pid: 1 }),
      exitReason({ timestamp: 3000, reason: 6, pid: 3 }),
      exitReason({ timestamp: 2000, reason: 3, pid: 2 }),
    ]
    expect(newestUnreportedExit(reasons, [])?.pid).toBe(3)
  })

  it('skips foreign processes and deliberate exits', () => {
    const reasons = [
      exitReason({ timestamp: 9000, isOwnProcess: false }),
      exitReason({ timestamp: 8000, reason: 1 }),
      exitReason({ timestamp: 7000, reason: 10 }),
      exitReason({ timestamp: 6000, reason: 11 }),
      exitReason({ timestamp: 5000, reason: 15 }),
      exitReason({ timestamp: 4000, reason: 16 }),
      exitReason({ timestamp: 3000, reason: 13, description: 'SwipeUpClean' }),
      exitReason({ timestamp: 2000, reason: 13, description: 'watchdog' }),
    ]
    const exit = newestUnreportedExit(reasons, [])
    expect(exit?.pid).toBe(1234)
    expect(exit?.timestamp).toBe(2000)
    expect(exit?.reason).toBe(13)
  })

  it('skips records at or before the newest recorded process-exit entry', () => {
    const recorded = [
      errorLogRow({
        type: `${kProcessExitTypePrefix}crash`,
        timestamp: new Date(5000),
      }),
    ]
    const reasons = [
      exitReason({ timestamp: 4000 }),
      exitReason({ timestamp: 5000 }),
      exitReason({ timestamp: 6000, pid: 6 }),
    ]
    const exit = newestUnreportedExit(reasons, recorded)
    expect(exit?.timestamp).toBe(6000)
    // Only strictly newer evidence is new.
    expect(newestUnreportedExit([exitReason({ timestamp: 5000 })], recorded)).toBeNull()
  })

  it('ignores ordinary entries when computing the cutoff', () => {
    const recorded = [errorLogRow({ type: 'Error', timestamp: new Date(10_000) })]
    const exit = newestUnreportedExit([exitReason({ timestamp: 5000 })], recorded)
    expect(exit?.timestamp).toBe(5000)
  })

  it('returns null for an empty or entirely deliberate history', () => {
    expect(newestUnreportedExit([], [])).toBeNull()
    expect(newestUnreportedExit([exitReason({ reason: 1 })], [])).toBeNull()
  })
})

describe('parseProcessExitReason', () => {
  it('decodes tolerantly and defaults absent fields', () => {
    expect(parseProcessExitReason('nope')).toBeNull()
    const exit = parseProcessExitReason({ reason: 6, timestamp: 1234 })
    expect(exit).toMatchObject({
      reason: 6,
      timestamp: 1234,
      description: null,
      importance: 0,
      status: 0,
      processName: null,
      pid: null,
      hasTrace: false,
      isOwnProcess: true,
    })
    expect(parseProcessExitReason({ isOwnProcess: false, hasTrace: true })).toMatchObject({
      isOwnProcess: false,
      hasTrace: true,
    })
  })
})

describe('trace bounding', () => {
  it('trims a short trace and cuts a long one with the marker', () => {
    expect(renderableTrace('  hello  ')).toBe('hello')
    const long = 'x'.repeat(kMaxTraceChars + 10)
    const rendered = renderableTrace(long)
    expect(rendered.length).toBe(kMaxTraceChars + 1 + kTraceTruncationMarker.length)
    expect(rendered.endsWith(kTraceTruncationMarker)).toBe(true)
    expect(isTraceTruncated(rendered)).toBe(true)
  })

  it('is idempotent for an already-marked trace', () => {
    const rendered = renderableTrace('y'.repeat(kMaxTraceChars + 10))
    expect(renderableTrace(rendered)).toBe(rendered)
    expect(renderableTrace(rendered)).not.toContain(`${kTraceTruncationMarker}\n${kTraceTruncationMarker}`)
  })

  it('reports no truncation for a trace at the cap', () => {
    expect(isTraceTruncated('z'.repeat(kMaxTraceChars))).toBe(false)
    expect(isTraceTruncated('z'.repeat(kMaxTraceChars + 1))).toBe(true)
  })
})

describe('error-log entries', () => {
  it('round-trips through JSON and renders a markdown block', () => {
    const entry = errorLogRow({
      level: 'fatal',
      type: `${kProcessExitTypePrefix}anr`,
      message: 'Previous process exit: anr',
      stackTrace: '  at frame  ',
      context: { reason: 6, description: 'Input dispatching timed out' },
      breadcrumbs: ['12:00:00.000 [INFO] launch'],
      trace: '  trace line  ',
      previousOperations: ['12:00:00.000 [OP] hydrate'],
      timestamp: new Date(2026, 11, 6, 1, 2, 3, 4),
    })
    const restored = errorLogEntryFromJson(errorLogEntryToJson(entry))
    expect(restored).toEqual(entry)

    const markdown = formatErrorLogEntryMarkdown(entry)
    expect(markdown).toContain('### [FATAL] process-exit:anr')
    expect(markdown).toContain('- **Time**: 2026-12-06 01:02:03.004')
    expect(markdown).toContain('- **Message**: Previous process exit: anr')
    expect(markdown).toContain('  - `reason`: 6')
    expect(markdown).toContain('  - `12:00:00.000 [INFO] launch`')
    expect(markdown).toContain('at frame')
    expect(markdown).toContain('- **System Trace**:')
    expect(markdown).toContain('trace line')
    expect(markdown).toContain('- **Previous Run Operations**:')
  })

  it('decodes a damaged persisted entry with defaults instead of throwing', () => {
    const entry = errorLogEntryFromJson({ id: 7, level: 'warn', breadcrumbs: [1, 'ok'] })
    expect(entry.id).toBe('err_unknown')
    expect(entry.level).toBe('warning')
    expect(entry.breadcrumbs).toEqual(['ok'])
    expect(entry.type).toBe('Unknown')
  })
})
