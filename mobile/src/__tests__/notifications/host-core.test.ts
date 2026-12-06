/**
 * The DshHostCore/DshWebViewExt platform wrappers against the modules' own
 * native contracts: every call uses the native method name and argument shape,
 * every event uses the native event name, and an absent module answers the
 * documented no-op instead of throwing.
 *
 * Lives under the notifications test tree because the host-core bridge is the
 * notification/keep-alive platform seam; the modules under test are
 * `platform/host-core.ts` and `platform/webview-ext.ts`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ErrorLogEntry, ErrorLogLevel, ProcessExitReason } from '../../domain'
import {
  DshBridgeUnavailableError,
  KeepAliveUnsupportedError,
  type DshHostCoreBridge,
  type DshWebViewExtBridge,
  type EventSubscription,
  type KeepAliveNotificationCopy,
  type NativeProcessExitReason,
  type NativeTrustedFetchRequest,
  type NativeTrustedWsOpenRequest,
  type NotificationChannelsCopy,
  type NotificationPost,
  type NotificationRequest,
  type TelemetryConfig,
  type TrustedWsEvent,
  type WebDownloadEvent,
  type WebPermissionOutcome,
  type WorkNotificationPost,
  type WorkNotificationRequest,
} from '../../platform'
import {
  areNotificationsEnabled,
  cancelPendingNotification,
  cancelWorkNotification,
  connectTrustedWebSocket,
  getBatteryOptimizationStatus,
  getLastExitReasons,
  hostCoreKeepAliveService,
  initializePlatformNotifications,
  initializeTelemetryFromConfig,
  isHostCoreAvailable,
  kExitTraceTimeoutMs,
  notificationChannelHealth,
  openAppSettings,
  openNotificationSettings,
  parseNotificationTarget,
  parseTrustedWsEvent,
  readBatteryOptimizationStatus,
  readExitTrace,
  readLegacyBackendsJson,
  readProcessExitReasons,
  recordProcessExitReasons,
  recordTelemetryEvent,
  requestBatteryOptimizationExemption,
  requestIgnoreBatteryOptimizations,
  requestNotificationPermission,
  resetHostCoreBridgeForTesting,
  setHostCoreBridgeForTesting,
  shouldAttributeExit,
  showNotification,
  showWorkNotification,
  subscribeNetworkAvailable,
  subscribeNotificationTargets,
  syncNotificationChannels,
  trustedFetch,
  trustedHostOf,
} from '../../platform/host-core'
import {
  attachWebViewHooks,
  getWebViewExtBridge,
  isWebPermission,
  requestWebPermissions,
  resetWebViewExtBridgeForTesting,
  setTrustedHosts,
  setWebViewExtBridgeForTesting,
  subscribeWebDownloadEvents,
  subscribeWebPermissionBlocked,
} from '../../platform/webview-ext'
import { exitReason } from '../domain/fixtures'

/** Build a bridge with only the given native capabilities. */
function bridge(partial: Partial<DshHostCoreBridge>): DshHostCoreBridge {
  return partial as unknown as DshHostCoreBridge
}

/** A removable subscription plus its remove spy. */
function subscription(): {
  readonly sub: EventSubscription
  readonly remove: ReturnType<typeof vi.fn<() => void>>
} {
  const remove = vi.fn<() => void>()
  return { sub: { remove }, remove }
}

/** The localized channel copy the wrappers pass to the native module. */
const kLocale: NotificationChannelsCopy = {
  workingChannelName: 'In progress',
  workingChannelDescription: 'working description',
  turnsChannelName: 'New replies',
  turnsChannelDescription: 'turns description',
  pendingChannelName: 'Needs your input',
  pendingChannelDescription: 'pending description',
}

/** One rich transient post, as the notification layer composes it. */
function richPost(overrides: Partial<NotificationPost> = {}): NotificationPost {
  return {
    kind: 'turnFailed',
    backendId: 'b1',
    sessionId: 's1',
    target: { backendId: 'b1', sessionId: 's1' },
    channel: 'turns',
    channelName: 'New replies',
    channelDescription: 'turns description',
    title: 'Reply failed',
    body: '“Fix it” · host',
    priority: 'default',
    category: 'message',
    groupKey: 'host:b1',
    tag: 'b1/s1',
    id: 42,
    ...overrides,
  }
}

/** One rich ongoing/done post. */
function richWorkPost(overrides: Partial<WorkNotificationPost> = {}): WorkNotificationPost {
  return {
    backendId: 'b1',
    sessionId: 's1',
    title: 'Fix it',
    body: 'Waiting for your approval',
    state: 'waiting',
    target: { backendId: 'b1', sessionId: 's1' },
    channel: 'working',
    channelName: 'In progress',
    channelDescription: 'working description',
    ongoing: true,
    priority: 'low',
    category: 'progress',
    groupKey: 'host:b1',
    tag: 'b1/s1',
    id: 42,
    ...overrides,
  }
}

afterEach(() => {
  resetHostCoreBridgeForTesting()
  resetWebViewExtBridgeForTesting()
  vi.useRealTimers()
})

describe('legacy backends migration', () => {
  it('returns the document text or null', async () => {
    setHostCoreBridgeForTesting(
      bridge({ readLegacyBackendsJson: async () => '{"backends":[]}' }),
    )
    expect(await readLegacyBackendsJson()).toBe('{"backends":[]}')

    setHostCoreBridgeForTesting(bridge({ readLegacyBackendsJson: async () => '  ' }))
    expect(await readLegacyBackendsJson()).toBeNull()

    setHostCoreBridgeForTesting(
      bridge({
        readLegacyBackendsJson: async () => {
          throw new Error('unreadable')
        },
      }),
    )
    expect(await readLegacyBackendsJson()).toBeNull()

    setHostCoreBridgeForTesting(null)
    expect(await readLegacyBackendsJson()).toBeNull()
    expect(isHostCoreAvailable()).toBe(false)
  })
})

