/**
 * The host editor: one configured backend's label, base URL, certificate
 * trust and enabled state, plus add, save and remove.
 *
 * A new host dispatches `addBackend`; an existing one dispatches the four
 * mutations that describe it. Validation mirrors the registry's own
 * `validateBaseUrl`, so a bad URL is refused here before the store can fail it
 * a frame later, and the removal guards mirror the store's (the last host and
 * the active host stay).
 *
 * The "Test connection" seat is a direct reachability probe: it validates the
 * URL first, runs the runtime's probe with the current trust choice, and paints
 * the classified outcome as an inline status pill in the same card.
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  Alert,
  Pressable,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useTranslation } from 'react-i18next';

import { validateBaseUrl } from '../domain';
import {
  useReachabilityProbe,
  type HostProbeOutcome,
  type HostProbeResult,
  type RootStackParamList,
} from '../runtime';
import { useBackendRegistryStore } from '../state';
import {
  DshRadius,
  DshType,
  useDshTheme,
  type DshPalette,
} from '../theme';
import '../i18n';
import type { TranslationKey } from '../i18n';

/** Props for {@link HostEditorSheet}; React Navigation supplies both. */
export type HostEditorScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'HostEditor'
>;

/** The pill's semantic tone, mapped to a palette alias at render time. */
type ProbeTone = 'success' | 'warn' | 'error';

/** How one probe outcome is presented: its copy key and its tone. */
export interface ProbePresentation {
  /** The localized status line. */
  readonly key: TranslationKey;
  /** Which alert level the pill wears. */
  readonly tone: ProbeTone;
}

/**
 * Classifies a probe outcome for the status pill.
 *
 * Reachable is the only success. A TLS or authentication refusal is a warning:
 * each has an explicit user remedy, and neither proves the address is wrong.
 * Everything else — no host, not a dsh surface, an unexpected answer, and the
 * unclassified case — is an error.
 *
 * @param outcome - the runtime probe's classified outcome.
 * @returns the copy key and the tone.
 */
export function probePresentation(outcome: HostProbeOutcome): ProbePresentation {
  switch (outcome) {
    case 'reachable':
      return { key: 'probeReachable', tone: 'success' };
    case 'unreachable':
      return { key: 'probeUnreachable', tone: 'error' };
    case 'certificateNotTrusted':
      return { key: 'probeCertNotTrusted', tone: 'warn' };
    case 'authenticationRequired':
      return { key: 'probeAuthRequired', tone: 'warn' };
    case 'notDshSurface':
      return { key: 'probeNotDsh', tone: 'error' };
    case 'unexpectedResponse':
      return { key: 'probeUnexpected', tone: 'error' };
    case 'unknown':
      return { key: 'probeUnexpected', tone: 'error' };
  }
}

/**
 * Resolves a pill tone to the palette ink it paints.
 *
 * @param palette - the active theme palette.
 * @param tone - the classified tone.
 * @returns the CSS colour string.
 */
function toneInk(palette: DshPalette, tone: ProbeTone): string {
  if (tone === 'success') return palette.stateSuccessPrimary;
  if (tone === 'warn') return palette.stateWarnLabel;
  return palette.stateErrorPrimary;
}

/**
 * The host editor destination.
 *
 * @param props - the stack screen props; `route.params.host` is missing in add
 *   mode and present when editing.
 * @returns the editor.
 */
