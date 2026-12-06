/**
 * The public vocabulary of the runtime assembly.
 *
 * These types are what `screens` and `shell` code against: they name the
 * navigation contract, the host probe's classified answer, the host appearance
 * preference and the per-host activity fact the floating drawer badges.
 *
 * The adapter's own spelling of the probe answer lives below this layer;
 * `dsh-runtime.tsx` maps it onto {@link HostProbeResult} so a screen never
 * imports `../adapter`.
 */

import type { BackendConfig } from '../domain'

/** The navigation graph every screen is registered in. */
export type RootStackParamList = {
  /** The WebView shell itself. */
  Shell: undefined
  /** Device-local settings: appearance, notifications, battery, about. */
  Settings: undefined
  /** One host's editor, presented as a modal sheet. */
  HostEditor: { host?: BackendConfig } | undefined
  /** The diagnostic error-log viewer. */
  ErrorLogs: undefined
}

/**
 * How one reachability probe ended.
 *
 * Identical to the adapter's classification: a probe proves the dsh contract
 * is live, names the one failure that has a remedy, or reports the failure it
 * could not separate.
 */
export type HostProbeOutcome =
  | 'reachable'
  | 'unreachable'
  | 'certificateNotTrusted'
  | 'authenticationRequired'
  | 'notDshSurface'
  | 'unexpectedResponse'
  | 'unknown'

/** The alternative a probe class may equally be, when the signal cannot separate it. */
export type HostProbeAmbiguity = 'none' | 'tlsHandshakeUnspecified' | 'unrecognizedFailure'

/** One probe's classified answer, as the host editor renders it. */
export interface HostProbeResult {
  /** What the probe proved. */
  readonly outcome: HostProbeOutcome
  /** The HTTP status the transport reported, when the failure was a non-2xx response. */
  readonly httpStatus: number | null
  /** The business error code of a well-formed `ok: false` answer. */
  readonly rpcErrorCode: string | null
  /** The alternative the class may equally be. */
  readonly ambiguity: HostProbeAmbiguity
  /** Whether the address reached the dsh contract. */
  readonly reachable: boolean
}

/** The host's closed appearance preference (`ui-theme.preference`). */
export type HostThemePreference = 'system' | 'light' | 'dark'

/**
 * The appearance selection the settings surface offers: the host preference
 * plus the device-local OLED appearance, which pairs a dark host page with the
 * pure-black shell.
 */
export type HostThemeSelection = HostThemePreference | 'oled'

/** The resolved host appearance state the appearance surface renders. */
export interface HostThemePreferenceState {
  /** The host's persisted preference; `system` while unread or unknown. */
  readonly preference: HostThemePreference
  /** The `ui-theme` revision the describe reported (the write's CAS guard). */
  readonly revision: number | null
  /** Whether the host exposed the `ui-theme.preference` field. */
  readonly exposed: boolean
  /** Whether the host accepts settings writes at all. */
  readonly writable: boolean
  /** A describe is in flight. */
  readonly loading: boolean
  /** A write is in flight. */
  readonly saving: boolean
  /** The last read or write failed; the row offers a retry. */
  readonly failed: boolean
}

/** The state before any host appearance read. */
export const kInitialHostThemePreferenceState: HostThemePreferenceState = Object.freeze({
  preference: 'system',
  revision: null,
  exposed: false,
  writable: false,
  loading: false,
  saving: false,
  failed: false,
})

/** How many sessions on one host are running or waiting on the user. */
export interface BackendActivity {
  /** Sessions whose turn is executing right now. */
  readonly runningCount: number
  /** Sessions blocked on an approval, plan review or free-form answer. */
  readonly waitingCount: number
}
