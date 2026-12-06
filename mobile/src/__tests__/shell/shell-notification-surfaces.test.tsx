/**
 * The transient notification surfaces the shell renders: the foreground toast,
 * the microphone recovery banner and the one-shot permission rationale.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StyleSheet } from 'react-native'
import { act, fireEvent, render, screen } from '@testing-library/react-native'

import { ForegroundToast } from '../../shell/ForegroundToast'
import type { AppNotificationEvent } from '../../domain'
import { notificationEvent, renderShell } from './test-helpers'
import { DshThemeProvider } from '../../theme'

describe('ForegroundToast through ShellRoot', () => {
  it('renders the localized copy and dispatches a tap', async () => {
    const event = notificationEvent({ sessionTitle: 'Fix the build', replyPreview: 'Done.' })
    const tapToast = vi.fn<(event: AppNotificationEvent) => void>()
    const dismissToast = vi.fn<() => void>()
    await renderShell({
      overrides: { ui: { toastEvent: event, tapToast, dismissToast } },
    })

    expect(screen.getByText('New reply')).toBeTruthy()
    expect(screen.getByText(/Fix the build/)).toBeTruthy()
    expect(screen.getByText(/Done\./)).toBeTruthy()

    await fireEvent.press(screen.getByTestId('shell-toast'))
    expect(tapToast).toHaveBeenCalledWith(event)
  })

  it('dismisses from the close affordance', async () => {
    const dismissToast = vi.fn<() => void>()
    await renderShell({
      overrides: {
        ui: {
          toastEvent: notificationEvent(),
          dismissToast,
          tapToast: vi.fn<(event: AppNotificationEvent) => void>(),
        },
      },
    })
    await fireEvent.press(screen.getByTestId('shell-toast-dismiss'))
    expect(dismissToast).toHaveBeenCalledTimes(1)
  })
})

describe('ForegroundToast hold', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-dismisses after four seconds', async () => {
    const onDismiss = vi.fn<() => void>()
    await render(
      <DshThemeProvider mode="dark">
        <ForegroundToast
          event={notificationEvent()}
          onTap={vi.fn<(event: AppNotificationEvent) => void>()}
          onDismiss={onDismiss}
        />
      </DshThemeProvider>,
    )

    await act(async () => {
      vi.advanceTimersByTime(3999)
    })
    expect(onDismiss).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('renders nothing without an event', async () => {
    await render(
      <DshThemeProvider mode="dark">
        <ForegroundToast
          event={null}
          onTap={vi.fn<(event: AppNotificationEvent) => void>()}
          onDismiss={vi.fn<() => void>()}
        />
      </DshThemeProvider>,
    )
    expect(screen.queryByTestId('shell-toast')).toBeNull()
  })
})

describe('MicPermissionBanner through ShellRoot', () => {
  it('names the blocked host and exposes both actions', async () => {
    const dismissMicBanner = vi.fn<() => void>()
    const openAppSettings = vi.fn<() => Promise<void>>(async () => undefined)
    await renderShell({
      overrides: {
        ui: { micBlockedHost: 'Build box', dismissMicBanner, openAppSettings },
      },
    })

    expect(screen.getByTestId('shell-mic-banner')).toBeTruthy()
    expect(screen.getByText('Microphone access is blocked')).toBeTruthy()
    expect(
      screen.getByText(
        'Voice input on "Build box" needs the microphone, but this app is not allowed to use it. Allow it in system settings.',
      ),
    ).toBeTruthy()

    await fireEvent.press(screen.getByTestId('shell-mic-dismiss'))
    expect(dismissMicBanner).toHaveBeenCalledTimes(1)

    await fireEvent.press(screen.getByTestId('shell-mic-settings'))
    expect(openAppSettings).toHaveBeenCalledTimes(1)
  })

  it('renders nothing when no host is blocked', async () => {
    await renderShell({ overrides: { ui: { micBlockedHost: null } } })
    expect(screen.queryByTestId('shell-mic-banner')).toBeNull()
  })

  it('paints the banner from the active palette', async () => {
    await renderShell({
      themeMode: 'dark',
      overrides: { ui: { micBlockedHost: 'Build box' } },
    })
    const banner = screen.getByTestId('shell-mic-banner')
    const style = StyleSheet.flatten(banner.props.style) as Record<string, unknown>
    expect(style.backgroundColor).toBeDefined()
  })
})

describe('NotificationRationaleModal through ShellRoot', () => {
  it('explains the permission and offers both answers', async () => {
    const acceptPermissionRationale = vi.fn<() => Promise<void>>(async () => undefined)
    const dismissPermissionRationale = vi.fn<() => void>()
    await renderShell({
      overrides: {
        ui: {
          permissionRationaleVisible: true,
          acceptPermissionRationale,
          dismissPermissionRationale,
        },
      },
    })

    expect(screen.getByText('Turn on notifications?')).toBeTruthy()
    expect(screen.getByText(/Android needs your permission/)).toBeTruthy()

    await fireEvent.press(screen.getByTestId('shell-rationale-later'))
    expect(dismissPermissionRationale).toHaveBeenCalledTimes(1)

    await fireEvent.press(screen.getByTestId('shell-rationale-allow'))
    expect(acceptPermissionRationale).toHaveBeenCalledTimes(1)
  })

  it('stays hidden until the runtime opens it', async () => {
    await renderShell({ overrides: { ui: { permissionRationaleVisible: false } } })
    expect(screen.queryByTestId('shell-rationale')).toBeNull()
  })
})
