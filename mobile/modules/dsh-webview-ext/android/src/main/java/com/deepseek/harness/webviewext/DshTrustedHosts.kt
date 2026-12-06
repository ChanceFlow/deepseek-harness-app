package com.deepseek.harness.webviewext

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import java.util.concurrent.ConcurrentHashMap

/**
 * The exact hostnames whose certificate the page may trust.
 *
 * The user's opt-in is per backend, so the rule is exact-host: a `.example.com`
 * string never covers `a.example.com`, and every host that was not explicitly
 * listed stays strict. Values are normalized to a lowercased hostname so a
 * `https://gateway.local:8443/` input and the `gateway.local` a certificate
 * error reports compare equal; anything that cannot be reduced to a hostname is
 * dropped rather than silently trusted.
 *
 * The decision is mirrored into SharedPreferences because a WebView restored by
 * the app (or a cached page that reloads before JS runs) asks for a client
 * certificate decision before the JS layer has had a chance to call
 * `setTrustedHosts` again.
 */
internal object DshTrustedHosts {
  private const val PREFS_NAME = "dsh_webview_ext"
  private const val KEY_TRUSTED_HOSTS = "trusted_hosts"

  private val hosts = ConcurrentHashMap.newKeySet<String>()

  @Volatile
  private var preferences: SharedPreferences? = null

  /** Load the persisted decision. Called once while the module is created. */
  fun attach(context: Context) {
    val store = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    preferences = store
    replaceInMemory(store.getStringSet(KEY_TRUSTED_HOSTS, emptySet()).orEmpty())
  }

  /** Replace the trusted set and persist it. */
  fun replace(rawHosts: Iterable<String>) {
    val normalized = normalize(rawHosts)
    replaceInMemory(normalized)
    preferences?.edit()?.putStringSet(KEY_TRUSTED_HOSTS, normalized)?.apply()
  }

  /** Whether the exact hostname is in the current trusted set. */
  fun isTrusted(host: String?): Boolean =
    host != null && hosts.contains(host.trim().lowercase())

  /**
   * Reduce user/JS input to the set of hostnames it names.
   *
   * A full URL keeps its authority host; a bare `host`, `host:port`, or
   * `host/path` is parsed as an https URL so IPv6 literals survive unchanged.
   */
  fun normalize(rawHosts: Iterable<String>): Set<String> =
    rawHosts.mapNotNull(::normalizeOne).toSet()

  private fun replaceInMemory(normalized: Set<String>) {
    hosts.clear()
    hosts.addAll(normalized)
  }

  private fun normalizeOne(raw: String): String? {
    val trimmed = raw.trim().trimEnd('/')
    if (trimmed.isEmpty()) {
      return null
    }
    val url = if (trimmed.contains("://")) trimmed else "https://$trimmed"
    val host = Uri.parse(url).host?.trim()?.lowercase()
    return host?.takeIf { it.isNotEmpty() }
  }
}
