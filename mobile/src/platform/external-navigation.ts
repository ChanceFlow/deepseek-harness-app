/**
 * Links that do not belong to the host leave the app.
 *
 * The shell shows one host's page; a link to another site is not part of that
 * page's world, so it opens in the system browser rather than becoming a
 * second, unmanaged document inside the same WebView.
 */

import * as WebBrowser from 'expo-web-browser'
import { Linking } from 'react-native'

/** Schemes that render only inside the document that owns them. */
const kInPageSchemes = new Set(['about', 'data', 'blob'])

/**
 * Whether `url` points outside the host's own origin.
 *
 * Same-origin means scheme, host and port all equal the base's; a different
 * scheme (`https` on an `http` host included), host or port is external.
 * Non-navigational schemes (`mailto:`, `tel:`, `intent:`) are external too, and
 * the in-page-only schemes (`about:`, `data:`, `blob:`) are not.
 *
 * @param url - the navigation target.
 * @param baseUrl - the host's base URL.
 * @returns true when the link should leave the app.
 */
export function isExternalUrl(url: string, baseUrl: string): boolean {
  const parsed = tryParseUrl(url)
  if (parsed === null) return true
  const scheme = schemeOf(parsed)
  if (kInPageSchemes.has(scheme)) return false
  if (scheme !== 'http' && scheme !== 'https') return true

  const base = tryParseUrl(baseUrl)
  if (base === null) return true
  return (
    scheme !== schemeOf(base) ||
    parsed.hostname !== base.hostname ||
    portOf(parsed) !== portOf(base)
  )
}

/**
 * Open `url` in whichever app the system resolves for it.
 *
 * The system handler is the faithful equivalent of Flutter's
 * `LaunchMode.externalApplication`; `expo-web-browser` is the fallback for a
 * URL the system linker refuses but a browser can still serve. Failures are
 * swallowed: a page with an unlaunchable link must not break the page.
 *
 * @param url - the link to open.
 */
export async function openExternalLink(url: string): Promise<void> {
  try {
    await Linking.openURL(url)
    return
  } catch {
    // Fall through to the in-app browser.
  }
  try {
    await WebBrowser.openBrowserAsync(url)
  } catch {
    // No handler, or the system refused: the click simply does nothing.
  }
}

/** Parse one absolute URL without throwing. */
function tryParseUrl(raw: string): URL | null {
  try {
    return new URL(raw.trim())
  } catch {
    return null
  }
}

/** The lowercased scheme without its trailing colon. */
function schemeOf(url: URL): string {
  return url.protocol.toLowerCase().replace(/:$/, '')
}

/**
 * The effective port, naming the scheme default when the URL omits it (the
 * same value Dart's `Uri.port` reports).
 */
function portOf(url: URL): string {
  if (url.port !== '') return url.port
  if (url.protocol === 'https:') return '443'
  if (url.protocol === 'http:') return '80'
  return ''
}
