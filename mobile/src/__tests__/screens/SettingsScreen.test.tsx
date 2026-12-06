/**
 * SettingsScreen: the five cards, the notification seats and seams, the
 * appearance/language radio groups, the host list and the runtime seams the
 * screen drives (channel health, battery exemption, reachability-independent
 * stores).
 *
 * The screen is pumped for real inside `DshThemeProvider` and an overrides
 * `DshRuntimeProvider`; the device stores are the real singletons.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AppState, StyleSheet } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { kDshAppVersion, kDshBuildNumber } from '../../config';
import { t } from '../../i18n';
import { SettingsScreen, type SettingsScreenProps } from '../../screens/SettingsScreen';
import { paletteForTheme } from '../../theme';
import { useBackendRegistryStore, usePreferencesStore } from '../../state';
import {
  alphaHost,
  betaHost,
  gammaHost,
  kFixtureConnections,
  makeNavigation,
  renderWithRuntime,
  resetLocale,
  resetScreenState,
  type NavigationMock,
  type RuntimeRenderOptions,
} from './fixtures';

/**
 * Pump the settings screen with one navigation mock.
 *
 * @param options - appearance and runtime overrides.
 * @returns the navigation spy pair.
 */
async function renderSettings(
  options: RuntimeRenderOptions = {},
): Promise<NavigationMock> {
  const navigation = makeNavigation();
  await renderWithRuntime(
    <SettingsScreen
      navigation={navigation as unknown as SettingsScreenProps['navigation']}
      route={{ key: 'Settings-1', name: 'Settings' } as unknown as SettingsScreenProps['route']}
    />,
    options,
  );
  return navigation;
}

/** Seed the registry with three hosts: connected, disabled, disconnected. */
function seedHosts(): void {
  useBackendRegistryStore.setState({
    activeId: alphaHost.id,
    backends: [alphaHost, betaHost, gammaHost],
    errorMessage: null,
    initialized: true,
  });
}

beforeEach(async () => {
  resetScreenState();
  await resetLocale();
});

describe('layout and theming', () => {
  it.each(['light', 'dark', 'oled'] as const)(
    'renders all five grouped cards on the %s appearance',
    async (mode) => {
      await renderSettings({ mode });

      for (const testID of [
        'settingsHostsCard',
        'settingsNotificationsCard',
        'settingsAppearanceCard',
        'settingsLanguageCard',
        'settingsAboutCard',
      ]) {
        expect(screen.getByTestId(testID)).toBeTruthy();
      }
      // 'Notifications' names both the card group and the master switch, so
      // the visible title check stays on the unambiguous groups.
      expect(screen.getByText(t('settingsSectionHost'))).toBeTruthy();
      expect(screen.getByText(t('settingsAppearanceTitle'))).toBeTruthy();
      expect(screen.getByText(t('languageLabel'))).toBeTruthy();
      expect(screen.getByText(t('settingsSectionAbout'))).toBeTruthy();

      const root = StyleSheet.flatten(
        screen.getByTestId('settingsScreen').props.style,
      );
      expect(root.backgroundColor).toBe(paletteForTheme(mode).bgBase);
    },
  );

  it('paints the custom header with the 52 dp strip and a back affordance', async () => {
    const navigation = await renderSettings();
    expect(screen.getByText(t('destinationSettings'))).toBeTruthy();
    const header = StyleSheet.flatten(
      screen.getByTestId('settingsHeader').props.style,
    );
    expect(header.height).toBe(52);
    expect(header.borderBottomWidth).toBe(0.5);

    await fireEvent.press(screen.getByTestId('settingsBackButton'));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });
});

