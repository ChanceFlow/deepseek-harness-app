/**
 * Public surface of the WebView shell.
 *
 * The app registers {@link ShellRoot} as its `Shell` screen; the page strip, the
 * floating drawer and its bubbles, the grabber, the settings orb, the host page
 * and the transient notification surfaces stay internal to this package.
 */

export { ShellRoot, type ShellRootProps } from './ShellRoot'
export { ShellPageStrip, type ShellPageStripProps } from './ShellPageStrip'
export { HostWebView, type HostWebViewProps } from './HostWebView'
export {
  RendererDeathRecovery,
  kRendererDeathBackoffMs,
  kRendererDeathCoalesceMs,
  kRendererDeathMaxBackoffMs,
  kRendererDeathResetMs,
  rendererDeathDelayMs,
  type RendererGoneReport,
  type RendererWatch,
} from './renderer-death-recovery'
export {
  activityBadgeCount,
  clampPagePosition,
  hostAuthority,
  hostStatusTone,
  nearestPage,
  pagePositionAfterDrag,
  sweepDurationMs,
  type HostStatusTone,
} from './shell-policy'
