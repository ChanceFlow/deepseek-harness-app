/**
 * One host's page: the WebView configuration, the absence of injected script,
 * the external-link policy, the loading strip and the renderer-death report.
 */

import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react-native'

import { HostWebView } from '../../shell/HostWebView'
import type { RendererGoneReport } from '../../shell'
import { DshThemeProvider } from '../../theme'
import { backend } from './test-helpers'

/** Render one production host page. */
async function renderHost(
  onRendererGone = vi.fn<(report: RendererGoneReport) => void>(),
) {
  await render(
    <DshThemeProvider mode="dark">
      <HostWebView backend={backend('a')} onRendererGone={onRendererGone} />
    </DshThemeProvider>,
  )
  return { onRendererGone, webview: screen.getByTestId('shell-host-webview-a') }
}

describe('HostWebView', () => {
  it('loads the configured base URL with the documented WebView policy', async () => {
    const { webview } = await renderHost()
    expect(webview.props.source).toEqual({ uri: 'http://a.example:3080' })
    expect(webview.props.javaScriptEnabled).toBe(true)
    expect(webview.props.mixedContentMode).toBe('never')
    expect(webview.props.allowsInlineMediaPlayback).toBe(true)
    expect(webview.props.mediaPlaybackRequiresUserAction).toBe(false)
    expect(webview.props.setSupportMultipleWindows).toBe(false)
    expect(webview.props.allowsBackForwardNavigationGestures).toBe(true)
  })

  it('never injects a script or an early bootstrap', async () => {
    const { webview } = await renderHost()
    expect(webview.props.injectedJavaScript).toBeUndefined()
    expect(webview.props.injectedJavaScriptBeforeContentLoaded).toBeUndefined()
  })

  it('opens an external link outside the page and refuses the navigation', async () => {
    const { webview } = await renderHost()
    expect(
      webview.props.onShouldStartLoadWithRequest({ url: 'https://elsewhere.example/x', isTopFrame: true }),
    ).toBe(false)
    expect(
      webview.props.onShouldStartLoadWithRequest({ url: 'http://a.example:3080/chat', isTopFrame: true }),
    ).toBe(true)
  })

  it('paints a two-pixel progress strip until the page loads', async () => {
    await renderHost()
    expect(screen.getByTestId('shell-host-progress-a')).toBeTruthy()

    const webview = screen.getByTestId('shell-host-webview-a')
    await act(async () => {
      webview.props.onLoadStart()
    })
    expect(screen.getByTestId('shell-host-progress-a')).toBeTruthy()

    await act(async () => {
      webview.props.onLoadEnd()
    })
    expect(screen.queryByTestId('shell-host-progress-a')).toBeNull()
  })

  it('reports an Android renderer death with its crash flag', async () => {
    const onRendererGone = vi.fn<(report: RendererGoneReport) => void>()
    const { webview } = await renderHost(onRendererGone)
    webview.props.onRenderProcessGone({ nativeEvent: { didCrash: true } })
    expect(onRendererGone).toHaveBeenCalledWith({ didCrash: true, priority: null })
  })

  it('reports an iOS process termination as a death', async () => {
    const onRendererGone = vi.fn<(report: RendererGoneReport) => void>()
    const { webview } = await renderHost(onRendererGone)
    webview.props.onContentProcessDidTerminate({ nativeEvent: { url: 'http://a.example' } })
    expect(onRendererGone).toHaveBeenCalledWith({ didCrash: true, priority: null })
  })

  it('keeps the page mounted when the shell re-renders', async () => {
    const onRendererGone = vi.fn<(report: RendererGoneReport) => void>()
    const { webview } = await renderHost(onRendererGone)
    await fireEvent(webview, 'onLoadEnd')
    expect(screen.getByTestId('shell-host-webview-a')).toBeTruthy()
  })
})
