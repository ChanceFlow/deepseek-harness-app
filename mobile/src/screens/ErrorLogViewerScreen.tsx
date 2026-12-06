/**
 * The on-device error log viewer: the collector's entries, their details and
 * the recent breadcrumbs, readable and copyable without adb.
 *
 * The screen renders the collector's snapshot over its store subscription, so
 * an entry captured while it is open appears without leaving the page. Every
 * colour comes from `useDshTheme().palette`, every radius from `DshRadius` and
 * every visible label from `t(...)`; the only data it owns is which filter seat
 * is selected, which entries are expanded, and the inline copy feedback.
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import {
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Copy,
  SearchX,
  Trash,
} from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import {
  kDshAppVersion,
  kDshBaseUrl,
  kDshBuildNumber,
  kDshSourceCommit,
  kDshSourceRepo,
} from '../config';
import {
  errorLogLevelLabel,
  formatErrorLogEntryMarkdown,
  formatErrorLogTimestamp,
  type ErrorLogEntry,
  type ErrorLogLevel,
} from '../domain';
import type { RootStackParamList } from '../runtime';
import { useErrorLogStore } from '../state';
import {
  DshRadius,
  DshType,
  useDshTheme,
  type DshPalette,
} from '../theme';
import '../i18n';
import type { TranslationKey } from '../i18n';
import {
  CodeText,
  Panel,
  RowDivider,
  ScreenHeader,
  kHairlineWidth,
} from './ui';

/** The level seats the filter bar offers; `all` is the unfiltered list. */
type LevelFilter = 'all' | 'fatal' | 'error' | 'warning';

/** The filter seats in the order the page shows them. */
const kFilterOrder: readonly LevelFilter[] = ['all', 'fatal', 'error', 'warning'];

/** The label each filter seat renders. */
const kFilterLabels: Readonly<Record<LevelFilter, TranslationKey>> = {
  all: 'errorLogsFilterAll',
  fatal: 'errorLogsFilterFatal',
  error: 'errorLogsFilterError',
  warning: 'errorLogsFilterWarn',
};

/** How long the inline copy feedback stays on screen, in milliseconds. */
const kBannerDurationMs = 3000;

/** Props for {@link ErrorLogViewerScreen}; React Navigation supplies both. */
export type ErrorLogViewerScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'ErrorLogs'
>;

/**
 * The error-log destination.
 *
 * @param props - the stack screen props.
 * @returns the viewer.
 */