describe('hosts card', () => {
  it('lists every configured backend, including disabled ones, with its state', async () => {
    seedHosts();
    await renderSettings({
      overrides: { connections: kFixtureConnections },
    });

    expect(screen.getByText(alphaHost.label)).toBeTruthy();
    expect(screen.getByText(betaHost.label)).toBeTruthy();
    expect(screen.getByText(gammaHost.label)).toBeTruthy();

    // Alpha is active and connected: business check + success dot.
    expect(screen.getByTestId('settingsHostActive-alpha')).toBeTruthy();
    const alphaDot = StyleSheet.flatten(
      screen.getByTestId('settingsHostDot-alpha').props.style,
    );
    expect(alphaDot.backgroundColor).toBe(paletteForTheme('light').stateSuccessPrimary);

    // Beta is disabled: caption dot and the disabled tag, no active check.
    expect(screen.getByTestId('settingsHostDisabled-beta')).toBeTruthy();
    const betaDot = StyleSheet.flatten(
      screen.getByTestId('settingsHostDot-beta').props.style,
    );
    expect(betaDot.backgroundColor).toBe(paletteForTheme('light').labelCaption);
    expect(screen.queryByTestId('settingsHostActive-beta')).toBeNull();

    // Gamma is enabled but disconnected: caption dot.
    const gammaDot = StyleSheet.flatten(
      screen.getByTestId('settingsHostDot-gamma').props.style,
    );
    expect(gammaDot.backgroundColor).toBe(paletteForTheme('light').labelCaption);
  });

  it('renders the empty-list note when the registry has no hosts', async () => {
    await renderSettings();
    expect(screen.getByText(t('noHostsTitle'))).toBeTruthy();
  });

  it('navigates to the editor for add and for one row', async () => {
    seedHosts();
    const navigation = await renderSettings({
      overrides: { connections: kFixtureConnections },
    });

    await fireEvent.press(screen.getByTestId('settingsAddHostButton'));
    expect(navigation.navigate).toHaveBeenCalledWith('HostEditor');

    await fireEvent.press(screen.getByTestId(`settingsHostRow-${betaHost.id}`));
    expect(navigation.navigate).toHaveBeenCalledWith('HostEditor', { host: betaHost });
  });

  it('opens the error-log viewer from the About card', async () => {
    const navigation = await renderSettings();
    await fireEvent.press(screen.getByTestId('settingsErrorLogsRow'));
    expect(navigation.navigate).toHaveBeenCalledWith('ErrorLogs');
  });

  it('localizes a registry refusal from its stable code', async () => {
    seedHosts();
    useBackendRegistryStore.setState({ errorMessage: 'badBaseUrl:ftp://nope' });
    await renderSettings();
    expect(screen.getByTestId('settingsRegistryError')).toHaveTextContent(
      t('backendErrorInvalidBaseUrl'),
    );
  });

  it('keeps the detail of an unknown-backend refusal in the copy', async () => {
    seedHosts();
    useBackendRegistryStore.setState({ errorMessage: 'unknownBackend:ghost' });
    await renderSettings();
    expect(screen.getByTestId('settingsRegistryError')).toHaveTextContent(
      t('backendErrorUnknownBackend', { id: 'ghost' }),
    );
  });
});

