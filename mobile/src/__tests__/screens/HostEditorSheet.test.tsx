/**
 * HostEditorSheet: validation, add/edit mutations, removal guards, and the
 * reachability probe's classified status pill.
 *
 * The sheet is pumped for real inside the theme/runtime providers; the runtime
 * probe is an overrides function so every outcome can be rendered without a
 * host. Store mutations are observed by spying the real singleton's actions.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Alert, StyleSheet } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import {
  HostEditorSheet,
  type HostEditorScreenProps,
} from '../../screens/HostEditorSheet';
import type { HostProbeOutcome, HostProbeResult } from '../../runtime';
import { useBackendRegistryStore } from '../../state';
import { paletteForTheme } from '../../theme';
import {
  alphaHost,
  betaHost,
  gammaHost,
  makeNavigation,
  renderWithRuntime,
  resetLocale,
  resetScreenState,
  type NavigationMock,
  type RuntimeRenderOptions,
} from './fixtures';

/** Options for {@link renderEditor}. */
interface EditorOptions extends RuntimeRenderOptions {
  /** The host being edited; undefined renders add mode. */
  readonly host?: typeof alphaHost;
  /** The registry list the removal guards read. */
  readonly backends?: readonly typeof alphaHost[];
  /** The registry's active id. */
  readonly activeId?: string | null;
}

/**
 * Pump the editor in add or edit mode with a seeded registry.
 *
 * @param options - the edited host, registry seed, appearance and overrides.
 * @returns the navigation spy pair.
 */
async function renderEditor(options: EditorOptions = {}): Promise<NavigationMock> {
  const host = options.host;
  useBackendRegistryStore.setState({
    activeId: options.activeId ?? host?.id ?? null,
    backends:
      options.backends ?? (host === undefined ? [alphaHost] : [host]),
    errorMessage: null,
    initialized: true,
    loading: false,
  });
  const navigation = makeNavigation();
  await renderWithRuntime(
    <HostEditorSheet
      navigation={navigation as unknown as HostEditorScreenProps['navigation']}
      route={
        {
          key: 'HostEditor-1',
          name: 'HostEditor',
          params: host === undefined ? undefined : { host },
        } as unknown as HostEditorScreenProps['route']
      }
    />,
    options,
  );
  return navigation;
}

/** A successful probe answer for `reachable`. */
function reachableResult(): HostProbeResult {
  return {
    ambiguity: 'none',
    httpStatus: 200,
    outcome: 'reachable',
    reachable: true,
    rpcErrorCode: null,
  };
}

/**
 * Build one classified probe answer.
 *
 * @param outcome - the outcome to return.
 * @returns the probe result.
 */
function resultFor(outcome: HostProbeOutcome): HostProbeResult {
  const reachable = outcome === 'reachable';
  return {
    ambiguity: reachable ? 'none' : 'unrecognizedFailure',
    httpStatus: reachable ? 200 : null,
    outcome,
    reachable,
    rpcErrorCode: null,
  };
}

beforeEach(async () => {
  resetScreenState();
  await resetLocale();
});

