/**
 * The shell root: host pages on one horizontal strip, a floating exposé
 * drawer, the settings orb and the transient notification surfaces.
 *
 * Each enabled host renders its own dsh page in its own WebView. Pages are laid
 * side by side at exactly the viewport width, and switching translates the
 * strip instead of resizing a page, so a host never reflows. A {@link HostPool}
 * keeps at most three pages live (the active host plus two warm ones); a
 * released host renders an empty placeholder slot and rebuilds from its URL on
 * the next visit.
 *
 * The `2c` redesign floats the drawer over the page instead of pushing the
 * strip down: opening it writes no layout to any WebView, so no page reloads.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BackHandler, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Easing, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { useTranslation } from 'react-i18next'

import { HostPool, HostPoolPolicy, type BackendConfig } from '../domain'
import { useErrorLogStore } from '../state'
import { recordTelemetryEvent } from '../platform'
import {
  useBackendActivity,
  useBackendConnections,
  useRuntimeBackends,
  useRuntimeUiState,
} from '../runtime'
import { DshMotion, DshRadius, DshType, useDshTheme } from '../theme'
import { FloatingHostDrawer } from './FloatingHostDrawer'
import { ForegroundToast } from './ForegroundToast'
import { Grabber } from './Grabber'
import { HostWebView } from './HostWebView'
import { MicPermissionBanner } from './MicPermissionBanner'
import { NotificationRationaleModal } from './NotificationRationaleModal'
import {
  RendererDeathRecovery,
  type RendererGoneReport,
  type RendererWatch,
} from './renderer-death-recovery'
import { ShellPageStrip } from './ShellPageStrip'
import { clampPagePosition, kDrawerHeight, sweepDurationMs } from './shell-policy'

/** The live-WebView budget; the active host is exempt from eviction. */
const kMaxLivePages = HostPoolPolicy.defaultMaxLive

/** How far above the safe-area top the grabber floats. */
const kGrabberTopOffset = 6

/** Props for {@link ShellRoot}. */
export interface ShellRootProps {
  /**
   * Builds one host's page. Null renders the real {@link HostWebView}; a test
   * passes a stand-in so the shell can be driven without a platform view.
   */
  readonly hostViewBuilder?: (backend: BackendConfig) => React.ReactNode
  /** The renderer-death source; a test injects one to drive the recovery path. */
  readonly rendererWatch?: RendererWatch
  /** Opens the settings surface; the app passes its navigator's action. */
  readonly onOpenSettings?: () => void
}

/**
 * Render the shell.
 *
 * @param props - the page builder, renderer watch and settings action.
 * @returns the shell surface.
 */
