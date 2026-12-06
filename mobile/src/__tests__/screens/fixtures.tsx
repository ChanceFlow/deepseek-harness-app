/// <reference types="vitest-native/rntl-matchers" />
/**
 * Shared fixtures for the native-screen RNTL suites.
 *
 * The helper pumps a screen inside the real theme provider, the real runtime
 * provider (in its overrides mode, so no boot sequence or native client runs)
 * and the safe-area provider. Stores are the real singletons, reset per test;
 * the React Navigation props are lightweight mocks because the screens only
 * call `goBack()` and `navigate(...)`.
 */

import type { ReactElement } from 'react';
import { render } from '@testing-library/react-native';
import { vi } from 'vitest';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { BackendConfig, ConnectionState } from '../../domain';
import { i18n } from '../../i18n';
import {
  DshRuntimeProvider,
  type DshRuntimeOverrides,
} from '../../runtime';
import {
  kDefaultNotificationPreferences,
  useBackendRegistryStore,
  useErrorLogStore,
  usePreferencesStore,
} from '../../state';
import { DshThemeProvider, type ThemeMode } from '../../theme';

/** The navigation methods the three screens call, as spies. */
export interface NavigationMock {
  readonly goBack: ReturnType<typeof vi.fn>;
  readonly navigate: ReturnType<typeof vi.fn>;
}

/**
 * Build one navigation mock.
 *
 * @returns fresh spies for `goBack` and `navigate`.
 */
export function makeNavigation(): NavigationMock {
  return { goBack: vi.fn<() => void>(), navigate: vi.fn<(...args: unknown[]) => void>() };
}

/** Options for {@link renderWithRuntime}. */
export interface RuntimeRenderOptions {
  /** The appearance to paint; `light` by default. */
  readonly mode?: ThemeMode;
  /** The fixed runtime context; defaults to every hook's inert value. */
  readonly overrides?: DshRuntimeOverrides;
}

/**
 * Pump one screen with the theme, runtime and safe-area providers around it.
 *
 * @param element - the screen element.
 * @param options - the appearance and the runtime overrides.
 * @returns the awaited RNTL render result (`screen` is bound after this).
 */
export async function renderWithRuntime(
  element: ReactElement,
  options: RuntimeRenderOptions = {},
): Promise<Awaited<ReturnType<typeof render>>> {
  return render(
    <DshThemeProvider mode={options.mode ?? 'light'}>
      <DshRuntimeProvider overrides={options.overrides ?? {}}>
        <SafeAreaProvider>{element}</SafeAreaProvider>
      </DshRuntimeProvider>
    </DshThemeProvider>,
  );
}

/** The enabled, connected host every host-row assertion starts from. */
export const alphaHost: BackendConfig = {
  id: 'alpha',
  label: 'Laptop host',
  baseUrl: 'http://10.0.2.2:3080',
  enabled: true,
  trustHostCertificate: false,
};

/** The disabled host that must still appear in the settings list. */
export const betaHost: BackendConfig = {
  id: 'beta',
  label: 'Build box',
  baseUrl: 'https://build.example:8443',
  enabled: false,
  trustHostCertificate: true,
};

/** A second enabled host, used for the non-active deletion path. */
export const gammaHost: BackendConfig = {
  id: 'gamma',
  label: 'Home server',
  baseUrl: 'http://192.168.1.10:3080',
  enabled: true,
  trustHostCertificate: false,
};

/** A connection map for the host fixtures: alpha live, gamma offline. */
export const kFixtureConnections: Readonly<Record<string, ConnectionState>> = {
  alpha: { phase: 'connected', hostDescription: { home: '/home/dsh' }, generation: 1 },
  gamma: { phase: 'disconnected', hostDescription: null, generation: 1 },
};

/**
 * Reset every store the screens read to a documented baseline.
 *
 * The stores are process singletons over MMKV, so a previous test or a
 * migrated device value would otherwise leak into the next render.
 */
export function resetScreenState(): void {
  useBackendRegistryStore.setState({
    activeId: null,
    backends: [],
    errorMessage: null,
    initialized: true,
    loading: false,
  });
  usePreferencesStore.setState({
    localePreference: 'system',
    notificationPermissionPrompted: false,
    notifications: { ...kDefaultNotificationPreferences },
    oledEnabled: false,
  });
  useErrorLogStore.setState({
    breadcrumbs: [],
    entries: [],
    operations: [],
    previousOperations: [],
  });
}

/**
 * Force the painted language back to English between tests.
 *
 * @returns the pending language switch.
 */
export async function resetLocale(): Promise<void> {
  await i18n.changeLanguage('en');
  usePreferencesStore.setState({ localePreference: 'system' });
}
