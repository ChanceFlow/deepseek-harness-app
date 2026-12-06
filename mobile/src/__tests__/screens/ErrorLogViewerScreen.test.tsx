/**
 * ErrorLogViewerScreen: level filters, expandable entries, the copy surfaces
 * (all/entry/system-info) through the expo-clipboard seam, and the clearing
 * confirmation.
 *
 * The viewer is pumped for real with the theme/runtime/safe-area providers and
 * a seeded error-log store; clipboard and alert are spied because they are the
 * device seams this screen exists to drive.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { Alert, Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  kDshAppVersion,
  kDshBaseUrl,
  kDshBuildNumber,
  kDshSourceCommit,
  kDshSourceRepo,
} from '../../config';
import {
  errorLogLevelLabel,
  formatErrorLogEntryMarkdown,
  formatErrorLogTimestamp,
  type ErrorLogEntry,
} from '../../domain';
import { t } from '../../i18n';
import {
  ErrorLogViewerScreen,
  type ErrorLogViewerScreenProps,
} from '../../screens/ErrorLogViewerScreen';
import { useErrorLogStore } from '../../state';
import {
  makeNavigation,
  renderWithRuntime,
  resetLocale,
  resetScreenState,
  type NavigationMock,
} from './fixtures';

/** A fixed local clock so the formatted timestamp is deterministic. */
const kTimestamp = new Date(2026, 0, 2, 3, 4, 5, 678);

/** A fatal entry that carries every optional detail section. */
const fatalEntry: ErrorLogEntry = {
  breadcrumbs: ['03:04:01.000 [INFO] opened settings'],
  context: { attempts: 2, backend: 'alpha' },
  id: 'log-fatal',
  level: 'fatal',
  message: 'Widget build exploded',
  previousOperations: ['03:03:59.000 [OP] launch', '03:04:00.000 [OP] connect'],
  stackTrace: '#0 main (app.dart:1)',
  timestamp: kTimestamp,
  trace: null,
  type: 'FlutterError',
};

/** An error entry with no optional details. */
const errorEntry: ErrorLogEntry = {
  breadcrumbs: [],
  context: null,
  id: 'log-error',
  level: 'error',
  message: 'Socket closed while sending',
  previousOperations: [],
  stackTrace: null,
  timestamp: kTimestamp,
  trace: null,
  type: 'SocketException',
};

/** A warning entry. */
const warningEntry: ErrorLogEntry = {
  breadcrumbs: [],
  context: null,
  id: 'log-warning',
  level: 'warning',
  message: 'Retry budget exhausted',
  previousOperations: [],
  stackTrace: null,
  timestamp: kTimestamp,
  trace: null,
  type: 'TimeoutException',
};

/** An info entry that has no filter seat of its own. */
const infoEntry: ErrorLogEntry = {
  breadcrumbs: [],
  context: null,
  id: 'log-info',
  level: 'info',
  message: 'Runtime booted',
  previousOperations: [],
  stackTrace: null,
  timestamp: kTimestamp,
  trace: null,
  type: 'RuntimeInfo',
};

/**
 * Seed the collector store with entries and breadcrumbs.
 *
 * @param entries - the entries to publish, newest first.
 * @param breadcrumbs - the collector's ring.
 */
function seedLogs(
  entries: readonly ErrorLogEntry[],
  breadcrumbs: readonly string[] = [],
): void {
  useErrorLogStore.setState({
    breadcrumbs: [...breadcrumbs],
    entries: [...entries],
    operations: [],
    previousOperations: [],
  });
}

/**
 * Pump the viewer with one navigation mock.
 *
 * @returns the navigation spy pair.
 */
async function renderViewer(): Promise<NavigationMock> {
  const navigation = makeNavigation();
  await renderWithRuntime(
    <ErrorLogViewerScreen
      navigation={navigation as unknown as ErrorLogViewerScreenProps['navigation']}
      route={
        {
          key: 'ErrorLogs-1',
          name: 'ErrorLogs',
        } as unknown as ErrorLogViewerScreenProps['route']
      }
    />,
  );
  return navigation;
}

