/**
 * Record of posted notification rows, persisted across app restarts.
 *
 * When a work (ongoing/done) or pending-interaction notification is shown, its
 * (backendId, sessionId) pair and the row family are recorded; when a row is
 * cancelled, that family is evicted, and an entry disappears once neither row
 * is thought live. At startup the coordinator treats every recorded row as
 * unconfirmed and cancels it — the ledger is the record of what the *previous*
 * process posted, and none of it is confirmed by the new one — so an orphaned
 * row can never outlive the process that posted it.
 *
 * The stored JSON keeps the original `backendId`/`sessionId` shape: the row
 * flags are written only when they differ from the pre-pending defaults (work
 * row present, no pending row), so a build that predates the pending row still
 * decodes every entry it reads.
 */

import { getAppStorage, type DshKeyValueStorage } from './storage'

/** The storage key the ledger lives under. */
export const kNotificationLedgerKey = 'notifications.posted_rows'

/** One session's recorded notification rows. */
export interface NotificationRowEntry {
  readonly backendId: string
  readonly sessionId: string
  /** Whether a work row (ongoing, or its promoted done notice) is posted. */
  readonly work: boolean
  /** Whether a pending-interaction row (approval or plan review) is posted. */
  readonly pending: boolean
}

/** Whether one entry records no row at all; it is then evicted. */
export function isNotificationRowEmpty(entry: NotificationRowEntry): boolean {
  return !entry.work && !entry.pending
}

/** The contract the notification coordinator and notifier share. */
export interface NotificationLedger {
  /** All currently recorded posted rows, one entry per session. */
  readEntries(): NotificationRowEntry[]
  /** Records that a work (ongoing/done) row was posted for this session. */
  recordWork(params: { readonly backendId: string; readonly sessionId: string }): void
  /** Records that a pending-interaction row was posted for this session. */
  recordPending(params: { readonly backendId: string; readonly sessionId: string }): void
  /** Evicts a cancelled work row; the entry survives while its pending row lives. */
  removeWork(params: { readonly backendId: string; readonly sessionId: string }): void
  /** Evicts a cancelled pending row; the entry survives while its work row lives. */
  removePending(params: { readonly backendId: string; readonly sessionId: string }): void
}

/** A ledger with the one operation the startup sweep needs beyond the contract. */
export interface MutableNotificationLedger extends NotificationLedger {
  /** Drops every recorded row (the sweep's terminal state). */
  clear(): void
}

/**
 * A storage-backed ledger. Production uses the process storage (MMKV); tests
 * build one over a memory adapter.
 */
export class StorageNotificationLedger implements MutableNotificationLedger {
  private readonly storage: DshKeyValueStorage | undefined

  /**
   * @param storage - the storage instance; defaults to the process storage,
   *   resolved lazily so importing this module never opens MMKV.
   */
  constructor(storage?: DshKeyValueStorage) {
    this.storage = storage
  }

  /** The storage this ledger reads and writes. */
  private get store(): DshKeyValueStorage {
    return this.storage ?? getAppStorage()
  }

