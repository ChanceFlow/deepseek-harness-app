# DeepSeek Harness Android Client Spec

Status: React Native shell shipped
([the rewrite decision](adr-0002-react-native-rewrite.md)).
Target: Android first, iOS buildable from source, for an already running
`dsh web` backend.
Related code: `mobile/src/shell/`, `mobile/src/notifications/`,
`mobile/src/state/`, `mobile/src/platform/`, `mobile/src/adapter/`,
`mobile/src/domain/`, `mobile/src/runtime/`.

## 1. Goal

Render each configured host's own dsh web client in a WebView, so the chat
experience is the host's own page rather than a reimplementation, while the
client keeps a few surfaces of its own: the multi-host registry and its
editor, the notification pipeline, the keep-alive service, appearance and
notification settings, and the device-local error log. Every dsh wire concept
stays behind an anti-corruption layer; the adapter speaks the contract for the
roster and notification folding.

## 2. Non-Goals

- No native re-implementation of the host's chat surface, no design-system
  port. The host's page is the UI.
- No JavaScript bridge and no injected script: the page keeps its own
  navigation state, and the client reads the host API on its own socket.
- No changes to the dsh backend in this phase.
- No client-side agent/tool execution; the backend remains the only harness
  runtime.
- No client-side authentication: when authentication is desired, the separate
  `dsh-go-gateway` project provides it at the deployment layer (it can run with
  `DSH_GW_AUTH=none` for local/private deployments).
- No full transcript folding. The host's page renders the transcript; the
  adapter reads only the roster, the turn-outcome facts and the settings
  surface the shell itself consumes.

## 3. Architecture

The client is a React Native shell: one WebView per enabled host, laid side by
side on one horizontal strip, with a floating host drawer (`2c`) over the top
edge. The drawer holds one bubble per host and a settings orb; opening it
writes no layout to any WebView. The notification pipeline is the client's
own: the adapter keeps one mux socket per enabled host, folds the roster, and
the notifications layer posts system notifications, ongoing work rows and a
foreground toast. There is no JavaScript bridge between the page and React
Native; the host's page and the adapter's socket are independent consumers of
the same host.

