/**
 * The page-download diagnostics the runtime installs on the WebView bridge.
 *
 * A download is recorded by the file name the native side chose, never by the
 * page URL (which can carry a credential); a failure is a warning entry with the
 * native reason in its context, plus a telemetry event. The test drives the real
 * platform subscription over a fake `DshWebViewExt` bridge, so the decoded event
 * shape and both listeners are exercised.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  resetHostCoreBridgeForTesting,
  resetWebViewExtBridgeForTesting,
  setHostCoreBridgeForTesting,
  setWebViewExtBridgeForTesting,
  type DshHostCoreBridge,
  type DshWebViewExtBridge,
  type EventSubscription,
} from '../../platform'
import { useErrorLogStore } from '../../state'
import {
  downloadLogLabel,
  installWebDownloadDiagnostics,
} from '../../runtime/download-diagnostics'

/** A fake bridge that captures the native listeners by event name. */
function fakeWebViewBridge(): {
  bridge: DshWebViewExtBridge
  listeners: Map<string, (payload: unknown) => void>
  removals: () => number
} {
  const listeners = new Map<string, (payload: unknown) => void>()
  let removalCount = 0
  const bridge = {
    addListener(eventName: string, listener: (payload: unknown) => void): EventSubscription {
      listeners.set(eventName, listener)
      return {
        remove(): void {
          listeners.delete(eventName)
          removalCount += 1
        },
      }
    },
    setTrustedHosts: async () => undefined,
    requestWebPermissions: async () => 'unavailable' as const,
    attachWebViewHooks: async () => undefined,
  } as unknown as DshWebViewExtBridge
  return { bridge, listeners, removals: () => removalCount }
}

/** The telemetry call the platform wrapper forwards. */
type TelemetryCall = readonly [string, string, string, Record<string, unknown> | null]

describe('downloadLogLabel', () => {
  it('names the file and falls back for an unnamed download', () => {
    expect(downloadLogLabel({ url: 'http://h/x', fileName: 'report.pdf', location: '/tmp/a' })).toBe(
      'report.pdf',
    )
    expect(downloadLogLabel({ url: 'http://h/x', fileName: '  ', location: '/tmp/a' })).toBe(
      'download',
    )
  })
})

describe('installWebDownloadDiagnostics', () => {
  beforeEach(() => {
    useErrorLogStore.getState().clear()
  })

  afterEach(() => {
    resetWebViewExtBridgeForTesting()
    resetHostCoreBridgeForTesting()
  })

  it('notes an enqueued download by file name only, never the URL', async () => {
    const { bridge, listeners } = fakeWebViewBridge()
    setWebViewExtBridgeForTesting(bridge)

    const uninstall = installWebDownloadDiagnostics()
    expect([...listeners.keys()]).toEqual(['onDownloadEnqueued', 'onDownloadFailed'])

    listeners.get('onDownloadEnqueued')?.({
      url: 'https://host.example/file?token=SECRET-QUERY',
      fileName: 'report.pdf',
      location: '/private/user/report.pdf',
    })

    const state = useErrorLogStore.getState()
    expect(state.operations.some((line) => line.includes('download enqueued: report.pdf'))).toBe(true)
    expect(
      state.breadcrumbs.some((line) => line.includes('download enqueued: report.pdf')),
    ).toBe(true)
    // Neither the query-string credential nor the absolute local path leaked.
    const logged = [...state.operations, ...state.breadcrumbs].join('\n')
    expect(logged).not.toContain('SECRET-QUERY')
    expect(logged).not.toContain('/private/user')
    expect(state.entries).toHaveLength(0)

    uninstall()
  })

  it('records a failed download as a warning with the native reason', async () => {
    const { bridge, listeners } = fakeWebViewBridge()
    setWebViewExtBridgeForTesting(bridge)
    const telemetry: TelemetryCall[] = []
    setHostCoreBridgeForTesting({
      recordTelemetryEvent(
        name: string,
        level: string,
        message: string,
        attrs?: Record<string, unknown> | null,
      ): void {
        telemetry.push([name, level, message, attrs ?? null])
      },
    } as unknown as DshHostCoreBridge)

    const uninstall = installWebDownloadDiagnostics()
    listeners.get('onDownloadFailed')?.({
      url: 'https://host.example/file?token=SECRET-QUERY',
      fileName: '',
      location: 'HTTP 403 from the host',
    })

    const entry = useErrorLogStore
      .getState()
      .entries.find((candidate) => candidate.type === 'webview-download-failed')
    expect(entry).toBeDefined()
    expect(entry?.level).toBe('warning')
    expect(entry?.message).toBe('Web download failed: download')
    expect(entry?.context).toEqual({
      fileName: '',
      reason: 'HTTP 403 from the host',
    })
    expect(entry?.message).not.toContain('SECRET-QUERY')

    expect(telemetry).toContainEqual(['web.download', 'warn', 'webview download failed', null])

    uninstall()
  })

  it('unsubscribes both native listeners exactly once', () => {
    const { bridge, listeners, removals } = fakeWebViewBridge()
    setWebViewExtBridgeForTesting(bridge)

    const uninstall = installWebDownloadDiagnostics()
    expect(listeners.size).toBe(2)
    uninstall()
    expect(listeners.size).toBe(0)
    expect(removals()).toBe(2)
    // Idempotent: a second call cannot remove the listeners again.
    uninstall()
    expect(removals()).toBe(2)
  })

  it('drops a malformed native payload instead of recording it', () => {
    const { bridge, listeners } = fakeWebViewBridge()
    setWebViewExtBridgeForTesting(bridge)
    const uninstall = installWebDownloadDiagnostics()

    listeners.get('onDownloadEnqueued')?.({ url: 'https://host.example/x' })
    listeners.get('onDownloadFailed')?.('not-an-event')

    expect(useErrorLogStore.getState().entries).toHaveLength(0)
    expect(useErrorLogStore.getState().operations).toHaveLength(0)
    uninstall()
  })

  it('is inert without the native bridge', () => {
    setWebViewExtBridgeForTesting(null)
    const uninstall = installWebDownloadDiagnostics()
    expect(() => {
      uninstall()
    }).not.toThrow()
  })
})