export function HostEditorSheet({
  navigation,
  route,
}: HostEditorScreenProps): ReactElement {
  const { palette } = useDshTheme();
  const { t } = useTranslation();
  const host = route.params?.host;
  const probe = useReachabilityProbe();

  const [label, setLabel] = useState(host?.label ?? '');
  const [baseUrl, setBaseUrl] = useState(host?.baseUrl ?? '');
  const [trust, setTrust] = useState(host?.trustHostCertificate ?? false);
  const [enabled, setEnabled] = useState(host?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<HostProbeResult | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  const clearTransientState = (): void => {
    if (error !== null) setError(null);
    if (probeResult !== null) setProbeResult(null);
  };

  const testConnection = (): void => {
    const normalized = validateBaseUrl(baseUrl);
    if (normalized === null) {
      setError(t('backendErrorInvalidBaseUrl'));
      setProbeResult(null);
      return;
    }
    setError(null);
    setProbeResult(null);
    setProbing(true);
    void (async () => {
      try {
        const result = await probe(normalized, trust);
        if (mounted.current) setProbeResult(result);
      } catch {
        if (mounted.current) {
          setProbeResult({
            ambiguity: 'unrecognizedFailure',
            httpStatus: null,
            outcome: 'unknown',
            reachable: false,
            rpcErrorCode: null,
          });
        }
      } finally {
        if (mounted.current) setProbing(false);
      }
    })();
  };

  const save = (): void => {
    const trimmedLabel = label.trim();
    if (trimmedLabel === '') {
      setError(t('backendErrorEmptyLabel'));
      return;
    }
    const normalized = validateBaseUrl(baseUrl);
    if (normalized === null) {
      setError(t('backendErrorInvalidBaseUrl'));
      return;
    }
    const store = useBackendRegistryStore.getState();
    if (host === undefined) {
      store.addBackend(trimmedLabel, normalized, trust);
    } else {
      store.renameBackend(host.id, trimmedLabel);
      store.updateBackendUrl(host.id, normalized);
      store.setBackendTrustHostCertificate(host.id, trust);
      store.setBackendEnabled(host.id, enabled);
    }
    navigation.goBack();
  };

  const remove = (): void => {
    if (host === undefined) return;
    const store = useBackendRegistryStore.getState();
    // Mirror the store's order: the last host is refused before the active-host
    // guard, because a one-host registry is necessarily active.
    if (store.backends.length <= 1) {
      setError(t('cannotRemoveLastBackend'));
      return;
    }
    if (store.activeId === host.id) {
      setError(t('removeActiveBackendFirst'));
      return;
    }
    Alert.alert(t('remove'), host.label, [
      { style: 'cancel', text: t('cancel') },
      {
        onPress: () => {
          useBackendRegistryStore.getState().removeBackend(host.id);
          navigation.goBack();
        },
        style: 'destructive',
        text: t('remove'),
      },
    ]);
  };

  const presentation = probeResult === null ? null : probePresentation(probeResult.outcome);
  const presentationInk =
    presentation === null ? palette.labelTertiary : toneInk(palette, presentation.tone);

  return (
    <SafeAreaView
      style={{ backgroundColor: palette.bgBase, flex: 1 }}
      testID="hostEditorScreen"
    >
      <KeyboardAwareScrollView
        contentContainerStyle={{
          paddingBottom: 24,
          paddingHorizontal: 20,
          paddingTop: 20,
        }}
        keyboardShouldPersistTaps="handled"
        testID="hostEditorScroll"
      >
        <Text
          style={{ ...DshType.l20, color: palette.labelPrimary }}
          testID="hostEditorTitle"
        >
          {host === undefined ? t('addBackend') : t('editBackend')}
        </Text>

        <View style={{ height: 16 }} />
        <FieldLabel label={t('backendLabel')} />
        <TextInput
          accessibilityLabel={t('backendLabel')}
          onChangeText={(value) => {
            setLabel(value);
            clearTransientState();
          }}
          placeholder={t('backendLabelHint')}
          placeholderTextColor={palette.labelTertiary}
          style={{ ...inputStyle(palette), ...DshType.s14 }}
          testID="backendLabelInput"
          value={label}
        />

        <View style={{ height: 12 }} />
        <FieldLabel label={t('backendBaseUrlLabel')} />
        <TextInput
          accessibilityLabel={t('backendBaseUrlLabel')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          onChangeText={(value) => {
            setBaseUrl(value);
            clearTransientState();
          }}
          placeholder={t('backendBaseUrlHint')}
          placeholderTextColor={palette.labelTertiary}
          style={{ ...inputStyle(palette), ...DshType.s14 }}
          testID="backendBaseUrlInput"
          value={baseUrl}
        />
        <Text
          style={{
            ...DshType.xxs12,
            color: palette.labelTertiary,
            marginTop: 4,
          }}
        >
          {t('baseUrlValidHint')}
        </Text>

        <View style={{ alignItems: 'center', flexDirection: 'row', marginTop: 10 }}>
          <Pressable
            accessibilityRole="button"
            disabled={probing}
            onPress={testConnection}
            style={{
              borderColor: palette.borderL4,
              borderRadius: DshRadius.md,
              borderWidth: 0.5,
              paddingBottom: 6,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 6,
            }}
            testID="testConnectionButton"
          >
            <Text
              style={{
                ...DshType.xs13,
                color: probing ? palette.labelDimmed : palette.stateBusinessPrimary,
              }}
            >
              {probing ? t('testingConnection') : t('testConnection')}
            </Text>
          </Pressable>
        </View>
        {presentation === null ? null : (
          <View
            style={{
              backgroundColor: palette.bgLayer2,
              borderColor: presentationInk,
              borderRadius: DshRadius.md,
              borderWidth: 0.5,
              marginTop: 8,
              paddingBottom: 8,
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 8,
            }}
            testID="probeStatusPill"
          >
            <Text
              style={{ ...DshType.xxs12, color: presentationInk }}
              testID="probeStatusText"
            >
              {t(presentation.key)}
            </Text>
          </View>
        )}

        <View style={{ height: 8 }} />
        <View style={{ alignItems: 'center', flexDirection: 'row' }}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={{ ...DshType.s14, color: palette.labelPrimary }}>
              {t('backendTrustCertificateTitle')}
            </Text>
            <View style={{ height: 2 }} />
            <Text style={{ ...DshType.xxs12, color: palette.labelTertiary }}>
              {t('backendTrustCertificateDescription')}
            </Text>
          </View>
          <Switch
            onValueChange={setTrust}
            testID="backendTrustCertificateSwitch"
            thumbColor={palette.switchThumb}
            value={trust}
          />
        </View>

        {host === undefined ? null : (
          <>
            <View style={{ height: 12 }} />
            <View style={{ alignItems: 'center', flexDirection: 'row' }}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={{ ...DshType.s14, color: palette.labelPrimary }}>
                  {t('automationTasksFilterEnabled')}
                </Text>
                <View style={{ height: 2 }} />
                <Text style={{ ...DshType.xxs12, color: palette.labelTertiary }}>
                  {enabled
                    ? t('backendStatusActive')
                    : t('backendStatusDisabled')}
                </Text>
              </View>
              <Switch
                onValueChange={setEnabled}
                testID="backendEnabledSwitch"
                thumbColor={palette.switchThumb}
                value={enabled}
              />
            </View>
          </>
        )}

        {error === null ? null : (
          <Text
            style={{
              ...DshType.xs13,
              color: palette.stateErrorPrimary,
              marginTop: 12,
            }}
            testID="backendEditorError"
          >
            {error}
          </Text>
        )}
      </KeyboardAwareScrollView>

      <View
        style={{
          alignItems: 'center',
          borderTopColor: palette.borderL2,
          borderTopWidth: 0.5,
          flexDirection: 'row',
          paddingBottom: 12,
          paddingLeft: 20,
          paddingRight: 20,
          paddingTop: 12,
        }}
        testID="hostEditorBottomBar"
      >
        {host === undefined ? null : (
          <TextButton
            label={t('remove')}
            onPress={remove}
            testID="backendDeleteButton"
            tone={palette.stateErrorPrimary}
          />
        )}
        <View style={{ flex: 1 }} />
        <TextButton
          label={t('cancel')}
          onPress={() => navigation.goBack()}
          testID="backendCancelButton"
          tone={palette.labelSecondary}
        />
        <View style={{ width: 8 }} />
        <PrimaryButton
          label={host === undefined ? t('add') : t('save')}
          onPress={save}
          testID="backendSaveButton"
        />
      </View>
    </SafeAreaView>
  );
}

/**
 * A small field label above an input.
 *
 * @param props - the already-localized label.
 * @returns the label element.
 */
function FieldLabel({ label }: { readonly label: string }): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Text
      style={{
        ...DshType.xxsStrong12,
        color: palette.labelSecondary,
        marginBottom: 6,
      }}
    >
      {label}
    </Text>
  );
}

