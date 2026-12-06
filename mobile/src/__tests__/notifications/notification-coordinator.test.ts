/**
 * The app-wide coordinator: per-enabled-backend centers, the startup ledger
 * sweep, channel sync, merged work-in-flight, foreground toast fan-out, tap
 * targets and disposal.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type {
  AppNotificationEvent,
  SessionSummary,
  WorkingSessionDecision,
} from '../../domain'
import { setLocale } from '../../i18n'
import {
  createPlatformNotificationTransporter,
  NotificationCoordinator,
  type NotificationCoordinatorOptions,
} from '../../notifications/notification-coordinator'
import type {
  ChangeSignal,
  NotificationTransporter,
  SessionSnapshotSource,
} from '../../notifications/app-notification-center'
import {
  MemoryNotificationLedger,
  type NotificationRowEntry,
} from '../../state/notification-ledger-store'
import {
  resetHostCoreBridgeForTesting,
  setHostCoreBridgeForTesting,
} from '../../platform/host-core'
import type { DshHostCoreBridge, EventSubscription } from '../../platform/contracts'
import { backendRow, sessionRow } from '../domain/fixtures'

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

/** A transporter that records every call. */
class FakeTransporter implements NotificationTransporter {
  readonly events: AppNotificationEvent[] = []
  readonly calls: string[] = []

  async show(event: AppNotificationEvent): Promise<void> {
    this.events.push(event)
  }

  async showWork(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push(`showWork:${params.backendId}:${params.work.sessionId}`)
  }

  async updateWorkBody(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push(`updateWorkBody:${params.backendId}:${params.work.sessionId}`)
  }

  async promoteWorkToDone(params: {
    readonly backendId: string
    readonly work: WorkingSessionDecision
  }): Promise<void> {
    this.calls.push(`promoteWorkToDone:${params.backendId}:${params.work.sessionId}`)
  }

  async cancelWork(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.calls.push(`cancelWork:${params.backendId}:${params.sessionId}`)
  }

  async cancelPending(params: {
    readonly backendId: string
    readonly sessionId: string
  }): Promise<void> {
    this.calls.push(`cancelPending:${params.backendId}:${params.sessionId}`)
  }
}

/** Build one coordinator over fake sources. */
function createCoordinator(options: {
  readonly backends?: readonly string[]
  readonly ledger?: MemoryNotificationLedger
  readonly transporter?: FakeTransporter
} = {}) {
  const enabled = { ids: options.backends ?? ['b1'] }
  const backendsChanged = new ManualSignal()
  const foregroundChanges = new ManualSignal()
  const snapshots = new Map<string, FakeSnapshots>()
  const centerOf = vi.fn<(backendId: string) => { sessions: FakeSnapshots } | null>(
    (backendId) => {
      const source = new FakeSnapshots()
      snapshots.set(backendId, source)
      return { sessions: source }
    },
  )
  const transporter = options.transporter ?? new FakeTransporter()
  const ledger =
    options.ledger ??
    new MemoryNotificationLedger([
      { backendId: 'b1', sessionId: 's1', work: true, pending: false },
      { backendId: 'b2', sessionId: 's2', work: false, pending: true },
    ])
  const foreground = { value: false }
  const selected = { value: null as string | null }
  const workInFlight: boolean[] = []
  const coordinator = new NotificationCoordinator({
    backends: () => enabled.ids.map((id) => backendRow({ id })),
    backendsChanged,
    hostLabelOf: (backendId) => `Host ${backendId}`,
    centerOf,
    isForegrounded: () => foreground.value,
    selectedSessionIdOf: () => selected.value,
    foregroundChanges,
    notificationsEnabled: () => true,
    allowsNotification: () => true,
    transporter,
    ledger,
    onWorkInFlight: (value) => workInFlight.push(value),
  } satisfies NotificationCoordinatorOptions)
  return {
    coordinator,
    enabled,
    backendsChanged,
    foregroundChanges,
    snapshots,
    centerOf,
    transporter,
    ledger,
    foreground,
    selected,
    workInFlight,
  }
}

