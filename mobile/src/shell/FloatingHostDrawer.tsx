/**
 * The `2c` floating host drawer.
 *
 * An exposé surface that floats over the top edge of the page instead of
 * pushing it down: opening writes no layout to the WebView strip, so a host's
 * page never reflows and never reloads because the drawer opened. Under the
 * surface a translucent scrim owns the tap-to-dismiss target.
 *
 * Inside sits the bubble row — one {@link HostBubble} per enabled host and the
 * settings orb. The row is laid out once and moved by a compositor transform
 * tied to the same `pagePosition` the page strip reads: dragging the bubbles
 * moves the pages 1:1 on the UI thread, and releasing commits to the nearest
 * page.
 */

import { useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTranslation } from 'react-i18next'

import type { BackendActivity } from '../runtime'
import type { BackendConfig, ConnectionPhase, ConnectionState } from '../domain'
import { DshElevation, DshMotion, useDshTheme } from '../theme'
import { HostBubble } from './HostBubble'
import { SettingsOrb } from './SettingsOrb'
import {
  kBubbleGap,
  kBubbleStep,
  kBubbleWidth,
  kDrawerHeight,
} from './shell-policy'

/** Props for {@link FloatingHostDrawer}. */
export interface FloatingHostDrawerProps {
  /** Whether the drawer is showing. */
  readonly open: boolean
  /** Every enabled host, in registry order. */
  readonly hosts: readonly BackendConfig[]
  /** The host whose page is on screen. */
  readonly activeIndex: number
  /** The hosts that currently hold a WebView. */
  readonly liveIds: ReadonlySet<string>
  /** Running/waiting counts, keyed by backend id. */
  readonly activity: Readonly<Record<string, BackendActivity>>
  /** Connection phases, keyed by backend id. */
  readonly connections: Readonly<Record<string, ConnectionState>>
  /** The shared fractional page index the page strip also reads. */
  readonly pagePosition: SharedValue<number>
  /** Whether the platform asks for reduced motion. */
  readonly reducedMotion: boolean
  /** Switch to one host and collapse the drawer. */
  readonly onSelectIndex: (index: number) => void
  /** Commit a drag's nearest page without collapsing the drawer. */
  readonly onCommitDragIndex: (index: number) => void
  /** Dismiss without switching. */
  readonly onRequestClose: () => void
  /** Open the app settings surface. */
  readonly onOpenSettings: () => void
}

/**
 * Render the floating drawer.
 *
 * @param props - the hosts, their state and the drawer actions.
 * @returns the drawer overlay, or null while closed.
 */
export function FloatingHostDrawer({
  open,
  hosts,
  activeIndex,
  liveIds,
  activity,
  connections,
  pagePosition,
  reducedMotion,
  onSelectIndex,
  onCommitDragIndex,
  onRequestClose,
  onOpenSettings,
}: FloatingHostDrawerProps) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()
  const insets = useSafeAreaInsets()
  const progress = useSharedValue(0)
  const dragStart = useSharedValue(0)
  const [rowWidth, setRowWidth] = useState(0)
  const hostCount = hosts.length
  const totalHeight = kDrawerHeight + insets.top

  useEffect(() => {
    const animation = open ? 1 : 0
    progress.value = reducedMotion
      ? animation
      : withTiming(animation, {
          duration: DshMotion.transitionBase,
          easing: Easing.bezier(...DshMotion.easeInOut),
        })
  }, [open, progress, reducedMotion])

  const drawerStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (progress.value - 1) * totalHeight }],
  }))
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }))
  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (rowWidth - kBubbleWidth) / 2 - pagePosition.value * kBubbleStep }],
  }))

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(6)
        .onStart(() => {
          'worklet'
          // oxlint-disable-next-line react/immutability -- Reanimated SharedValue is mutable by design.
          dragStart.value = pagePosition.value
        })
        .onUpdate((event) => {
          'worklet'
          const next = dragStart.value - event.translationX / kBubbleStep
          // oxlint-disable-next-line react/immutability -- Reanimated SharedValue is mutable by design.
          pagePosition.value = Math.min(hostCount - 1, Math.max(0, next))
        })
        .onEnd(() => {
          'worklet'
          const target = Math.min(hostCount - 1, Math.max(0, Math.round(pagePosition.value)))
          runOnJS(onCommitDragIndex)(target)
        }),
    [dragStart, hostCount, onCommitDragIndex, pagePosition],
  )

  if (!open) return null

  const elevation = DshElevation.panel(palette, { stroke: palette.borderL2 })

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="shell-drawer-layer">
      <Animated.View
        style={[StyleSheet.absoluteFill, { backgroundColor: palette.bgMask1 }, scrimStyle]}
      >
        <Pressable
          testID="shell-drawer-scrim"
          accessibilityRole="button"
          accessibilityLabel={t('cancel')}
          style={StyleSheet.absoluteFill}
          onPress={onRequestClose}
        />
      </Animated.View>
      <Animated.View
        testID="shell-host-drawer"
        accessibilityRole="toolbar"
        accessibilityLabel={t('shellDockLabel')}
        style={[
          elevation,
          {
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: totalHeight,
            paddingTop: insets.top,
            backgroundColor: palette.menuSurfaceOpaque,
            borderTopWidth: 0,
            borderLeftWidth: 0,
            borderRightWidth: 0,
            borderBottomWidth: DshElevation.hairlineWidth,
            borderBottomColor: palette.borderL2,
          },
          drawerStyle,
        ]}
      >
        <View
          style={{
            height: kDrawerHeight,
            flexDirection: 'row',
            alignItems: 'center',
            paddingLeft: 12,
            paddingRight: 12,
          }}
        >
          <View
            testID="shell-bubble-strip"
            style={{ flex: 1, overflow: 'hidden' }}
            onLayout={(event) => setRowWidth(event.nativeEvent.layout.width)}
          >
            <GestureDetector gesture={pan}>
              <Animated.View
                style={[{ flexDirection: 'row', alignItems: 'center' }, rowStyle]}
              >
                {hosts.map((host, index) => (
                  <View key={host.id} style={{ marginRight: kBubbleGap }}>
                    <HostBubble
                      backend={host}
                      active={index === activeIndex}
                      live={liveIds.has(host.id)}
                      phase={phaseOf(connections[host.id])}
                      activity={activity[host.id]}
                      onPress={() => onSelectIndex(index)}
                    />
                  </View>
                ))}
              </Animated.View>
            </GestureDetector>
          </View>
          <View style={{ width: 8 }} />
          <SettingsOrb onPress={onOpenSettings} />
        </View>
      </Animated.View>
    </View>
  )
}

/**
 * The phase to paint for one host; a host with no live connection is
 * disconnected.
 *
 * @param state - the connection state, when the host has one.
 * @returns the phase.
 */
function phaseOf(state: ConnectionState | undefined): ConnectionPhase {
  return state?.phase ?? 'disconnected'
}
