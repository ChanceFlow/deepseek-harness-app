/**
 * The floating drawer's interactions: open/close without disturbing a page,
 * bubble switching, the settings orb, and the page strip's 1:1 drag math.
 */

import { describe, expect, it } from 'vitest'
import { StyleSheet } from 'react-native'
import { fireEvent, screen } from '@testing-library/react-native'

import { backend, connection, renderShell, standInMountLog } from './test-helpers'

/** Flatten one rendered node's style prop. */
function styleOf(testID: string): Record<string, unknown> {
  const node = screen.getByTestId(testID)
  return StyleSheet.flatten(node.props.style) as Record<string, unknown>
}

/** The strip's x translation. */
function stripTranslateX(): number {
  const transform = styleOf('shell-page-track').transform as
    | readonly { readonly translateX?: number }[]
    | undefined
  return transform?.[0]?.translateX ?? Number.NaN
}

describe('FloatingHostDrawer through ShellRoot', () => {
  it('opens from the grabber and closes from the scrim', async () => {
    const { result } = await renderShell({ backends: [backend('a'), backend('b')] })

    expect(screen.queryByTestId('shell-host-drawer')).toBeNull()
    await fireEvent.press(screen.getByTestId('shell-grabber'))
    expect(screen.getByTestId('shell-host-drawer')).toBeTruthy()
    expect(screen.getByTestId('shell-host-bubble-a')).toBeTruthy()
    expect(screen.getByTestId('shell-host-bubble-b')).toBeTruthy()
    expect(screen.getByTestId('shell-settings-orb')).toBeTruthy()

    await fireEvent.press(screen.getByTestId('shell-drawer-scrim'))
    expect(screen.queryByTestId('shell-host-drawer')).toBeNull()
    // The grabber comes back, so the drawer is always reachable.
    expect(screen.getByTestId('shell-grabber')).toBeTruthy()
    await result.unmount()
  })

  it('does not unmount, remount or resize the host pages when the drawer opens', async () => {
    await renderShell({
      backends: [backend('a'), backend('b')],
      activeBackendId: 'a',
      connections: { a: connection('connected'), b: connection('connected') },
    })

    const mountsBefore = standInMountLog().length
    const slotBefore = { ...styleOf('shell-page-slot-0') }
    expect(slotBefore.width).toBeGreaterThan(0)
    expect(stripTranslateX()).toBeCloseTo(0)

    await fireEvent.press(screen.getByTestId('shell-grabber'))
    await fireEvent.press(screen.getByTestId('shell-drawer-scrim'))

    // The page components were not remounted by the drawer's open/close.
    expect(standInMountLog().length).toBe(mountsBefore)
    expect(styleOf('shell-page-slot-0').width).toBe(slotBefore.width)
    expect(styleOf('shell-page-slot-0').height).toBe(slotBefore.height)
    // No vertical push: the strip transform is unchanged (2c floats the drawer).
    expect(stripTranslateX()).toBeCloseTo(0)
  })

  it('switches the active host when a bubble is tapped and collapses the drawer', async () => {
    const { selectBackend } = await renderShell({
      backends: [backend('a'), backend('b'), backend('c')],
      activeBackendId: 'a',
    })

    await fireEvent.press(screen.getByTestId('shell-grabber'))
    await fireEvent.press(screen.getByTestId('shell-host-bubble-b'))

    expect(selectBackend).toHaveBeenCalledWith('b')
    expect(screen.queryByTestId('shell-host-drawer')).toBeNull()
    // The strip swept to page 1 while the pages kept their size.
    expect(stripTranslateX()).toBe(-1 * Number(styleOf('shell-page-slot-0').width))
  })

  it('opens settings from the drawer orb', async () => {
    const { onOpenSettings } = await renderShell({ backends: [backend('a')] })
    await fireEvent.press(screen.getByTestId('shell-grabber'))
    await fireEvent.press(screen.getByTestId('shell-settings-orb'))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('opens settings from the empty state action', async () => {
    const { onOpenSettings } = await renderShell({ backends: [], activeBackendId: null })
    await fireEvent.press(screen.getByTestId('shell-add-backend'))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('renders one bubble per enabled host only', async () => {
    await renderShell({
      backends: [backend('a'), backend('b', { enabled: false }), backend('c')],
      activeBackendId: 'a',
    })
    await fireEvent.press(screen.getByTestId('shell-grabber'))
    expect(screen.getByTestId('shell-host-bubble-a')).toBeTruthy()
    expect(screen.getByTestId('shell-host-bubble-c')).toBeTruthy()
    expect(screen.queryByTestId('shell-host-bubble-b')).toBeNull()
  })
})
