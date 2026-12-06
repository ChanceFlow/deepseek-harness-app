/**
 * The shell's pure position and motion rules.
 */

import { describe, expect, it } from 'vitest'

import {
  activityBadgeCount,
  clampPagePosition,
  hostAuthority,
  hostStatusTone,
  nearestPage,
  pagePositionAfterDrag,
  sweepDurationMs,
} from '../../shell/shell-policy'

describe('page positions', () => {
  it('clamps into the host range', () => {
    expect(clampPagePosition(-2, 3)).toBe(0)
    expect(clampPagePosition(0.4, 3)).toBe(0.4)
    expect(clampPagePosition(7, 3)).toBe(2)
  })

  it('collapses a one-host or empty registry to page zero', () => {
    expect(clampPagePosition(4, 1)).toBe(0)
    expect(clampPagePosition(4, 0)).toBe(0)
    expect(nearestPage(0.7, 1)).toBe(0)
  })

  it('rounds to the nearest whole page and clamps the answer', () => {
    expect(nearestPage(0.49, 4)).toBe(0)
    expect(nearestPage(0.5, 4)).toBe(1)
    expect(nearestPage(3.6, 4)).toBe(3)
    expect(nearestPage(-1, 4)).toBe(0)
  })

  it('maps a drag 1:1 onto pages, one bubble step per page', () => {
    // 116 px is one page: dragging left moves forward exactly one page.
    expect(pagePositionAfterDrag(0, -116, 3)).toBe(1)
    expect(pagePositionAfterDrag(0, -232, 3)).toBe(2)
    expect(pagePositionAfterDrag(1, 116, 3)).toBe(0)
    // Half a step is half a page.
    expect(pagePositionAfterDrag(0, -58, 3)).toBe(0.5)
    // A fast flick clamps at either end.
    expect(pagePositionAfterDrag(0, 5000, 3)).toBe(0)
    expect(pagePositionAfterDrag(0, -5000, 3)).toBe(2)
  })
})

describe('sweep timing', () => {
  it('clamps the sweep between 240 ms and 600 ms', () => {
    expect(sweepDurationMs(0, false)).toBe(240)
    expect(sweepDurationMs(1, false)).toBe(300)
    expect(sweepDurationMs(2, false)).toBe(360)
    expect(sweepDurationMs(6, false)).toBe(600)
    expect(sweepDurationMs(60, false)).toBe(600)
  })

  it('cuts instantly under reduced motion', () => {
    expect(sweepDurationMs(0, true)).toBe(0)
    expect(sweepDurationMs(3, true)).toBe(0)
  })
})

describe('host state vocabulary', () => {
  it('prefers the attention tone when sessions wait on the user', () => {
    expect(hostStatusTone({ phase: 'connected', live: true, waitingCount: 2 })).toBe('warn')
    expect(hostStatusTone({ phase: 'disconnected', live: false, waitingCount: 1 })).toBe('warn')
  })

  it('warns on a reconnecting live page', () => {
    expect(hostStatusTone({ phase: 'reconnecting', live: true, waitingCount: 0 })).toBe('warn')
  })

  it('reads success for a connected or dialing live page', () => {
    expect(hostStatusTone({ phase: 'connected', live: true, waitingCount: 0 })).toBe('success')
    expect(hostStatusTone({ phase: 'connecting', live: true, waitingCount: 0 })).toBe('success')
  })

  it('reads muted for a sleeping page', () => {
    expect(hostStatusTone({ phase: 'connected', live: false, waitingCount: 0 })).toBe('muted')
    expect(hostStatusTone({ phase: 'disconnected', live: false, waitingCount: 0 })).toBe('muted')
  })

  it('keeps a live page green while its socket re-dials', () => {
    expect(hostStatusTone({ phase: 'connecting', live: true, waitingCount: 0 })).toBe('success')
    expect(hostStatusTone({ phase: 'disconnected', live: true, waitingCount: 0 })).toBe('success')
  })

  it('sums the badge and omits it at zero', () => {
    expect(activityBadgeCount(undefined)).toBe(0)
    expect(activityBadgeCount({ runningCount: 0, waitingCount: 0 })).toBe(0)
    expect(activityBadgeCount({ runningCount: 2, waitingCount: 1 })).toBe(3)
  })

  it('shows the authority, falling back to the raw URL', () => {
    expect(hostAuthority('http://127.0.0.1:3080')).toBe('127.0.0.1:3080')
    expect(hostAuthority('https://example.com')).toBe('example.com')
    expect(hostAuthority('not a url')).toBe('not a url')
  })
})
