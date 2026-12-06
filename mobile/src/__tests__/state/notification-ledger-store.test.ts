/**
 * The posted-row ledger: the two row families, their independent evictions, the
 * backward-compatible stored shape and restart persistence.
 */

import { describe, expect, it } from 'vitest'

import {
  createNotificationLedger,
  kNotificationLedgerKey,
  MemoryNotificationLedger,
  StorageNotificationLedger,
} from '../../state/notification-ledger-store'
import { createMemoryStorage } from '../../state/storage'

const target = { backendId: 'b1', sessionId: 's1' }

describe('StorageNotificationLedger', () => {
  it('starts empty and records the work row by default', () => {
    const score = createNotificationLedger(createMemoryStorage())
    expect(score.readEntries()).toEqual([])

    score.recordWork(target)
    expect(score.readEntries()).toEqual([{ ...target, work: true, pending: false }])
  })

  it('keeps the two row families independent', () => {
    const ledger = createNotificationLedger(createMemoryStorage())
    ledger.recordWork(target)
    ledger.recordPending(target)
    expect(ledger.readEntries()).toEqual([{ ...target, work: true, pending: true }])

    ledger.removeWork(target)
    expect(ledger.readEntries()).toEqual([{ ...target, work: false, pending: true }])

    // Cancelling a pending row that was never recorded is a no-op.
    ledger.removePending({ backendId: 'b1', sessionId: 'other' })
    expect(ledger.readEntries()).toHaveLength(1)

    ledger.removePending(target)
    expect(ledger.readEntries()).toEqual([])
  })

  it('writes the original two-field shape for a plain work row', () => {
    const storage = createMemoryStorage()
    const ledger = createNotificationLedger(storage)
    ledger.recordWork(target)
    expect(JSON.parse(storage.getString(kNotificationLedgerKey) ?? '[]')).toEqual([
      { backendId: 'b1', sessionId: 's1' },
    ])

    ledger.recordPending(target)
    expect(JSON.parse(storage.getString(kNotificationLedgerKey) ?? '[]')).toEqual([
      { backendId: 'b1', sessionId: 's1', pending: true },
    ])
  })

  it('decodes legacy entries that carry no flags as work rows', () => {
    const storage = createMemoryStorage({
      [kNotificationLedgerKey]: JSON.stringify([
        { backendId: 'b1', sessionId: 's1' },
        { backendId: 'b1', sessionId: 's2', work: false, pending: true },
        { backendId: 'b1', sessionId: 's3', work: false, pending: false },
        { backendId: 4, sessionId: 'bad' },
        'garbage',
      ]),
    })
    const ledger = createNotificationLedger(storage)
    expect(ledger.readEntries()).toEqual([
      { backendId: 'b1', sessionId: 's1', work: true, pending: false },
      { backendId: 'b1', sessionId: 's2', work: false, pending: true },
    ])
  })

  it('survives a restart through the same storage', () => {
    const storage = createMemoryStorage()
    const first = createNotificationLedger(storage)
    first.recordWork(target)
    first.recordPending({ backendId: 'b2', sessionId: 's2' })

    const restarted = createNotificationLedger(storage)
    expect(restarted.readEntries()).toEqual([
      { ...target, work: true, pending: false },
      { backendId: 'b2', sessionId: 's2', work: false, pending: true },
    ])
  })

  it('treats a corrupt document as empty and clears the key', () => {
    const storage = createMemoryStorage({ [kNotificationLedgerKey]: '{oops' })
    const ledger = createNotificationLedger(storage)
    expect(ledger.readEntries()).toEqual([])

    ledger.recordWork(target)
    expect(ledger.readEntries()).toHaveLength(1)
    ledger.clear()
    expect(ledger.readEntries()).toEqual([])
    expect(storage.contains(kNotificationLedgerKey)).toBe(false)
  })
})

describe('MemoryNotificationLedger', () => {
  it('seeds entries through the same encoder and evicts both rows', () => {
    const ledger = new MemoryNotificationLedger([
      { backendId: 'b1', sessionId: 's1', work: true, pending: true },
    ])
    expect(ledger.readEntries()).toEqual([
      { backendId: 'b1', sessionId: 's1', work: true, pending: true },
    ])
    ledger.removeWork({ backendId: 'b1', sessionId: 's1' })
    ledger.removePending({ backendId: 'b1', sessionId: 's1' })
    expect(ledger.readEntries()).toEqual([])
  })

  it('is a StorageNotificationLedger over a private memory store', () => {
    expect(new MemoryNotificationLedger()).toBeInstanceOf(StorageNotificationLedger)
  })
})
