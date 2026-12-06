/**
 * The horizontal strip every host page lives on.
 *
 * The pages are laid side by side at exactly the viewport width and the strip
 * is translated, never resized: switching from A to C slides past B, and a
 * host's WebView keeps its size and layout the whole time. The translation is a
 * compositor transform driven by a Reanimated `SharedValue`, so dragging the
 * drawer's bubble row moves the strip on the UI thread and the shell around it
 * never re-renders for a frame.
 *
 * The `2c` redesign removes the drawer's vertical push: the strip sits at
 * `translateY: 0` for its whole life and the drawer floats over the top edge,
 * so opening it never re-lays-out a page.
 */

import type { ReactNode } from 'react'
import { View } from 'react-native'
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'

/** Props for {@link ShellPageStrip}. */
export interface ShellPageStripProps {
  /** One slot per host, in registry order. */
  readonly pages: readonly ReactNode[]
  /** The viewport width every slot keeps. */
  readonly pageWidth: number
  /** The viewport height every slot keeps. */
  readonly pageHeight: number
  /** The fractional page index, driven on the UI thread. */
  readonly pagePosition: SharedValue<number>
  /** The strip's test id. */
  readonly testID?: string
}

/**
 * Render the page strip.
 *
 * @param props - the pages, their fixed slot size and the shared position.
 * @returns the clipped, translated strip.
 */
export function ShellPageStrip({
  pages,
  pageWidth,
  pageHeight,
  pagePosition,
  testID = 'shell-page-strip',
}: ShellPageStripProps) {
  const stripStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -pagePosition.value * pageWidth }],
  }))

  return (
    <View style={styles.clip} testID={testID}>
      <Animated.View
        testID="shell-page-track"
        style={[
          {
            flexDirection: 'row',
            width: pageWidth * pages.length,
            height: pageHeight,
          },
          stripStyle,
        ]}
      >
        {pages.map((page, index) => (
          <View
            key={`slot-${index}`}
            testID={`shell-page-slot-${index}`}
            style={{ width: pageWidth, height: pageHeight }}
          >
            {page}
          </View>
        ))}
      </Animated.View>
    </View>
  )
}

/** The strip's own clip; layout only, never themed. */
const styles = {
  clip: {
    flex: 1,
    overflow: 'hidden' as const,
  },
}