/**
 * The shared input ring: one hairline, one radius, the raised surface.
 *
 * @param palette - the active palette.
 * @returns the input's non-typographic style.
 */
function inputStyle(palette: DshPalette): {
  backgroundColor: string;
  borderColor: string;
  borderRadius: number;
  borderWidth: number;
  color: string;
  minHeight: number;
  paddingHorizontal: number;
  paddingVertical: number;
} {
  return {
    backgroundColor: palette.bgLayer2,
    borderColor: palette.borderL4,
    borderRadius: DshRadius.md,
    borderWidth: 0.5,
    color: palette.labelPrimary,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  };
}

/** Props for {@link TextButton}. */
interface TextButtonProps {
  /** The button's already-localized label. */
  readonly label: string;
  /** Activates the action. */
  readonly onPress: () => void;
  /** Stable test hook. */
  readonly testID: string;
  /** The button's ink. */
  readonly tone: string;
}

/**
 * A flat text button for the editor's bottom bar (Cancel, Remove).
 *
 * @param props - label, action, test hook and ink.
 * @returns the button element.
 */
function TextButton({ label, onPress, testID, tone }: TextButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{ paddingHorizontal: 10, paddingVertical: 8 }}
      testID={testID}
    >
      <Text style={{ ...DshType.s14, color: tone }}>{label}</Text>
    </Pressable>
  );
}

/** Props for {@link PrimaryButton}. */
interface PrimaryButtonProps {
  /** The button's already-localized label. */
  readonly label: string;
  /** Activates the action. */
  readonly onPress: () => void;
  /** Stable test hook. */
  readonly testID: string;
}

/**
 * The filled primary action (Add/Save) on the pin's fill and foreground pair.
 *
 * @param props - label, action and test hook.
 * @returns the button element.
 */
function PrimaryButton({ label, onPress, testID }: PrimaryButtonProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        backgroundColor: palette.buttonPrimaryFill,
        borderRadius: DshRadius.md,
        paddingHorizontal: 16,
        paddingVertical: 8,
      }}
      testID={testID}
    >
      <Text style={{ ...DshType.sStrong14, color: palette.labelPrimaryForeground }}>
        {label}
      </Text>
    </Pressable>
  );
}
