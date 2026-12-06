/**
 * The native settings page: one screen, five grouped cards.
 *
 * Hosts (add, edit, remove), the Android notification permission and seats, the
 * appearance choice (the host's three seats plus the device-local OLED one),
 * the interface language, and the build's version with the error-log entry.
 * This screen owns no persisted state: every choice rides a runtime hook or a
 * device-local store, so a write landing elsewhere refreshes the seat here.
 *
 * The custom header is the shell's own: 52 dp tall with a bottom hairline, a
 * back arrow and the page title at the pin's `l20` step.
 */

import { useEffect, type ReactElement } from 'react';
import {
  AppState,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  Check,
  ChevronRight,
  CircleCheck,
  Plus,
} from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';

import { kDshAppVersion, kDshBuildNumber } from '../config';
import { hostPortLabel, type BackendConfig } from '../domain';
import {
  useActiveHostTheme,
  useBackendConnections,
  useBatteryOptimization,
  useNotificationChannelHealth,
  type RootStackParamList,
} from '../runtime';
import {
  useBackendRegistryStore,
  usePreferencesStore,
} from '../state';
import {
  DshRadius,
  DshType,
  useDshTheme,
  type ThemeMode,
} from '../theme';
import '../i18n';
import type { TranslationKey } from '../i18n';
import {
  RowDivider,
  ScreenHeader,
  SettingsCard,
  SettingsLinkRow,
  SettingsRadioRow,
  SettingsSwitchRow,
} from './ui';

/** The appearance choices in the order the page shows them. */
const kAppearanceOrder: readonly ThemeMode[] = ['system', 'light', 'dark', 'oled'];

/** The appearance label each seat renders. */
const kAppearanceLabels: Readonly<Record<ThemeMode, TranslationKey>> = {
  system: 'settingsAppearanceSystem',
  light: 'settingsAppearanceLight',
  dark: 'settingsAppearanceDark',
  oled: 'settingsAppearanceOled',
};

/** The language choices in the order the page shows them. */
type LocaleSeat = 'system' | 'en' | 'zh';

/** The language order the page shows. */
const kLocaleOrder: readonly LocaleSeat[] = ['system', 'en', 'zh'];

/** The language label each seat renders. */
const kLocaleLabels: Readonly<Record<LocaleSeat, TranslationKey>> = {
  system: 'languageOptionSystem',
  en: 'languageOptionEn',
  zh: 'languageOptionZh',
};

/** Props for {@link SettingsScreen}; React Navigation supplies both. */
export type SettingsScreenProps = NativeStackScreenProps<RootStackParamList, 'Settings'>;

/**
 * The settings destination.
 *
 * @param props - the stack screen props.
 * @returns the settings page.
 */
