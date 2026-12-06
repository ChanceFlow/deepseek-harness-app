package expo.modules.dshhostcore.tls

import expo.modules.kotlin.exception.CodedException

/**
 * A refusal from the trusted-TLS client, with a stable code the caller can
 * branch on.
 *
 * Codes: `trusted_host_refused` (the URL names a host other than the one the
 * user trusted), `trusted_fetch_invalid` (unusable URL or method),
 * `trusted_ws_refused`, `trusted_ws_invalid`, `trusted_ws_duplicate`,
 * `trusted_ws_not_open`, `trusted_ws_send_failed`.
 */
class TrustedTlsException(code: String, message: String) :
  CodedException(code, message, null)