/** The system-information block the copy action writes. */
function systemInfoText(): string {
  return [
    `${t('errorLogsSystemApp')}: ${kDshAppVersion} (${kDshBuildNumber})`,
    `${t('errorLogsSystemCommit')}: ${kDshSourceCommit}`,
    `${t('errorLogsSystemRepo')}: ${kDshSourceRepo}`,
    `${t('errorLogsSystemBaseUrl')}: ${kDshBaseUrl}`,
    `${t('errorLogsSystemOs')}: ${Platform.OS} ${String(Platform.Version)}`,
  ].join('\n');
}

beforeEach(async () => {
  resetScreenState();
  await resetLocale();
});

describe('empty state', () => {
  it('shows the all-clear state, a zero badge and no collection actions', async () => {
    await renderViewer();

    expect(screen.getByTestId('errorLogsEmpty')).toBeTruthy();
    expect(screen.getByText(t('errorLogsEmptyTitle'))).toBeTruthy();
    expect(screen.getByText(t('errorLogsEmptySubtitle'))).toBeTruthy();
    expect(screen.getByTestId('errorLogsCountBadge')).toHaveTextContent(
      t('errorLogsCountBadge', { count: 0 }),
    );
    expect(screen.queryByTestId('errorLogsCopyAll')).toBeNull();
    expect(screen.queryByTestId('errorLogsClear')).toBeNull();
    expect(screen.getByTestId('errorLogsSystemInfoPanel')).toBeTruthy();
  });

  it('returns to the settings page through the header back arrow', async () => {
    const navigation = await renderViewer();
    await fireEvent.press(screen.getByTestId('errorLogsBackButton'));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });
});

describe('entries', () => {
  it('renders each entry with its localized level, timestamp, type and message', async () => {
    seedLogs([fatalEntry, errorEntry, warningEntry, infoEntry]);
    await renderViewer();

    expect(screen.getByTestId('errorLogsCountBadge')).toHaveTextContent(
      t('errorLogsCountBadge', { count: 4 }),
    );

    expect(screen.getByTestId(`errorLogEntryLevel-${fatalEntry.id}`)).toHaveTextContent(
      t('errorLogsFilterFatal'),
    );
    expect(screen.getByTestId(`errorLogEntryLevel-${errorEntry.id}`)).toHaveTextContent(
      t('errorLogsFilterError'),
    );
    expect(
      screen.getByTestId(`errorLogEntryLevel-${warningEntry.id}`),
    ).toHaveTextContent(t('errorLogsFilterWarn'));
    expect(screen.getByTestId(`errorLogEntryLevel-${infoEntry.id}`)).toHaveTextContent(
      errorLogLevelLabel('info'),
    );

    expect(screen.getByTestId(`errorLogEntryTime-${fatalEntry.id}`)).toHaveTextContent(
      formatErrorLogTimestamp(kTimestamp),
    );
    expect(screen.getByText(fatalEntry.type)).toBeTruthy();
    expect(screen.getByText(fatalEntry.message)).toBeTruthy();
  });

  it('appears with new entries captured while the viewer is open', async () => {
    await renderViewer();
    expect(screen.getByTestId('errorLogsEmpty')).toBeTruthy();

    await act(async () => {
      useErrorLogStore.getState().captureError(new Error('live capture'), {
        type: 'LiveError',
      });
    });

    await waitFor(() =>
      expect(screen.getByText('LiveError')).toBeTruthy(),
    );
    expect(screen.queryByTestId('errorLogsEmpty')).toBeNull();
  });
});