describe('native notification initialization and taps', () => {
  it('initializes with the localized copy and returns the cold-start target', async () => {
    const initializeNotifications = vi.fn<
      (locale: NotificationChannelsCopy) => Promise<{ backendId: string; sessionId: string } | null>
    >(async () => ({ backendId: 'b1', sessionId: 's1' }))
    setHostCoreBridgeForTesting(bridge({ initializeNotifications }))

    await expect(initializePlatformNotifications(kLocale)).resolves.toEqual({
      backendId: 'b1',
      sessionId: 's1',
    })
    expect(initializeNotifications).toHaveBeenCalledWith(kLocale)

    // An unusable answer is a plain launch, not a crash.
    setHostCoreBridgeForTesting(
      bridge({
        initializeNotifications: async () =>
          ({ backendId: 4 } as unknown as { backendId: string; sessionId: string }),
      }),
    )
    await expect(initializePlatformNotifications(kLocale)).resolves.toBeNull()

    setHostCoreBridgeForTesting(null)
    await expect(initializePlatformNotifications(kLocale)).resolves.toBeNull()
  })

  it('subscribes to the native onNotificationTarget event', () => {
    const { sub, remove } = subscription()
    const emitter = { fn: null as ((payload: unknown) => void) | null }
    setHostCoreBridgeForTesting(
      bridge({
        addListener: (eventName: string, listener: (payload: unknown) => void) => {
          expect(eventName).toBe('onNotificationTarget')
          emitter.fn = listener
          return sub
        },
      }),
    )
    const targets: Array<{ backendId: string; sessionId: string }> = []
    const unsubscribe = subscribeNotificationTargets((target) => targets.push(target))

    emitter.fn?.({ backendId: 'b1', sessionId: 's1' })
    emitter.fn?.({ backendId: 4, sessionId: 'bad' })
    emitter.fn?.('garbage')
    expect(targets).toEqual([{ backendId: 'b1', sessionId: 's1' }])

    unsubscribe()
    unsubscribe()
    expect(remove).toHaveBeenCalledTimes(1)
  })

  it('returns a no-op unsubscribe when the module cannot subscribe', () => {
    setHostCoreBridgeForTesting(null)
    expect(() => subscribeNotificationTargets(() => undefined)()).not.toThrow()
    setHostCoreBridgeForTesting(bridge({}))
    expect(() => subscribeNotificationTargets(() => undefined)()).not.toThrow()
  })

  it('parses a native target defensively', () => {
    expect(parseNotificationTarget({ backendId: 'b1', sessionId: 's1' })).toEqual({
      backendId: 'b1',
      sessionId: 's1',
    })
    expect(parseNotificationTarget({ backendId: 1, sessionId: 's1' })).toBeNull()
    expect(parseNotificationTarget('{"backendId":"b1","sessionId":"s1"}')).toBeNull()
    expect(parseNotificationTarget(null)).toBeNull()
  })
})

