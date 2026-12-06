/**
 * The drawer's grabber: a 32 × 4 pill inside a generous 48 × 24 touch target.
 *
 * The page owns every pan gesture (a WebView that loses a drag scrolls badly),
 * so the shell claims none: this handle is the one always-findable way to open
 * the host drawer. It answers a tap and a deliberate downward drag, and each
 * opening gives a light haptic so the affordance is felt before the drawer
 * paints.
 */

import { useCallback, useMemo } from 'react'
import { Pressable, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import * as Haptics from 'expo-haptics'
import { useTranslation } from 'react-i18next'
import { runOnJS } from 'react-native-reanimated'

import { DshRadius, useDshTheme } from '../theme'
import {
  kGrabberHitHeight,
  kGrabberHitWidth,
  kGrabberPillHeight,
  kGrabberPillWidth,
} from './shell-policy'

/** Props for {@link Grabber}. */
export interface GrabberProps {
  /** Open the host drawer. */
  readonly onOpen: () => void
}

/**
 * Give the opening a light impact; a host without haptics stays silent.
 */
function lightImpact(): void {
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {
      // Haptics are an affordance, never a requirement.
    })
  } catch {
    // The module is absent on this host; the drawer still opens.
  }
}

/**
 * Render the drawer handle.
 *
 * @param props.onOpen - called by a tap or a completed downward drag.
 * @returns the grabber.
 */
export function Grabber({ onOpen }: GrabberProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()

  const open = useCallback(() => {
    lightImpact()
    onOpen()
  }, [onOpen])

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(4)
        .onEnd((event) => {
          'worklet'
          // Only a deliberate downward pull opens; a stray micro-drag does not.
          if (event.translationY > 8) {
            runOnJS(open)()
          }
        }),
    [open],
  )

  return (
    <GestureDetector gesture={pan}>
      <Pressable
        testID="shell-grabber"
        accessibilityRole="button"
        accessibilityLabel={t('shellExposeHint')}
        onPress={open}
        style={{
          width: kGrabberHitWidth,
          height: kGrabberHitHeight,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: kGrabberPillWidth,
            height: kGrabberPillHeight,
            borderRadius: DshRadius.pill,
            backgroundColor: palette.labelCaption,
          }}
        />
      </Pressable>
    </GestureDetector>
  )
}