/** A fake bridge capturing channel syncs and target subscriptions. */
function installBridge(options: { readonly coldStart?: { backendId: string; sessionId: string } } = {}) {
  const initialized: unknown[] = []
  const synced: unknown[] = []
  const remove = vi.fn<() => void>()
  const targetListeners: Array<(payload: unknown) => void> = []
  const bridge = {
    initializeNotifications: async (locale: unknown) => {
      initialized.push(locale)
      return options.coldStart ?? null
    },
    updateNotificationLocale: async (locale: unknown) => {
      synced.push(locale)
    },
    addListener: (eventName: string, listener: (payload: unknown) => void): EventSubscription => {
      if (eventName === 'onNotificationTarget') targetListeners.push(listener)
      return { remove }
    },
  } as unknown as DshHostCoreBridge
  setHostCoreBridgeForTesting(bridge)
  return {
    initialized,
    synced,
    remove,
    emitTarget: (payload: unknown) => {
      for (const listener of targetListeners) listener(payload)
    },
  }
}

afterEach(() => {
  resetHostCoreBridgeForTesting()
  vi.useRealTimers()
})

describe('startup duties', () => {
  it('sweeps the previous process rows and syncs the channels', async () => {
    const bridge = installBridge()
    const ledger = new MemoryNotificationLedger([
      { backendId: 'b1', sessionId: 's1', work: true, pending: false },
      { backendId: 'b2', sessionId: 's2', work: false, pending: true },
      { backendId: 'b3', sessionId: 's3', work: true, pending: true },
    ])
    const { coordinator, transporter } = createCoordinator({ ledger })

    await coordinator.start()

    expect(transporter.calls).toContain('cancelWork:b1:s1')
    expect(transporter.calls).toContain('cancelPending:b1:s1')
    expect(transporter.calls).toContain('cancelWork:b2:s2')
    expect(transporter.calls).toContain('cancelPending:b2:s2')
    expect(transporter.calls).toContain('cancelWork:b3:s3')
    expect(transporter.calls).toContain('cancelPending:b3:s3')
    expect(ledger.readEntries()).toEqual([])
    expect(bridge.initialized).toHaveLength(1)
    expect(bridge.synced).toHaveLength(1)
    expect(bridge.synced[0]).toMatchObject({
      workingChannelName: 'In progress',
      turnsChannelName: 'New replies',
      pendingChannelName: 'Needs your input',
    })
    coordinator.dispose()
  })

  it('is idempotent and drains an empty ledger without a sync repeat', async () => {
    const bridge = installBridge()
    const { coordinator } = createCoordinator({ ledger: new MemoryNotificationLedger() })
    await coordinator.start()
    await coordinator.start()
    expect(bridge.synced).toHaveLength(1)
    coordinator.dispose()
  })

  it('captures the cold-start target exactly once', async () => {
    installBridge({ coldStart: { backendId: 'b1', sessionId: 's1' } })
    const { coordinator } = createCoordinator({ ledger: new MemoryNotificationLedger() })
    await coordinator.start()
    expect(coordinator.takeColdStartTarget()).toEqual({ backendId: 'b1', sessionId: 's1' })
    expect(coordinator.takeColdStartTarget()).toBeNull()
    coordinator.dispose()
  })

  it('re-syncs the channels with the current locale copy on demand', async () => {
    const bridge = installBridge()
    const { coordinator } = createCoordinator()
    await coordinator.syncNotificationChannels()
    expect(bridge.synced.at(-1)).toMatchObject({ workingChannelName: 'In progress' })

    await setLocale('zh')
    try {
      await coordinator.syncNotificationChannels()
      expect(bridge.synced.at(-1)).toMatchObject({
        workingChannelName: '进行中',
        turnsChannelName: '新回复',
        pendingChannelName: '需要你处理',
      })
    } finally {
      await setLocale('en')
    }
    coordinator.dispose()
  })

  it('re-syncs the channels automatically on an i18n language change', async () => {
    const bridge = installBridge()
    const { coordinator } = createCoordinator()
    await coordinator.start()
    expect(bridge.synced.at(-1)).toMatchObject({ workingChannelName: 'In progress' })

    await setLocale('zh')
    try {
      for (let index = 0; index < 5; index++) await Promise.resolve()
      expect(bridge.synced.at(-1)).toMatchObject({ workingChannelName: '进行中' })
    } finally {
      await setLocale('en')
    }
    coordinator.dispose()
    // A disposed coordinator stops listening to the language.
    const syncedCount = bridge.synced.length
    await setLocale('zh')
    await setLocale('en')
    for (let index = 0; index < 5; index++) await Promise.resolve()
    expect(bridge.synced.length).toBe(syncedCount)
  })
})