describe('native network monitor', () => {
  it('refcounts the monitor across subscribers and emits on the native event', () => {
    const startNetworkMonitor = vi.fn<() => Promise<void>>(async () => undefined)
    const stopNetworkMonitor = vi.fn<() => Promise<void>>(async () => undefined)
    const listeners: Array<(payload: unknown) => void> = []
    setHostCoreBridgeForTesting(
      bridge({
        addListener: (eventName: string, listener: (payload: unknown) => void) => {
          expect(eventName).toBe('onNetworkAvailable')
          listeners.push(listener)
          return { remove: vi.fn<() => void>() }
        },
        startNetworkMonitor,
        stopNetworkMonitor,
      }),
    )

    const first: boolean[] = []
    const second: boolean[] = []
    const unsubscribeFirst = subscribeNetworkAvailable((available) => first.push(available))
    const unsubscribeSecond = subscribeNetworkAvailable((available) => second.push(available))
    expect(startNetworkMonitor).toHaveBeenCalledTimes(1)

    for (const listener of listeners) listener({ at: 1_700_000_000_000 })
    expect(first).toEqual([true])
    expect(second).toEqual([true])

    unsubscribeFirst()
    expect(stopNetworkMonitor).not.toHaveBeenCalled()
    unsubscribeSecond()
    expect(stopNetworkMonitor).toHaveBeenCalledTimes(1)
    // A repeated unsubscribe never double-counts.
    unsubscribeFirst()
    expect(stopNetworkMonitor).toHaveBeenCalledTimes(1)
  })

  it('is inert when the module or its monitor is absent', async () => {
    setHostCoreBridgeForTesting(null)
    expect(() => subscribeNetworkAvailable(() => undefined)()).not.toThrow()

    setHostCoreBridgeForTesting(bridge({}))
    expect(() => subscribeNetworkAvailable(() => undefined)()).not.toThrow()

    // A failing native start must not break the subscription itself.
    const remove = vi.fn<() => void>()
    setHostCoreBridgeForTesting(
      bridge({
        addListener: () => ({ remove }),
        startNetworkMonitor: async () => {
          throw new Error('no permission')
        },
        stopNetworkMonitor: async () => undefined,
      }),
    )
    const unsubscribe = subscribeNetworkAvailable(() => undefined)
    await Promise.resolve()
    unsubscribe()
    await Promise.resolve()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})

describe('native notification permission and channel health', () => {
  it('reads the app switch from getNotificationChannelHealth', async () => {
    setHostCoreBridgeForTesting(null)
    expect(await notificationChannelHealth()).toEqual({
      appEnabled: true,
      replies: true,
      attention: true,
    })
    expect(await areNotificationsEnabled()).toBe(true)

    setHostCoreBridgeForTesting(
      bridge({
        getNotificationChannelHealth: async () => ({
          appEnabled: false,
          replies: true,
          attention: false,
        }),
      }),
    )
    expect(await notificationChannelHealth()).toEqual({
      appEnabled: false,
      replies: true,
      attention: false,
    })
    expect(await areNotificationsEnabled()).toBe(false)
  })

  it('treats a failed permission ask as a denial', async () => {
    setHostCoreBridgeForTesting(bridge({ requestNotificationPermission: async () => false }))
    expect(await requestNotificationPermission()).toBe(false)
    setHostCoreBridgeForTesting(
      bridge({
        requestNotificationPermission: async () => {
          throw new Error('no activity')
        },
      }),
    )
    expect(await requestNotificationPermission()).toBe(false)
    setHostCoreBridgeForTesting(null)
    expect(await requestNotificationPermission()).toBe(true)
  })
})

describe('native notification posts', () => {
  it('posts the native NotificationRequest shape', async () => {
    const postNotification = vi.fn<(request: NotificationRequest) => Promise<void>>(
      async () => undefined,
    )
    setHostCoreBridgeForTesting(bridge({ postNotification }))

    await showNotification(richPost())
    expect(postNotification).toHaveBeenCalledWith({
      kind: 'turnFailed',
      backendId: 'b1',
      sessionId: 's1',
      title: 'Reply failed',
      body: '“Fix it” · host',
    })
  })

  it('posts the native WorkNotificationRequest shape with its state', async () => {
    const showWorkNotificationNative = vi.fn<
      (request: WorkNotificationRequest) => Promise<void>
    >(async () => undefined)
    setHostCoreBridgeForTesting(bridge({ showWorkNotification: showWorkNotificationNative }))

    await showWorkNotification(richWorkPost())
    expect(showWorkNotificationNative).toHaveBeenCalledWith({
      backendId: 'b1',
      sessionId: 's1',
      title: 'Fix it',
      body: 'Waiting for your approval',
      state: 'waiting',
    })
  })

  it('cancels by two positional strings and syncs the locale copy', async () => {
    const cancelWorkNotificationNative = vi.fn<
      (backendId: string, sessionId: string) => Promise<void>
    >(async () => undefined)
    const cancelPendingNotificationNative = vi.fn<
      (backendId: string, sessionId: string) => Promise<void>
    >(async () => undefined)
    const updateNotificationLocale = vi.fn<
      (locale: NotificationChannelsCopy) => Promise<void>
    >(async () => undefined)
    setHostCoreBridgeForTesting(
      bridge({
        cancelWorkNotification: cancelWorkNotificationNative,
        cancelPendingNotification: cancelPendingNotificationNative,
        updateNotificationLocale,
      }),
    )

    await cancelWorkNotification('b1', 's1')
    await cancelPendingNotification('b2', 's2')
    await syncNotificationChannels(kLocale)
    expect(cancelWorkNotificationNative).toHaveBeenCalledWith('b1', 's1')
    expect(cancelPendingNotificationNative).toHaveBeenCalledWith('b2', 's2')
    expect(updateNotificationLocale).toHaveBeenCalledWith(kLocale)
  })

  it('swallows a failed native post (notifications never break a surface)', async () => {
    setHostCoreBridgeForTesting(
      bridge({
        postNotification: async () => {
          throw new Error('channel gone')
        },
        showWorkNotification: async () => {
          throw new Error('channel gone')
        },
        cancelWorkNotification: async () => {
          throw new Error('channel gone')
        },
      }),
    )
    await expect(showNotification(richPost())).resolves.toBeUndefined()
    await expect(showWorkNotification(richWorkPost())).resolves.toBeUndefined()
    await expect(cancelWorkNotification('b1', 's1')).resolves.toBeUndefined()
  })

  it('opens the notification and app settings pages', async () => {
    const openNotificationSettingsNative = vi.fn<
      (channelId?: string | null) => Promise<boolean>
    >(async () => true)
    const openAppSettingsNative = vi.fn<() => Promise<boolean>>(async () => true)
    setHostCoreBridgeForTesting(
      bridge({
        openNotificationSettings: openNotificationSettingsNative,
        openAppSettings: openAppSettingsNative,
      }),
    )
    expect(await openNotificationSettings('turns')).toBe(true)
    expect(await openNotificationSettings()).toBe(true)
    expect(await openAppSettings()).toBe(true)
    expect(openNotificationSettingsNative).toHaveBeenNthCalledWith(1, 'turns')
    expect(openNotificationSettingsNative).toHaveBeenNthCalledWith(2, null)

    setHostCoreBridgeForTesting(null)
    expect(await openNotificationSettings()).toBe(false)
    expect(await openAppSettings()).toBe(false)
  })
})

describe('native exit diagnostics', () => {
  /** One native-shaped exit record. */
  function nativeExit(overrides: Partial<NativeProcessExitReason> = {}): NativeProcessExitReason {
    return {
      timestamp: 1000,
      reason: 6,
      description: 'ANR',
      importance: 100,
      status: 0,
      processName: 'com.deepseek.harness.app',
      pid: 7,
      isOwnProcess: true,
      hasTrace: true,
      ...overrides,
    }
  }

  it('maps getLastExitReasons and decodes tolerantly', async () => {
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          [
            nativeExit(),
            { timestamp: 'bad' },
            null,
          ] as unknown as readonly NativeProcessExitReason[],
      }),
    )
    const reasons = await readProcessExitReasons()
    // The native answer is decoded tolerantly: a malformed record becomes a
    // zero-filled record (never discards its neighbours), a non-object is
    // dropped.
    expect(reasons).toHaveLength(2)
    expect(reasons[0]).toMatchObject({ reason: 6, description: 'ANR', pid: 7 })
    expect(reasons[1]).toMatchObject({ timestamp: 0, reason: 0, pid: null })

    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () => {
          throw new Error('api < 30')
        },
      }),
    )
    expect(await readProcessExitReasons()).toEqual([])
  })

  it('reads a trace with the native positional arguments', async () => {
    const spy = vi.fn<(timestampMs: number, pid: number) => Promise<string>>(
      async () => '  stack  ',
    )
    setHostCoreBridgeForTesting(bridge({ readExitTrace: spy }))
    expect(await readExitTrace(1234, 99)).toBe('  stack  ')
    expect(spy).toHaveBeenCalledWith(1234, 99)
    expect(await readExitTrace(1234, 99, 50)).toBe('  stack  ')
  })

  it('skips reading a trace the record has no evidence for', async () => {
    const spy = vi.fn<(timestampMs: number, pid: number) => Promise<string | null>>(
      async () => 'trace',
    )
    setHostCoreBridgeForTesting(bridge({ readExitTrace: spy }))
    const captured: Array<{ trace: string | null }> = []
    const sink = {
      entries: [] as readonly ErrorLogEntry[],
      previousOperations: [] as readonly string[],
      addBreadcrumb: vi.fn<() => void>(),
      captureError: (_message: string, options: { trace: string | null }) => {
        captured.push({ trace: options.trace })
      },
    }
    // An abnormal own-process exit with no readable stream is still recorded,
    // but the native trace read is skipped entirely.
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          [
            { timestamp: 1000, reason: 6, pid: 7, hasTrace: false, isOwnProcess: true },
          ] as unknown as readonly NativeProcessExitReason[],
        readExitTrace: spy,
      }),
    )
    await recordProcessExitReasons(sink)
    expect(captured[0]?.trace).toBeNull()
    expect(spy).not.toHaveBeenCalled()

    // A foreign process's exit is never attributed at all.
    const foreignSink = {
      ...sink,
      captureError: vi.fn<() => void>(),
    }
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          [
            { timestamp: 1000, reason: 4, pid: 8, hasTrace: true, isOwnProcess: false },
          ] as unknown as readonly NativeProcessExitReason[],
        readExitTrace: spy,
      }),
    )
    expect(await recordProcessExitReasons(foreignSink)).toBeNull()
    expect(foreignSink.captureError).not.toHaveBeenCalled()
    expect(spy).not.toHaveBeenCalled()
  })

  it('bounds a stalled native trace read', async () => {
    vi.useFakeTimers()
    setHostCoreBridgeForTesting(
      bridge({ readExitTrace: () => new Promise<string>(() => undefined) }),
    )
    const pending = readExitTrace(1000, 7, kExitTraceTimeoutMs)
    await vi.advanceTimersByTimeAsync(kExitTraceTimeoutMs)
    await expect(pending).resolves.toBeNull()
  })

  it('records the newest abnormal exit through the sink at most once', async () => {
    const reasons: ProcessExitReason[] = [
      exitReason({ timestamp: 5000, reason: 6, description: 'ANR', pid: 9 }),
      exitReason({ timestamp: 9000, reason: 1 }),
      exitReason({ timestamp: 9000, reason: 5, isOwnProcess: false }),
    ]
    const readExitTraceSpy = vi.fn<(timestampMs: number, pid: number) => Promise<string>>(
      async () => 'ANR stack',
    )
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          reasons as unknown as readonly NativeProcessExitReason[],
        readExitTrace: readExitTraceSpy,
      }),
    )

    type CapturedExit = {
      readonly message: string
      readonly options: {
        readonly level: ErrorLogLevel
        readonly type: string
        readonly context: Record<string, unknown>
        readonly trace: string | null
        readonly previousOperations: readonly string[]
      }
    }
    const captured: CapturedExit[] = []
    const breadcrumbs: string[] = []
    const sink = {
      entries: [] as readonly ErrorLogEntry[],
      previousOperations: ['op-1', 'op-2'],
      addBreadcrumb: (message: string) => breadcrumbs.push(message),
      captureError: (message: string, options: CapturedExit['options']) => {
        captured.push({ message, options })
      },
    }

    const recorded = await recordProcessExitReasons(sink)
    expect(recorded?.reason).toBe(6)
    expect(readExitTraceSpy).toHaveBeenCalledWith(5000, 9)
    expect(breadcrumbs[0]).toContain('process exit anr (reason 6)')
    expect(captured[0]?.message).toBe('Previous process exit: anr — ANR')
    expect(captured[0]?.options).toMatchObject({
      level: 'fatal',
      type: 'process-exit:anr',
      trace: 'ANR stack',
      previousOperations: ['op-1', 'op-2'],
      context: {
        reason: 6,
        reasonName: 'anr',
        description: 'ANR',
        traceChars: 9,
        traceTruncated: false,
        previousOperationsCount: 2,
      },
    })
  })

  it('records nothing when the exit was deliberate or already reported', async () => {
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          [exitReason({ reason: 1 })] as unknown as readonly NativeProcessExitReason[],
      }),
    )
    const captureError = vi.fn<() => void>()
    const sink = {
      entries: [] as readonly ErrorLogEntry[],
      previousOperations: [] as readonly string[],
      addBreadcrumb: vi.fn<() => void>(),
      captureError,
    }
    expect(await recordProcessExitReasons(sink)).toBeNull()
    expect(captureError).not.toHaveBeenCalled()

    const recorded: ErrorLogEntry = {
      type: 'process-exit:crash',
      level: 'error',
      id: 'e',
      message: 'm',
      timestamp: new Date(2000),
      stackTrace: null,
      context: null,
      breadcrumbs: [],
      trace: null,
      previousOperations: [],
    }
    setHostCoreBridgeForTesting(
      bridge({
        getLastExitReasons: async () =>
          [exitReason({ timestamp: 1500 })] as unknown as readonly NativeProcessExitReason[],
      }),
    )
    expect(await recordProcessExitReasons({ ...sink, entries: [recorded] })).toBeNull()
  })

  it('exposes the attribution predicate', () => {
    expect(shouldAttributeExit(exitReason({ reason: 4 }))).toBe(true)
    expect(shouldAttributeExit(exitReason({ reason: 1 }))).toBe(false)
    expect(shouldAttributeExit(exitReason({ isOwnProcess: false }))).toBe(false)
  })

  it('exposes the native exit-history name as an alias', () => {
    expect(getLastExitReasons).toBe(readProcessExitReasons)
  })
})