describe('layout', () => {
  it('renders add mode with no enabled switch and no delete seat', async () => {
    await renderEditor();
    expect(screen.getByTestId('hostEditorTitle')).toHaveTextContent(t('addBackend'));
    expect(screen.queryByTestId('backendEnabledSwitch')).toBeNull();
    expect(screen.queryByTestId('backendDeleteButton')).toBeNull();
    expect(screen.getByTestId('backendSaveButton')).toHaveTextContent(t('add'));
  });

  it('renders edit mode with the host prefilled, the enabled switch and delete', async () => {
    await renderEditor({ host: alphaHost });
    expect(screen.getByTestId('hostEditorTitle')).toHaveTextContent(t('editBackend'));
    expect(screen.getByTestId('backendLabelInput').props.value).toBe(alphaHost.label);
    expect(screen.getByTestId('backendBaseUrlInput').props.value).toBe(alphaHost.baseUrl);
    expect(screen.getByTestId('backendEnabledSwitch').props.on).toBe(true);
    expect(screen.getByText(t('backendStatusActive'))).toBeTruthy();
    expect(screen.getByTestId('backendDeleteButton')).toBeTruthy();
    expect(screen.getByTestId('backendSaveButton')).toHaveTextContent(t('save'));
  });

  it('shows the URL keyboard contract on the base URL input', async () => {
    await renderEditor();
    const input = screen.getByTestId('backendBaseUrlInput');
    expect(input.props.keyboardType).toBe('url');
    expect(input.props.autoCapitalize).toBe('none');
    expect(input.props.autoCorrect).toBe(false);
    expect(screen.getByText(t('baseUrlValidHint'))).toBeTruthy();
  });

  it('cancels back to the shell', async () => {
    const navigation = await renderEditor();
    await fireEvent.press(screen.getByTestId('backendCancelButton'));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });
});

describe('validation and add', () => {
  it('refuses an empty label before dispatching anything', async () => {
    const navigation = await renderEditor();
    const addBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'addBackend',
    );

    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'http://10.0.0.5:3080',
    );
    await fireEvent.press(screen.getByTestId('backendSaveButton'));

    expect(screen.getByTestId('backendEditorError')).toHaveTextContent(
      t('backendErrorEmptyLabel'),
    );
    expect(addBackend).not.toHaveBeenCalled();
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  it('refuses a base URL that is not http(s) with a host', async () => {
    await renderEditor();
    const addBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'addBackend',
    );

    await fireEvent.changeText(screen.getByTestId('backendLabelInput'), 'New host');
    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'ftp://10.0.0.5:3080',
    );
    await fireEvent.press(screen.getByTestId('backendSaveButton'));

    expect(screen.getByTestId('backendEditorError')).toHaveTextContent(
      t('backendErrorInvalidBaseUrl'),
    );
    expect(addBackend).not.toHaveBeenCalled();
  });

  it('dispatches the add mutation with the normalized URL and the trust choice', async () => {
    const navigation = await renderEditor();
    const addBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'addBackend',
    );

    await fireEvent.changeText(
      screen.getByTestId('backendLabelInput'),
      '  New host  ',
    );
    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'http://10.0.0.5:3080/',
    );
    await fireEvent(
      screen.getByTestId('backendTrustCertificateSwitch'),
      'valueChange',
      true,
    );
    await fireEvent.press(screen.getByTestId('backendSaveButton'));

    expect(addBackend).toHaveBeenCalledWith(
      'New host',
      'http://10.0.0.5:3080',
      true,
    );
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });
});

