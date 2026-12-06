/**
 * Which configured backends hold a live WebView, and which are released to
 * reload on their next visit.
 *
 * A WebView is the expensive resource in the shell: each configured dsh host
 * keeps one so switching is instant, but several warm hosts cost more memory
 * than a phone tolerates. This pool is the policy that decides the live set —
 * the most recently used hosts win, the active host is protected by default,
 * and everything beyond {@link HostPoolPolicy.maxLive} is released. A released
 * host is not broken: it has no WebView, so its next `touch` rebuilds it from
 * the configured URL.
 *
 * The pool is deliberately platform-free: a state machine a unit test drives,
 * while the shell reconciles real WebView instances against `liveIds` and
 * `activeId` afterwards.
 */

/** A fresh host has never had its URL edited. */
export const kInitialHostRevision = 0

/** A host that has never been touched. */
const kNeverUsed = 0

/** How many WebViews the shell keeps alive, and whether the active one is exempt. */
export class HostPoolPolicy {
  /** The default live-WebView budget: the active host plus two warm hosts. */
  static readonly defaultMaxLive = 3

  /** By default the host on screen is exempt from eviction and release. */
  static readonly defaultProtectActive = true

  /** The most hosts that may hold a live WebView at once. */
  readonly maxLive: number

  /**
   * Whether the active host is exempt from eviction and from `release`.
   *
   * A shell that deliberately reclaims every WebView — while backgrounded,
   * for example — clears this so `release` may take the active host too.
   */
  readonly protectActive: boolean

  /**
   * @param options - overrides for the live budget and active protection.
   * @throws {RangeError} when `maxLive` is below one (a pool that may hold
   *   none would release the host the user is looking at).
   */
  constructor(
    options: {
      readonly maxLive?: number
      readonly protectActive?: boolean
    } = {},
  ) {
    const maxLive = options.maxLive ?? HostPoolPolicy.defaultMaxLive
    if (!Number.isInteger(maxLive) || maxLive < 1) {
      throw new RangeError('maxLive must be an integer of at least 1')
    }
    this.maxLive = maxLive
    this.protectActive = options.protectActive ?? HostPoolPolicy.defaultProtectActive
  }
}

/** Whether a host's WebView is retained or must be rebuilt from its URL. */
export type HostPoolState = 'live' | 'released'

/** One configured host's state in the pool. */
export interface HostPoolEntry {
  /** Stable backend id. */
  readonly id: string
  /**
   * Increments on every {@link HostPool.bumpRevision}. A WebView that loaded an
   * older revision must reload, so the revision is the shell's reload fence.
   */
  readonly revision: number
  /** Whether a WebView currently exists for this host. */
  readonly state: HostPoolState
  /**
   * Monotonic use stamp; larger is more recent. The LRU victim is the live
   * entry with the smallest stamp.
   */
  readonly lastUsed: number
}

/** The fresh entry for a configured host. */
function freshEntry(id: string): HostPoolEntry {
  return { id, revision: kInitialHostRevision, state: 'released', lastUsed: kNeverUsed }
}

/** The live-WebView policy over an ordered list of configured host ids. */
export class HostPool {
  /** The budget this pool enforces on every mutation. */
  readonly policy: HostPoolPolicy

  /** Insertion-ordered so `hostIds` and `liveIds` are deterministic. */
  private readonly entries = new Map<string, HostPoolEntry>()
  private active: string | null = null
  private clock = kNeverUsed

  /**
   * Starts every host released and no host active: the shell builds a WebView
   * on the first `touch`, not at configuration time.
   *
   * @param options - the initial configured host ids and the pool policy.
   * @throws {Error} when `hostIds` repeats an id (one id keys exactly one
   *   WebView); the call fails before mutating anything.
   */
  constructor(
    options: {
      readonly hostIds?: readonly string[]
      readonly policy?: HostPoolPolicy
    } = {},
  ) {
    this.policy = options.policy ?? new HostPoolPolicy()
    this.setHosts(options.hostIds ?? [])
  }

  /**
   * The host whose WebView is on screen, or null before the first `touch`.
   *
   * Active and live are independent facts: under protection the active host is
   * always live, but with protection off `release` may leave it active and
   * released.
   */
  get activeId(): string | null {
    return this.active
  }

  /** Every configured host id, in configuration order. */
  get hostIds(): readonly string[] {
    return [...this.entries.keys()]
  }

  /**
   * Live host ids in configuration order. The shell keeps exactly these
   * WebViews and disposes every other.
   */
  get liveIds(): readonly string[] {
    const live: string[] = []
    for (const entry of this.entries.values()) {
      if (entry.state === 'live') live.push(entry.id)
    }
    return live
  }