describe('native telemetry and battery', () => {
  /** An enabled build config for the telemetry bootstrap. */
  const enabledConfig = {
    baseUrl: 'http://x',
    debugOtlpUrl: 'http://collector',
    sourceCommit: 'abc',
    sourceRepo: 'repo',
    appVersion: '1.2.3',
    buildNumber: '7',
    telemetryEnabled: true,
  }

  it('never calls the platform when telemetry is off', async () => {
    const initializeTelemetry = vi.fn<(config: TelemetryConfig) => Promise<void>>(
      async () => undefined,
    )
    setHostCoreBridgeForTesting(bridge({ initializeTelemetry }))
    expect(
      await initializeTelemetryFromConfig({ ...enabledConfig, telemetryEnabled: false }),
    ).toBe(false)
    expect(initializeTelemetry).not.toHaveBeenCalled()
  })

  it('forwards the native TelemetryConfig shape', async () => {
    const initializeTelemetry = vi.fn<(config: TelemetryConfig) => Promise<void>>(
      async () => undefined,
    )
    setHostCoreBridgeForTesting(bridge({ initializeTelemetry }))
    expect(await initializeTelemetryFromConfig(enabledConfig)).toBe(true)
    expect(initializeTelemetry).toHaveBeenCalledWith({
      enabled: true,
      endpoint: 'http://collector',
      serviceName: 'dsh-android',
      serviceVersion: '1.2.3',
      commit: 'abc',
      repo: 'repo',
      buildNumber: '7',
    })
  })

  it('forwards a synchronous telemetry event and swallows a failure', () => {
    const record = vi.fn<
      (name: string, level: string, message: string, attrs?: Record<string, unknown> | null) => void
    >()
    setHostCoreBridgeForTesting(bridge({ recordTelemetryEvent: record }))
    recordTelemetryEvent('app.start', 'info', 'started', { build: '7' })
    expect(record).toHaveBeenCalledWith('app.start', 'info', 'started', { build: '7' })
    recordTelemetryEvent('app.start', 'info', 'no attrs')
    expect(record).toHaveBeenLastCalledWith('app.start', 'info', 'no attrs', null)

    setHostCoreBridgeForTesting(
      bridge({
        recordTelemetryEvent: () => {
          throw new Error('worker gone')
        },
      }),
    )
    expect(() => recordTelemetryEvent('x', 'error', 'y')).not.toThrow()
    setHostCoreBridgeForTesting(null)
    expect(() => recordTelemetryEvent('x', 'error', 'y')).not.toThrow()
  })

  it('reads and requests the battery-optimization exemption', async () => {
    setHostCoreBridgeForTesting(null)
    expect(await getBatteryOptimizationStatus()).toBe('unsupported')
    expect(await readBatteryOptimizationStatus()).toBe('unsupported')
    expect(await requestIgnoreBatteryOptimizations()).toBe(false)
    expect(await requestBatteryOptimizationExemption()).toBe(false)

    for (const status of ['unsupported', 'notExempt', 'exempt'] as const) {
      setHostCoreBridgeForTesting(bridge({ getBatteryOptimizationStatus: async () => status }))
      expect(await getBatteryOptimizationStatus()).toBe(status)
    }
    setHostCoreBridgeForTesting(
      bridge({
        getBatteryOptimizationStatus: async () => 'weird' as never,
        requestIgnoreBatteryOptimizations: async () => true,
      }),
    )
    expect(await getBatteryOptimizationStatus()).toBe('unsupported')
    expect(await requestIgnoreBatteryOptimizations()).toBe(true)
  })
})

