/**
 * The renderer-death recovery as the shell runs it: an injected watch reports a
 * death, the coalesced backoff rebuilds the live pages (a new WebView instance
 * per live host), and the diagnostic ring carries the warning.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react-native'

import { useErrorLogStore } from '../../state'
import type { RendererGoneReport, RendererWatch } from '../../shell'
import {
  backend,
  renderShell,
  rendererDeath,
  standInMountLog,
} from './test-helpers'

/** A renderer watch a test emits into. */
function createWatch(): {
  watch: RendererWatch
  emit: (report: RendererGoneReport) => void
  listenerCount: () => number
} {
  const listeners = new Set<(report: RendererGoneReport) => void>()
  return {
    watch: {
      subscribe(listener) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    emit(report) {
      for (const listener of Array.from(listeners)) listener(report)
    },
    listenerCount: () => listeners.size,
  }
}

describe('ShellRoot renderer-death recovery', () => {
  beforeEach(() => {
    useErrorLogStore.getState().clear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('rebuilds every live page after the coalesced backoff', async () => {
    const { watch, emit, listenerCount } = createWatch()
    await renderShell({
      backends: [backend('a'), backend('b')],
      activeBackendId: 'a',
      rendererWatch: watch,
    })
    expect(listenerCount()).toBe(1)
    const mountsBefore = standInMountLog().length
    expect(mountsBefore).toBe(2)

    vi.useFakeTimers()
    emit(rendererDeath())

    await act(async () => {
      vi.advanceTimersByTime(599)
    })
    expect(standInMountLog().length).toBe(mountsBefore)

    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    // Both live pages were replaced: the epoch is part of each page key.
    expect(standInMountLog().length).toBe(mountsBefore + 2)
    expect(screen.getByTestId('standin-host-a')).toBeTruthy()
    expect(screen.getByTestId('standin-host-b')).toBeTruthy()

    const death = useErrorLogStore
      .getState()
      .entries.find((entry) => entry.type === 'webview-renderer-gone')
    expect(death).toBeDefined()
    expect(death?.level).toBe('warning')
    expect(death?.context?.didCrash).toBe(true)
  })

  it('absorbs the duplicate reports Android emits for one death', async () => {
    const { watch, emit } = createWatch()
    await renderShell({
      backends: [backend('a')],
      rendererWatch: watch,
    })
    const mountsBefore = standInMountLog().length

    vi.useFakeTimers()
    emit(rendererDeath())
    emit(rendererDeath())
    emit(rendererDeath())
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(standInMountLog().length).toBe(mountsBefore + 1)

    // The settle window drops a report that arrives right after the rebuild.
    emit(rendererDeath())
    await act(async () => {
      vi.advanceTimersByTime(1499)
    })
    expect(standInMountLog().length).toBe(mountsBefore + 1)
    await act(async () => {
      vi.advanceTimersByTime(1)
    })

    // The next death doubles the backoff: 1200 ms, not 600.
    emit(rendererDeath())
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(standInMountLog().length).toBe(mountsBefore + 1)
    await act(async () => {
      vi.advanceTimersByTime(600)
    })
    expect(standInMountLog().length).toBe(mountsBefore + 2)
  })

  it('unsubscribes the watch on unmount', async () => {
    const { watch, listenerCount } = createWatch()
    const { result } = await renderShell({
      backends: [backend('a')],
      rendererWatch: watch,
    })
    expect(listenerCount()).toBe(1)
    await result.unmount()
    expect(listenerCount()).toBe(0)
  })
})
