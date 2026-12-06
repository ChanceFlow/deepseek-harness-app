/**
 * The one-shot notification rationale.
 *
 * Android lets an app spend a permission ask once per install, and a cold ask
 * arrives with no reason the user can see. The runtime waits for the first real
 * work-in-flight edge — a session actually replying — and then shows this
 * modal, which explains why the app wants to notify before the system dialog.
 *
 * Both actions are one-shot: the runtime records that the rationale was shown
 * before opening it, so "Not now" is a real answer and the dialog never
 * returns.
 */

import { Modal, Pressable, Text, View } from 'react-native'
import { Bell } from 'lucide-react-native'
import { useTranslation } from 'react-i18next'

import { useRuntimeUiState } from '../runtime'
import { DshElevation, DshRadius, DshType, useDshTheme } from '../theme'

/** Props for {@link NotificationRationaleModal}. */
export interface NotificationRationaleModalProps {
  /** Whether the modal is visible, when a test supplies it directly. */
  readonly visible?: boolean
}

/**
 * Render the rationale modal.
 *
 * @param props.visible - overrides the runtime's visibility for a widget test.
 * @returns the modal.
 */
export function NotificationRationaleModal({ visible }: NotificationRationaleModalProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()
  const ui = useRuntimeUiState()
  const isVisible = visible ?? ui.permissionRationaleVisible

  return (
    <Modal
      visible={isVisible}
      transparent
      animationType="fade"
      onRequestClose={ui.dismissPermissionRationale}
    >
      <View
        testID="shell-rationale"
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          paddingHorizontal: 24,
          backgroundColor: palette.bgMask3,
        }}
      >
        <View
          style={{
            width: '100%',
            backgroundColor: palette.bgLayer2,
            borderRadius: DshRadius.xl,
            padding: 20,
            ...DshElevation.prominent(palette),
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Bell size={22} color={palette.stateBusinessPrimary} />
            <View style={{ width: 10 }} />
            <Text style={[DshType.l20, { color: palette.labelPrimary, flex: 1 }]}>
              {t('notificationPermissionTitle')}
            </Text>
          </View>
          <View style={{ height: 10 }} />
          <Text style={[DshType.markdownBase, { color: palette.labelSecondary }]}>
            {t('notificationPermissionBody')}
          </Text>
          <View style={{ height: 18 }} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center' }}>
            <Pressable
              testID="shell-rationale-later"
              accessibilityRole="button"
              onPress={ui.dismissPermissionRationale}
              style={{ paddingHorizontal: 12, paddingVertical: 8 }}
            >
              <Text style={[DshType.xsStrong13, { color: palette.labelSecondary }]}>
                {t('notificationPermissionLater')}
              </Text>
            </Pressable>
            <View style={{ width: 8 }} />
            <Pressable
              testID="shell-rationale-allow"
              accessibilityRole="button"
              onPress={() => {
                void ui.acceptPermissionRationale()
              }}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: DshRadius.sm,
                backgroundColor: palette.stateBusinessPrimary,
              }}
            >
              <Text style={[DshType.xsStrong13, { color: palette.labelPrimaryForeground }]}>
                {t('notificationPermissionAllow')}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  )
}
