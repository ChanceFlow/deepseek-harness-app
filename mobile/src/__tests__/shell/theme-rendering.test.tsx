/**
 * The shell under every shipped appearance: light, dark and OLED.
 *
 * The tokens are the only source of colour, so each mode must move the page, the
 * drawer surface and the bubble fill to that palette's values; an OLED page is
 * true black.
 */

import { describe, expect, it } from 'vitest'
import { StyleSheet } from 'react-native'
import { fireEvent, screen } from '@testing-library/react-native'

import { paletteForTheme, type ThemeMode } from '../../theme'
import { backend, renderShell } from './test-helpers'

/** Flatten one rendered node's style. */
function styleOf(testID: string): Record<string, unknown> {
  return StyleSheet.flatten(screen.getByTestId(testID).props.style) as Record<string, unknown>
}

describe.each(['light', 'dark', 'oled'] as const)('appearance: %s', (mode: ThemeMode) => {
  it('paints the page, drawer and bubble from that palette', async () => {
    const palette = paletteForTheme(mode)
    await renderShell({
      backends: [backend('a'), backend('b')],
      activeBackendId: 'a',
      themeMode: mode,
    })

    expect(styleOf('shell-root').backgroundColor).toBe(palette.bgBase)

    await fireEvent.press(screen.getByTestId('shell-grabber'))
    expect(styleOf('shell-host-drawer').backgroundColor).toBe(palette.menuSurfaceOpaque)
    expect(styleOf('shell-host-bubble-a').backgroundColor).toBe(palette.bgLayer2)
    expect(styleOf('shell-host-bubble-a').borderColor).toBe(palette.stateBusinessPrimary)
  })

  it('paints the empty state from that palette', async () => {
    const palette = paletteForTheme(mode)
    await renderShell({ backends: [], activeBackendId: null, themeMode: mode })

    const emptyText = screen.getByText('No hosts yet')
    expect(StyleSheet.flatten(emptyText.props.style).color).toBe(palette.labelSecondary)
    expect(styleOf('shell-add-backend').backgroundColor).toBe(palette.stateBusinessPrimary)
  })
})

describe('the theme provider ring', () => {
  it('renders the shell inside the theme provider the app composes', async () => {
    const palette = paletteForTheme('light')
    await renderShell({
      backends: [backend('a')],
      activeBackendId: 'a',
      themeMode: 'light',
      shellProps: {},
    })
    expect(styleOf('shell-root').backgroundColor).toBe(palette.bgBase)
    // The strip is present and themed through the same provider.
    expect(screen.getByTestId('shell-page-strip')).toBeTruthy()
    expect(screen.getByTestId('shell-grabber')).toBeTruthy()
  })
})