describe('notifications card', () => {
  it('shows the permission check when granted and asks through the runtime when not', async () => {
    const requestPermission = vi.fn<() => Promise<boolean>>(async () => true);
    const refresh = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: { notificationHealth: { permissionGranted: false, refresh, requestPermission } },
    });

    expect(screen.queryByTestId('settingsNotificationGranted')).toBeNull();
    await fireEvent.press(screen.getByTestId('settingsNotificationGrant'));
    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    expect(refresh).toHaveBeenCalled();
  });

  it('renders the granted check and no grant button once the platform allows posting', async () => {
    await renderSettings({
      overrides: { notificationHealth: { permissionGranted: true } },
    });
    expect(screen.getByTestId('settingsNotificationGranted')).toBeTruthy();
    expect(screen.queryByTestId('settingsNotificationGrant')).toBeNull();
  });

  it('shows the channel-health block only while a channel is silenced and opens settings', async () => {
    const openSettings = vi.fn<() => Promise<void>>(async () => undefined);
    const refresh = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: {
        notificationHealth: {
          health: { appEnabled: true, replies: false, attention: true },
          openSettings,
          refresh,
        },
      },
    });

    expect(screen.getByTestId('settingsNotifyHealthBlock')).toBeTruthy();
    expect(screen.getByText(t('settingsNotifyHealthBlocked'))).toBeTruthy();
    await fireEvent.press(screen.getByTestId('settingsNotifyHealthOpen'));
    await waitFor(() => expect(openSettings).toHaveBeenCalledTimes(1));
    expect(refresh).toHaveBeenCalled();
  });

  it('hides the channel-health block when every channel is live', async () => {
    await renderSettings({
      overrides: {
        notificationHealth: {
          health: { appEnabled: true, replies: true, attention: true },
        },
      },
    });
    expect(screen.queryByTestId('settingsNotifyHealthBlock')).toBeNull();
  });

  it('keeps the master switch live and disables the three kind seats when it is off', async () => {
    usePreferencesStore.setState({
      notifications: { attention: true, enabled: false, failures: true, replies: true },
    });
    await renderSettings();

    expect(screen.getByTestId('settingsNotifyMaster').props.enabled).toBe(true);
    for (const testID of [
      'settingsNotifyReplies',
      'settingsNotifyFailures',
      'settingsNotifyAttention',
    ]) {
      expect(screen.getByTestId(testID).props.enabled).toBe(false);
      expect(screen.getByTestId(testID).props.on).toBe(true);
    }
  });

  it('persists each seat through the preferences store', async () => {
    await renderSettings();

    await fireEvent(screen.getByTestId('settingsNotifyReplies'), 'valueChange', false);
    expect(usePreferencesStore.getState().notifications.replies).toBe(false);

    await fireEvent(screen.getByTestId('settingsNotifyFailures'), 'valueChange', false);
    expect(usePreferencesStore.getState().notifications.failures).toBe(false);

    await fireEvent(screen.getByTestId('settingsNotifyAttention'), 'valueChange', false);
    expect(usePreferencesStore.getState().notifications.attention).toBe(false);

    await fireEvent(screen.getByTestId('settingsNotifyMaster'), 'valueChange', false);
    expect(usePreferencesStore.getState().notifications.enabled).toBe(false);
    await waitFor(() =>
      expect(screen.getByTestId('settingsNotifyReplies').props.enabled).toBe(false),
    );
  });

  it('renders the battery exemption row when the platform reports the concept', async () => {
    const requestExemption = vi.fn<() => Promise<boolean>>(async () => true);
    const refresh = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: { battery: { refresh, requestExemption, status: 'notExempt' } },
    });

    expect(screen.getByTestId('settingsBatteryExemptionRow')).toBeTruthy();
    expect(screen.getByText(t('settingsBatteryExemptionNeeded'))).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settingsBatteryExemptionAction'));
    await waitFor(() => expect(requestExemption).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('renders the granted battery standing without an action', async () => {
    await renderSettings({
      overrides: { battery: { status: 'exempt' } },
    });
    expect(screen.getByTestId('settingsBatteryExemptionGranted')).toHaveTextContent(
      t('settingsBatteryExemptionGranted'),
    );
    expect(screen.queryByTestId('settingsBatteryExemptionAction')).toBeNull();
  });

  it('hides the battery exemption row where the platform does not support it', async () => {
    await renderSettings({
      overrides: { battery: { status: 'unsupported' } },
    });
    expect(screen.queryByTestId('settingsBatteryExemptionRow')).toBeNull();
  });

  it('re-reads health and battery when the app returns to the foreground', async () => {
    let handler: ((state: string) => void) | null = null;
    vi.spyOn(AppState, 'addEventListener').mockImplementation(
      ((event: string, listener: (state: string) => void) => {
        if (event === 'change') handler = listener;
        return { remove: vi.fn<() => void>() };
      }) as never,
    );
    const healthRefresh = vi.fn<() => Promise<void>>(async () => undefined);
    const batteryRefresh = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: {
        battery: { refresh: batteryRefresh, status: 'notExempt' },
        notificationHealth: { refresh: healthRefresh },
      },
    });

    expect(handler).not.toBeNull();
    await act(async () => {
      handler?.('active');
    });
    expect(healthRefresh).toHaveBeenCalledTimes(1);
    expect(batteryRefresh).toHaveBeenCalledTimes(1);
  });

  it('renders the keep-alive note for this platform', async () => {
    await renderSettings();
    expect(screen.getByTestId('settingsKeepAliveNote')).toHaveTextContent(
      t('settingsKeepAliveNote'),
    );
  });
});

