/**
 * One host bubble: identity, status tone, badge and accessibility.
 */

import { describe, expect, it, vi } from 'vitest'
import { StyleSheet } from 'react-native'
import { fireEvent, render, screen } from '@testing-library/react-native'

import type { BackendConfig, ConnectionPhase } from '../../domain'
import { HostBubble } from '../../shell/HostBubble'
import { DshThemeProvider, dshDarkPalette } from '../../theme'
import { backend } from './test-helpers'

/** Flatten one rendered node's style. */
function styleOf(testID: string): Record<string, unknown> {
  return StyleSheet.flatten(screen.getByTestId(testID).props.style) as Record<string, unknown>
}

/** Render one bubble with a dark palette. */
async function renderBubble(options: {
  readonly host?: BackendConfig
  readonly active?: boolean
  readonly live?: boolean
  readonly phase?: ConnectionPhase
  readonly runningCount?: number
  readonly waitingCount?: number
  readonly onPress?: () => void
}) {
  const onPress = options.onPress ?? vi.fn<() => void>()
  await render(
    <DshThemeProvider mode="dark">
      <HostBubble
        backend={options.host ?? backend('a')}
        active={options.active ?? false}
        live={options.live ?? true}
        phase={options.phase ?? 'connected'}
        activity={{
          runningCount: options.runningCount ?? 0,
          waitingCount: options.waitingCount ?? 0,
        }}
        onPress={onPress}
      />
    </DshThemeProvider>,
  )
  return { onPress }
}

describe('HostBubble', () => {
  it('shows the label and authority', async () => {
    await renderBubble({ host: backend('a', { label: 'Build box' }) })
    expect(screen.getByText('Build box')).toBeTruthy()
    expect(screen.getByText('a.example:3080')).toBeTruthy()
  })

  it('paints the active host with a 2 px business border', async () => {
    await renderBubble({ active: true })
    const style = styleOf('shell-host-bubble-a')
    expect(style.borderWidth).toBe(2)
    expect(style.borderColor).toBe(dshDarkPalette.stateBusinessPrimary)
  })

  it('paints an inactive host with a hairline border', async () => {
    await renderBubble({ active: false })
    const style = styleOf('shell-host-bubble-a')
    expect(style.borderWidth).toBe(0.5)
    expect(style.borderColor).toBe(dshDarkPalette.borderL4)
  })

  it('uses success for a connected live page, warn for waiting, muted when sleeping', async () => {
    await renderBubble({ live: true, phase: 'connected' })
    expect(styleOf('shell-host-dot-a').backgroundColor).toBe(dshDarkPalette.stateSuccessPrimary)

    await renderBubble({ live: true, phase: 'reconnecting' })
    expect(styleOf('shell-host-dot-a').backgroundColor).toBe(dshDarkPalette.stateWarnPrimary)

    await renderBubble({ live: true, phase: 'connected', waitingCount: 1 })
    expect(styleOf('shell-host-dot-a').backgroundColor).toBe(dshDarkPalette.stateWarnPrimary)

    await renderBubble({ live: false, phase: 'disconnected' })
    expect(styleOf('shell-host-dot-a').backgroundColor).toBe(dshDarkPalette.labelCaption)
  })

  it('badges the running and waiting totals, and omits a zero badge', async () => {
    await renderBubble({ runningCount: 2, waitingCount: 1 })
    expect(screen.getByTestId('shell-host-badge-a')).toBeTruthy()
    expect(screen.getByText('3')).toBeTruthy()
    // Waiting is the stronger signal: the badge uses the warning fill.
    expect(styleOf('shell-host-badge-a').backgroundColor).toBe(dshDarkPalette.stateWarnPrimary)
  })

  it('omits the badge when nothing is running or waiting', async () => {
    await renderBubble({ runningCount: 0, waitingCount: 0 })
    expect(screen.queryByTestId('shell-host-badge-a')).toBeNull()
  })

  it('describes the host, authority and live state to a screen reader', async () => {
    await renderBubble({ live: true })
    expect(screen.getByLabelText('host-a, a.example:3080, Loaded')).toBeTruthy()

    await renderBubble({ live: false })
    expect(screen.getByLabelText('host-a, a.example:3080, Sleeping')).toBeTruthy()
  })

  it('calls the switch action when pressed', async () => {
    const onPress = vi.fn<() => void>()
    await renderBubble({ onPress })
    await fireEvent.press(screen.getByTestId('shell-host-bubble-a'))
    expect(onPress).toHaveBeenCalledTimes(1)
  })
})