describe('edit mutations', () => {
  it('dispatches every described field and the enabled state', async () => {
    const navigation = await renderEditor({
      activeId: gammaHost.id,
      backends: [alphaHost, gammaHost],
      host: alphaHost,
    });
    const state = useBackendRegistryStore.getState();
    const renameBackend = vi.spyOn(state, 'renameBackend');
    const updateBackendUrl = vi.spyOn(state, 'updateBackendUrl');
    const setTrust = vi.spyOn(state, 'setBackendTrustHostCertificate');
    const setEnabled = vi.spyOn(state, 'setBackendEnabled');

    await fireEvent.changeText(
      screen.getByTestId('backendLabelInput'),
      'Renamed host',
    );
    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'https://new.example:9443',
    );
    await fireEvent(
      screen.getByTestId('backendTrustCertificateSwitch'),
      'valueChange',
      true,
    );
    await fireEvent(screen.getByTestId('backendEnabledSwitch'), 'valueChange', false);
    await fireEvent.press(screen.getByTestId('backendSaveButton'));

    expect(renameBackend).toHaveBeenCalledWith(alphaHost.id, 'Renamed host');
    expect(updateBackendUrl).toHaveBeenCalledWith(
      alphaHost.id,
      'https://new.example:9443',
    );
    expect(setTrust).toHaveBeenCalledWith(alphaHost.id, true);
    expect(setEnabled).toHaveBeenCalledWith(alphaHost.id, false);
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('paints the disabled subtitle once the enabled switch is turned off', async () => {
    await renderEditor({ host: alphaHost });
    expect(screen.getByText(t('backendStatusActive'))).toBeTruthy();
    await fireEvent(screen.getByTestId('backendEnabledSwitch'), 'valueChange', false);
    expect(screen.getByText(t('backendStatusDisabled'))).toBeTruthy();
  });
});

describe('removal guards', () => {
  it('refuses to remove the last configured host', async () => {
    await renderEditor({ backends: [alphaHost], host: alphaHost });
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const removeBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'removeBackend',
    );

    await fireEvent.press(screen.getByTestId('backendDeleteButton'));

    expect(screen.getByTestId('backendEditorError')).toHaveTextContent(
      t('cannotRemoveLastBackend'),
    );
    expect(alert).not.toHaveBeenCalled();
    expect(removeBackend).not.toHaveBeenCalled();
  });

  it('refuses to remove the active host before switching away', async () => {
    await renderEditor({
      activeId: alphaHost.id,
      backends: [alphaHost, betaHost],
      host: alphaHost,
    });
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const removeBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'removeBackend',
    );

    await fireEvent.press(screen.getByTestId('backendDeleteButton'));

    expect(screen.getByTestId('backendEditorError')).toHaveTextContent(
      t('removeActiveBackendFirst'),
    );
    expect(alert).not.toHaveBeenCalled();
    expect(removeBackend).not.toHaveBeenCalled();
  });

  it('confirms and then dispatches the removable host', async () => {
    const navigation = await renderEditor({
      activeId: alphaHost.id,
      backends: [alphaHost, betaHost],
      host: betaHost,
    });
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const removeBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'removeBackend',
    );

    await fireEvent.press(screen.getByTestId('backendDeleteButton'));

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe(t('remove'));
    expect(alert.mock.calls[0][1]).toBe(betaHost.label);

    const buttons = alert.mock.calls[0][2] as readonly {
      onPress?: () => void;
      style?: string;
      text: string;
    }[];
    const destructive = buttons.find((button) => button.style === 'destructive');
    expect(destructive).toBeDefined();
    await act(async () => {
      destructive?.onPress?.();
    });

    expect(removeBackend).toHaveBeenCalledWith(betaHost.id);
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it('leaves the registry alone when the confirmation is dismissed', async () => {
    await renderEditor({
      activeId: alphaHost.id,
      backends: [alphaHost, betaHost],
      host: betaHost,
    });
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const removeBackend = vi.spyOn(
      useBackendRegistryStore.getState(),
      'removeBackend',
    );

    await fireEvent.press(screen.getByTestId('backendDeleteButton'));

    const buttons = alert.mock.calls[0][2] as readonly {
      onPress?: () => void;
      style?: string;
    }[];
    const cancel = buttons.find((button) => button.style === 'cancel');
    expect(cancel).toBeDefined();
    cancel?.onPress?.();
    expect(removeBackend).not.toHaveBeenCalled();
  });
});

