/**
 * The page's download events in the diagnostic trail.
 *
 * The WebView's native download manager reports two facts the shell can act on:
 * a download was enqueued, or one failed. Neither is a turn or a notification,
 * but a failed download is exactly the kind of background failure a user reports
 * as "it just didn't work", so both land in the error log's breadcrumb/operation
 * rings and a failure becomes a warning entry.
 *
 * The recorded text names only the file the native side chose — never the page
 * URL, which can carry a query-string credential, and never the absolute
 * destination. The failure's `location` is the native failure message and is
 * kept in the entry context, which the error-log viewer renders behind a copy
 * action rather than on the shell.
 */

import {
  subscribeWebDownloadEvents,
  type WebDownloadEvent,
} from '../platform'
import { useErrorLogStore } from '../state'
import { recordTelemetryEvent } from '../platform'

/**
 * The log-safe name for one download.
 *
 * @param event - the native download event.
 * @returns the chosen file name, or `download` when the native side named none.
 */
export function downloadLogLabel(event: WebDownloadEvent): string {
  const fileName = event.fileName.trim()
  return fileName === '' ? 'download' : fileName
}

/**
 * Install the download diagnostics on the native WebView bridge.
 *
 * Safe without a device: the platform wrapper answers a no-op unsubscribe when
 * the bridge is absent, and every store call is synchronous and best-effort.
 *
 * @returns an idempotent unsubscribe function for both native listeners.
 */
export function installWebDownloadDiagnostics(): () => void {
  return subscribeWebDownloadEvents({
    onEnqueued: (event) => {
      const label = downloadLogLabel(event)
      const errorLog = useErrorLogStore.getState()
      errorLog.addBreadcrumb(`download enqueued: ${label}`, 'info')
      errorLog.addOperation(`download enqueued: ${label}`)
    },
    onFailed: (event) => {
      const label = downloadLogLabel(event)
      useErrorLogStore.getState().captureError(`Web download failed: ${label}`, {
        level: 'warning',
        type: 'webview-download-failed',
        context: { fileName: event.fileName, reason: event.location },
      })
      recordTelemetryEvent('web.download', 'warn', 'webview download failed')
    },
  })
}