export function SettingsScreen({ navigation }: SettingsScreenProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  return (
    <SafeAreaView
      style={{ backgroundColor: palette.bgBase, flex: 1 }}
      testID="settingsScreen"
    >
      <ScreenHeader
        backLabel={t('back')}
        backTestID="settingsBackButton"
        onBack={() => navigation.goBack()}
        testID="settingsHeader"
        title={t('destinationSettings')}
      />
      <ScrollView
        contentContainerStyle={{
          paddingBottom: 24,
          paddingHorizontal: 16,
          paddingTop: 12,
        }}
        testID="settingsScroll"
      >
        <HostsCard navigation={navigation} />
        <NotificationsCard />
        <AppearanceCard />
        <LanguageCard />
        <AboutCard onOpenErrorLogs={() => navigation.navigate('ErrorLogs')} />
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Splits the registry's encoded error into its stable code and optional detail.
 *
 * @param encoded - the state's `code` or `code:detail` message.
 * @returns the code and the detail, or null for a malformed message.
 */
export function splitRegistryError(
  encoded: string,
): { readonly code: string; readonly detail: string | null } {
  const separator = encoded.indexOf(':');
  if (separator < 0) return { code: encoded, detail: null };
  return {
    code: encoded.slice(0, separator),
    detail: encoded.slice(separator + 1),
  };
}

/**
 * The host's authority (`host:port`) for a base URL, falling back to the raw
 * value when it cannot be parsed.
 *
 * @param baseUrl - a configured host's base URL.
 * @returns the authority the row's supporting line shows.
 */
export function authorityOf(baseUrl: string): string {
  // The registry's own label rule names a default port explicitly, so the
  // row and a freshly seeded host's label cannot disagree.
  return hostPortLabel(baseUrl);
}

/** Props for {@link HostsCard}. */
interface HostsCardProps {
  /** The stack navigation used for add and row taps. */
  readonly navigation: SettingsScreenProps['navigation'];
}

/**
 * The hosts card: one row per configured backend, disabled ones included, plus
 * the registry's last refusal when it has one.
 *
 * @param props - the navigation used by the add action and the row taps.
 * @returns the hosts card.
 */
function HostsCard({ navigation }: HostsCardProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const backends = useStore(useBackendRegistryStore, (state) => state.backends);
  const activeId = useStore(useBackendRegistryStore, (state) => state.activeId);
  const registryError = useStore(useBackendRegistryStore, (state) => state.errorMessage);
  const connections = useBackendConnections();

  let registryErrorText: string | null = null;
  if (registryError !== null) {
    const { code, detail } = splitRegistryError(registryError);
    switch (code) {
      case 'badBaseUrl':
        registryErrorText = t('backendErrorInvalidBaseUrl');
        break;
      case 'emptyLabel':
        registryErrorText = t('backendErrorEmptyLabel');
        break;
      case 'cannotRemoveLast':
        registryErrorText = t('cannotRemoveLastBackend');
        break;
      case 'removeActiveFirst':
        registryErrorText = t('removeActiveBackendFirst');
        break;
      case 'backendDisabled':
        registryErrorText = t('backendErrorDisabled');
        break;
      case 'writeFailed':
        registryErrorText = t('backendErrorWriteFailed');
        break;
      case 'readFailed':
        registryErrorText = t('backendErrorReadFailed');
        break;
      case 'invalidJson':
        registryErrorText = t('backendErrorInvalidJson');
        break;
      case 'malformedEntry':
        registryErrorText = t('backendErrorMalformedEntry');
        break;
      case 'emptyList':
        registryErrorText = t('backendErrorEmptyList');
        break;
      case 'unknownBackend':
        registryErrorText =
          detail === null
            ? t('backendErrorUnknown')
            : t('backendErrorUnknownBackend', { id: detail });
        break;
      case 'duplicateId':
        registryErrorText =
          detail === null
            ? t('backendErrorUnknown')
            : t('backendErrorDuplicateId', { id: detail });
        break;
      default:
        registryErrorText = t('backendErrorUnknown');
        break;
    }
  }

  return (
    <SettingsCard
      action={
        <Pressable
          accessibilityLabel={t('addBackend')}
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => navigation.navigate('HostEditor')}
          style={{ padding: 6 }}
          testID="settingsAddHostButton"
        >
          <Plus color={palette.labelSecondary} size={18} />
        </Pressable>
      }
      testID="settingsHostsCard"
      title={t('settingsSectionHost')}
    >
      {backends.length === 0 ? (
        <View style={{ paddingBottom: 14, paddingLeft: 14, paddingRight: 14, paddingTop: 12 }}>
          <Text style={{ ...DshType.s14, color: palette.labelTertiary }}>
            {t('noHostsTitle')}
          </Text>
        </View>
      ) : (
        backends.map((host, index) => (
          <View key={host.id}>
            {index > 0 ? <RowDivider /> : null}
            <HostRow
              active={host.id === activeId}
              connectionConnected={
                connections[host.id] === undefined ||
                connections[host.id]?.phase === 'connected'
              }
              host={host}
              onPress={() => navigation.navigate('HostEditor', { host })}
            />
          </View>
        ))
      )}
      {registryErrorText === null ? null : (
        <View>
          <RowDivider />
          <Text
            style={{
              ...DshType.xs13,
              color: palette.stateErrorPrimary,
              paddingBottom: 12,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 10,
            }}
            testID="settingsRegistryError"
          >
            {registryErrorText}
          </Text>
        </View>
      )}
    </SettingsCard>
  );
}

/** Props for {@link HostRow}. */
interface HostRowProps {
  /** The configured host this row presents. */
  readonly host: BackendConfig;
  /** Whether this host is the registry's active one. */
  readonly active: boolean;
  /** Whether this host's connection is in the connected phase. */
  readonly connectionConnected: boolean;
  /** Opens the editor for this host. */
  readonly onPress: () => void;
}

/**
 * One configured host: connection dot, label, authority, and either the
 * disabled tag or the active check.
 *
 * @param props - the host, its registry/connection facts and the press action.
 * @returns the host row.
 */
function HostRow({
  host,
  active,
  connectionConnected,
  onPress,
}: HostRowProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const ink = host.enabled ? palette.labelPrimary : palette.labelDimmed;
  const dotColor = !host.enabled
    ? palette.labelCaption
    : connectionConnected
      ? palette.stateSuccessPrimary
      : palette.labelCaption;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        alignItems: 'center',
        flexDirection: 'row',
        paddingBottom: 12,
        paddingLeft: 14,
        paddingRight: 10,
        paddingTop: 12,
      }}
      testID={`settingsHostRow-${host.id}`}
    >
      <View
        style={{
          backgroundColor: dotColor,
          borderRadius: DshRadius.pill,
          height: 8,
          width: 8,
        }}
        testID={`settingsHostDot-${host.id}`}
      />
      <View style={{ width: 10 }} />
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{ ...DshType.sStrong14, color: ink }}
        >
          {host.label}
        </Text>
        <Text
          numberOfLines={1}
          style={{ ...DshType.xxs12, color: palette.labelTertiary }}
        >
          {authorityOf(host.baseUrl)}
        </Text>
      </View>
      {!host.enabled ? (
        <Text
          style={{
            ...DshType.xxs12,
            color: palette.labelCaption,
            marginLeft: 8,
          }}
          testID={`settingsHostDisabled-${host.id}`}
        >
          {t('backendStatusDisabled')}
        </Text>
      ) : active ? (
        <View
          style={{ marginLeft: 8 }}
          testID={`settingsHostActive-${host.id}`}
        >
          <Check color={palette.stateBusinessPrimary} size={16} />
        </View>
      ) : null}
      <ChevronRight color={palette.labelTertiary} size={18} />
    </Pressable>
  );
}

