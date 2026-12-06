/**
 * The closed registry of dsh wire routes this shell invokes.
 *
 * Every unary Typert Remote endpoint and every Gateway mux stream this client
 * opens is declared here once. A route that is not in this table is not called
 * by the shell: there is no 103-endpoint compatibility surface, so the wire-pin
 * gate (`scripts/verify_wire_pin.py`) compares a short list instead of a
 * generated one.
 *
 * The two Gateway-internal routes come from the pinned
 * `@deepseek-ai/dsh-api-gateway/stream-protocol` declarations rather than
 * string literals, so the `$events` spelling has one upstream source.
 */

import {
  REMOTE_EVENT_RESULT_ENDPOINT,
  REMOTE_EVENT_STREAM_ENDPOINT,
  REMOTE_STREAM_MUX_PATH,
  type RemoteStreamClientMessage,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'

/** Unary Typert Remote endpoints the shell calls. */
export const DSH_RPC_ENDPOINTS = {
  /** The roster pull (`session.list`). */
  sessionList: 'session/list',
  /** One backward history page used by the turn-outcome probe (`session.page`). */
  sessionPage: 'session/page',
  /** Redacted settings document read (`settings.describe`). */
  settingsDescribe: 'settings/describe',
  /** Path-addressed settings write with the revision CAS (`settings.mutate`). */
  settingsMutate: 'settings/mutate',
  /** The Gateway-internal answer channel for a forwarded waterfall. */
  eventsResult: REMOTE_EVENT_RESULT_ENDPOINT,
} as const

/** Long-lived logical streams carried by `/api/remote.mux`. */
export const DSH_STREAM_ENDPOINTS = {
  /** Workspace roster + archive set follow stream. */
  workspaceFollow: 'workspace/follow',
  /** Host-wide Session projection follow stream. */
  sessionControl: 'session/control',
  /** Forwarded Host events and pending interactive waterfalls. */
  events: REMOTE_EVENT_STREAM_ENDPOINT,
} as const

/** Stream ids this client registers on its single mux socket. */
export const DSH_STREAM_IDS = {
  workspaceFollow: 'workspace-follow',
  sessionControl: 'session-control',
  events: 'remote-events',
} as const

/** The exact WebSocket route carrying every Remote stream. */
export const DSH_MUX_PATH = REMOTE_STREAM_MUX_PATH

/**
 * Build one `open` message for a logical mux stream.
 *
 * @param streamId - client-chosen logical stream id.
 * @param endpoint - Remote endpoint the stream asks the Host to serve.
 * @returns the wire message; the empty `args` wrapper is the standard Remote payload.
 */
export function muxOpenMessage(streamId: string, endpoint: string): RemoteStreamClientMessage {
  return { type: 'open', streamId, endpoint, payload: { args: {} } }
}

/**
 * Build the three `open` messages a connection generation registers, in
 * subscription order.
 *
 * @returns the ordered client messages.
 */
export function muxOpenBurst(): readonly RemoteStreamClientMessage[] {
  return [
    muxOpenMessage(DSH_STREAM_IDS.workspaceFollow, DSH_STREAM_ENDPOINTS.workspaceFollow),
    muxOpenMessage(DSH_STREAM_IDS.sessionControl, DSH_STREAM_ENDPOINTS.sessionControl),
    muxOpenMessage(DSH_STREAM_IDS.events, DSH_STREAM_ENDPOINTS.events),
  ]
}
