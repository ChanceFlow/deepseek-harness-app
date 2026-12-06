/**
 * One host's page: the dsh web client, untouched.
 *
 * Nothing is injected — no bootstrap script, no stylesheet, no bridge — so the
 * host's own client always matches the host's version and its navigation stays
 * inside the page. Links that leave the host's origin go to the system browser;
 * a dead renderer is reported to the shell, which owns the coalesced rebuild.
 *
 * The page keeps the whole viewport: the drawer floats over it, and opening the
 * drawer never changes this component's size or its key.
 */

import { useCallback, useState } from 'react'
import { View } from 'react-native'
import { WebView } from 'react-native-webview'
import type {
  ShouldStartLoadRequest,
  WebViewRenderProcessGoneEvent,
  WebViewTerminatedEvent,
} from 'react-native-webview/lib/WebViewTypes'

import type { BackendConfig } from '../domain'
import { attachWebViewHooks, isExternalUrl, openExternalLink } from '../platform'
import { useDshTheme } from '../theme'
import type { RendererGoneReport } from './renderer-death-recovery'

/** Props for {@link HostWebView}. */
export interface HostWebViewProps {
  /** The host whose page this is. */
  readonly backend: BackendConfig
  /** Receives a renderer death so the shell can rebuild the page. */
  readonly onRendererGone?: (report: RendererGoneReport) => void
}

/** The loading bar's height. */
const kProgressHeight = 2

/**
 * Render one host's WebView.
 *
 * @param props - the host and the renderer-death sink.
 * @returns the page with its subtle loading strip.
 */
export function HostWebView({ backend, onRendererGone }: HostWebViewProps) {
  const { palette } = useDshTheme()
  const [loading, setLoading] = useState(true)

  const handleShouldStart = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      if (!isExternalUrl(request.url, backend.baseUrl)) return true
      void openExternalLink(request.url)
      return false
    },
    [backend.baseUrl],
  )

  const handleLoadStart = useCallback(() => {
    setLoading(true)
    // The renderer guard attaches to the WebViews currently in the view tree;
    // the native wrapper also hooks mounts, and this closes the race where a
    // page started loading before its activity finished mounting.
    void attachWebViewHooks()
  }, [])

  const handleLoadEnd = useCallback(() => {
    setLoading(false)
    void attachWebViewHooks()
  }, [])

  const handleAndroidDeath = useCallback(
    (event: WebViewRenderProcessGoneEvent) => {
      onRendererGone?.({ didCrash: event.nativeEvent.didCrash === true, priority: null })
    },
    [onRendererGone],
  )

  const handleIosTermination = useCallback(
    (event: WebViewTerminatedEvent) => {
      onRendererGone?.({ didCrash: true, priority: null })
      void event
    },
    [onRendererGone],
  )

  return (
    <View style={{ flex: 1, backgroundColor: palette.bgBase }}>
      <WebView
        testID={`shell-host-webview-${backend.id}`}
        source={{ uri: backend.baseUrl }}
        javaScriptEnabled
        mixedContentMode="never"
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures
        onShouldStartLoadWithRequest={handleShouldStart}
        onRenderProcessGone={handleAndroidDeath}
        onContentProcessDidTerminate={handleIosTermination}
        onLoadStart={handleLoadStart}
        onLoadEnd={handleLoadEnd}
      />
      {loading ? (
        <View
          testID={`shell-host-progress-${backend.id}`}
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: kProgressHeight,
            backgroundColor: palette.stateBusinessPrimary,
          }}
        />
      ) : null}
    </View>
  )
}