describe('appearance card', () => {
  it('enables the host seats when the host exposes a writable theme and applies a choice', async () => {
    const selectPreference = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: {
        theme: {
          selectPreference,
          state: {
            exposed: true,
            failed: false,
            loading: false,
            preference: 'dark',
            revision: 7,
            saving: false,
            writable: true,
          },
        },
      },
    });

    expect(screen.getByTestId('settingsAppearance-dark').props.accessibilityState).toEqual({
      disabled: false,
      selected: true,
    });
    await fireEvent.press(screen.getByTestId('settingsAppearance-light'));
    expect(selectPreference).toHaveBeenCalledWith('light');
    await fireEvent.press(screen.getByTestId('settingsAppearance-oled'));
    expect(selectPreference).toHaveBeenCalledWith('oled');
  });

  it('keeps OLED enabled while the host seats are inert without a theme namespace', async () => {
    await renderSettings({
      overrides: {
        theme: {
          state: {
            exposed: false,
            failed: false,
            loading: false,
            preference: 'system',
            revision: null,
            saving: false,
            writable: false,
          },
        },
      },
    });

    expect(screen.getByTestId('settingsAppearance-system').props.accessibilityState).toEqual({
      disabled: true,
      selected: true,
    });
    expect(screen.getByTestId('settingsAppearance-oled').props.accessibilityState).toEqual({
      disabled: false,
      selected: false,
    });
    expect(screen.getByTestId('settingsAppearanceUnavailable')).toBeTruthy();
    expect(screen.getByText(t('settingsAppearanceUnavailable'))).toBeTruthy();
  });

  it('retries the host theme read from the unavailable row', async () => {
    const refresh = vi.fn<() => Promise<void>>(async () => undefined);
    await renderSettings({
      overrides: {
        theme: {
          refresh,
          state: {
            exposed: false,
            failed: true,
            loading: false,
            preference: 'system',
            revision: null,
            saving: false,
            writable: false,
          },
        },
      },
    });

    await fireEvent.press(screen.getByTestId('settingsAppearanceRetry'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not claim unavailability while the theme is still loading', async () => {
    await renderSettings({
      overrides: {
        theme: {
          state: {
            exposed: false,
            failed: false,
            loading: true,
            preference: 'system',
            revision: null,
            saving: false,
            writable: false,
          },
        },
      },
    });
    expect(screen.queryByTestId('settingsAppearanceUnavailable')).toBeNull();
  });

  it('disables the host seats while a host write is in flight', async () => {
    await renderSettings({
      overrides: {
        theme: {
          state: {
            exposed: true,
            failed: false,
            loading: false,
            preference: 'light',
            revision: 2,
            saving: true,
            writable: true,
          },
        },
      },
    });
    expect(screen.getByTestId('settingsAppearance-light').props.accessibilityState).toEqual({
      disabled: true,
      selected: true,
    });
  });

  it('shows OLED as the selected seat while the device-local override is on', async () => {
    usePreferencesStore.setState({ oledEnabled: true });
    await renderSettings({
      mode: 'oled',
      overrides: {
        theme: {
          state: {
            exposed: true,
            failed: false,
            loading: false,
            preference: 'dark',
            revision: 3,
            saving: false,
            writable: true,
          },
        },
      },
    });
    expect(screen.getByTestId('settingsAppearance-oled').props.accessibilityState).toEqual({
      disabled: false,
      selected: true,
    });
    expect(screen.getByTestId('settingsAppearance-dark').props.accessibilityState).toEqual({
      disabled: false,
      selected: false,
    });
  });
});

describe('language card', () => {
  it('applies a language choice to i18next immediately', async () => {
    await renderSettings();
    expect(screen.getByText(t('destinationSettings'))).toBeTruthy();

    await fireEvent.press(screen.getByTestId('settingsLanguage-zh'));
    expect(usePreferencesStore.getState().localePreference).toBe('zh');
    await waitFor(() => expect(screen.getByText('设置')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('settingsLanguage-en'));
    expect(usePreferencesStore.getState().localePreference).toBe('en');
    await waitFor(() => expect(screen.getByText('Settings')).toBeTruthy());
  });
});

describe('about card', () => {
  it('renders the build version line from the build config', async () => {
    await renderSettings();
    expect(
      screen.getByText(
        t('aboutVersionLine', { build: kDshBuildNumber, version: kDshAppVersion }),
      ),
    ).toBeTruthy();
  });
});
