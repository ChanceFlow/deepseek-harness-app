/**
 * The per-backend center: roster filtering, baseline seeding, transient routing,
 * the ongoing work-row diff, the pending-row diff, the turn-outcome probe and
 * disposal.
 */

import { describe, expect, it, vi } from 'vitest'

import type {
  AppNotificationEvent,
  AppNotificationKind,
  SessionSummary,
  TurnOutcomeFacts,
  WorkingSessionDecision,
} from '../../domain'
import {
  AppNotificationCenter,
  type AppNotificationCenterOptions,
  type ChangeSignal,
  type NotificationTransporter,
  type SessionSnapshotSource,
  type TurnOutcomeProbe,
} from '../../notifications/app-notification-center'
import { sessionRow } from '../domain/fixtures'

/** A manually driven roster source. */
class FakeSnapshots implements SessionSnapshotSource {
  readonly listeners = new Set<(sessions: readonly SessionSummary[]) => void>()

  subscribe(listener: (sessions: readonly SessionSummary[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(sessions: readonly SessionSummary[]): void {
    for (const listener of Array.from(this.listeners)) listener(sessions)
  }
}

/** A manually fired invalidation signal. */
class ManualSignal implements ChangeSignal {
  readonly listeners = new Set<() => void>()

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  fire(): void {
    for (const listener of Array.from(this.listeners)) listener()
  }
}

type WorkMethod =
  | 'showWork'
  | 'updateWorkBody'
  | 'promoteWorkToDone'
  | 'cancelWork'
  | 'cancelPending'

interface WorkCall {
  readonly method: WorkMethod
  readonly backendId: string
  readonly sessionId: string
  readonly decision?: WorkingSessionDecision
}

/** A transporter that records instead of posting. */
class FakeNotifier implements NotificationTransporter {
  readonly events: AppNotificationEvent[] = []
  readonly calls: WorkCall[] = []

  async show(event: AppNotificationEvent): Promise<void> {
    this.events.push(event)
  }

  async showWork(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push({
      method: 'showWork',
      backendId: params.backendId,
      sessionId: params.work.sessionId,
      decision: params.work,
    })
  }

  async updateWorkBody(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push({
      method: 'updateWorkBody',
      backendId: params.backendId,
      sessionId: params.work.sessionId,
      decision: params.work,
    })
  }

  async promoteWorkToDone(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push({
      method: 'promoteWorkToDone',
      backendId: params.backendId,
      sessionId: params.work.sessionId,
      decision: params.work,
    })
  }

  async cancelWork(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.calls.push({ method: 'cancelWork', ...params })
  }

  async cancelPending(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.calls.push({ method: 'cancelPending', ...params })
  }

  methods(): WorkMethod[] {
    return this.calls.map((call) => call.method)
  }
}

/** Build one center plus its fakes. */
function createCenter(overrides: Partial<AppNotificationCenterOptions> = {}) {
  const snapshots = new FakeSnapshots()
  const notifier = new FakeNotifier()
  const foreground = { value: false }
  const selected = { value: null as string | null }
  const foregroundSignal = new ManualSignal()
  const selectionSignal = new ManualSignal()
  const center = new AppNotificationCenter({
    backendId: 'b1',
    sessions: snapshots,
    isForegrounded: () => foreground.value,
    selectedSessionIdOf: () => selected.value,
    onBackground: (event) => {
      void notifier.show(event)
    },
    notifier,
    foregroundChanges: foregroundSignal,
    selectionChanges: selectionSignal,
    ...overrides,
  })
  return {
    center,
    snapshots,
    notifier,
    foreground,
    selected,
    foregroundSignal,
    selectionSignal,
  }
}

/** Flush the async probe path. */
async function flush(): Promise<void> {
  for (let index = 0; index < 5; index++) await Promise.resolve()
}

describe('baseline and transient routing', () => {
  it('seeds the detector on the first snapshot but still arms the work row', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', running: true })])

    expect(notifier.events).toEqual([])
    expect(notifier.methods()).toEqual(['showWork'])
    expect(notifier.calls[0]?.decision).toMatchObject({ state: 'working', pending: null })
  })

  it('promotes the work row and posts a completion when a running session idles', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', running: true })])
    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', completed: true })])

    expect(notifier.methods()).toEqual(['showWork', 'promoteWorkToDone'])
    expect(notifier.events).toHaveLength(1)
    expect(notifier.events[0]).toMatchObject({
      kind: 'otherTurnComplete',
      backendId: 'b1',
      sessionId: 's1',
    })
  })

  it('suppresses the banner for the watched session but still posts to the shade', () => {
    const { center, snapshots, notifier, foreground, selected } = createCenter()
    const toasts: AppNotificationEvent[] = []
    // Use a dedicated center so the toast subscription is on the same instance.
    foreground.value = true
    selected.value = 's1'
    center.subscribeForegroundEvents((event) => toasts.push(event))

    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', running: true })])
    // The watched session is suppressed from the ongoing row while in front.
    expect(notifier.methods()).toEqual([])

    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', completed: true })])
    expect(notifier.methods()).toEqual(['promoteWorkToDone'])
    expect(notifier.events).toHaveLength(1)
    expect(notifier.events[0]?.kind).toBe('selectedTurnComplete')
    expect(toasts).toEqual([])
  })

  it('banners a non-selected completion while foregrounded', () => {
    const { center, snapshots, notifier, foreground } = createCenter()
    const toasts: AppNotificationEvent[] = []
    foreground.value = true
    center.subscribeForegroundEvents((event) => toasts.push(event))

    snapshots.emit([sessionRow({ id: 'other', title: 'Other', running: true })])
    snapshots.emit([sessionRow({ id: 'other', title: 'Other', completed: true })])

    expect(notifier.events).toHaveLength(1)
    expect(toasts.map((event) => event.kind)).toEqual(['otherTurnComplete'])
  })

  it('stays silent in the banner while backgrounded', () => {
    const { center, snapshots, notifier } = createCenter()
    const toasts: AppNotificationEvent[] = []
    center.subscribeForegroundEvents((event) => toasts.push(event))

    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([sessionRow({ id: 's1', completed: true })])

    expect(notifier.events).toHaveLength(1)
    expect(toasts).toEqual([])
  })
})

describe('turn-outcome probe', () => {
  it('re-announces a failed turn with its preview', async () => {
    const turnProbe: TurnOutcomeProbe = {
      probe: async (): Promise<TurnOutcomeFacts> => ({
        outcome: 'failed',
        replyPreview: 'connection lost',
      }),
    }
    const { snapshots, notifier } = createCenter({ turnProbe })
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([sessionRow({ id: 's1', completed: true })])
    await flush()

    expect(notifier.events).toHaveLength(1)
    expect(notifier.events[0]).toMatchObject({
      kind: 'turnFailed',
      replyPreview: 'connection lost',
    })
  })

  it('maps a stopped turn and falls back to the fold on a probe failure', async () => {
    const stopped: TurnOutcomeProbe = {
      probe: async () => ({ outcome: 'stopped', replyPreview: null }),
    }
    const first = createCenter({ turnProbe: stopped })
    first.snapshots.emit([sessionRow({ id: 's1', running: true })])
    first.snapshots.emit([sessionRow({ id: 's1', completed: true })])
    await flush()
    expect(first.notifier.events[0]?.kind).toBe('turnStopped')

    const failing: TurnOutcomeProbe = {
      probe: async () => {
        throw new Error('timeline read failed')
      },
    }
    const second = createCenter({ turnProbe: failing })
    second.snapshots.emit([sessionRow({ id: 's1', running: true })])
    second.snapshots.emit([sessionRow({ id: 's1', completed: true })])
    await flush()
    expect(second.notifier.events[0]?.kind).toBe('otherTurnComplete')

    const empty: TurnOutcomeProbe = { probe: async () => null }
    const third = createCenter({ turnProbe: empty })
    third.snapshots.emit([sessionRow({ id: 's1', running: true })])
    third.snapshots.emit([sessionRow({ id: 's1', completed: true })])
    await flush()
    expect(third.notifier.events[0]?.kind).toBe('otherTurnComplete')
  })

  it('does not probe interaction events', async () => {
    const probe = vi.fn<(sessionId: string) => Promise<TurnOutcomeFacts | null>>(async () => null)
    const { snapshots } = createCenter({ turnProbe: { probe } })
    snapshots.emit([])
    snapshots.emit([sessionRow({ id: 's1', pendingInteraction: 'approval' })])
    await flush()
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('pending-interaction row', () => {
  it('posts on a new approval and cancels when it resolves', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([])
    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', pendingInteraction: 'approval' })])

    expect(notifier.methods()).toEqual(['showWork'])
    expect(notifier.calls[0]?.decision).toMatchObject({
      state: 'waiting',
      pending: 'approval',
    })
    expect(notifier.events[0]?.kind).toBe('approvalRequested')

    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it' })])
    expect(notifier.methods().slice(-2)).toEqual(['cancelWork', 'cancelPending'])
  })

  it('cancels a changed interaction and posts the new row', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([])
    snapshots.emit([sessionRow({ id: 's1', pendingInteraction: 'approval' })])
    notifier.calls.length = 0
    notifier.events.length = 0

    snapshots.emit([sessionRow({ id: 's1', pendingInteraction: 'planReview' })])

    // The work row updates in place and the old pending row is cancelled
    // before the new event posts.
    expect(notifier.methods()).toEqual(['updateWorkBody', 'cancelPending'])
    expect(notifier.events.map((event) => event.kind)).toEqual(['planReviewRequested'])
  })

  it('does not cancel the pending row while the app watches the session', () => {
    const { snapshots, notifier, foreground, selected } = createCenter()
    foreground.value = true
    selected.value = 's1'
    snapshots.emit([])
    snapshots.emit([sessionRow({ id: 's1', pendingInteraction: 'approval' })])

    // Only the silent work row is suppressed; the alert row still ships.
    expect(notifier.methods()).toEqual([])
    expect(notifier.events[0]?.kind).toBe('approvalRequested')
  })
})

describe('roster filtering and change detection', () => {
  it('never folds subagent children or archived sessions', () => {
    const { snapshots, notifier } = createCenter()
    const roster = [
      sessionRow({ id: 'child', parentSessionId: 'parent', running: true }),
      sessionRow({ id: 'archived', archived: true, running: true }),
    ]
    snapshots.emit(roster)
    snapshots.emit(roster)
    expect(notifier.calls).toEqual([])
    expect(notifier.events).toEqual([])
  })

  it('skips the folds for an equal roster', () => {
    const { snapshots, notifier } = createCenter()
    const roster = [sessionRow({ id: 's1', running: true })]
    snapshots.emit(roster)
    snapshots.emit(roster)
    expect(notifier.methods()).toEqual(['showWork'])
  })

  it('re-folds a re-published roster that changed a fact', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([sessionRow({ id: 's1', title: 'Fix it', running: true })])
    // A rename reaches the same (id, tag) row through updateWorkBody.
    snapshots.emit([sessionRow({ id: 's1', title: 'Renamed', running: true, updatedAt: 5 })])
    expect(notifier.methods()).toEqual(['showWork', 'updateWorkBody'])
  })

  it('cancels the row of a session deleted from the roster', () => {
    const { snapshots, notifier } = createCenter()
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([])
    expect(notifier.methods()).toEqual(['showWork', 'cancelWork'])
  })
})

describe('preferences gate and invalidation', () => {
  it('cancels applied rows when notifications are switched off', () => {
    const enabled = { value: true }
    const { snapshots, notifier } = createCenter({
      notificationsEnabled: () => enabled.value,
    })
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    expect(notifier.methods()).toEqual(['showWork'])

    enabled.value = false
    snapshots.emit([sessionRow({ id: 's1', running: true, updatedAt: 2 })])
    expect(notifier.methods()).toEqual(['showWork', 'cancelWork'])
    expect(notifier.events).toEqual([])
  })

  it('routes nothing when the kind is not allowed', () => {
    const { snapshots, notifier } = createCenter({
      allowsNotification: (kind: AppNotificationKind) => kind !== 'otherTurnComplete',
    })
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([sessionRow({ id: 's1', completed: true })])
    expect(notifier.events).toEqual([])
    // The declarative work row still promotes; only the transient is gated.
    expect(notifier.methods()).toEqual(['showWork', 'promoteWorkToDone'])
  })

  it('reconciles on the foreground and selection invalidation signals', () => {
    const { snapshots, notifier, foreground, selected, foregroundSignal, selectionSignal } =
      createCenter()
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    expect(notifier.methods()).toEqual(['showWork'])

    foreground.value = true
    selected.value = 's1'
    foregroundSignal.fire()
    expect(notifier.methods()).toEqual(['showWork', 'cancelWork'])

    // Moving the selection off the session re-arms the row.
    selected.value = null
    selectionSignal.fire()
    expect(notifier.methods()).toEqual(['showWork', 'cancelWork', 'showWork'])
  })
})

describe('work-in-flight and disposal', () => {
  it('emits work-in-flight edges for running or waiting root sessions', () => {
    const { center, snapshots } = createCenter()
    const seen: boolean[] = []
    center.subscribeWorkInFlight((value) => seen.push(value))

    snapshots.emit([])
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([sessionRow({ id: 's1', running: true, updatedAt: 2 })])
    snapshots.emit([sessionRow({ id: 's2', pendingInteraction: 'question' })])
    snapshots.emit([sessionRow({ id: 's2' })])

    expect(seen).toEqual([true, false])
    expect(center.hasWorkInFlight).toBe(false)
  })

  it('cancels its rows and unsubscribes on dispose', () => {
    const { center, snapshots, notifier } = createCenter()
    snapshots.emit([sessionRow({ id: 's1', running: true })])
    snapshots.emit([sessionRow({ id: 's2', pendingInteraction: 'approval' })])

    center.dispose()
    expect(notifier.methods()).toContain('cancelWork')
    expect(notifier.methods()).toContain('cancelPending')
    expect(snapshots.listeners.size).toBe(0)

    notifier.calls.length = 0
    snapshots.emit([sessionRow({ id: 's3', running: true })])
    expect(notifier.calls).toEqual([])
  })
})