describe('centers per enabled backend', () => {
  it('creates one center per backend and routes its snapshots', async () => {
    installBridge()
    const { coordinator, centerOf, snapshots, transporter } = createCoordinator({
      backends: ['b1', 'b2'],
      ledger: new MemoryNotificationLedger(),
    })
    await coordinator.start()

    expect(centerOf).toHaveBeenCalledWith('b1')
    expect(centerOf).toHaveBeenCalledWith('b2')

    snapshots.get('b1')?.emit([sessionRow({ id: 's1', running: true })])
    expect(transporter.calls).toEqual(['showWork:b1:s1'])

    snapshots.get('b2')?.emit([sessionRow({ id: 's2', running: true })])
    expect(transporter.calls).toContain('showWork:b2:s2')
    coordinator.dispose()
  })

  it('disposes a disabled backend center and cancels its rows', async () => {
    installBridge()
    const { coordinator, enabled, backendsChanged, snapshots, transporter } = createCoordinator({
      backends: ['b1', 'b2'],
      ledger: new MemoryNotificationLedger(),
    })
    await coordinator.start()
    snapshots.get('b1')?.emit([sessionRow({ id: 's1', running: true })])
    expect(transporter.calls).toEqual(['showWork:b1:s1'])

    enabled.ids = ['b2']
    backendsChanged.fire()
    expect(transporter.calls).toContain('cancelWork:b1:s1')
    expect(snapshots.get('b1')?.listeners.size).toBe(0)
    coordinator.dispose()
  })

  it('retries a backend whose wiring was not ready, on the next reconcile', async () => {
    installBridge()
    const { coordinator, centerOf, enabled, backendsChanged, snapshots } = createCoordinator({
      backends: ['b1'],
      ledger: new MemoryNotificationLedger(),
    })
    centerOf.mockReturnValueOnce(null)
    await coordinator.start()
    expect(snapshots.has('b1')).toBe(false)

    enabled.ids = ['b1', 'b2']
    backendsChanged.fire()
    // b1 wiring was consumed by the null answer; a later reconcile retries it
    // and also wires the newly enabled b2.
    expect(centerOf).toHaveBeenCalledTimes(3)
    expect(snapshots.has('b1')).toBe(true)
    coordinator.dispose()
  })
})

describe('merged work-in-flight', () => {
  it('emits only when the merged fact changes', async () => {
    installBridge()
    const { coordinator, snapshots, workInFlight } = createCoordinator({
      backends: ['b1', 'b2'],
      ledger: new MemoryNotificationLedger(),
    })
    await coordinator.start()

    snapshots.get('b1')?.emit([sessionRow({ id: 's1', running: true })])
    snapshots.get('b2')?.emit([sessionRow({ id: 's2', running: true })])
    expect(workInFlight).toEqual([true])

    snapshots.get('b1')?.emit([sessionRow({ id: 's1' })])
    expect(workInFlight).toEqual([true])
    snapshots.get('b2')?.emit([sessionRow({ id: 's2' })])
    expect(workInFlight).toEqual([true, false])
    expect(coordinator.workInFlight).toBe(false)
    coordinator.dispose()
  })
})

