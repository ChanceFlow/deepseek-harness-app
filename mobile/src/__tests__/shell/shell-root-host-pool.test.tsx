/**
 * The host pool as the shell applies it: at most three live pages, the active
 * host protected, and the least-recently-used page released to a sleeping slot.
 */

import { describe, expect, it } from 'vitest'
import { fireEvent, screen } from '@testing-library/react-native'

import { backend, renderShell } from './test-helpers'

const fourHosts = [backend('a'), backend('b'), backend('c'), backend('d')]

describe('ShellRoot host pool', () => {
  it('keeps three live pages and releases the least-recently-used host', async () => {
    const { hostViewBuilder } = await renderShell({
      backends: fourHosts,
      activeBackendId: 'a',
    })

    // Touching a,b,c,d then protecting the active a evicts the LRU non-active
    // host: b.
    expect(screen.getByTestId('standin-host-a')).toBeTruthy()
    expect(screen.getByTestId('standin-host-c')).toBeTruthy()
    expect(screen.getByTestId('standin-host-d')).toBeTruthy()
    expect(screen.queryByTestId('standin-host-b')).toBeNull()
    expect(screen.getByTestId('shell-sleeping-b')).toBeTruthy()
    expect(hostViewBuilder).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  })

  it('rebuilds a released host when it becomes active and evicts a new victim', async () => {
    const { hostViewBuilder, selectBackend } = await renderShell({
      backends: fourHosts,
      activeBackendId: 'a',
    })

    await fireEvent.press(screen.getByTestId('shell-grabber'))
    await fireEvent.press(screen.getByTestId('shell-host-bubble-b'))

    expect(selectBackend).toHaveBeenCalledWith('b')
    // B is live again; the next least-recently-used non-active host (c) slept.
    expect(screen.getByTestId('standin-host-b')).toBeTruthy()
    expect(screen.queryByTestId('shell-sleeping-b')).toBeNull()
    expect(screen.getByTestId('shell-sleeping-c')).toBeTruthy()
    expect(hostViewBuilder).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }))
  })

  it('keeps the active host live even when more than three hosts are configured', async () => {
    await renderShell({ backends: fourHosts, activeBackendId: 'd' })
    expect(screen.getByTestId('standin-host-d')).toBeTruthy()
    // Active host is exempt from eviction.
    expect(screen.queryByTestId('shell-sleeping-d')).toBeNull()
  })
})