export function ErrorLogViewerScreen({
  navigation,
}: ErrorLogViewerScreenProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const entries = useStore(useErrorLogStore, (state) => state.entries);
  const breadcrumbs = useStore(useErrorLogStore, (state) => state.breadcrumbs);
  const [filter, setFilter] = useState<LevelFilter>('all');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [banner, setBanner] = useState<string | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (bannerTimer.current !== null) clearTimeout(bannerTimer.current);
    };
  }, []);

  const showBanner = (message: string): void => {
    if (bannerTimer.current !== null) clearTimeout(bannerTimer.current);
    setBanner(message);
    bannerTimer.current = setTimeout(() => {
      bannerTimer.current = null;
      setBanner(null);
    }, kBannerDurationMs);
  };

  const visible = filter === 'all'
    ? entries
    : entries.filter((entry) => entry.level === filter);

  const toggleEntry = (id: string): void => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const copyAll = (): void => {
    void (async () => {
      await Clipboard.setStringAsync(
        useErrorLogStore.getState().formatExportReport(),
      );
      showBanner(t('errorLogsCopyAllSuccess'));
    })();
  };

  const copyEntry = (entry: ErrorLogEntry): void => {
    void (async () => {
      await Clipboard.setStringAsync(formatErrorLogEntryMarkdown(entry));
      showBanner(t('errorLogsCopyEntrySuccess'));
    })();
  };

  const systemInfo = [
    `${t('errorLogsSystemApp')}: ${kDshAppVersion} (${kDshBuildNumber})`,
    `${t('errorLogsSystemCommit')}: ${kDshSourceCommit}`,
    `${t('errorLogsSystemRepo')}: ${kDshSourceRepo}`,
    `${t('errorLogsSystemBaseUrl')}: ${kDshBaseUrl}`,
    `${t('errorLogsSystemOs')}: ${Platform.OS} ${String(Platform.Version)}`,
  ].join('\n');

  const copySystemInfo = (): void => {
    void (async () => {
      await Clipboard.setStringAsync(systemInfo);
      showBanner(t('errorLogsSystemInfoCopied'));
    })();
  };

  const confirmClear = (): void => {
    Alert.alert(t('errorLogsClearConfirmTitle'), t('errorLogsClearConfirmMessage'), [
      { style: 'cancel', text: t('cancel') },
      {
        onPress: () => {
          useErrorLogStore.getState().clear();
          showBanner(t('errorLogsClearSuccess'));
        },
        style: 'destructive',
        text: t('errorLogsClear'),
      },
    ]);
  };

  return (
    <SafeAreaView
      style={{ backgroundColor: palette.bgBase, flex: 1 }}
      testID="errorLogsScreen"
    >
      <ScreenHeader
        backLabel={t('back')}
        backTestID="errorLogsBackButton"
        onBack={() => navigation.goBack()}
        testID="errorLogsHeader"
        title={t('errorLogsTitle')}
      />
      <ScrollView
        contentContainerStyle={{
          paddingBottom: 24,
          paddingHorizontal: 16,
          paddingTop: 12,
        }}
        testID="errorLogsScroll"
      >
        <View style={{ alignItems: 'center', flexDirection: 'row' }}>
          <View
            style={{
              backgroundColor: palette.bgLayer2,
              borderColor: palette.borderL4,
              borderRadius: DshRadius.pill,
              borderWidth: kHairlineWidth,
              paddingBottom: 3,
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 3,
            }}
            testID="errorLogsCountBadge"
          >
            <Text style={{ ...DshType.xxsStrong12, color: palette.labelSecondary }}>
              {t('errorLogsCountBadge', { count: entries.length })}
            </Text>
          </View>
          <View style={{ flex: 1 }} />
          {entries.length === 0 ? null : (
            <>
              <ActionButton
                icon="copy"
                label={t('errorLogsCopyAll')}
                onPress={copyAll}
                testID="errorLogsCopyAll"
              />
              <ActionButton
                icon="trash"
                label={t('errorLogsClear')}
                onPress={confirmClear}
                testID="errorLogsClear"
              />
            </>
          )}
        </View>

        {banner === null ? null : (
          <View
            accessibilityLiveRegion="polite"
            style={{
              backgroundColor: palette.bgLayer3,
              borderColor: palette.borderL4,
              borderRadius: DshRadius.md,
              borderWidth: kHairlineWidth,
              marginTop: 8,
              paddingBottom: 8,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 8,
            }}
            testID="errorLogsBanner"
          >
            <Text style={{ ...DshType.xs13, color: palette.labelPrimary }}>
              {banner}
            </Text>
          </View>
        )}

        <View style={{ height: 10 }} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {kFilterOrder.map((seat) => (
            <FilterSeat
              key={seat}
              label={t(kFilterLabels[seat])}
              onPress={() => setFilter(seat)}
              selected={filter === seat}
              testID={`errorLogsFilter-${seat}`}
            />
          ))}
        </View>

        {breadcrumbs.length === 0 ? null : (
          <>
            <View style={{ height: 16 }} />
            <Panel testID="errorLogsBreadcrumbsPanel">
              <Text style={{ ...DshType.xsStrong13, color: palette.labelSecondary }}>
                {t('errorLogsBreadcrumbs')}
              </Text>
              <View style={{ height: 6 }} />
              {breadcrumbs.map((line) => (
                <View key={line} style={{ paddingBottom: 2 }}>
                  <CodeText>{line}</CodeText>
                </View>
              ))}
            </Panel>
          </>
        )}

        <View style={{ height: 16 }} />
        {entries.length === 0 ? (
          <EmptyState />
        ) : visible.length === 0 ? (
          <NoMatchesState />
        ) : (
          visible.map((entry) => (
            <EntryCard
              entry={entry}
              expanded={expanded.has(entry.id)}
              key={entry.id}
              onCopy={() => copyEntry(entry)}
              onToggle={() => toggleEntry(entry.id)}
            />
          ))
        )}

        <View style={{ height: 4 }} />
        <Panel testID="errorLogsSystemInfoPanel">
          <View style={{ alignItems: 'center', flexDirection: 'row' }}>
            <Text
              style={{ ...DshType.xsStrong13, color: palette.labelSecondary, flex: 1 }}
            >
              {t('errorLogsSystemInfo')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={copySystemInfo}
              style={{ paddingHorizontal: 8, paddingVertical: 4 }}
              testID="errorLogsCopySystemInfo"
            >
              <Text style={{ ...DshType.xs13, color: palette.stateBusinessPrimary }}>
                {t('errorLogsCopySystemInfo')}
              </Text>
            </Pressable>
          </View>
          <View style={{ height: 4 }} />
          <SystemInfoRow
            label={t('errorLogsSystemApp')}
            testID="errorLogsSystemInfoApp"
            value={`${kDshAppVersion} (${kDshBuildNumber})`}
          />
          <SystemInfoRow
            label={t('errorLogsSystemCommit')}
            testID="errorLogsSystemInfoCommit"
            value={kDshSourceCommit}
          />
          <SystemInfoRow
            label={t('errorLogsSystemRepo')}
            testID="errorLogsSystemInfoRepo"
            value={kDshSourceRepo}
          />
          <SystemInfoRow
            label={t('errorLogsSystemBaseUrl')}
            testID="errorLogsSystemInfoBaseUrl"
            value={kDshBaseUrl}
          />
          <SystemInfoRow
            label={t('errorLogsSystemOs')}
            testID="errorLogsSystemInfoOs"
            value={`${Platform.OS} ${String(Platform.Version)}`}
          />
        </Panel>
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * The level's ink: errors and fatals share the failure mark, warnings the AA
 * warning ink, and info stays on the tertiary label.
 *
 * @param palette - the active palette.
 * @param level - the entry's level.
 * @returns the badge ink.
 */
function levelInk(palette: DshPalette, level: ErrorLogLevel): string {
  switch (level) {
    case 'fatal':
    case 'error':
      return palette.stateErrorPrimary;
    case 'warning':
      return palette.warningInk;
    case 'info':
      return palette.labelTertiary;
  }
}

/**
 * The entry's level as the filter bar names it. Info has no filter seat, so it
 * keeps the domain report's own label.
 *
 * @param level - the entry's level.
 * @param t - the active translator.
 * @returns the localized or report label.
 */
function levelLabel(
  level: ErrorLogLevel,
  t: (key: TranslationKey) => string,
): string {
  switch (level) {
    case 'fatal':
      return t('errorLogsFilterFatal');
    case 'error':
      return t('errorLogsFilterError');
    case 'warning':
      return t('errorLogsFilterWarn');
    case 'info':
      return errorLogLevelLabel('info');
  }
}

/**
 * Renders one context value the way the markdown report does: primitives as
 * their text, everything else as JSON.
 *
 * @param value - the captured context value.
 * @returns the renderable text.
 */
export function renderContextValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Props for {@link FilterSeat}. */
interface FilterSeatProps {
  /** The seat's localized label. */
  readonly label: string;
  /** Whether this seat is the active filter. */
  readonly selected: boolean;
  /** Selects the seat. */
  readonly onPress: () => void;
  /** Stable test hook. */
  readonly testID: string;
}

/**
 * One filter pill on the pin's pill radius.
 *
 * @param props - label, selection and the select action.
 * @returns the pill.
 */
function FilterSeat({
  label,
  selected,
  onPress,
  testID,
}: FilterSeatProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        backgroundColor: selected ? palette.stateBusinessTertiary : palette.bgLayer2,
        borderColor: selected ? palette.stateBusinessPrimary : palette.borderL4,
        borderRadius: DshRadius.pill,
        borderWidth: kHairlineWidth,
        paddingBottom: 5,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 5,
      }}
      testID={testID}
    >
      <Text
        style={{
          ...DshType.xs13,
          color: selected ? palette.labelPrimary : palette.labelSecondary,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Props for {@link ActionButton}. */
interface ActionButtonProps {
  /** The button's localized label. */
  readonly label: string;
  /** `copy` or `trash`, the two collection-wide actions. */
  readonly icon: 'copy' | 'trash';
  /** Activates the action. */
  readonly onPress: () => void;
  /** Stable test hook. */
  readonly testID: string;
}

/**
 * A small icon-plus-label action for the summary bar.
 *
 * @param props - label, icon, action and test hook.
 * @returns the button element.
 */
function ActionButton({
  label,
  icon,
  onPress,
  testID,
}: ActionButtonProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        alignItems: 'center',
        flexDirection: 'row',
        paddingHorizontal: 8,
        paddingVertical: 4,
      }}
      testID={testID}
    >
      {icon === 'copy' ? (
        <Copy color={palette.labelSecondary} size={16} />
      ) : (
        <Trash color={palette.labelSecondary} size={16} />
      )}
      <View style={{ width: 4 }} />
      <Text style={{ ...DshType.xs13, color: palette.labelSecondary }}>{label}</Text>
    </Pressable>
  );
}