Module boundaries and dependency rules are owned by
[README §Module boundaries](../README.md#module-boundaries) and enforced by
`scripts/check_ts_boundaries.py`. The wire contract below is this spec's
subject; §4 documents it, and §5–§7 document the connection, roster and shell
behaviour the client owns. The host's page draws everything else.

## 4. Wire Contract

The backend is a `dsh web` host. The client uses the same HTTP/WebSocket
transport as the official Web client.

### 4.1 Unary RPC

```text
POST /api/<method>
Content-Type: application/json
```

```json
{
  "type": "client-request",
  "rpcId": "uuid",
  "method": "session/prompt",
  "payload": {
    "args": {}
  }
}
```

Response:

```json
{
  "type": "server-response",
  "rpcId": "uuid",
  "result": {
    "ok": true,
    "value": {}
  }
}
```

Business failures return HTTP 200 with `result.ok == false` and an `RpcError`
whose `code` is machine-readable and whose `details` is code-specific.

### 4.2 Event streams

One downlink-only WebSocket stream is required:

```text
/api/remote.mux     required — the mux downlink
```

`/api/remote.mux` is the only downlink the host serves on current revisions.
The earlier `/api/events.mux` fallback is removed: it keyed on an HTTP 404 the
host never returns, so it could not fire. `/api/events.host` is not a route at
all — the gateway hangs its upgrade rather than answering, then closes the
dial as a 502 — so the client does not dial it. Every forwarded Host event the
client folds rides the mux `$events` stream (§4.5).

- Server frames are `ServerRequest` envelopes: `type`, `rpcId`, `method`,
  `payload`.
- `method` equals the frame payload `type`, e.g. `session/event`.
- Client messages on these sockets are protocol violations; the host closes
  1008.
- GET on the path without an upgrade returns 426.
- The client sets no application-level WebSocket extension or ping timer: the
  platform socket (or the native trusted socket) owns the transport handshake,
  and the upstream connection client owns liveness through the readiness
  handshake and its reconnect loop.

### 4.3 Interactive requests

A decision the reader must make — `ask_user_question`, its `plan-review`
intent, and a tool-approval prompt — arrives as a **forwarded Remote Event
waterfall** on the `$events` stream, not as a mux frame:

- The client opens the logical stream on `/api/remote.mux` with
  `{type: open, streamId: remote-events, endpoint: $events, payload: {args: {}}}`.
- Downlink items are `{type: item, streamId: remote-events, value: …}` whose
  value is `{type: 'ready', clientId, host}`, `{type: 'emit', event, args}`,
  `{type: 'waterfall', event, eventId, agentId, request}`, or
  `{type: 'cancel', eventId}`.
- `user-questions/request` and `approval/request` are the waterfall events this
  client folds into pending state; every other forwarded waterfall is
  acknowledged at debug and left to the host's page. The frame's `agentId` is
  the session the request belongs to (the host projects the Agent out of
  `request`).
- The answer is a `POST` to the `$events/result` RPC:

```text
$events/result  { clientId, eventId, outcome }
outcome         { kind: 'result', value } | { kind: 'next' } | { kind: 'rejected', error }
value           user-questions: { answers: [{ id, selected, custom? }] }
                approval:       allowed-once | rejected
```

The host's page performs that answer inside its own WebView; the shell's
adapter registers the same `$events` stream for its notification fold and does
not answer, so the page remains the one surface that settles the card.
`$events/result` stays declared in `DSH_RPC_ENDPOINTS` for the interaction
surface. A dismissed question refuses the waterfall with
`{name: 'UserQuestionError', code: 'ASK_CANCELLED'}`. A `cancel` item ends a
request the host dropped, and a new stream generation re-delivers every
still-pending waterfall to the registering client.

The client does not carry the 0.1.1 mux-frame transport
(`question/requested`, `approval/requested` and `POST /api/respond`): the mux
leg owns those events on current revisions, and the slim shell folds the
`$events` waterfall path only.

A **timed** `ask_user_question` (0.2.0) outlives that waterfall. The host row
`tool-ask-user` may run `mode: timed`, where the call carries a foreground wait;
when the wait ends the host continues the turn, and the call's own result
records the timeout. The still-answerable calls are then published as the
`userQuestions` session projection, and a reply travels as
`userQuestions/answer {agentId, callId, answer}`. The shell does not read the
projection or send this answer; the host's page owns the timed question, and
the notification only carries the pending waterfall above.

### 4.4 Pending interactions

The adapter keeps a registry-global pending map, independent of any roster
store: a question waterfall tracks a `question`/`planReview` wait keyed by the
request id (a single binary plan-review intent classifies as `planReview`), an
approval tracks an `approval` wait keyed by its `approvalId`, and a `cancel`
item for that event id drops the key. Replays are idempotent by key; keys for
sessions that disappear from the roster are pruned. A session's roster row
carries the derived `SessionSummary.pendingInteraction` (`approval` /
`planReview` / `question`), which the notification detector reads.

A new `$events` generation boundary drops every pending key before the
re-delivered waterfalls rebuild the map: forwarded `emit` items are not
replayed, and a `ready` frame that kept the previous generation's keys would
show a card for a request the host already settled.

A pending request is live state, not history: the waterfall never enters the
session log, so a reconnect keeps the open request card instead of dropping it
with the events it replaced.

### 4.5 Forwarded Host events

The `$events` stream also carries ordinary forwarded Host events as
`{type: 'emit', event, args}` items. The shell folds the names it has a
consumer for and reports the rest on the diagnostic sink; the forwarded set is
an open host allowlist
(`API_REMOTE_FORWARDED_EVENTS` in
`packages/api/remotes/src/remote-events.ts`):

- `api-session/status` — `args [sessionId, running]`
  (`packages/api/session-controller/src/types.ts`). The running→idle edge for
  a session that is not the one being watched arms its finished-but-unviewed
  bit, which the notification fold reads; running again or viewing the session
  clears it, and the first observation of a session seeds the running baseline
  without arming. `session/list` pulls fold the same edge through the same
  baseline, so a turn that finished while the stream was down still arms on the
  reconnect pull.
- `api-session/added` — the single arg is the new session's summary, the same
  summary `session/list` carries. It upserts the roster row in place, so a
  session created by another client appears without a `session/list`
  round-trip.
- `api-session/removed` — `args [sessionId]`. A subagent child keeps its roster
  row with `running: false` (its parent still names it); every other session
  leaves the roster on the event instead of on the next `session/list` pull.
- `api-session/activity` — `args [sessionId, updatedAt]`. Advances the row's
  activity time, which is the roster's ordering key, so a working session
  re-sorts live rather than on the next pull. A session the roster does not
  hold yet is ignored; its summary arrives with `added`.
- `api-session/error` — `args [sessionId, message]`. The roster row carries no
  Agent-failure field, so the failure is reported on the diagnostic sink
  (warning severity) and never invented into roster state.
- `settings/document-updated` — the settings document moved, so a settings
  surface re-reads on demand. The adapter reports the tick; it holds no cached
  document.

Every other name in the pinned allowlist (`agent-preset/selected`,
`commands/change`, the `cordis/*` family, `goal/activation-changed`,
`llm/*`, `credentials/*`, `schedule/changed`, `plugin-manager/update-state`,
`plugin-market/changed`, `permission-presets/catalog-changed`,
`deepseek-account/*`) is acknowledged at debug level and holds no client
state: the host's page owns the surface that reads it.

The pinned 0.2.2 tree registers no host-frame vocabulary and serves no
`/api/events.host` route: session running state, creation, removal and
activity each have exactly one frame source — the `api-session/*` events
above.

### 4.6 Wire coverage

`scripts/verify_wire_pin.py` derives this block from two client registries —
`DSH_RPC_ENDPOINTS` (unary) and `DSH_STREAM_ENDPOINTS` (streams) in
`mobile/src/adapter/wire-endpoints.ts` — and the pinned tree's Typert Remote
registration sites (`class … extends TypertRemoteService` plus `@Remote`
decorators under `reference/deepseek-harness/packages/**/src`, and the
Gateway's `$events/result` and `$events` constants). It fails when either
registry moves without this block and the README coverage sentence moving with
it; it validates both unary and stream endpoints; and it fails an allowlisted
declaration that the adapter actually invokes.

<!-- wire-pin:coverage:begin -->
declared = 5
upstream = 184
identical = 5
missing = 179
client-only = 0
out-of-scope =
streams-declared = 3
streams-upstream = 22
<!-- wire-pin:coverage:end -->

`declared` counts the client's unary endpoint constants; `upstream` counts
every unary Typert Remote method the pinned source tree registers (a superset
of any one deployment's loaded plugins; logical streams are excluded);
`identical` is their intersection; `missing` is registered upstream but not
wired by the client; `client-only` is declared by the client but not registered
at 0.2.2 — the reviewed names in
[scripts/gates_manifest.json](../scripts/gates_manifest.json)
(`wire_pin.declared_only_allowlist`, empty because every declared route is
registered). `out-of-scope` lists registered methods the client intentionally
does not wire; it is empty because the remainder is not an exclusion list but
the page's own surface. `streams-declared` / `streams-upstream` compare logical
mux streams: the pin registers 21 decorated streams plus the Gateway's
`$events` constant, and the client opens three.

The client's five unary declarations are the roster pull (`session/list`), one
backward history page used by the turn-outcome probe (`session/page`), the
settings document read and CAS write (`settings/describe`,
`settings/mutate`), and the Gateway answer channel (`$events/result`, declared
for the page/interaction surface and called by no adapter module). Its three
streams are `workspace/follow`, `session/control` and `$events`.

The 179 unwired methods are the host's own surface: the host's page calls them
from the WebView. They are the prompt and chat surface, workspaces, files and
attachments, terminals, jobs, goals, subagents and teams, agent presets and
permissions, plugin management, schedules, account and speech, and the
experimental forge/liveshare/CUA panels. This block does not enumerate them by
kind — the pinned tree and the page are the authority, and `missing` is the
count that must stay equal to `upstream - identical`.

The comparison is by **name only**. A payload or result shape that changes
under a stable name — a renamed argument, a codec swap such as base64 to
multipart — is invisible here, so a shape claim rests on the reference citation
in the client code, not on this block.

The adapter suite must not fold wire names onto endpoint constants. A map that
mixes `DSH_RPC_ENDPOINTS`/`DSH_STREAM_ENDPOINTS` members with wire-name string
literals, a `case 'x/y'` that resolves to a constant, or an identifier whose
name reads as a legacy/alias/fold map fails `scripts/verify_wire_pin.py`: the
fake host accepts exactly the constants, so a rename cannot pass unnoticed.

### 4.7 Non-RPC routes

The client declares no plain-HTTP host route. Every adapter request is either a
JSON RPC in the envelope above or a mux stream; the WebView page and the
platform hooks own downloads and file inputs (the native `dsh-webview-ext`
module grants download manager access, the system file picker, and the page's
own cookies).

The pin serves routes the client does not declare, and this section is the
client's list, not the pin's: `GET|HEAD /api/file?path=<absolute>` returns one
file's whole bytes (no `Range`, capped by the attachment image limit, MIME
from the extension,
`reference/deepseek-harness/packages/api/session-controller/src/media-references.ts`),
`GET /api/session.export?sessionId=<id>[&includeDescendants=true]` streams the
session tree's log archive, and `present-open` / `changes-open` open or reveal
a delivered path on the host itself
(`.../client/ui-deliverables/src/present-open.ts`). The host's page navigates
and downloads through them; the adapter does not.

## 5. Connection Lifecycle

A connection generation is healthy when both required readiness facts hold:

1. `/api/remote.mux` WebSocket fired `onOpen`.
2. The mux delivered the `$events` registration answer: an item
   `{type: 'item', streamId: 'remote-events', value: {type: 'ready', clientId,
   host: {home}}}` (`reference/deepseek-harness/packages/api/gateway/src/
   stream-protocol.ts` `RemoteEventReadyFrame`). This is the pinned contract's
   readiness handshake — the reference client publishes exactly this frame's
   host facts as `ConnectionHostInfo` (`.../client/connection/src/client/
   connection.ts`, `.../api/gateway/src/client/remote-events.ts`) — and the
   client adopts it in place of the removed `host/describe` probe. A `ready`
   frame without its required `host.home`, a mux stream that closes before it,
   or one that does not arrive before the 30 s deadline fails the generation
   loudly; no default host description is substituted.

`HostDescription` carries only what the ready frame publishes: the account
`home` used to abbreviate displayed paths, plus a `version` that stays null —
no pinned route publishes a host version, so it is never fabricated. There is
one downlink leg only; §4.2.

After readiness, the client publishes `ConnectionPhase.CONNECTED`.

On any stream loss or handshake failure:

1. Publish `ConnectionPhase.RECONNECTING`.
2. Clear the stale `HostDescription`.
3. Retry with exponential backoff: base 500 ms, factor 2, cap 10 s.

After a new generation connects, the adapter:

1. Re-pulls `session/list` (the workspace roster needs no pull: it rides the
   `workspace/follow` stream's per-generation baseline).
2. Replays buffered mux frames that arrived while the generation was settling.
3. Re-arms the pending-interaction map from the re-delivered waterfalls.

The mux-open burst flows before the `CONNECTED` publish, so no roster is
re-baselined by the reconnect pull alone: `workspace/follow` and
`session/control` publish their baselines in-band, and a session's running
baseline is seeded from whichever of `session/list` and `api-session/status`
arrives first.

### 5.1 Keep-alive

Android freezes the process as a cached process once the app leaves the
foreground (screen lock included): the JS runtime stops, the mux goes silent,
and the generation dies without a reconnect attempt until the app returns.
While there is work in flight (a running or user-waiting root session), the
shell therefore starts a foreground service: the `DshKeepAliveService` in
`mobile/modules/dsh-host-core` (type `specialUse` on API 34+, `dataSync` on
29–33; a partial wake lock and a low-priority persistent notification), so the
process stays out of the cached state and the socket survives screen-off until
the turn ends. The service stops 30 s after the last session settles; an idle
background disconnect still follows the backoff above, and a Doze network
suspension is a known boundary. The settings surface offers the one-tap
battery-optimization exemption for the same reason. Scope and trade-offs:
[background keep-alive](../.agents/notes/implemented/feature/2026-09-11-background-keep-alive-foreground-service.md).

## 6. Roster and Notification Folding

The adapter publishes neutral domain values, never dsh wire shapes. A
`SessionSummary` carries the id, the durable title, the workspace context used
as a disambiguator, the spawning parent, the `archived` / `blank` / `running` /
`completed` facts, the `pendingInteraction` and `updatedAt`. `title` and
`workspaceLabel` fold from `session/control` projections and `session/list`
rows; `archived` and the workspace path fold from the `workspace/follow`
baseline; `running`, `completed` and `updatedAt` fold from the
`api-session/*` events.

On a turn's completion the notification path reads one `session/page` backward
page through `SessionPageTurnOutcomeProbe`: the turn outcome is the terminal
`turn/end` kind (`completed`, `aborted` → stopped, any other non-completed end
→ failed) and the reply preview is the newest text-bearing assistant message's
first non-fence line, clipped to 80 characters. A missing page or a decode
failure yields no facts rather than a guessed outcome; the notification still
posts.

`NotificationDetector` diffs successive snapshots. The first snapshot seeds
the baseline and emits nothing; every later snapshot emits the deltas:

- a running→idle edge on a root session emits `selectedTurnComplete` or
  `otherTurnComplete` (the first for the session the user is watching),
  enriched with the probe's outcome facts;
- a new approval, question or plan-review wait emits
  `approvalRequested` / `planReviewRequested`;
- ongoing work follows one declarative row decision per session.

Archived sessions and subagent children are not notification subjects. A
pending-interaction row is keyed deterministically by host and session and is
cancelled by the first snapshot whose session no longer waits on that
interaction — answered in the app, on the web, or on another client. The
device-local ledger records both row families, so a fresh process cancels the
previous process's rows and the first snapshot re-arms what is still live.

## 7. Shell UI Contract

The surface is the host's page; the shell draws only chrome and its own
screens.

- **One WebView per enabled host.** `HostWebView` loads
  `BackendConfig.baseUrl` with JavaScript enabled and nothing injected. Hosts
  live side by side on one horizontal strip at exactly the viewport width;
  switching translates the strip (never resizes a page), so the host's page
  never reflows and never reloads. A jump from host A to host C sweeps past B
  in `240 ms + 60 ms` per intermediate page, capped at 600 ms; reduced motion
  cuts instead.
- **The drawer floats (`2c`).** A 32×4 grabber opens a 96 px drawer over the
  page, holding 108×64 host bubbles and a 40 px settings orb. Opening it
  writes no layout to any WebView: the strip stays at `translateY: 0`, so no
  page reflows.
- **The host pool bounds memory.** `HostPoolPolicy.maxLive` defaults to 3
  (the active host plus two warm neighbours). Beyond the budget the
  least-recently-used page is released and reloads from its URL when next
  rebuilt; the active host is never evicted, and editing a host's URL bumps
  its revision so the page reloads in place.
- **A renderer death keeps the app.** Android runs each WebView's renderer in
  its own process; the native `dsh-webview-ext` module answers
  `onRenderProcessGone` with `true` and reports the death, so the OS kills only
  the renderer. The shell coalesces the one-report-per-WebView burst into one
  rebuild, recreates the live pages behind a 600 ms doubling backoff capped at
  5 s, and keys each page by rebuild epoch and base URI so the replacement
  builds a fresh controller. iOS uses `onContentProcessDidTerminate` for the
  same recovery.
- **The previous process's end is on record.** On Android 11+ the native
  `dsh-host-core` module reads the platform's process-exit history on one
  background worker; the shell records the newest abnormal exit as a
  `process-exit:` entry at warning, error or fatal by reason, skipping
  deliberate stops and any exit at or before the newest recorded one. The
  entry carries that exit's bounded system trace (64 KiB cap with a truncation
  marker; a binary native tombstone is rejected), plus the previous run's
  32-line operation ring from `last_operations.json`.
- **The settings surface is the registry's home.** The orb opens a native
  settings page: add, rename, URL edit, enable/disable, removal, the per-host
  certificate trust opt-in, **Test connection**, appearance (system / light /
  dark / OLED), language (system / English / 简体中文), notification
  preferences and channel health, the battery-exemption row, the error-log
  viewer and About.
- **The host editor is a form sheet.** Base URL validation, the duplicate-id
  and empty-label guards, the certificate trust switch and the reachability
  probe live there; a failed probe names the class (unreachable, untrusted
  certificate, authentication required, not a dsh host, unexpected response)
  and the certificate opt-in is offered only for the TLS class.
- **The error-log viewer is release-visible.** It exposes the collector's 100
  entries with a level filter, copy, Markdown export and clear. The OTLP debug
  telemetry stays tree-shaken from a stable release.
- **The page keeps the browser's own affordances.** A file input opens the
  system picker; a download goes to the system DownloadManager with the page's
  cookies; the microphone and camera are requested at `getUserMedia` time and
  granted only through the activity's runtime permission; a link to any origin
  other than the host's opens in the system browser instead of navigating the
  page. A page served over plain HTTP still cannot use `getUserMedia` —
  WebView requires a secure context.
- **The registry is device-local.** It survives every host switch and migrates
  the legacy Flutter `backends.json` once on first launch.
- **The host page keeps its own state.** Cookies and `localStorage` are
  per-origin, so each host's last session restores itself. The page keeps the
  whole viewport; the shell's chrome respects safe-area insets.
- **Notifications do not ride the page.** The adapter keeps one mux socket per
  enabled host; the detector's events fold through the notification
  coordinator into an Android notification, an ongoing work row or a tappable
  foreground toast. Copy states the user's result first (`New reply`,
  `Approval needed`) and names the subject second from one module shared by the
  toast and the system notification; channels are `New replies`,
  `Needs your input`, `In progress` and `Background connection`. A
  device-local master switch and per-kind switches gate delivery, and the
  settings page reports when Android has silenced a channel. A tap selects
  the host that posted it; there is no session route without a bridge. The
  keep-alive foreground service keeps the sockets alive while work is in
  flight (§5.1).

The shell's own tokens live in `mobile/src/theme/`; the host's page owns every
pixel inside the WebView.

## 8. Security & Deployment

- The dsh backend's `/api` trust fence is reachability-only, not
  authentication. When authentication is desired, the separate
  `dsh-go-gateway` project provides it at the deployment layer
  (`DSH_GW_AUTH=none` for local/private deployments); the client itself
  performs none.
- The adapter's API socket sends no browser `Origin`/`sec-fetch-site` headers
  and relies on `Host`; the host's page in the WebView is an ordinary browser
  origin and carries whatever `dsh web` expects.
- Default base URL is `http://127.0.0.1:3080`; set another with the
  `DSH_BASE_URL` build input (the emulator reaches its host at `10.0.2.2`).
- Cleartext HTTP is permitted only for the loopback/emulator routes the app's
  own default uses (`127.0.0.1`, `localhost`, `10.0.2.2`) via the committed
  `network_security_config.xml`; every other host must be HTTPS.
- A host the user opts into trusting is reached through the native exact-host
  TLS client; there is no global certificate bypass.
- Production requires TLS termination in front of the backend.

## 9. Testing Strategy

- `mobile/src/domain`: pure unit tests for the roster, turn outcomes, host
  pool, notification folds, resume-sync gate and error-log attribution.
- `mobile/src/adapter`: fixture tests for the wire decoders, the mux handshake
  and roster fold, the turn-outcome probe and the settings client, driven
  through the real decoders with injected transport seams.
- `mobile/src/shell` and `mobile/src/screens`: component tests render the real
  trees through `vitest-native` + RNTL with a stand-in host view; the drawer,
  page strip, renderer recovery and notification surfaces need no device.
- `mobile/modules/*/android/src/test/`: Kotlin JUnit for the native value
  types (identity folding, TLS host matching, exit parsing, OTLP encoding).
- The real APK is exercised in the container Android job (`expo prebuild` then
  Gradle compile) and by the release pipeline, which re-runs
  `pnpm --dir mobile run test` before signing.

## 10. Known Limitations and Deferred Work

- **No JavaScript bridge, so a notification is not a deep link.** The host's
  page keeps its navigation state to itself; a notification tap brings the app
  forward on the host that posted it rather than opening the session that
  finished.
- **The host pool caps warm pages at three.** A fourth host reloads when
  selected, and each live page costs roughly 100–200 MB.
- **Cookies ignore ports.** Two hosts on the same domain at different ports
  share storage; distinct hosts or subdomains are safe, a path-mounted
  single-origin gateway is not.
- **iOS is a developer target.** The native modules carry iOS
  implementations, but the release channel and the container APK checks are
  Android-only, and iOS pauses background network work, so a running session
  keeps its connection only while the app stays open.
- **Notification coverage is roster-shaped.** A finished turn is a
  `running → idle` edge on `api-session/status`, reconciled on the reconnect
  pull; the finished-but-unviewed bit drives the ongoing work row, and a
  pending approval or question notifies from the pending map. The shell reports
  no watched session, so a turn finishing in the page on screen still notifies.
- **Voice input is the page's own path.** The shell grants the microphone and
  camera at `getUserMedia` time and shows a banner when the permission is
  blocked, but it ships no on-device ASR.

## 11. Host Surface Owned by the Page

The pinned host's chat, workspaces and files, terminals, jobs, goals,
subagents and teams, agent presets and permissions, plugin management,
schedules, account and speech, and the experimental forge / liveshare / CUA
panels are rendered by the host's own web client inside the WebView. The client
does not decode them, does not mirror their state, and does not add a bridge
for them; the pinned tree under `reference/deepseek-harness/` is their
contract. The adapter's five unary calls and three streams in §4.6 are the
complete client surface.