export function ShellRoot({ hostViewBuilder, rendererWatch, onOpenSettings }: ShellRootProps) {
  const { palette, reducedMotion } = useDshTheme()
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const { backends, activeBackendId, initialized, selectBackend } = useRuntimeBackends()
  const connections = useBackendConnections()
  const activity = useBackendActivity()
  const { toastEvent, dismissToast, tapToast } = useRuntimeUiState()

  const hosts = useMemo(
    () => backends.filter((backend) => backend.enabled),
    [backends],
  )
  const pageWidth = width
  const pageHeight = Math.max(0, height - insets.top)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [pageEpoch, setPageEpoch] = useState(0)
  const pagePosition = useSharedValue(0)

  const [pool] = useState(
    () =>
      new HostPool({
        policy: new HostPoolPolicy({ maxLive: kMaxLivePages, protectActive: true }),
      }),
  )

  const lastActiveRef = useRef<string | null>(null)
  const locallySelectedRef = useRef<string | null>(null)

  // Reconcile the live set in one memo keyed by the configured host list and the
  // active host, so the page tree is decided from a stable policy result. The
  // pool is a policy object, not React state: it stores ids and use stamps.
  const liveIds = useMemo(() => {
    const hostIds = hosts.map((host) => host.id)
    const known = new Set(pool.hostIds)
    pool.setHosts(hostIds)
    for (const id of hostIds) {
      if (!known.has(id)) pool.touch(id)
    }
    if (activeBackendId !== null && hostIds.includes(activeBackendId)) {
      pool.touch(activeBackendId)
    }
    return new Set(pool.liveIds)
  }, [activeBackendId, hosts, pool])

  const recoveryRef = useRef<RendererDeathRecovery | null>(null)

  useEffect(() => {
    const recovery = new RendererDeathRecovery({
      onReport: (report, consecutiveDeaths) => {
        useErrorLogStore.getState().addBreadcrumb(
          `renderer gone: didCrash=${report.didCrash} priority=${report.priority ?? 'none'} ` +
            `livePages=${pool.liveIds.length} consecutive=${consecutiveDeaths}`,
          'warning',
        )
      },
      onRecover: (report, consecutiveDeaths) => {
        useErrorLogStore.getState().captureError(
          `WebView renderer gone: didCrash=${report.didCrash}`,
          {
            level: 'warning',
            type: 'webview-renderer-gone',
            context: {
              didCrash: report.didCrash,
              priority: report.priority,
              livePages: pool.liveIds.length,
              consecutiveDeaths,
            },
          },
        )
        recordTelemetryEvent('webview.renderer', 'warning', 'WebView renderer gone', {
          didCrash: report.didCrash,
          consecutiveDeaths,
        })
        setPageEpoch((epoch) => epoch + 1)
      },
    })
    recoveryRef.current = recovery
    const unsubscribe = rendererWatch?.subscribe((report) => recovery.report(report))
    return () => {
      recoveryRef.current = null
      unsubscribe?.()
      recovery.dispose()
    }
  }, [pool, rendererWatch])

  const handleRendererGone = useCallback((report: RendererGoneReport) => {
    recoveryRef.current?.report(report)
  }, [])

  // Hardware back closes the drawer before the app can exit.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!drawerOpen) return false
      setDrawerOpen(false)
      return true
    })
    return () => {
      subscription.remove()
    }
  }, [drawerOpen])

  const openSettings = useCallback(() => {
    onOpenSettings?.()
  }, [onOpenSettings])

  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  // An active host selected outside the shell (a notification tap, the host
  // editor) re-seats the strip; a sweep that already targeted it is not
  // restarted.
  useEffect(() => {
    // A host list that shrank can leave the strip past its new last page; the
    // position is clamped even when the active host did not change.
    const bounded = clampPagePosition(pagePosition.value, hosts.length)
    if (bounded !== pagePosition.value) {
      // oxlint-disable-next-line react/immutability -- Reanimated SharedValue is mutable by design.
      pagePosition.value = bounded
    }
    if (activeBackendId === null) return
    if (locallySelectedRef.current === activeBackendId) {
      locallySelectedRef.current = null
      lastActiveRef.current = activeBackendId
      return
    }
    if (lastActiveRef.current === activeBackendId) return
    lastActiveRef.current = activeBackendId
    const index = hosts.findIndex((host) => host.id === activeBackendId)
    if (index < 0) return
    const target = clampPagePosition(index, hosts.length)
    const distance = Math.abs(target - pagePosition.value)
    const duration = sweepDurationMs(distance, reducedMotion)
    pagePosition.value =
      duration === 0
        ? target
        : withTiming(target, {
            duration,
            easing: Easing.bezier(...DshMotion.easeInOut),
          })
  }, [activeBackendId, hosts, pagePosition, reducedMotion])

  // Tapping a bubble sweeps the strip and collapses the drawer.
  const selectIndex = useCallback(
    (index: number) => {
      const host = hosts[index]
      if (host === undefined) return
      locallySelectedRef.current = host.id
      lastActiveRef.current = host.id
      selectBackend(host.id)
      const target = clampPagePosition(index, hosts.length)
      const distance = Math.abs(target - pagePosition.value)
      const duration = sweepDurationMs(distance, reducedMotion)
      // oxlint-disable-next-line react/immutability -- Reanimated SharedValue is mutable by design.
      pagePosition.value =
        duration === 0
          ? target
          : withTiming(target, {
              duration,
              easing: Easing.bezier(...DshMotion.easeInOut),
            })
      setDrawerOpen(false)
    },
    [hosts, pagePosition, reducedMotion, selectBackend],
  )

  // A drag commits to the nearest page with a spring (a cut under reduced
  // motion) and selects that host without collapsing the drawer.
  const commitDragIndex = useCallback(
    (index: number) => {
      const host = hosts[index]
      if (host === undefined) return
      locallySelectedRef.current = host.id
      lastActiveRef.current = host.id
      selectBackend(host.id)
      const target = clampPagePosition(index, hosts.length)
      // oxlint-disable-next-line react/immutability -- Reanimated SharedValue is mutable by design.
      pagePosition.value = reducedMotion
        ? target
        : withSpring(target, { damping: 22, stiffness: 220 })
    },
    [hosts, pagePosition, reducedMotion, selectBackend],
  )

  const activeIndex = Math.max(
    0,
    hosts.findIndex((host) => host.id === activeBackendId),
  )

  const renderHost = (host: BackendConfig): React.ReactNode =>
    hostViewBuilder !== undefined ? (
      hostViewBuilder(host)
    ) : (
      <HostWebView backend={host} onRendererGone={handleRendererGone} />
    )

  const pages = hosts.map((host) => {
    const live = liveIds.has(host.id)
    return (
      <View key={`slot-${host.id}`} style={{ flex: 1 }} testID={`shell-page-${host.id}`}>
        {live ? (
          // The epoch and URL are part of the key: a renderer-death rebuild or a
          // URL edit replaces the page's instance instead of updating a dead one.
          <View key={`page-${host.id}-${pageEpoch}-${host.baseUrl}`} style={{ flex: 1 }}>
            {renderHost(host)}
          </View>
        ) : (
          <View testID={`shell-sleeping-${host.id}`} style={{ flex: 1 }} />
        )}
      </View>
    )
  })

  return (
    <View style={{ flex: 1, backgroundColor: palette.bgBase }} testID="shell-root">
      <View style={{ flex: 1, paddingTop: insets.top }}>
        {hosts.length > 0 ? (
          <ShellPageStrip
            pages={pages}
            pageWidth={pageWidth}
            pageHeight={pageHeight}
            pagePosition={pagePosition}
          />
        ) : null}
      </View>

      {initialized && hosts.length === 0 ? (
        <EmptyShell onOpenSettings={openSettings} />
      ) : null}

      {hosts.length > 0 && !drawerOpen ? (
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            top: insets.top + kGrabberTopOffset,
            left: 0,
            right: 0,
            alignItems: 'center',
          }}
        >
          <Grabber onOpen={openDrawer} />
        </View>
      ) : null}

      <FloatingHostDrawer
        open={drawerOpen}
        hosts={hosts}
        activeIndex={activeIndex}
        liveIds={liveIds}
        activity={activity}
        connections={connections}
        pagePosition={pagePosition}
        reducedMotion={reducedMotion}
        onSelectIndex={selectIndex}
        onCommitDragIndex={commitDragIndex}
        onRequestClose={closeDrawer}
        onOpenSettings={openSettings}
      />

      <ForegroundToast event={toastEvent} onTap={tapToast} onDismiss={dismissToast} />
      <MicPermissionBanner />
      <NotificationRationaleModal />
    </View>
  )
}

/**
 * The centered empty state: the host count is zero, so there is nothing to
 * page through. The only action is the one that fixes it.
 */
function EmptyShell({ onOpenSettings }: { readonly onOpenSettings: () => void }) {
  const { palette } = useDshTheme()
  const { t } = useTranslation()

  return (
    <View
      testID="shell-empty"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        paddingBottom: kDrawerHeight,
      }}
    >
      <Text style={[DshType.s14, { color: palette.labelSecondary }]}>{t('noHostsTitle')}</Text>
      <View style={{ height: 12 }} />
      <Pressable
        testID="shell-add-backend"
        accessibilityRole="button"
        onPress={onOpenSettings}
        style={{
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderRadius: DshRadius.sm,
          backgroundColor: palette.stateBusinessPrimary,
        }}
      >
        <Text style={[DshType.xsStrong13, { color: palette.labelPrimaryForeground }]}>
          {t('addBackend')}
        </Text>
      </Pressable>
    </View>
  )
}
