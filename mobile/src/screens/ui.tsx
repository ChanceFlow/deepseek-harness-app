/**
 * Shared chrome for the native screens: the hairline header, the grouped
 * settings card, its row variants, and the code face the error log renders.
 *
 * Every colour comes from `useDshTheme().palette`, every radius from
 * `DshRadius`, every type step from `DshType` and every elevation from
 * `DshElevation`, so the screens read the pin's aliases exactly as the Flutter
 * chrome did. Every visible string is supplied by the caller from `t(...)`;
 * this module renders no copy of its own and therefore cannot drift from the
 * dictionaries.
 */

import type { ReactElement, ReactNode } from 'react';
import {
  Pressable,
  Switch as SwitchView,
  Text,
  View,
} from 'react-native';

import {
  ArrowLeft,
  ChevronRight,
  Circle,
  CircleDot,
} from 'lucide-react-native';

import {
  DshElevation,
  DshRadius,
  DshType,
  useDshTheme,
} from '../theme';

/** The custom header's height, matching the Flutter shell's 52 dp strip. */
export const kScreenHeaderHeight = 52;

/** The pin's hairline width; every divider and ring in these screens uses it. */
export const kHairlineWidth = 0.5;

/** Padding used by every content row; one value, so rows line up. */
const kRowPadding = 14;

/** Props for {@link ScreenHeader}. */
export interface ScreenHeaderProps {
  /** The page title, already localized. */
  readonly title: string;
  /** Popping action; the header never navigates on its own. */
  readonly onBack: () => void;
  /** The back affordance's accessibility label, already localized. */
  readonly backLabel: string;
  /** Stable test hook for the back affordance. */
  readonly backTestID?: string;
  /** Stable test hook for the header container. */
  readonly testID?: string;
}

/**
 * The custom hairline header: a back arrow and the page title on the pin's
 * aliases. It replaces the platform header on both screens so Settings and the
 * error log read as the same chrome.
 *
 * @param props - the title, the pop action and the test hooks.
 * @returns the header element.
 */
export function ScreenHeader({
  title,
  onBack,
  backLabel,
  backTestID,
  testID,
}: ScreenHeaderProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{
        alignItems: 'center',
        backgroundColor: palette.bgBase,
        borderBottomColor: palette.borderL2,
        borderBottomWidth: kHairlineWidth,
        flexDirection: 'row',
        height: kScreenHeaderHeight,
        paddingLeft: 4,
        paddingRight: 16,
      }}
      testID={testID}
    >
      <Pressable
        accessibilityLabel={backLabel}
        accessibilityRole="button"
        hitSlop={8}
        onPress={onBack}
        style={{ padding: 8 }}
        testID={backTestID}
      >
        <ArrowLeft color={palette.labelPrimary} size={20} />
      </Pressable>
      <View style={{ width: 4 }} />
      <Text
        numberOfLines={1}
        style={{ ...DshType.l20, color: palette.labelPrimary, flex: 1 }}
      >
        {title}
      </Text>
    </View>
  );
}

/** Props for {@link SettingsCard}. */
export interface SettingsCardProps {
  /** The card's group title, already localized. */
  readonly title: string;
  /** An optional header action (the hosts card's add button). */
  readonly action?: ReactNode;
  /** The card's rows, divided by the caller with {@link RowDivider}. */
  readonly children: ReactNode;
  /** Stable test hook for the card. */
  readonly testID?: string;
}

/**
 * One grouped card: a title strip over the raised layer, one hairline ring and
 * one radius. Rows supply their own dividers, so the card never guesses which
 * gap is a boundary.
 *
 * @param props - title, optional action, rows and a test hook.
 * @returns the card element.
 */
export function SettingsCard({
  title,
  action,
  children,
  testID,
}: SettingsCardProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{
        backgroundColor: palette.bgLayer2,
        borderRadius: DshRadius.md,
        marginBottom: 16,
        overflow: 'hidden',
        ...DshElevation.strokeRing(palette.borderL4),
      }}
      testID={testID}
    >
      <View
        style={{
          alignItems: 'center',
          flexDirection: 'row',
          paddingBottom: 6,
          paddingLeft: 14,
          paddingRight: 6,
          paddingTop: 6,
        }}
      >
        <Text
          numberOfLines={1}
          style={{ ...DshType.xsStrong13, color: palette.labelSecondary, flex: 1 }}
        >
          {title}
        </Text>
        {action}
      </View>
      <RowDivider />
      {children}
    </View>
  );
}

/**
 * The hairline between rows on the pin's border scale.
 *
 * @returns the divider element.
 */
export function RowDivider(): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{
        backgroundColor: palette.borderL2,
        height: kHairlineWidth,
      }}
    />
  );
}

/** Props for {@link SettingsSwitchRow}. */
export interface SettingsSwitchRowProps {
  /** The row label, already localized. */
  readonly label: string;
  /** The stored boolean the switch paints. */
  readonly value: boolean;
  /** Whether the switch accepts input (a silenced master dims its seats). */
  readonly enabled: boolean;
  /** The change handler; only called while `enabled`. */
  readonly onValueChange: (value: boolean) => void;
  /** Stable test hook for the switch itself. */
  readonly testID?: string;
}

/**
 * One boolean preference: a label and a switch. A row under a silenced master
 * dims and goes inert while still showing its stored value.
 *
 * The switch owns the whole touch target; RNTL drives it directly, so no row
 * wrapper can toggle it a second time.
 *
 * @param props - label, value, enabled and the change handler.
 * @returns the row element.
 */