describe('surfaces', () => {
  it('fans foreground toasts out from every center', async () => {
    installBridge()
    const { coordinator, snapshots, foreground } = createCoordinator({
      ledger: new MemoryNotificationLedger(),
    })
    await coordinator.start()
    foreground.value = true
    const toasts: AppNotificationEvent[] = []
    coordinator.subscribeForegroundEvents((event) => toasts.push(event))

    snapshots.get('b1')?.emit([sessionRow({ id: 's1', running: true })])
    snapshots.get('b1')?.emit([sessionRow({ id: 's1', completed: true })])
    expect(toasts.map((event) => event.kind)).toEqual(['otherTurnComplete'])
    coordinator.dispose()
  })

  it('forwards notification taps to subscribers', async () => {
    const bridge = installBridge()
    const { coordinator } = createCoordinator({ ledger: new MemoryNotificationLedger() })
    await coordinator.start()
    const targets: Array<{ backendId: string; sessionId: string }> = []
    const unsubscribe = coordinator.subscribeTargets((target) => targets.push(target))

    bridge.emitTarget({ backendId: 'b1', sessionId: 's1' })
    expect(targets).toEqual([{ backendId: 'b1', sessionId: 's1' }])
    unsubscribe()
    bridge.emitTarget({ backendId: 'b1', sessionId: 's2' })
    expect(targets).toHaveLength(1)
    coordinator.dispose()
  })

  it('disposes every center and releases its native subscriptions', async () => {
    const bridge = installBridge()
    const { coordinator, snapshots, transporter } = createCoordinator({
      ledger: new MemoryNotificationLedger(),
    })
    await coordinator.start()
    snapshots.get('b1')?.emit([sessionRow({ id: 's1', running: true })])
    coordinator.dispose()

    expect(transporter.calls).toContain('cancelWork:b1:s1')
    expect(bridge.remove).toHaveBeenCalledTimes(1)
    expect(snapshots.get('b1')?.listeners.size).toBe(0)

    transporter.calls.length = 0
    await coordinator.start()
    expect(transporter.calls).toEqual([])
  })
})

describe('PlatformNotificationTransporter', () => {
  it('records pending rows and forwards every OS call', async () => {
    const bridgeCalls: string[] = []
    const bridge = {
      postNotification: async () => {
        bridgeCalls.push('show')
      },
      showWorkNotification: async () => {
        bridgeCalls.push('showWork')
      },
      cancelWorkNotification: async () => {
        bridgeCalls.push('cancelWork')
      },
      cancelPendingNotification: async () => {
        bridgeCalls.push('cancelPending')
      },
    } as unknown as DshHostCoreBridge
    setHostCoreBridgeForTesting(bridge)

    const ledger = new MemoryNotificationLedger()
    const transporter = createPlatformNotificationTransporter(ledger)
    const work: WorkingSessionDecision = {
      sessionId: 's1',
      sessionTitle: 'Fix it',
      state: 'working',
      sessionContext: null,
      hostLabel: null,
      pending: null,
    }

    await transporter.show({
      kind: 'approvalRequested',
      backendId: 'b1',
      sessionId: 's1',
      sessionTitle: 'Fix it',
      sessionContext: null,
      replyPreview: null,
      hostLabel: null,
    })
    await transporter.showWork({ backendId: 'b1', work })
    await transporter.cancelWork({ backendId: 'b1', sessionId: 's1' })
    await transporter.cancelPending({ backendId: 'b1', sessionId: 's1' })

    expect(bridgeCalls).toEqual(['show', 'showWork', 'cancelWork', 'cancelPending'])
    expect(ledger.readEntries()).toEqual([])
  })

  it('keeps a turn completion off the pending ledger row', async () => {
    const bridge = {
      postNotification: async () => undefined,
    } as unknown as DshHostCoreBridge
    setHostCoreBridgeForTesting(bridge)
    const ledger = new MemoryNotificationLedger([
      { backendId: 'b1', sessionId: 's1', work: true, pending: false } satisfies NotificationRowEntry,
    ])
    const transporter = createPlatformNotificationTransporter(ledger)
    await transporter.show({
      kind: 'otherTurnComplete',
      backendId: 'b1',
      sessionId: 's1',
      sessionTitle: 'Fix it',
      sessionContext: null,
      replyPreview: null,
      hostLabel: null,
    })
    expect(ledger.readEntries()).toEqual([
      { backendId: 'b1', sessionId: 's1', work: true, pending: false },
    ])
  })
})