  /**
   * The current entry for one host.
   *
   * @param id - backend id.
   * @returns the entry, or null when the host is not configured.
   */
  entryOf(id: string): HostPoolEntry | null {
    return this.entries.get(id) ?? null
  }

  /**
   * The state of one host. An unknown or removed host is `released`: it has no
   * WebView to keep.
   *
   * @param id - backend id.
   * @returns the state.
   */
  stateOf(id: string): HostPoolState {
    return this.entries.get(id)?.state ?? 'released'
  }

  /**
   * The URL revision of one host; the fresh-host revision for an unknown id.
   *
   * @param id - backend id.
   * @returns the revision.
   */
  revisionOf(id: string): number {
    return this.entries.get(id)?.revision ?? kInitialHostRevision
  }

  /**
   * Makes one host active, marks it live and stamps it as most recently used,
   * then evicts the least-recently-used hosts beyond the live budget.
   *
   * An unknown id is appended to `hostIds` — a host discovered outside the
   * configured list still gets its WebView — so the order stays deterministic.
   *
   * @param id - backend id.
   */
  touch(id: string): void {
    const existing = this.entries.get(id) ?? freshEntry(id)
    this.entries.set(id, {
      ...existing,
      state: 'live',
      lastUsed: this.nextUse(),
    })
    this.active = id
    this.evict()
  }

  /**
   * Replaces the configured host list, keeping the list's order.
   *
   * Retained hosts keep their state, revision and use stamp; a removed host is
   * released (its WebView is dropped) and loses its revision. Removing the
   * active host clears `activeId`: protection cannot keep a WebView for a host
   * the configuration no longer contains.
   *
   * @param ids - the configured host ids, in configuration order.
   * @throws {Error} when the list repeats an id.
   */
  setHosts(ids: readonly string[]): void {
    this.requireUnique(ids)
    const next = new Map<string, HostPoolEntry>()
    for (const id of ids) {
      next.set(id, this.entries.get(id) ?? freshEntry(id))
    }
    this.entries.clear()
    for (const [id, entry] of next) this.entries.set(id, entry)
    if (this.active !== null && !this.entries.has(this.active)) this.active = null
    this.evict()
  }

  /**
   * Releases one host's WebView without evicting anything else.
   *
   * No-op for an unknown or already released host, and for the active host
   * while protection is on. With protection off the active host may be
   * released and stays `activeId` — the pool reports it released and the shell
   * rebuilds it on the next `touch`.
   *
   * @param id - backend id.
   */
  release(id: string): void {
    const entry = this.entries.get(id)
    if (entry === undefined || entry.state !== 'live' || this.isProtected(id)) return
    this.releaseEntry(id)
  }

  /**
   * Bumps one host's URL revision so a WebView that loaded an older revision
   * reloads.
   *
   * State, active host and use stamp are untouched: the active host reloads in
   * place to the edited URL instead of disappearing. An unknown id is ignored
   * so a late URL edit cannot resurrect a host that was just removed.
   *
   * @param id - backend id.
   */
  bumpRevision(id: string): void {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    this.entries.set(id, { ...entry, revision: entry.revision + 1 })
  }

  /**
   * Releases the least-recently-used live hosts until at most `maxLive`
   * remain.
   *
   * Every mutator already calls this, so the budget holds after each call; the
   * method is public for a shell-level memory trim or a policy change that
   * needs the same sweep without another mutation. Under protection the active
   * host is never a candidate.
   */
  evict(): void {
    while (this.liveCount() > this.policy.maxLive) {
      const victim = this.leastRecentlyUsed()
      if (victim === null) return
      this.releaseEntry(victim.id)
    }
  }

  /** Whether one id is exempt from release right now. */
  private isProtected(id: string): boolean {
    return this.policy.protectActive && id === this.active
  }

  /** The number of live entries. */
  private liveCount(): number {
    let count = 0
    for (const entry of this.entries.values()) {
      if (entry.state === 'live') count++
    }
    return count
  }

  /** The live, unprotected entry with the smallest use stamp. */
  private leastRecentlyUsed(): HostPoolEntry | null {
    let victim: HostPoolEntry | null = null
    for (const entry of this.entries.values()) {
      if (entry.state !== 'live' || this.isProtected(entry.id)) continue
      if (victim === null || entry.lastUsed < victim.lastUsed) victim = entry
    }
    return victim
  }

  /** Drops one host's WebView, keeping its revision and use stamp. */
  private releaseEntry(id: string): void {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    this.entries.set(id, { ...entry, state: 'released' })
  }

  /** Stamps a use strictly after every previous one. */
  private nextUse(): number {
    this.clock += 1
    return this.clock
  }

  /** Rejects a repeated id before any mutation is applied. */
  private requireUnique(ids: readonly string[]): void {
    const seen = new Set<string>()
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`duplicate host id "${id}"`)
      seen.add(id)
    }
  }
}