describe('native keep-alive service', () => {
  const copy: KeepAliveNotificationCopy = {
    title: 't',
    text: 'x',
    channelName: 'c',
    channelDescription: 'd',
  }

  it('forwards start/stop and resolves the native boolean answer', async () => {
    const startKeepAlive = vi.fn<(value: KeepAliveNotificationCopy) => Promise<boolean>>(
      async () => true,
    )
    const stopKeepAlive = vi.fn<() => Promise<void>>(async () => undefined)
    setHostCoreBridgeForTesting(bridge({ startKeepAlive, stopKeepAlive }))
    await hostCoreKeepAliveService.start(copy)
    await hostCoreKeepAliveService.stop()
    expect(startKeepAlive).toHaveBeenCalledWith(copy)
    expect(stopKeepAlive).toHaveBeenCalledTimes(1)

    // A best-effort false (iOS granted no window) still resolves.
    setHostCoreBridgeForTesting(bridge({ startKeepAlive: async () => false }))
    await expect(hostCoreKeepAliveService.start(copy)).resolves.toBeUndefined()
  })

  it('classifies an absent capability as unsupported and propagates a refusal', async () => {
    setHostCoreBridgeForTesting(null)
    await expect(hostCoreKeepAliveService.start(copy)).rejects.toBeInstanceOf(
      KeepAliveUnsupportedError,
    )
    await expect(hostCoreKeepAliveService.stop()).resolves.toBeUndefined()

    const refusal = new Error('start_refused')
    refusal.name = 'start_refused'
    setHostCoreBridgeForTesting(
      bridge({
        startKeepAlive: async () => {
          throw refusal
        },
      }),
    )
    await expect(hostCoreKeepAliveService.start(copy)).rejects.toBe(refusal)
  })
})