/**
 * The notifications card: permission, channel health, the master switch with
 * one seat per kind, the battery exemption row and the keep-alive note.
 *
 * The battery row renders only when the platform reports the concept; iOS and
 * a headless host leave `status` at `unsupported` and the row disappears.
 *
 * @returns the notifications card.
 */
function NotificationsCard(): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const notifications = useStore(usePreferencesStore, (state) => state.notifications);
  const notificationHealth = useNotificationChannelHealth();
  const battery = useBatteryOptimization();
  const { health } = notificationHealth;
  const healthBlocked = !health.appEnabled || !health.replies || !health.attention;
  const granted = notificationHealth.permissionGranted;

  const refreshHealth = notificationHealth.refresh;
  const refreshBattery = battery.refresh;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void refreshHealth();
      void refreshBattery();
    });
    return () => subscription.remove();
  }, [refreshHealth, refreshBattery]);

  const openHealthSettings = (): void => {
    void (async () => {
      await notificationHealth.openSettings();
      await notificationHealth.refresh();
    })();
  };

  const requestPermission = (): void => {
    void (async () => {
      await notificationHealth.requestPermission();
      await notificationHealth.refresh();
    })();
  };

  const requestExemption = (): void => {
    void (async () => {
      const started = await battery.requestExemption();
      if (started) await battery.refresh();
    })();
  };

  return (
    <SettingsCard
      testID="settingsNotificationsCard"
      title={t('settingsNotificationsSection')}
    >
      <Text
        style={{
          ...DshType.xxs12,
          color: palette.labelTertiary,
          paddingBottom: 8,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 8,
        }}
      >
        {t('settingsNotifyDescription')}
      </Text>
      <RowDivider />
      <View
        style={{
          alignItems: 'center',
          flexDirection: 'row',
          paddingBottom: 12,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 12,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text style={{ ...DshType.s14, color: palette.labelPrimary }}>
            {t('settingsNotificationPermission')}
          </Text>
          {granted ? null : (
            <Text
              style={{
                ...DshType.xxs12,
                color: palette.labelTertiary,
                marginTop: 2,
              }}
            >
              {t('notificationPermissionBody')}
            </Text>
          )}
        </View>
        <View style={{ width: 12 }} />
        {granted ? (
          <View testID="settingsNotificationGranted">
            <CircleCheck color={palette.stateSuccessPrimary} size={20} />
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={requestPermission}
            style={{
              backgroundColor: palette.buttonPrimaryFill,
              borderRadius: DshRadius.md,
              paddingBottom: 6,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 6,
            }}
            testID="settingsNotificationGrant"
          >
            <Text style={{ ...DshType.xs13, color: palette.labelPrimaryForeground }}>
              {t('settingsNotificationGrant')}
            </Text>
          </Pressable>
        )}
      </View>
      {healthBlocked ? (
        <>
          <RowDivider />
          <View
            style={{
              paddingBottom: 8,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 10,
            }}
            testID="settingsNotifyHealthBlock"
          >
            <Text style={{ ...DshType.xxsStrong12, color: palette.labelSecondary }}>
              {t('settingsNotifyHealthTitle')}
            </Text>
            <View style={{ height: 2 }} />
            <Text style={{ ...DshType.xxs12, color: palette.labelTertiary }}>
              {t('settingsNotifyHealthBlocked')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={openHealthSettings}
              style={{ alignSelf: 'flex-start', paddingVertical: 4 }}
              testID="settingsNotifyHealthOpen"
            >
              <Text style={{ ...DshType.xs13, color: palette.stateBusinessPrimary }}>
                {t('settingsNotifyHealthOpen')}
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
      <RowDivider />
      <SettingsSwitchRow
        enabled
        label={t('settingsNotifyMaster')}
        onValueChange={(value) =>
          usePreferencesStore.getState().setNotificationsEnabled(value)
        }
        testID="settingsNotifyMaster"
        value={notifications.enabled}
      />
      <RowDivider />
      <SettingsSwitchRow
        enabled={notifications.enabled}
        label={t('settingsNotifyReplies')}
        onValueChange={(value) =>
          usePreferencesStore.getState().setNotificationReplies(value)
        }
        testID="settingsNotifyReplies"
        value={notifications.replies}
      />
      <RowDivider />
      <SettingsSwitchRow
        enabled={notifications.enabled}
        label={t('settingsNotifyFailures')}
        onValueChange={(value) =>
          usePreferencesStore.getState().setNotificationFailures(value)
        }
        testID="settingsNotifyFailures"
        value={notifications.failures}
      />
      <RowDivider />
      <SettingsSwitchRow
        enabled={notifications.enabled}
        label={t('settingsNotifyAttention')}
        onValueChange={(value) =>
          usePreferencesStore.getState().setNotificationAttention(value)
        }
        testID="settingsNotifyAttention"
        value={notifications.attention}
      />
      {battery.status === 'unsupported' ? null : (
        <>
          <RowDivider />
          <View
            style={{
              paddingBottom: 12,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 8,
            }}
            testID="settingsBatteryExemptionRow"
          >
            <Text style={{ ...DshType.s14, color: palette.labelPrimary }}>
              {t('settingsBatteryExemptionTitle')}
            </Text>
            {battery.status === 'exempt' ? (
              <View
                style={{
                  alignItems: 'flex-start',
                  flexDirection: 'row',
                  marginTop: 2,
                }}
              >
                <View style={{ paddingTop: 2 }}>
                  <CircleCheck color={palette.stateSuccessPrimary} size={14} />
                </View>
                <View style={{ width: 4 }} />
                <Text
                  style={{
                    ...DshType.xxs12,
                    color: palette.labelTertiary,
                    flex: 1,
                  }}
                  testID="settingsBatteryExemptionGranted"
                >
                  {t('settingsBatteryExemptionGranted')}
                </Text>
              </View>
            ) : (
              <>
                <Text
                  style={{
                    ...DshType.xxs12,
                    color: palette.labelTertiary,
                    marginTop: 2,
                  }}
                >
                  {t('settingsBatteryExemptionNeeded')}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={requestExemption}
                  style={{ alignSelf: 'flex-start', paddingVertical: 4 }}
                  testID="settingsBatteryExemptionAction"
                >
                  <Text style={{ ...DshType.xs13, color: palette.stateBusinessPrimary }}>
                    {t('settingsBatteryExemptionAction')}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        </>
      )}
      <RowDivider />
      <Text
        style={{
          ...DshType.xxs12,
          color: palette.labelTertiary,
          paddingBottom: 14,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 10,
        }}
        testID="settingsKeepAliveNote"
      >
        {Platform.OS === 'ios'
          ? t('settingsIosBackgroundNote')
          : t('settingsKeepAliveNote')}
      </Text>
    </SettingsCard>
  );
}

/**
 * The appearance card: the host's three seats plus the device-local OLED one.
 *
 * OLED is device-local and wins while it is on, so it is the selected seat; a
 * host seat clears it and writes the host preference. The host seats are inert
 * while the host refuses writes or exposes no theme namespace, and the card
 * names that instead of pretending `system` was the stored value.
 *
 * @returns the appearance card.
 */
function AppearanceCard(): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const hostTheme = useActiveHostTheme();
  const oledEnabled = useStore(usePreferencesStore, (state) => state.oledEnabled);
  const hostState = hostTheme.state;
  const selected: ThemeMode = oledEnabled ? 'oled' : hostState.preference;
  const hostSeatsEnabled = hostState.exposed && hostState.writable && !hostState.saving;
  const showUnavailable = !hostState.loading && !hostState.exposed;

  const select = (value: ThemeMode): void => {
    void hostTheme.selectPreference(value).catch(() => undefined);
  };

  return (
    <SettingsCard testID="settingsAppearanceCard" title={t('settingsAppearanceTitle')}>
      {kAppearanceOrder.map((option, index) => (
        <View key={option}>
          {index > 0 ? <RowDivider /> : null}
          <SettingsRadioRow
            enabled={option === 'oled' || hostSeatsEnabled}
            label={t(kAppearanceLabels[option])}
            onPress={() => select(option)}
            selected={selected === option}
            testID={`settingsAppearance-${option}`}
          />
        </View>
      ))}
      {showUnavailable ? (
        <>
          <RowDivider />
          <View
            style={{
              alignItems: 'center',
              flexDirection: 'row',
              paddingBottom: 8,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 8,
            }}
            testID="settingsAppearanceUnavailable"
          >
            <Text
              style={{ ...DshType.xxs12, color: palette.labelTertiary, flex: 1 }}
            >
              {t('settingsAppearanceUnavailable')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void hostTheme.refresh();
              }}
              style={{ paddingVertical: 4, paddingHorizontal: 8 }}
              testID="settingsAppearanceRetry"
            >
              <Text style={{ ...DshType.xs13, color: palette.stateBusinessPrimary }}>
                {t('retry')}
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </SettingsCard>
  );
}

/**
 * The language card: the device-local interface language, persisted and
 * applied immediately by the preferences store.
 *
 * @returns the language card.
 */
function LanguageCard(): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const selected = useStore(usePreferencesStore, (state) => state.localePreference);
  return (
    <SettingsCard testID="settingsLanguageCard" title={t('languageLabel')}>
      <Text
        style={{
          ...DshType.xxs12,
          color: palette.labelTertiary,
          paddingBottom: 2,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 8,
        }}
      >
        {t('languageDescription')}
      </Text>
      {kLocaleOrder.map((option, index) => (
        <View key={option}>
          {index > 0 ? <RowDivider /> : null}
          <SettingsRadioRow
            enabled
            label={t(kLocaleLabels[option])}
            onPress={() => {
              usePreferencesStore.getState().setLocalePreference(option);
            }}
            selected={selected === option}
            testID={`settingsLanguage-${option}`}
          />
        </View>
      ))}
    </SettingsCard>
  );
}

/** Props for {@link AboutCard}. */
interface AboutCardProps {
  /** Opens the error-log viewer. */
  readonly onOpenErrorLogs: () => void;
}

/**
 * The about card: the build's version line and the diagnostics entry.
 *
 * @param props - the error-log navigation action.
 * @returns the about card.
 */
function AboutCard({ onOpenErrorLogs }: AboutCardProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  return (
    <SettingsCard testID="settingsAboutCard" title={t('settingsSectionAbout')}>
      <View
        style={{
          alignItems: 'baseline',
          flexDirection: 'row',
          paddingBottom: 14,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 12,
        }}
        testID="settingsAboutVersion"
      >
        <Text style={{ ...DshType.s14, color: palette.labelPrimary, flex: 1 }}>
          {t('aboutVersionLabel')}
        </Text>
        <Text style={{ ...DshType.xxs12, color: palette.labelTertiary }}>
          {t('aboutVersionLine', {
            version: kDshAppVersion,
            build: kDshBuildNumber,
          })}
        </Text>
      </View>
      <RowDivider />
      <SettingsLinkRow
        label={t('errorLogsTitle')}
        onPress={onOpenErrorLogs}
        supporting={t('errorLogsDescription')}
        testID="settingsErrorLogsRow"
      />
    </SettingsCard>
  );
}
