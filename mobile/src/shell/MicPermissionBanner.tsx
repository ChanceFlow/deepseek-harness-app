/**
 * The microphone recovery banner.
 *
 * The host page keeps its own permission copy and the shell cannot inject a
 * dialog into it. When Android will no longer show the runtime-permission ask,
 * this banner is the one way back: it names the host that asked and opens the
 * app's settings, where the permission can be re-allowed. It stays until the
 * user dismisses it, or until the runtime observes that the OS would now grant
 * the ask.
 */

import { Pressable, Text, View } from 'react-native'
import { MicOff } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslation } from 'react-i18next'

import { useRuntimeUiState } from '../runtime'
import { DshElevation, DshRadius, DshType, useDshTheme } from '../theme'

/** Props for {@link MicPermissionBanner}. */
export interface MicPermissionBannerProps {
  /** Top inset override for a host without the safe-area provider. */
  readonly topInset?: number
}

/**
 * Render the microphone recovery affordance.
 *
 * @param props.topInset - the safe-area top inset, when the test/host supplies it.
 * @returns the banner, or null when no host is blocked.
 */
export function MicPermissionBanner({ topInset }: MicPermissionBannerProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()
  const { micBlockedHost, dismissMicBanner, openAppSettings } = useRuntimeUiState()

  if (micBlockedHost === null) return null

  return (
    <View
      style={{
        position: 'absolute',
        top: (topInset ?? insets.top) + 8,
        left: 12,
        right: 12,
      }}
      pointerEvents="box-none"
    >
      <View
        testID="shell-mic-banner"
        accessibilityRole="alert"
        style={{
          backgroundColor: palette.menuSurfaceOpaque,
          borderRadius: DshRadius.lg,
          paddingHorizontal: 14,
          paddingVertical: 12,
          ...DshElevation.prominent(palette),
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <MicOff size={20} color={palette.stateErrorPrimary} />
          <View style={{ width: 12 }} />
          <View style={{ flex: 1 }}>
            <Text style={[DshType.sStrong14, { color: palette.labelPrimary }]}>
              {t('micPermissionBlockedTitle')}
            </Text>
            <View style={{ height: 2 }} />
            <Text style={[DshType.xs13, { color: palette.labelSecondary }]}>
              {t('micPermissionBlockedBody', { host: micBlockedHost })}
            </Text>
          </View>
        </View>
        <View style={{ height: 8 }} />
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' }}>
          <Pressable
            testID="shell-mic-dismiss"
            accessibilityRole="button"
            onPress={dismissMicBanner}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}
          >
            <Text style={[DshType.xsStrong13, { color: palette.labelSecondary }]}>
              {t('micPermissionDismiss')}
            </Text>
          </Pressable>
          <View style={{ width: 8 }} />
          <Pressable
            testID="shell-mic-settings"
            accessibilityRole="button"
            onPress={() => {
              void openAppSettings()
            }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: DshRadius.sm,
              backgroundColor: palette.stateBusinessPrimary,
            }}
          >
            <Text style={[DshType.xsStrong13, { color: palette.labelPrimaryForeground }]}>
              {t('micPermissionOpenSettings')}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  )
}