describe('native trusted HTTP', () => {
  it('derives the trusted host and sends the native request shape', async () => {
    const trustedFetchNative = vi.fn<
      (request: NativeTrustedFetchRequest) => Promise<{
        status: number
        headers: Record<string, string>
        body: string
      }>
    >(async () => ({ status: 200, headers: { a: 'b' }, body: 'ok' }))
    setHostCoreBridgeForTesting(bridge({ trustedFetch: trustedFetchNative }))

    await expect(
      trustedFetch({
        url: 'https://Host.Example:8443/api?x=1',
        headers: { accept: 'application/json' },
      }),
    ).resolves.toEqual({ status: 200, headers: { a: 'b' }, body: 'ok' })
    expect(trustedFetchNative).toHaveBeenCalledWith({
      url: 'https://Host.Example:8443/api?x=1',
      method: 'GET',
      headers: { accept: 'application/json' },
      body: null,
      trustedHost: 'host.example',
      timeoutMs: null,
    })

    await trustedFetch({
      url: 'http://10.0.2.2:3080/api',
      method: 'POST',
      body: '{}',
      timeoutMs: 5000,
    })
    expect(trustedFetchNative).toHaveBeenLastCalledWith({
      url: 'http://10.0.2.2:3080/api',
      method: 'POST',
      headers: {},
      body: '{}',
      trustedHost: '10.0.2.2',
      timeoutMs: 5000,
    })
  })

  it('throws the typed error when the transport is absent or unusable', async () => {
    setHostCoreBridgeForTesting(null)
    await expect(trustedFetch({ url: 'http://host/api' })).rejects.toBeInstanceOf(
      DshBridgeUnavailableError,
    )
    setHostCoreBridgeForTesting(bridge({ trustedFetch: async () => null as never }))
    await expect(trustedFetch({ url: 'http://host/api' })).rejects.toBeInstanceOf(
      DshBridgeUnavailableError,
    )
    setHostCoreBridgeForTesting(
      bridge({ trustedFetch: async () => ({ status: '200', body: 4 }) as never }),
    )
    await expect(trustedFetch({ url: 'http://host/api' })).rejects.toBeInstanceOf(
      DshBridgeUnavailableError,
    )
  })

  it('extracts the host from a URL with a safe fallback', () => {
    expect(trustedHostOf('https://Host.Example:8443/x')).toBe('host.example')
    expect(trustedHostOf('ws://[::1]:3080/mux')).toBe('[::1]')
    expect(trustedHostOf('http://user:pass@host:9/x')).toBe('host')
    expect(trustedHostOf('not a url')).toBe('')
  })
})