/** Props for {@link EntryCard}. */
interface EntryCardProps {
  /** The captured entry. */
  readonly entry: ErrorLogEntry;
  /** Whether the details are open. */
  readonly expanded: boolean;
  /** Flips the disclosure. */
  readonly onToggle: () => void;
  /** Copies this entry's markdown. */
  readonly onCopy: () => void;
}

/**
 * One captured entry: level, time, type, message, and its details when open.
 *
 * @param props - the entry, its disclosure state and the two actions.
 * @returns the card.
 */
function EntryCard({
  entry,
  expanded,
  onToggle,
  onCopy,
}: EntryCardProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const ink = levelInk(palette, entry.level);
  return (
    <View
      style={{
        backgroundColor: palette.bgLayer2,
        borderColor: palette.borderL4,
        borderRadius: DshRadius.md,
        borderWidth: kHairlineWidth,
        marginBottom: 12,
        overflow: 'hidden',
      }}
      testID={`errorLogEntry-${entry.id}`}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={{
          paddingBottom: 12,
          paddingLeft: 14,
          paddingRight: 6,
          paddingTop: 10,
        }}
        testID={`errorLogEntryToggle-${entry.id}`}
      >
        <View style={{ alignItems: 'center', flexDirection: 'row' }}>
          <Text
            style={{ ...DshType.xxsStrong12, color: ink }}
            testID={`errorLogEntryLevel-${entry.id}`}
          >
            {levelLabel(entry.level, t)}
          </Text>
          <View style={{ width: 8 }} />
          <Text
            style={{ ...DshType.xxs12, color: palette.labelTertiary, flex: 1 }}
            testID={`errorLogEntryTime-${entry.id}`}
          >
            {formatErrorLogTimestamp(entry.timestamp)}
          </Text>
          <Copy color={palette.labelSecondary} size={16} />
          <View style={{ width: 6 }} />
          {expanded ? (
            <ChevronUp color={palette.labelTertiary} size={20} />
          ) : (
            <ChevronDown color={palette.labelTertiary} size={20} />
          )}
        </View>
        <View style={{ height: 2 }} />
        <View style={{ paddingRight: 8 }}>
          <Text style={{ ...DshType.sStrong14, color: palette.labelPrimary }}>
            {entry.type}
          </Text>
          <View style={{ height: 2 }} />
          <Text
            numberOfLines={expanded ? undefined : 3}
            style={{ ...DshType.xs13, color: palette.labelSecondary }}
          >
            {entry.message}
          </Text>
        </View>
      </Pressable>
      {expanded ? (
        <View
          style={{
            paddingBottom: 12,
            paddingLeft: 14,
            paddingRight: 14,
          }}
          testID={`errorLogEntryDetails-${entry.id}`}
        >
          {entry.context !== null && Object.keys(entry.context).length > 0 ? (
            <DetailSection
              lines={Object.entries(entry.context).map(
                ([key, value]) => `${key}: ${renderContextValue(value)}`,
              )}
              testID={`errorLogEntryContext-${entry.id}`}
              title={t('errorLogsContext')}
            />
          ) : null}
          {entry.breadcrumbs.length > 0 ? (
            <DetailSection
              lines={entry.breadcrumbs}
              testID={`errorLogEntryBreadcrumbs-${entry.id}`}
              title={t('errorLogsBreadcrumbs')}
            />
          ) : null}
          {entry.stackTrace !== null && entry.stackTrace.trim() !== '' ? (
            <DetailSection
              lines={[entry.stackTrace.trim()]}
              selectable
              testID={`errorLogEntryStackTrace-${entry.id}`}
              title={t('errorLogsStackTrace')}
            />
          ) : null}
          {entry.previousOperations.length > 0 ? (
            <DetailSection
              lines={entry.previousOperations}
              testID={`errorLogEntryPreviousOperations-${entry.id}`}
              title={t('errorLogsPreviousOperations')}
            />
          ) : null}
          <View style={{ height: 8 }} />
          <Pressable
            accessibilityRole="button"
            onPress={onCopy}
            style={{
              alignSelf: 'flex-start',
              borderColor: palette.borderL4,
              borderRadius: DshRadius.md,
              borderWidth: kHairlineWidth,
              paddingBottom: 5,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 5,
            }}
            testID={`errorLogEntryCopy-${entry.id}`}
          >
            <Text style={{ ...DshType.xs13, color: palette.stateBusinessPrimary }}>
              {t('errorLogsCopyEntry')}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** Props for {@link DetailSection}. */
interface DetailSectionProps {
  /** The section's localized heading. */
  readonly title: string;
  /** The captured lines. */
  readonly lines: readonly string[];
  /** Whether the lines can be selected. */
  readonly selectable?: boolean;
  /** Stable test hook. */
  readonly testID: string;
}

/**
 * One expandable detail section: a hairline, a heading and the captured text.
 *
 * @param props - heading, lines and selection.
 * @returns the section element.
 */
function DetailSection({
  title,
  lines,
  selectable = false,
  testID,
}: DetailSectionProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View testID={testID}>
      <View style={{ height: 12 }} />
      <RowDivider />
      <View style={{ height: 8 }} />
      <Text style={{ ...DshType.xxsStrong12, color: palette.labelSecondary }}>
        {title}
      </Text>
      <View style={{ height: 2 }} />
      {lines.map((line, index) => (
        <CodeText key={`${index}-${line}`} selectable={selectable}>
          {line}
        </CodeText>
      ))}
    </View>
  );
}

/** Props for {@link SystemInfoRow}. */
interface SystemInfoRowProps {
  /** The row's localized label. */
  readonly label: string;
  /** The captured build fact. */
  readonly value: string;
  /** Stable test hook. */
  readonly testID: string;
}

/**
 * One label/value line in the system-information panel.
 *
 * @param props - label, value and test hook.
 * @returns the row.
 */
function SystemInfoRow({ label, value, testID }: SystemInfoRowProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{ flexDirection: 'row', paddingBottom: 2, paddingTop: 2 }}
      testID={testID}
    >
      <Text style={{ ...DshType.xxs12, color: palette.labelTertiary, width: 92 }}>
        {label}
      </Text>
      <Text
        selectable
        style={{ ...DshType.xxs12, color: palette.labelSecondary, flex: 1 }}
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * The empty state when nothing was captured at all.
 *
 * @returns the empty state.
 */
function EmptyState(): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  return (
    <View
      style={{ alignItems: 'center', paddingBottom: 48, paddingTop: 48 }}
      testID="errorLogsEmpty"
    >
      <CircleCheck color={palette.successInk} size={56} />
      <View style={{ height: 16 }} />
      <Text style={{ ...DshType.m18, color: palette.labelPrimary }}>
        {t('errorLogsEmptyTitle')}
      </Text>
      <View style={{ height: 6 }} />
      <Text
        style={{
          ...DshType.xs13,
          color: palette.labelTertiary,
          paddingHorizontal: 32,
          textAlign: 'center',
        }}
      >
        {t('errorLogsEmptySubtitle')}
      </Text>
    </View>
  );
}

/**
 * The empty state when the selected level has no entry.
 *
 * @returns the no-matches state.
 */
function NoMatchesState(): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  return (
    <View
      style={{ alignItems: 'center', paddingBottom: 36, paddingTop: 36 }}
      testID="errorLogsNoMatches"
    >
      <SearchX color={palette.labelTertiary} size={44} />
      <View style={{ height: 12 }} />
      <Text
        style={{
          ...DshType.xs13,
          color: palette.labelTertiary,
          paddingHorizontal: 24,
          textAlign: 'center',
        }}
      >
        {t('errorLogsNoSearchResults')}
      </Text>
    </View>
  );
}