export function SettingsSwitchRow({
  label,
  value,
  enabled,
  onValueChange,
  testID,
}: SettingsSwitchRowProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{
        alignItems: 'center',
        flexDirection: 'row',
        paddingBottom: 4,
        paddingLeft: kRowPadding,
        paddingRight: 10,
        paddingTop: 4,
      }}
    >
      <Text
        style={{
          ...DshType.s14,
          color: enabled ? palette.labelPrimary : palette.labelDimmed,
          flex: 1,
        }}
      >
        {label}
      </Text>
      <SwitchView
        disabled={!enabled}
        onValueChange={onValueChange}
        testID={testID}
        thumbColor={palette.switchThumb}
        value={value}
      />
    </View>
  );
}

/** Props for {@link SettingsRadioRow}. */
export interface SettingsRadioRowProps {
  /** The choice's label, already localized. */
  readonly label: string;
  /** Whether this is the stored choice. */
  readonly selected: boolean;
  /** Whether the choice can be taken (an unexposed host theme refuses). */
  readonly enabled: boolean;
  /** Applies the choice. */
  readonly onPress: () => void;
  /** Stable test hook for the row. */
  readonly testID?: string;
}

/**
 * One seat in a single-choice group: a radio mark and its label. The row
 * announces itself as a radio with `selected`/`disabled` state, so a screen
 * reader hears the group the way a sighted user sees it.
 *
 * @param props - label, selected, enabled and the press handler.
 * @returns the radio row element.
 */
export function SettingsRadioRow({
  label,
  selected,
  enabled,
  onPress,
  testID,
}: SettingsRadioRowProps): ReactElement {
  const { palette } = useDshTheme();
  const ink = !enabled
    ? palette.labelDimmed
    : selected
      ? palette.labelPrimary
      : palette.labelSecondary;
  const markColor = !enabled
    ? palette.labelDimmed
    : selected
      ? palette.stateBusinessPrimary
      : palette.labelTertiary;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ disabled: !enabled, selected }}
      disabled={!enabled}
      onPress={onPress}
      style={{
        alignItems: 'center',
        flexDirection: 'row',
        paddingBottom: 11,
        paddingLeft: kRowPadding,
        paddingRight: kRowPadding,
        paddingTop: 11,
      }}
      testID={testID}
    >
      {selected ? (
        <CircleDot color={markColor} size={18} />
      ) : (
        <Circle color={markColor} size={18} />
      )}
      <View style={{ width: 10 }} />
      <Text style={{ ...DshType.s14, color: ink, flex: 1 }}>{label}</Text>
    </Pressable>
  );
}

/** Props for {@link SettingsLinkRow}. */
export interface SettingsLinkRowProps {
  /** The primary label, already localized. */
  readonly label: string;
  /** The supporting line under it, already localized. */
  readonly supporting: string;
  /** Activates the destination. */
  readonly onPress: () => void;
  /** Stable test hook for the row. */
  readonly testID?: string;
}

/**
 * A row that opens another screen: label, supporting line, chevron.
 *
 * @param props - label, supporting line and the press handler.
 * @returns the link row element.
 */
export function SettingsLinkRow({
  label,
  supporting,
  onPress,
  testID,
}: SettingsLinkRowProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        alignItems: 'center',
        flexDirection: 'row',
        paddingBottom: 11,
        paddingLeft: kRowPadding,
        paddingRight: 10,
        paddingTop: 11,
      }}
      testID={testID}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ ...DshType.s14, color: palette.labelPrimary }}>{label}</Text>
        <View style={{ height: 2 }} />
        <Text style={{ ...DshType.xxs12, color: palette.labelTertiary }}>
          {supporting}
        </Text>
      </View>
      <ChevronRight color={palette.labelTertiary} size={18} />
    </Pressable>
  );
}

/** Props for {@link CodeText}. */
export interface CodeTextProps {
  /** The diagnostic text; never translated — it is captured evidence. */
  readonly children: string;
  /** Whether the user can select the text. */
  readonly selectable?: boolean;
  /** Stable test hook. */
  readonly testID?: string;
}

/**
 * The code face at the smallest type step, for stack traces, context rows and
 * the build facts. Its content is captured diagnostics, not UI copy, so it
 * never passes through `t(...)`.
 *
 * @param props - the text and whether it is selectable.
 * @returns the text element.
 */
export function CodeText({
  children,
  selectable = false,
  testID,
}: CodeTextProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <Text
      selectable={selectable}
      style={{ ...DshType.xxs12, color: palette.labelTertiary }}
      testID={testID}
    >
      {children}
    </Text>
  );
}

/** Props for {@link Panel}. */
export interface PanelProps {
  /** The panel's content. */
  readonly children: ReactNode;
  /** Stable test hook. */
  readonly testID?: string;
}

/**
 * A raised panel on the settings card's surface: one hairline, one radius.
 *
 * @param props - the content and a test hook.
 * @returns the panel element.
 */
export function Panel({ children, testID }: PanelProps): ReactElement {
  const { palette } = useDshTheme();
  return (
    <View
      style={{
        backgroundColor: palette.bgLayer2,
        borderRadius: DshRadius.md,
        paddingBottom: 12,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 10,
        ...DshElevation.strokeRing(palette.borderL4),
      }}
      testID={testID}
    >
      {children}
    </View>
  );
}
