/**
 * The renderer-death recovery machine: coalesced bursts, exponential backoff
 * and the quiet-gap streak reset.
 */

import { describe, expect, it, vi } from 'vitest'

import {
  RendererDeathRecovery,
  kRendererDeathBackoffMs,
  kRendererDeathCoalesceMs,
  kRendererDeathMaxBackoffMs,
  kRendererDeathResetMs,
  rendererDeathDelayMs,
  type RendererGoneReport,
} from '../../shell/renderer-death-recovery'

const report: RendererGoneReport = { didCrash: true, priority: null }

/** A deterministic clock plus a manual timer queue. */
function harness(): {
  recovery: RendererDeathRecovery
  recover: ReturnType<typeof vi.fn>
  reports: ReturnType<typeof vi.fn>
  advance: (ms: number) => void
  now: { value: number }
} {
  const recover = vi.fn<(report: RendererGoneReport, consecutive: number) => void>()
  const reports = vi.fn<(report: RendererGoneReport, consecutive: number) => void>()
  const now = { value: 0 }
  let pending: { callback: () => void; at: number }[] = []
  const recovery = new RendererDeathRecovery({
    onRecover: recover,
    onReport: reports,
    now: () => now.value,
    schedule: (callback, delayMs) => {
      const handle = { callback, at: now.value + delayMs, done: false }
      pending.push(handle)
      return handle
    },
    cancel: (handle) => {
      const entry = handle as { done: boolean }
      entry.done = true
    },
  })
  const advance = (ms: number): void => {
    now.value += ms
    const due = pending
      .filter((entry) => !(entry as { done?: boolean }).done && entry.at <= now.value)
      .sort((left, right) => left.at - right.at)
    pending = pending.filter((entry) => !(entry as { done?: boolean }).done && entry.at > now.value)
    for (const entry of due) entry.callback()
  }
  return { recovery, recover, reports, advance, now }
}

describe('rendererDeathDelayMs', () => {
  it('starts at 600 ms and doubles up to the 5 s ceiling', () => {
    expect(rendererDeathDelayMs(1)).toBe(kRendererDeathBackoffMs)
    expect(rendererDeathDelayMs(2)).toBe(1200)
    expect(rendererDeathDelayMs(3)).toBe(2400)
    expect(rendererDeathDelayMs(4)).toBe(4800)
    expect(rendererDeathDelayMs(5)).toBe(kRendererDeathMaxBackoffMs)
    expect(rendererDeathDelayMs(50)).toBe(kRendererDeathMaxBackoffMs)
  })
})

describe('RendererDeathRecovery', () => {
  it('rebuilds once per death burst after the backoff', () => {
    const { recovery, recover, advance } = harness()

    recovery.report(report)
    recovery.report({ didCrash: false, priority: 'high' })
    recovery.report(report)
    expect(recover).not.toHaveBeenCalled()

    advance(kRendererDeathBackoffMs - 1)
    expect(recover).not.toHaveBeenCalled()
    advance(1)
    expect(recover).toHaveBeenCalledTimes(1)
    expect(recovery.isPending).toBe(true)

    // The settle window absorbs late duplicates of the same death.
    recovery.report(report)
    advance(kRendererDeathCoalesceMs)
    expect(recover).toHaveBeenCalledTimes(1)
    expect(recovery.isPending).toBe(false)
  })

  it('doubles the delay for each consecutive death', () => {
    const { recovery, recover, advance } = harness()

    recovery.report(report)
    advance(kRendererDeathBackoffMs)
    advance(kRendererDeathCoalesceMs)
    expect(recover).toHaveBeenCalledTimes(1)

    recovery.report(report)
    advance(1200 - 1)
    expect(recover).toHaveBeenCalledTimes(1)
    advance(1)
    expect(recover).toHaveBeenCalledTimes(2)
    expect(recovery.streak).toBe(2)
  })

  it('starts a fresh streak after a quiet gap longer than the reset window', () => {
    const { recovery, advance } = harness()

    recovery.report(report)
    advance(kRendererDeathBackoffMs + kRendererDeathCoalesceMs + kRendererDeathResetMs + 1)
    expect(recovery.streak).toBe(1)
    recovery.report(report)
    expect(recovery.streak).toBe(1)
  })

  it('reports each death exactly once before the rebuild', () => {
    const { recovery, reports, advance } = harness()
    recovery.report(report)
    recovery.report(report)
    expect(reports).toHaveBeenCalledTimes(1)
    advance(kRendererDeathBackoffMs)
    expect(reports).toHaveBeenCalledTimes(1)
  })

  it('ignores reports after disposal and cancels its timer', () => {
    const { recovery, recover, advance } = harness()
    recovery.report(report)
    recovery.dispose()
    advance(kRendererDeathMaxBackoffMs)
    expect(recover).not.toHaveBeenCalled()
    recovery.report(report)
    expect(recover).not.toHaveBeenCalled()
  })
})
