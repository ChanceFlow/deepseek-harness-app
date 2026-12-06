/**
 * One host in the floating drawer.
 *
 * A bubble is not a live thumbnail — a WebView is a platform view and cannot be
 * rendered twice — so it carries identity and state: the host's label and
 * authority, a status dot, and a small badge when sessions are running or
 * waiting on the user.
 *
 * The active host wears a two-pixel business-primary border; every other bubble
 * wears a hairline. The dot speaks one vocabulary across the shell:
 * success for a connected live page, warning for a page waiting on the user or
 * reconnecting, muted for a sleeping page.
 */

import { Pressable, Text, View } from 'react-native'
import { useTranslation } from 'react-i18next'

import type { BackendActivity } from '../runtime'
import type { BackendConfig, ConnectionPhase } from '../domain'
import { DshElevation, DshRadius, DshType, useDshTheme } from '../theme'
import {
  activityBadgeCount,
  hostAuthority,
  hostStatusTone,
  kBubbleHeight,
  kBubbleWidth,
} from './shell-policy'

/** The tone the top border uses for the active host. */
const kActiveBorderWidth = 2

/** Props for {@link HostBubble}. */
export interface HostBubbleProps {
  /** The configured host this bubble presents. */
  readonly backend: BackendConfig
  /** Whether this host is the one on screen. */
  readonly active: boolean
  /** Whether this host currently holds a WebView. */
  readonly live: boolean
  /** The host's connection phase. */
  readonly phase: ConnectionPhase
  /** The host's running/waiting counts, when known. */
  readonly activity: BackendActivity | undefined
  /** Switch to this host. */
  readonly onPress: () => void
}

/**
 * Render one host bubble.
 *
 * @param props - the host, its state and the switch action.
 * @returns the bubble card.
 */
export function HostBubble({
  backend,
  active,
  live,
  phase,
  activity,
  onPress,
}: HostBubbleProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()
  const waitingCount = activity?.waitingCount ?? 0
  const badgeCount = activityBadgeCount(activity)
  const tone = hostStatusTone({ phase, live, waitingCount })

  const dotColor =
    tone === 'warn'
      ? palette.stateWarnPrimary
      : tone === 'success'
        ? palette.stateSuccessPrimary
        : palette.labelCaption

  const stateLabel = live ? t('shellHostLive') : t('shellHostSleeping')

  return (
    <Pressable
      testID={`shell-host-bubble-${backend.id}`}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`${backend.label}, ${hostAuthority(backend.baseUrl)}, ${stateLabel}`}
      onPress={onPress}
      style={{
        width: kBubbleWidth,
        height: kBubbleHeight,
        paddingHorizontal: 10,
        paddingVertical: 8,
        justifyContent: 'center',
        backgroundColor: palette.bgLayer2,
        borderRadius: DshRadius.md,
        borderWidth: active ? kActiveBorderWidth : DshElevation.hairlineWidth,
        borderColor: active ? palette.stateBusinessPrimary : palette.borderL4,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View
          testID={`shell-host-dot-${backend.id}`}
          style={{
            width: 8,
            height: 8,
            borderRadius: DshRadius.pill,
            backgroundColor: dotColor,
          }}
        />
        <View style={{ width: 6 }} />
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[DshType.xsStrong13, { color: palette.labelPrimary, flex: 1 }]}
        >
          {backend.label}
        </Text>
        {badgeCount > 0 ? (
          <View
            testID={`shell-host-badge-${backend.id}`}
            style={{
              marginLeft: 4,
              minWidth: 16,
              height: 16,
              paddingHorizontal: 4,
              borderRadius: DshRadius.pill,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor:
                waitingCount > 0 ? palette.stateWarnPrimary : palette.stateBusinessPrimary,
            }}
          >
            <Text
              style={[
                DshType.xxxsStrong11,
                // Amber needs a dark ink to clear AA; the business blue takes white.
                { color: waitingCount > 0 ? palette.labelPrimary : palette.labelPrimaryInverted },
              ]}
            >
              {String(badgeCount)}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={{ height: 2 }} />
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={[DshType.xxxs11, { color: palette.labelTertiary }]}
      >
        {hostAuthority(backend.baseUrl)}
      </Text>
    </Pressable>
  )
}
