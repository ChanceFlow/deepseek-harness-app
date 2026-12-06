/**
 * HostPool policy: LRU order, the active-host protection, revision fencing,
 * configuration reconciliation and duplicate-id rejection.
 */

import { describe, expect, it } from 'vitest'

import { HostPool, HostPoolPolicy } from '../../domain'

describe('HostPoolPolicy', () => {
  it('defaults to a three-host budget that protects the active host', () => {
    const policy = new HostPoolPolicy()
    expect(policy.maxLive).toBe(3)
    expect(policy.protectActive).toBe(true)
    expect(HostPoolPolicy.defaultMaxLive).toBe(3)
    expect(HostPoolPolicy.defaultProtectActive).toBe(true)
  })

  it('rejects a budget that could release every WebView', () => {
    expect(() => new HostPoolPolicy({ maxLive: 0 })).toThrow(RangeError)
    expect(() => new HostPoolPolicy({ maxLive: 2.5 })).toThrow(RangeError)
  })
})

describe('HostPool', () => {
  it('starts every configured host released with no active host', () => {
    const pool = new HostPool({ hostIds: ['a', 'b'] })

    expect(pool.hostIds).toEqual(['a', 'b'])
    expect(pool.liveIds).toEqual([])
    expect(pool.activeId).toBeNull()
    expect(pool.stateOf('a')).toBe('released')
    expect(pool.revisionOf('a')).toBe(0)
    expect(pool.entryOf('missing')).toBeNull()
  })

  it('marks a touched host live and active, appending an unknown id', () => {
    const pool = new HostPool({ hostIds: ['a'] })

    pool.touch('b')

    expect(pool.hostIds).toEqual(['a', 'b'])
    expect(pool.activeId).toBe('b')
    expect(pool.stateOf('b')).toBe('live')
    expect(pool.liveIds).toEqual(['b'])
  })

  it('evicts the least-recently-used host beyond the live budget', () => {
    const pool = new HostPool({ hostIds: ['a', 'b', 'c', 'd'] })

    pool.touch('a')
    pool.touch('b')
    pool.touch('c')
    pool.touch('d')

    // active d is protected; a has the oldest stamp among the rest.
    expect(pool.liveIds).toEqual(['b', 'c', 'd'])
    expect(pool.stateOf('a')).toBe('released')
    expect(pool.activeId).toBe('d')

    pool.touch('a')
    expect(pool.liveIds).toEqual(['a', 'c', 'd'])
    expect(pool.stateOf('b')).toBe('released')
    expect(pool.activeId).toBe('a')
  })

  it('never evicts the active host while protection is on', () => {
    const pool = new HostPool({ hostIds: ['a', 'b', 'c', 'd'] })

    pool.touch('a')
    pool.touch('b')
    pool.touch('c')
    pool.touch('d')
    pool.touch('a')

    // active a was touched last; b is now the oldest unprotected host.
    expect(pool.liveIds).toContain('a')
    expect(pool.stateOf('b')).toBe('released')
  })

  it('may release and evict the active host when protection is off', () => {
    const policy = new HostPoolPolicy({ maxLive: 2, protectActive: false })
    const pool = new HostPool({ hostIds: ['a', 'b', 'c'], policy })

    pool.touch('a')
    pool.release('a')
    expect(pool.activeId).toBe('a')
    expect(pool.stateOf('a')).toBe('released')

    pool.touch('b')
    pool.touch('c')
    pool.touch('a')
    // Live set was b,c,a = 3 > 2; b was least recently used. liveIds keeps
    // configuration order, not recency order.
    expect(pool.liveIds).toEqual(['a', 'c'])
    expect(pool.stateOf('b')).toBe('released')
  })

  it('keeps the active host protected when a newer host evicts below the budget', () => {
    const pool = new HostPool({ policy: new HostPoolPolicy({ maxLive: 1 }) })

    pool.touch('a')
    pool.touch('b')

    // With one protected host and a budget of one, the only candidate is a,
    // which was just released; the pool settles at one live host.
    expect(pool.liveIds).toEqual(['b'])
    expect(pool.stateOf('a')).toBe('released')
  })

  it('rejects duplicate ids before mutating anything', () => {
    expect(() => new HostPool({ hostIds: ['a', 'a'] })).toThrow('duplicate host id "a"')

    const pool = new HostPool({ hostIds: ['a'] })
    pool.touch('a')
    expect(() => pool.setHosts(['b', 'c', 'b'])).toThrow('duplicate host id "b"')
    // Nothing changed: the original entry is still live and active.
    expect(pool.hostIds).toEqual(['a'])
    expect(pool.stateOf('a')).toBe('live')
    expect(pool.activeId).toBe('a')
  })

  it('preserves state, revision and use stamp across setHosts', () => {
    const pool = new HostPool({ hostIds: ['a', 'b', 'c'] })
    pool.touch('a')
    pool.bumpRevision('a')
    const entry = pool.entryOf('a')

    pool.setHosts(['a', 'b'])

    expect(pool.entryOf('a')).toEqual(entry)
    expect(pool.hostIds).toEqual(['a', 'b'])
    // A removed host is released and forgets its revision.
    expect(pool.stateOf('c')).toBe('released')
    expect(pool.revisionOf('c')).toBe(0)
  })

  it('clears the active host when the configuration removes it', () => {
    const pool = new HostPool({ hostIds: ['a', 'b'] })
    pool.touch('b')

    pool.setHosts(['a'])

    expect(pool.activeId).toBeNull()
    expect(pool.stateOf('b')).toBe('released')
  })

  it('bumps revisions without touching state, active host or use stamp', () => {
    const pool = new HostPool({ hostIds: ['a', 'b'] })
    pool.touch('a')
    const before = pool.entryOf('a')

    pool.bumpRevision('a')

    expect(pool.revisionOf('a')).toBe(1)
    expect(pool.entryOf('a')?.state).toBe(before?.state)
    expect(pool.entryOf('a')?.lastUsed).toBe(before?.lastUsed)
    expect(pool.activeId).toBe('a')
    // An unknown id is ignored rather than resurrected.
    pool.bumpRevision('gone')
    expect(pool.hostIds).toEqual(['a', 'b'])
  })

  it('releases a single host idempotently and skips the protected active host', () => {
    const pool = new HostPool({ hostIds: ['a', 'b'] })
    pool.touch('a')

    // a is active, so protection refuses the release.
    pool.release('a')
    expect(pool.stateOf('a')).toBe('live')

    // b has no WebView yet: release is a no-op.
    pool.release('b')
    expect(pool.stateOf('b')).toBe('released')

    // Touching b moves the active host; a is now releasable.
    pool.touch('b')
    pool.release('a')
    pool.release('a')
    expect(pool.stateOf('a')).toBe('released')
    expect(pool.stateOf('b')).toBe('live')
    expect(pool.stateOf('missing')).toBe('released')
  })

  it('evicts only down to the configured budget on demand', () => {
    const pool = new HostPool({
      hostIds: ['a', 'b', 'c', 'd'],
      policy: new HostPoolPolicy({ maxLive: 4 }),
    })
    for (const id of ['a', 'b', 'c', 'd']) pool.touch(id)
    expect(pool.liveIds).toHaveLength(4)

    // Policy is immutable; a new pool with the same entries is how a memory
    // trim changes the budget, so the public evict() is only a no-op sweep.
    pool.evict()
    expect(pool.liveIds).toHaveLength(4)
  })
})