  readEntries(): NotificationRowEntry[] {
    const raw = this.store.getString(kNotificationLedgerKey)
    if (raw === undefined || raw === '') return []
    let decoded: unknown
    try {
      decoded = JSON.parse(raw)
    } catch {
      return []
    }
    if (!Array.isArray(decoded)) return []
    const entries: NotificationRowEntry[] = []
    for (const item of decoded) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      const backendId = record.backendId
      const sessionId = record.sessionId
      if (typeof backendId !== 'string' || typeof sessionId !== 'string') continue
      // An entry written before the pending row existed carries neither flag;
      // it is a work row.
      const work = typeof record.work === 'boolean' ? record.work : true
      const pending = typeof record.pending === 'boolean' ? record.pending : false
      const entry: NotificationRowEntry = { backendId, sessionId, work, pending }
      if (!isNotificationRowEmpty(entry)) entries.push(entry)
    }
    return entries
  }

  recordWork(params: { readonly backendId: string; readonly sessionId: string }): void {
    this.update(params, { work: true })
  }

  recordPending(params: { readonly backendId: string; readonly sessionId: string }): void {
    this.update(params, { pending: true })
  }

  removeWork(params: { readonly backendId: string; readonly sessionId: string }): void {
    this.update(params, { work: false })
  }

  removePending(params: { readonly backendId: string; readonly sessionId: string }): void {
    this.update(params, { pending: false })
  }

  clear(): void {
    try {
      this.store.remove(kNotificationLedgerKey)
    } catch {
      // A ledger that cannot be cleared costs a redundant cancel, not data.
    }
  }

  /**
   * Sets the named row flags on the session's entry, creating it when a row is
   * being recorded and evicting it once neither row remains.
   */
  private update(
    params: { readonly backendId: string; readonly sessionId: string },
    patch: { readonly work?: boolean; readonly pending?: boolean },
  ): void {
    const entries = this.readEntries()
    const index = entries.findIndex(
      (entry) => entry.backendId === params.backendId && entry.sessionId === params.sessionId,
    )
    const existing = index < 0 ? null : entries[index]
    const entry: NotificationRowEntry = {
      backendId: params.backendId,
      sessionId: params.sessionId,
      work: patch.work ?? existing?.work ?? false,
      pending: patch.pending ?? existing?.pending ?? false,
    }
    if (existing !== null && notificationRowEntriesEqual(existing, entry)) return
    if (isNotificationRowEmpty(entry)) {
      if (existing === null) return
      entries.splice(index, 1)
    } else if (existing === null) {
      entries.push(entry)
    } else {
      entries[index] = entry
    }
    this.save(entries)
  }

  /** Writes the ledger; an empty ledger removes the key. */
  private save(entries: readonly NotificationRowEntry[]): void {
    try {
      if (entries.length === 0) {
        this.store.remove(kNotificationLedgerKey)
        return
      }
      this.store.set(kNotificationLedgerKey, JSON.stringify(entries.map(encodeEntry)))
    } catch {
      // Best-effort: a failed record costs one stale row at the next launch.
    }
  }
}

/** An in-memory ledger for tests and headless hosts. */
export class MemoryNotificationLedger extends StorageNotificationLedger {
  /**
   * @param initial - entries to seed.
   */
  constructor(initial: readonly NotificationRowEntry[] = []) {
    const storage = memoryStorageFor(initial)
    super(storage)
  }
}

/**
 * The app-wide ledger. Lazy storage resolution keeps MMKV out of the import
 * graph of every test that touches the state barrel.
 */
export const notificationLedger: MutableNotificationLedger = new StorageNotificationLedger()

/**
 * Build one isolated ledger.
 *
 * @param storage - the storage instance; defaults to the process storage.
 * @returns the ledger.
 */
export function createNotificationLedger(
  storage?: DshKeyValueStorage,
): MutableNotificationLedger {
  return new StorageNotificationLedger(storage)
}

/** The stored shape: the original two fields, flags only when non-default. */
function encodeEntry(entry: NotificationRowEntry): Record<string, unknown> {
  const encoded: Record<string, unknown> = {
    backendId: entry.backendId,
    sessionId: entry.sessionId,
  }
  if (!entry.work) encoded.work = false
  if (entry.pending) encoded.pending = true
  return encoded
}

/** Whether two ledger entries are equal. */
function notificationRowEntriesEqual(
  left: NotificationRowEntry,
  right: NotificationRowEntry,
): boolean {
  return (
    left.backendId === right.backendId &&
    left.sessionId === right.sessionId &&
    left.work === right.work &&
    left.pending === right.pending
  )
}

/** A private memory storage seeded with one encoded ledger. */
function memoryStorageFor(entries: readonly NotificationRowEntry[]): DshKeyValueStorage {
  const values: Record<string, string | boolean | number> = {}
  if (entries.length > 0) {
    values[kNotificationLedgerKey] = JSON.stringify(entries.map(encodeEntry))
  }
  const map = new Map<string, string | boolean | number>(Object.entries(values))
  return {
    id: 'notification-ledger-memory',
    getString: (key) => {
      const value = map.get(key)
      return typeof value === 'string' ? value : undefined
    },
    getBoolean: (key) => {
      const value = map.get(key)
      return typeof value === 'boolean' ? value : undefined
    },
    getNumber: (key) => {
      const value = map.get(key)
      return typeof value === 'number' ? value : undefined
    },
    set: (key, value) => {
      map.set(key, value)
    },
    remove: (key) => map.delete(key),
    contains: (key) => map.has(key),
    getAllKeys: () => [...map.keys()],
    clearAll: () => {
      map.clear()
    },
  }
}
