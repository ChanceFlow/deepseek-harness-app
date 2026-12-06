/**
 * The foreground re-sync latch: one sync per real background excursion, none
 * for launch or an inactive flicker.
 */

import { describe, expect, it } from 'vitest'

import { ResumeSyncGate } from '../../domain'

describe('ResumeSyncGate', () => {
  it('ignores the initial active and repeated active states', () => {
    const gate = new ResumeSyncGate()
    expect(gate.shouldSync('active')).toBe(false)
    expect(gate.shouldSync('active')).toBe(false)
  })

  it('syncs exactly once after a background excursion', () => {
    const gate = new ResumeSyncGate()
    expect(gate.shouldSync('background')).toBe(false)
    expect(gate.shouldSync('active')).toBe(true)
    expect(gate.shouldSync('active')).toBe(false)
    expect(gate.shouldSync('background')).toBe(false)
    expect(gate.shouldSync('active')).toBe(true)
  })

  it('ignores inactive -> active flickers', () => {
    const gate = new ResumeSyncGate()
    expect(gate.shouldSync('inactive')).toBe(false)
    expect(gate.shouldSync('active')).toBe(false)
    expect(gate.shouldSync('inactive')).toBe(false)
    expect(gate.shouldSync('inactive')).toBe(false)
    expect(gate.shouldSync('active')).toBe(false)
  })

  it('keeps the latch through an inactive state inside the excursion', () => {
    const gate = new ResumeSyncGate()
    expect(gate.shouldSync('background')).toBe(false)
    expect(gate.shouldSync('inactive')).toBe(false)
    expect(gate.shouldSync('active')).toBe(true)
    expect(gate.shouldSync('active')).toBe(false)
  })
})