describe('native trusted WebSocket', () => {
  /** A fake native socket event hub. */
  function socketHub() {
    const listeners = new Map<string, (payload: unknown) => void>()
    const removes: Array<ReturnType<typeof vi.fn<() => void>>> = []
    return {
      listeners,
      removes,
      bridge: bridge({
        addListener: (eventName: string, listener: (payload: unknown) => void) => {
          listeners.set(eventName, listener)
          const remove = vi.fn<() => void>()
          removes.push(remove)
          return { remove }
        },
      }),
    }
  }

  it('generates a socket id, buffers pre-open frames, filters by id and closes', async () => {
    const hub = socketHub()
    const openResolver = { fn: null as (() => void) | null }
    const trustedWsOpen = vi.fn<(request: NativeTrustedWsOpenRequest) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          openResolver.fn = resolve
        }),
    )
    const trustedWsSend = vi.fn<(socketId: string, data: string) => Promise<void>>(
      async () => undefined,
    )
    const trustedWsClose = vi.fn<
      (socketId: string, code?: number | null, reason?: string | null) => Promise<void>
    >(async () => undefined)
    setHostCoreBridgeForTesting(
      bridge({ ...hub.bridge, trustedWsOpen, trustedWsSend, trustedWsClose }),
    )

    const connecting = connectTrustedWebSocket({
      url: 'wss://Host.Example/mux',
      headers: { authorization: 'x' },
    })
    const request = trustedWsOpen.mock.calls[0]?.[0]
    expect(request).toMatchObject({
      url: 'wss://Host.Example/mux',
      trustedHost: 'host.example',
      headers: { authorization: 'x' },
    })
    expect(request?.socketId).toMatch(/^dsh-ws-\d+$/)
    const socketId = request?.socketId ?? ''

    // Native events racing the open answer are buffered for the first
    // subscriber instead of lost.
    hub.listeners.get('onTrustedWsOpen')?.({ socketId })
    hub.listeners.get('onTrustedWsMessage')?.({ socketId, data: 'early' })
    hub.listeners.get('onTrustedWsMessage')?.({ socketId: 'other', data: 'foreign' })
    openResolver.fn?.()
    const socket = await connecting
    expect(socket.id).toBe(socketId)

    const seen: TrustedWsEvent[] = []
    const unsubscribe = socket.subscribe((event) => seen.push(event))
    expect(seen.map((event) => event.type)).toEqual(['open', 'message'])
    expect(seen[1]).toMatchObject({ data: 'early' })

    hub.listeners.get('onTrustedWsMessage')?.({ socketId, data: 'live' })
    hub.listeners.get('onTrustedWsError')?.({ socketId, message: 'boom' })
    hub.listeners.get('onTrustedWsMessage')?.({ socketId: 'other', data: 'foreign' })
    expect(seen.map((event) => event.type)).toEqual(['open', 'message', 'message', 'error'])

    unsubscribe()
    hub.listeners.get('onTrustedWsMessage')?.({ socketId, data: 'late' })
    expect(seen).toHaveLength(4)

    await socket.send('outbound')
    expect(trustedWsSend).toHaveBeenCalledWith(socketId, 'outbound')
    await socket.close(1000, 'done')
    expect(trustedWsClose).toHaveBeenCalledWith(socketId, 1000, 'done')
    // Every native listener is removed on close.
    expect(hub.removes).toHaveLength(4)
    for (const remove of hub.removes) expect(remove).toHaveBeenCalledTimes(1)
    await expect(socket.send('late')).rejects.toThrow('closed')

    // Closing again is a no-op and never re-releases the subscriptions.
    await socket.close()
    expect(trustedWsClose).toHaveBeenCalledTimes(1)
  })

  it('normalizes the native close event and defaults the close arguments', async () => {
    const hub = socketHub()
    const trustedWsClose = vi.fn<
      (socketId: string, code?: number | null, reason?: string | null) => Promise<void>
    >(async () => undefined)
    setHostCoreBridgeForTesting(
      bridge({
        ...hub.bridge,
        trustedWsOpen: async () => undefined,
        trustedWsSend: async () => undefined,
        trustedWsClose,
      }),
    )
    const socket = await connectTrustedWebSocket({ url: 'ws://host:3080/mux' })
    const events: TrustedWsEvent[] = []
    socket.subscribe((event) => events.push(event))
    hub.listeners.get('onTrustedWsClose')?.({ socketId: socket.id, code: 1001, reason: 'away' })
    expect(events).toEqual([{ type: 'closed', socketId: socket.id, code: 1001, reason: 'away' }])

    await socket.close()
    expect(trustedWsClose).toHaveBeenCalledWith(socket.id, null, null)
  })

  it('releases the listeners and propagates when the native open rejects', async () => {
    const hub = socketHub()
    const failure = new Error('trusted_ws_refused')
    setHostCoreBridgeForTesting(
      bridge({
        ...hub.bridge,
        trustedWsOpen: async () => {
          throw failure
        },
      }),
    )
    await expect(connectTrustedWebSocket({ url: 'ws://host/mux' })).rejects.toBe(failure)
    for (const remove of hub.removes) expect(remove).toHaveBeenCalledTimes(1)
  })

  it('throws when the native open capability is missing', async () => {
    setHostCoreBridgeForTesting(null)
    await expect(connectTrustedWebSocket({ url: 'ws://host' })).rejects.toBeInstanceOf(
      DshBridgeUnavailableError,
    )
    setHostCoreBridgeForTesting(bridge({}))
    await expect(connectTrustedWebSocket({ url: 'ws://host' })).rejects.toBeInstanceOf(
      DshBridgeUnavailableError,
    )
  })

  it('parses native event payloads defensively', () => {
    expect(parseTrustedWsEvent({ type: 'open', socketId: 's' })).toEqual({
      type: 'open',
      socketId: 's',
    })
    expect(
      parseTrustedWsEvent({ type: 'message', socketId: 's', data: 'x', binary: true }),
    ).toEqual({ type: 'message', socketId: 's', data: 'x', binary: true })
    expect(parseTrustedWsEvent({ type: 'closed', socketId: 's' })).toEqual({
      type: 'closed',
      socketId: 's',
      code: 1000,
      reason: '',
    })
    expect(parseTrustedWsEvent({ type: 'error', socketId: 's' })).toEqual({
      type: 'error',
      socketId: 's',
      message: 'websocket error',
    })
    expect(parseTrustedWsEvent({ type: 'nope', socketId: 's' })).toBeNull()
    expect(parseTrustedWsEvent({ type: 'open' })).toBeNull()
    expect(parseTrustedWsEvent(null)).toBeNull()
  })
})