describe('level filters', () => {
  it('narrows the list to the selected level and restores all', async () => {
    seedLogs([fatalEntry, errorEntry, warningEntry]);
    await renderViewer();

    await fireEvent.press(screen.getByTestId('errorLogsFilter-fatal'));
    expect(screen.getByTestId(`errorLogEntry-${fatalEntry.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`errorLogEntry-${errorEntry.id}`)).toBeNull();
    expect(screen.queryByTestId(`errorLogEntry-${warningEntry.id}`)).toBeNull();

    await fireEvent.press(screen.getByTestId('errorLogsFilter-error'));
    expect(screen.getByTestId(`errorLogEntry-${errorEntry.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`errorLogEntry-${fatalEntry.id}`)).toBeNull();

    await fireEvent.press(screen.getByTestId('errorLogsFilter-warning'));
    expect(screen.getByTestId(`errorLogEntry-${warningEntry.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`errorLogEntry-${errorEntry.id}`)).toBeNull();

    await fireEvent.press(screen.getByTestId('errorLogsFilter-all'));
    expect(screen.getByTestId(`errorLogEntry-${fatalEntry.id}`)).toBeTruthy();
    expect(screen.getByTestId(`errorLogEntry-${errorEntry.id}`)).toBeTruthy();
    expect(screen.getByTestId(`errorLogEntry-${warningEntry.id}`)).toBeTruthy();
  });

  it('shows the no-matches state when a level has no entry', async () => {
    seedLogs([errorEntry]);
    await renderViewer();

    await fireEvent.press(screen.getByTestId('errorLogsFilter-fatal'));
    expect(screen.getByTestId('errorLogsNoMatches')).toBeTruthy();
    expect(screen.getByText(t('errorLogsNoSearchResults'))).toBeTruthy();
    expect(screen.queryByTestId('errorLogsEmpty')).toBeNull();
  });
});

describe('entry disclosure', () => {
  it('opens and closes context, breadcrumbs, stack trace and previous operations', async () => {
    seedLogs([fatalEntry]);
    await renderViewer();

    expect(
      screen.queryByTestId(`errorLogEntryDetails-${fatalEntry.id}`),
    ).toBeNull();

    await fireEvent.press(screen.getByTestId(`errorLogEntryToggle-${fatalEntry.id}`));

    expect(screen.getByTestId(`errorLogEntryDetails-${fatalEntry.id}`)).toBeTruthy();
    expect(screen.getByText(t('errorLogsContext'))).toBeTruthy();
    expect(screen.getByText('backend: alpha')).toBeTruthy();
    expect(screen.getByText('attempts: 2')).toBeTruthy();
    expect(screen.getByText(t('errorLogsBreadcrumbs'))).toBeTruthy();
    expect(screen.getByText(fatalEntry.breadcrumbs[0])).toBeTruthy();
    expect(screen.getByText(t('errorLogsStackTrace'))).toBeTruthy();
    expect(screen.getByText('#0 main (app.dart:1)')).toBeTruthy();
    expect(screen.getByText(t('errorLogsPreviousOperations'))).toBeTruthy();
    expect(screen.getByText(fatalEntry.previousOperations[0])).toBeTruthy();
    expect(screen.getByText(fatalEntry.previousOperations[1])).toBeTruthy();
    expect(
      screen.getByTestId(`errorLogEntryCopy-${fatalEntry.id}`),
    ).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`errorLogEntryToggle-${fatalEntry.id}`));
    expect(
      screen.queryByTestId(`errorLogEntryDetails-${fatalEntry.id}`),
    ).toBeNull();
  });

  it('renders the collector breadcrumb ring when the store has one', async () => {
    seedLogs([errorEntry], ['03:00:00.000 [INFO] booted', '03:00:01.000 [INFO] opened']);
    await renderViewer();

    expect(screen.getByTestId('errorLogsBreadcrumbsPanel')).toBeTruthy();
    expect(screen.getByText(t('errorLogsBreadcrumbs'))).toBeTruthy();
    expect(screen.getByText('03:00:00.000 [INFO] booted')).toBeTruthy();
    expect(screen.getByText('03:00:01.000 [INFO] opened')).toBeTruthy();
  });
});

describe('copy surfaces', () => {
  it('copies the whole export report and shows the success banner', async () => {
    seedLogs([fatalEntry, errorEntry]);
    await renderViewer();
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync');
    const report = vi
      .spyOn(useErrorLogStore.getState(), 'formatExportReport')
      .mockReturnValue('# fixed report');

    await fireEvent.press(screen.getByTestId('errorLogsCopyAll'));

    await waitFor(() => expect(clipboard).toHaveBeenCalledWith('# fixed report'));
    expect(report).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('errorLogsBanner')).toHaveTextContent(
      t('errorLogsCopyAllSuccess'),
    );
  });

  it('copies one expanded entry as its markdown block', async () => {
    seedLogs([fatalEntry]);
    await renderViewer();
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync');

    await fireEvent.press(screen.getByTestId(`errorLogEntryToggle-${fatalEntry.id}`));
    await fireEvent.press(screen.getByTestId(`errorLogEntryCopy-${fatalEntry.id}`));

    await waitFor(() =>
      expect(clipboard).toHaveBeenCalledWith(formatErrorLogEntryMarkdown(fatalEntry)),
    );
    expect(screen.getByTestId('errorLogsBanner')).toHaveTextContent(
      t('errorLogsCopyEntrySuccess'),
    );
  });

  it('copies the system information block', async () => {
    seedLogs([errorEntry]);
    await renderViewer();
    const clipboard = vi.spyOn(Clipboard, 'setStringAsync');

    await fireEvent.press(screen.getByTestId('errorLogsCopySystemInfo'));

    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(systemInfoText()));
    expect(screen.getByTestId('errorLogsBanner')).toHaveTextContent(
      t('errorLogsSystemInfoCopied'),
    );
  });

  it('renders the build facts in the system information panel', async () => {
    await renderViewer();

    expect(
      within(screen.getByTestId('errorLogsSystemInfoApp')).getByText(
        `${kDshAppVersion} (${kDshBuildNumber})`,
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('errorLogsSystemInfoCommit')).getByText(
        kDshSourceCommit,
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('errorLogsSystemInfoRepo')).getByText(
        kDshSourceRepo,
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('errorLogsSystemInfoBaseUrl')).getByText(
        kDshBaseUrl,
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('errorLogsSystemInfoOs')).getByText(
        new RegExp(Platform.OS),
      ),
    ).toBeTruthy();
  });
});

describe('clearing', () => {
  it('confirms, clears the store and returns to the empty state', async () => {
    seedLogs([fatalEntry, errorEntry]);
    await renderViewer();
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);

    await fireEvent.press(screen.getByTestId('errorLogsClear'));

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe(t('errorLogsClearConfirmTitle'));
    expect(alert.mock.calls[0][1]).toBe(t('errorLogsClearConfirmMessage'));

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

    expect(useErrorLogStore.getState().entries).toHaveLength(0);
    expect(screen.getByTestId('errorLogsEmpty')).toBeTruthy();
    expect(screen.getByTestId('errorLogsBanner')).toHaveTextContent(
      t('errorLogsClearSuccess'),
    );
  });

  it('keeps the entries when the confirmation is dismissed', async () => {
    seedLogs([fatalEntry]);
    await renderViewer();
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);

    await fireEvent.press(screen.getByTestId('errorLogsClear'));

    const buttons = alert.mock.calls[0][2] as readonly {
      onPress?: () => void;
      style?: string;
    }[];
    expect(buttons.some((button) => button.style === 'cancel')).toBe(true);
    expect(useErrorLogStore.getState().entries).toHaveLength(1);
    expect(screen.getByTestId(`errorLogEntry-${fatalEntry.id}`)).toBeTruthy();
  });
});