describe('test connection', () => {
  it('validates the URL before probing', async () => {
    const probe = vi.fn<(baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>>(async () => reachableResult());
    await renderEditor({ overrides: { probe } });

    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'not-a-url',
    );
    await fireEvent.press(screen.getByTestId('testConnectionButton'));

    expect(screen.getByTestId('backendEditorError')).toHaveTextContent(
      t('backendErrorInvalidBaseUrl'),
    );
    expect(probe).not.toHaveBeenCalled();
    expect(screen.queryByTestId('probeStatusPill')).toBeNull();
  });

  it('shows the probing state until the probe settles', async () => {
    let settle: ((result: HostProbeResult) => void) | null = null;
    const probe = vi.fn<(baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>>(
      () =>
        new Promise<HostProbeResult>((resolve) => {
          settle = resolve;
        }),
    );
    await renderEditor({ overrides: { probe } });

    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'http://10.0.0.5:3080',
    );
    await fireEvent.press(screen.getByTestId('testConnectionButton'));

    expect(screen.getByText(t('testingConnection'))).toBeTruthy();
    expect(screen.queryByTestId('probeStatusPill')).toBeNull();

    await act(async () => {
      settle?.(reachableResult());
    });

    await waitFor(() =>
      expect(screen.getByTestId('probeStatusText')).toHaveTextContent(
        t('probeReachable'),
      ),
    );
  });

  it('forwards the current trust choice into the probe', async () => {
    const probe = vi.fn<(baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>>(async () => reachableResult());
    await renderEditor({ overrides: { probe } });

    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'https://self-signed.example:8443',
    );
    await fireEvent(
      screen.getByTestId('backendTrustCertificateSwitch'),
      'valueChange',
      true,
    );
    await fireEvent.press(screen.getByTestId('testConnectionButton'));

    await waitFor(() =>
      expect(probe).toHaveBeenCalledWith('https://self-signed.example:8443', true),
    );
  });

  const cases: readonly {
    readonly outcome: HostProbeOutcome;
    readonly copy: 'probeReachable' | 'probeUnreachable' | 'probeCertNotTrusted' | 'probeAuthRequired' | 'probeNotDsh' | 'probeUnexpected';
    readonly tone: 'success' | 'warn' | 'error';
  }[] = [
    { copy: 'probeReachable', outcome: 'reachable', tone: 'success' },
    { copy: 'probeUnreachable', outcome: 'unreachable', tone: 'error' },
    { copy: 'probeCertNotTrusted', outcome: 'certificateNotTrusted', tone: 'warn' },
    { copy: 'probeAuthRequired', outcome: 'authenticationRequired', tone: 'warn' },
    { copy: 'probeNotDsh', outcome: 'notDshSurface', tone: 'error' },
    { copy: 'probeUnexpected', outcome: 'unexpectedResponse', tone: 'error' },
    { copy: 'probeUnexpected', outcome: 'unknown', tone: 'error' },
  ];

  it.each(cases)(
    'classifies $outcome as $copy',
    async ({ outcome, copy, tone }) => {
      const probe = vi.fn<(baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>>(async () => resultFor(outcome));
      await renderEditor({ overrides: { probe } });

      await fireEvent.changeText(
        screen.getByTestId('backendBaseUrlInput'),
        'http://10.0.0.5:3080',
      );
      await fireEvent.press(screen.getByTestId('testConnectionButton'));

      await waitFor(() =>
        expect(screen.getByTestId('probeStatusText')).toHaveTextContent(t(copy)),
      );
      const palette = paletteForTheme('light');
      const expected =
        tone === 'success'
          ? palette.stateSuccessPrimary
          : tone === 'warn'
            ? palette.stateWarnLabel
            : palette.stateErrorPrimary;
      const pill = StyleSheet.flatten(
        screen.getByTestId('probeStatusPill').props.style,
      );
      expect(pill.borderColor).toBe(expected);
    },
  );

  it('renders an unknown outcome when the probe throws', async () => {
    const probe = vi.fn<(baseUrl: string, trustHostCertificate: boolean) => Promise<HostProbeResult>>(
      async () => {
        throw new Error('transport blew up');
      },
    );
    await renderEditor({ overrides: { probe } });

    await fireEvent.changeText(
      screen.getByTestId('backendBaseUrlInput'),
      'http://10.0.0.5:3080',
    );
    await fireEvent.press(screen.getByTestId('testConnectionButton'));

    await waitFor(() =>
      expect(screen.getByTestId('probeStatusText')).toHaveTextContent(
        t('probeUnexpected'),
      ),
    );
  });
});