describe('native WebView extensions', () => {
  it('applies a deduplicated trust set', async () => {
    const setTrustedHostsSpy = vi.fn<(hosts: string[]) => Promise<void>>(async () => undefined)
    setWebViewExtBridgeForTesting({
      setTrustedHosts: setTrustedHostsSpy,
      requestWebPermissions: async () => 'granted',
      attachWebViewHooks: async () => undefined,
      addListener: () => null,
    })
    expect(getWebViewExtBridge()).not.toBeNull()
    await setTrustedHosts(['a:1', 'a:1', 'b:2'])
    expect(setTrustedHostsSpy).toHaveBeenCalledWith(['a:1', 'b:2'])
  })

  it('requests the literal microphone/camera resources with deduplication', async () => {
    const request = vi.fn<
      (permissions: Array<'microphone' | 'camera'>) => Promise<WebPermissionOutcome>
    >(async () => 'granted')
    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: request,
      attachWebViewHooks: async () => undefined,
      addListener: () => null,
    })
    await expect(
      requestWebPermissions(['microphone', 'camera', 'microphone']),
    ).resolves.toBe('granted')
    expect(request).toHaveBeenCalledWith(['microphone', 'camera'])

    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: async () => 'denied',
      attachWebViewHooks: async () => undefined,
      addListener: () => null,
    })
    await expect(requestWebPermissions(['camera'])).resolves.toBe('denied')
  })

  it('normalizes permission outcomes and degrades to unavailable', async () => {
    const withOutcome = (outcome: unknown): void =>
      setWebViewExtBridgeForTesting({
        setTrustedHosts: async () => undefined,
        requestWebPermissions: (async () => outcome) as never,
        attachWebViewHooks: async () => undefined,
        addListener: () => null,
      })

    withOutcome('permanentlyDenied')
    await expect(requestWebPermissions(['microphone'])).resolves.toBe('permanentlyDenied')
    withOutcome('weird')
    await expect(requestWebPermissions([])).resolves.toBe('unavailable')
    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: async () => {
        throw new Error('nope')
      },
      attachWebViewHooks: async () => undefined,
      addListener: () => null,
    })
    await expect(requestWebPermissions([])).resolves.toBe('unavailable')
    setWebViewExtBridgeForTesting(null)
    await expect(requestWebPermissions([])).resolves.toBe('unavailable')
    await expect(setTrustedHosts(['a:1'])).resolves.toBeUndefined()
  })

  it('refreshes the native WebView hooks', async () => {
    const attach = vi.fn<() => Promise<void>>(async () => undefined)
    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: async () => 'granted',
      attachWebViewHooks: attach,
      addListener: () => null,
    })
    await attachWebViewHooks()
    expect(attach).toHaveBeenCalledTimes(1)
    setWebViewExtBridgeForTesting(null)
    await expect(attachWebViewHooks()).resolves.toBeUndefined()
  })

  it('subscribes to the native blocked-permission event', () => {
    const remove = vi.fn<() => void>()
    const emitter = { fn: null as ((payload: unknown) => void) | null }
    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: async () => 'granted',
      attachWebViewHooks: async () => undefined,
      addListener: ((
        eventName: string,
        listener: (payload: unknown) => void,
      ) => {
        expect(eventName).toBe('onWebPermissionBlocked')
        emitter.fn = listener
        return { remove }
      }) as DshWebViewExtBridge['addListener'],
    })
    const blocked: string[] = []
    const unsubscribe = subscribeWebPermissionBlocked((resource) => blocked.push(resource))
    emitter.fn?.({ resource: 'microphone' })
    emitter.fn?.({ resource: 'camera' })
    emitter.fn?.({ resource: 'location' })
    expect(blocked).toEqual(['microphone', 'camera'])
    unsubscribe()
    unsubscribe()
    expect(remove).toHaveBeenCalledTimes(1)

    setWebViewExtBridgeForTesting(null)
    expect(() => subscribeWebPermissionBlocked(() => undefined)()).not.toThrow()
  })

  it('recognizes only the two page permissions', () => {
    expect(isWebPermission('microphone')).toBe(true)
    expect(isWebPermission('camera')).toBe(true)
    expect(isWebPermission('android.permission.RECORD_AUDIO')).toBe(false)
    expect(isWebPermission(4)).toBe(false)
  })
})

describe('native WebView downloads', () => {
  /** Install a bridge whose addListener captures every event registration. */
  function installWebViewBridge() {
    const listeners = new Map<string, (payload: unknown) => void>()
    const removes: Array<ReturnType<typeof vi.fn<() => void>>> = []
    const addListener = vi.fn<
      (eventName: string, listener: (payload: unknown) => void) => { remove: () => void }
    >((eventName, listener) => {
      listeners.set(eventName, listener)
      const remove = vi.fn<() => void>()
      removes.push(remove)
      return { remove }
    })
    setWebViewExtBridgeForTesting({
      setTrustedHosts: async () => undefined,
      requestWebPermissions: async () => 'granted',
      attachWebViewHooks: async () => undefined,
      addListener,
    })
    return { listeners, removes, addListener }
  }

  it('delivers both download events after validating their payloads', () => {
    const { listeners, removes } = installWebViewBridge()
    const enqueued: WebDownloadEvent[] = []
    const failed: WebDownloadEvent[] = []
    const unsubscribe = subscribeWebDownloadEvents({
      onEnqueued: (event) => enqueued.push(event),
      onFailed: (event) => failed.push(event),
    })
    expect([...listeners.keys()]).toEqual(['onDownloadEnqueued', 'onDownloadFailed'])

    const queued = {
      url: 'blob:http://127.0.0.1:3080/abc',
      fileName: 'report.pdf',
      location: '/storage/emulated/0/Download/report.pdf',
    }
    listeners.get('onDownloadEnqueued')?.(queued)
    listeners.get('onDownloadEnqueued')?.({ url: 'https://host/file' })
    listeners.get('onDownloadEnqueued')?.(null)
    listeners.get('onDownloadEnqueued')?.('garbage')

    const failure = {
      url: 'https://host/file.zip',
      fileName: 'file.zip',
      location: 'No space left on device',
    }
    listeners.get('onDownloadFailed')?.(failure)
    listeners.get('onDownloadFailed')?.({ url: '', fileName: 'x', location: 'y' })

    expect(enqueued).toEqual([queued])
    expect(failed).toEqual([failure])

    unsubscribe()
    unsubscribe()
    expect(removes[0]).toHaveBeenCalledTimes(1)
    expect(removes[1]).toHaveBeenCalledTimes(1)
  })

  it('registers only the handler the caller asked for', () => {
    const { listeners, addListener } = installWebViewBridge()
    const enqueued: WebDownloadEvent[] = []
    const unsubscribe = subscribeWebDownloadEvents({
      onEnqueued: (event) => enqueued.push(event),
    })
    expect(addListener).toHaveBeenCalledTimes(1)
    expect(addListener).toHaveBeenCalledWith('onDownloadEnqueued', expect.any(Function))
    expect(listeners.has('onDownloadFailed')).toBe(false)
    unsubscribe()
  })

  it('registers nothing when no handler is supplied', () => {
    const { addListener } = installWebViewBridge()
    const unsubscribe = subscribeWebDownloadEvents({})
    expect(addListener).not.toHaveBeenCalled()
    expect(() => unsubscribe()).not.toThrow()
  })

  it('is a no-op when the native module is absent', () => {
    setWebViewExtBridgeForTesting(null)
    const unsubscribe = subscribeWebDownloadEvents({
      onEnqueued: () => undefined,
      onFailed: () => undefined,
    })
    expect(() => unsubscribe()).not.toThrow()
  })
})
