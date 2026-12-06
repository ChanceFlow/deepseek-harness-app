/**
 * The drawer's right-end button: the app's settings surface.
 *
 * It is a 40 × 40 circle carrying the sliders glyph, the same affordance the
 * Flutter shell offered with its tune icon. Its label comes from the shell's
 * dictionary (`shellSettingsTooltip`), so the button is readable in both
 * shipped languages and in a screen reader.
 */

import { Pressable } from 'react-native'
import { SlidersHorizontal } from 'lucide-react-native'
import { useTranslation } from 'react-i18next'

import { DshElevation, DshRadius, useDshTheme } from '../theme'
import { kSettingsOrbSize } from './shell-policy'

/** Props for {@link SettingsOrb}. */
export interface SettingsOrbProps {
  /** Open the settings surface. */
  readonly onPress: () => void
}

/**
 * Render the settings orb.
 *
 * @param props.onPress - opens settings.
 * @returns the circular button.
 */
export function SettingsOrb({ onPress }: SettingsOrbProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()

  return (
    <Pressable
      testID="shell-settings-orb"
      accessibilityRole="button"
      accessibilityLabel={t('shellSettingsTooltip')}
      onPress={onPress}
      style={{
        width: kSettingsOrbSize,
        height: kSettingsOrbSize,
        borderRadius: DshRadius.pill,
        backgroundColor: palette.bgLayer2,
        borderWidth: DshElevation.hairlineWidth,
        borderColor: palette.borderL4,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <SlidersHorizontal size={20} color={palette.labelPrimary} />
    </Pressable>
  )
}
