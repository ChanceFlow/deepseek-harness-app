/**
 * The foreground notification toast.
 *
 * A transient, tappable banner riding the top overlay of the shell. It draws
 * the same localized copy the system notification carries (through
 * `notificationCopy`, the one composition point) and auto-dismisses after four
 * seconds, so a user who is already looking at the app is informed without
 * opening the shade.
 */

import { useCallback, useEffect } from 'react'
import { Pressable, View, Text } from 'react-native'
import {
  CircleCheck,
  CircleStop,
  CircleX,
  ClipboardCheck,
  ShieldCheck,
  X,
} from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslation } from 'react-i18next'

import type { AppNotificationEvent, AppNotificationKind } from '../domain'
import { notificationCopy } from '../notifications/notification-copy'
import { DshElevation, DshRadius, DshType, useDshTheme } from '../theme'
import { kToastHoldMs } from './shell-policy'

/** The glyph one notification kind wears. */
function ToastIcon({ kind, color }: { readonly kind: AppNotificationKind; readonly color: string }) {
  switch (kind) {
    case 'selectedTurnComplete':
    case 'otherTurnComplete':
      return <CircleCheck size={20} color={color} />
    case 'turnFailed':
      return <CircleX size={20} color={color} />
    case 'turnStopped':
      return <CircleStop size={20} color={color} />
    case 'approvalRequested':
      return <ShieldCheck size={20} color={color} />
    case 'planReviewRequested':
      return <ClipboardCheck size={20} color={color} />
  }
}

/** Props for {@link ForegroundToast}. */
export interface ForegroundToastProps {
  /** The event to render; null renders nothing. */
  readonly event: AppNotificationEvent | null
  /** Act on the toast (switch host) and dismiss it. */
  readonly onTap: (event: AppNotificationEvent) => void
  /** Dismiss without acting. */
  readonly onDismiss: () => void
  /** How long the toast stays; defaults to {@link kToastHoldMs}. */
  readonly holdMs?: number
}

/**
 * Render one foreground toast.
 *
 * @param props - the event, its actions and the hold time.
 * @returns the banner, or null when there is no event.
 */
export function ForegroundToast({ event, onTap, onDismiss, holdMs = kToastHoldMs }: ForegroundToastProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()

  useEffect(() => {
    if (event === null) return
    const timer = setTimeout(onDismiss, holdMs)
    return () => {
      clearTimeout(timer)
    }
  }, [event, onDismiss, holdMs])

  const handleTap = useCallback(() => {
    if (event !== null) onTap(event)
  }, [event, onTap])

  if (event === null) return null

  const copy = notificationCopy(event)
  const iconColor =
    event.kind === 'turnFailed'
      ? palette.stateErrorPrimary
      : event.kind === 'turnStopped'
        ? palette.stateWarnPrimary
        : event.kind === 'approvalRequested' || event.kind === 'planReviewRequested'
          ? palette.stateBusinessPrimary
          : palette.stateSuccessPrimary

  return (
    <View
      style={{
        position: 'absolute',
        top: insets.top + 8,
        left: 12,
        right: 12,
      }}
      pointerEvents="box-none"
    >
      <Pressable
        testID="shell-toast"
        accessibilityRole="button"
        accessibilityLabel={`${copy.title}. ${copy.body}`}
        onPress={handleTap}
        style={{
          backgroundColor: palette.bgLayer2,
          borderRadius: DshRadius.lg,
          paddingHorizontal: 14,
          paddingVertical: 12,
          flexDirection: 'row',
          alignItems: 'center',
          ...DshElevation.prominent(palette),
        }}
      >
        <ToastIcon kind={event.kind} color={iconColor} />
        <View style={{ width: 12 }} />
        <View style={{ flex: 1 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[DshType.xsStrong13, { color: palette.labelPrimary }]}
          >
            {copy.title}
          </Text>
          <View style={{ height: 2 }} />
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            style={[DshType.xxs12, { color: palette.labelSecondary }]}
          >
            {copy.body}
          </Text>
        </View>
        <View style={{ width: 8 }} />
        <Pressable
          testID="shell-toast-dismiss"
          accessibilityRole="button"
          accessibilityLabel={t('notificationDismissTooltip')}
          onPress={onDismiss}
          hitSlop={8}
        >
          <X size={18} color={palette.labelTertiary} />
        </Pressable>
      </Pressable>
    </View>
  )
}
