/**
 * The live runtime provider installs the download diagnostics once boot has
 * completed.
 *
 * Boot is mocked so the effect runs without a device or a host connection; the
 * assertion is on the real provider effect and the real platform subscription:
 * the fake `DshWebViewExt` bridge receives both native listeners after `ready`,
 * a failure reaches the error log, and unmounting releases both listeners.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react-native'
import { Text } from 'react-native'

import {
  resetWebViewExtBridgeForTesting,
  setWebViewExtBridgeForTesting,
  type DshWebViewExtBridge,
  type EventSubscription,
} from '../../platform'
import { useErrorLogStore } from '../../state'
import { DshRuntimeProvider } from '../../runtime'

vi.mock('../../runtime/boot', () => ({
  bootstrapDshRuntime: async () => undefined,
  installGlobalErrorCapture: () => false,
  isRuntimeBooted: () => true,
}))

/** A fake bridge that only records listeners. */
function fakeWebViewBridge(): {
  bridge: DshWebViewExtBridge
  listeners: Map<string, (payload: unknown) => void>
  removals: string[]
} {
  const listeners = new Map<string, (payload: unknown) => void>()
  const removals: string[] = []
  const bridge = {
    addListener(eventName: string, listener: (payload: unknown) => void): EventSubscription {
      listeners.set(eventName, listener)
      return {
        remove(): void {
          listeners.delete(eventName)
          removals.push(eventName)
        },
      }
    },
    setTrustedHosts: async () => undefined,
    requestWebPermissions: async () => 'unavailable' as const,
    attachWebViewHooks: async () => undefined,
  } as unknown as DshWebViewExtBridge
  return { bridge, listeners, removals }
}

describe('DshRuntimeProvider download wiring', () => {
  beforeEach(() => {
    useErrorLogStore.getState().clear()
  })

  afterEach(() => {
    resetWebViewExtBridgeForTesting()
  })

  it('subscribes after boot and records a failed download', async () => {
    const { bridge, listeners, removals } = fakeWebViewBridge()
    setWebViewExtBridgeForTesting(bridge)

    const result = await render(
      <DshRuntimeProvider>
        <Text testID="runtime-child">app</Text>
      </DshRuntimeProvider>,
    )

    await waitFor(() => {
      expect(listeners.has('onDownloadEnqueued')).toBe(true)
      expect(listeners.has('onDownloadFailed')).toBe(true)
    })

    listeners.get('onDownloadFailed')?.({
      url: 'https://host.example/file?token=SECRET-QUERY',
      fileName: 'report.pdf',
      location: 'destination unavailable',
    })

    await waitFor(() => {
      expect(
        useErrorLogStore
          .getState()
          .entries.some((entry) => entry.type === 'webview-download-failed'),
      ).toBe(true)
    })

    await result.unmount()
    expect(removals).toContain('onDownloadEnqueued')
    expect(removals).toContain('onDownloadFailed')

    const before = useErrorLogStore.getState().entries.length
    listeners.get('onDownloadFailed')?.({
      url: 'https://host.example/after',
      fileName: 'after.pdf',
      location: 'late',
    })
    expect(useErrorLogStore.getState().entries.length).toBe(before)
  })
})
