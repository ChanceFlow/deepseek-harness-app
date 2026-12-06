# DeepSeek Harness Android Client Spec (English Digest)

Status: React Native shell shipped
([the rewrite decision](adr-0002-react-native-rewrite.md));
the full wire contract and machine-readable coverage live in
[spec.md](spec.md).

## Goal

Render each configured host's own `dsh web` client in a WebView, so the chat
surface is the host's page. The client's own surfaces are the multi-host
registry and its editor, the notification pipeline, the keep-alive service,
settings, and the device-local error log; every dsh wire concept stays behind
the adapter.

## Non-Goals

No native re-implementation of the host's chat UI, no design-system port. No
JavaScript bridge and no injected script: the page keeps its own navigation
state, and the client reads the host API on its own socket. No dsh backend
changes. No client-side authentication — a deployment that wants it puts
`dsh-go-gateway` in front of `dsh web`.

## Architecture

`mobile/src/domain` (pure TypeScript) ← `mobile/src/adapter` (the only layer
that imports `@deepseek-ai/*`) ← `mobile/src/runtime` (assembly: boot,
provider, hooks) ← `mobile/src/shell`, `mobile/src/screens`,
`mobile/src/notifications`, `mobile/src/state`, `mobile/src/platform`, and
`mobile/src/i18n`. `mobile/src/adapter/wire-endpoints.ts` holds the two
registries this spec counts: `DSH_RPC_ENDPOINTS` (unary) and
`DSH_STREAM_ENDPOINTS` (mux streams). Boundaries are owned by
[README §Module boundaries](../README.md#module-boundaries) and enforced by
`scripts/check_ts_boundaries.py`.

## Wire Contract

- Unary: `POST /api/<domain>/<method>` with a `client-request` carrying the
  payload wrapped in `args`; the answer is a `server-response`. A business
  failure is HTTP 200 with `result.ok == false` and a machine-readable code.
- Events: downlink-only WebSocket `/api/remote.mux` (the only downlink). The
  client opens three logical streams on one socket: `workspace/follow`
  (workspace roster and archive set), `session/control` (host-wide Session
  projection baseline and live `title` updates), and `$events` (forwarded Host
  events and pending interactive waterfalls). `/api/events.host` is not a host
  route; the client does not dial it.
- Interactive requests (`approval/request`, `user-questions/request`) arrive
  as waterfalls on `$events`; the host's page answers them through
  `$events/result`, and the shell folds them into pending state for its
  notifications without answering.
- Session rows come from `session/list`; a completed turn's outcome and reply
  preview come from one `session/page` read. The host's page calls everything
  else for itself.

## Connection Lifecycle

Connected means the mux socket opened and the `$events` stream delivered its
`ready` frame carrying `host.home`. A generation that closes first or misses
its 30 s deadline fails; a `ready` without `host.home` fails loud. Loss retries
with exponential backoff: 500 ms base, factor 2, cap 10 s. A new generation
re-pulls `session/list`, replays buffered frames, and re-establishes the
streams. While a running or user-waiting root session exists, the shell starts
a foreground service (`specialUse` on API 34+, `dataSync` below) with a
partial wake lock so Android's cached-process freeze cannot kill the mux; it
stops 30 s after the last session settles. The settings surface can request
the battery-optimization exemption in one tap.

## Roster and Notification Folding

Raw wire facts fold into neutral domain values: each `SessionSummary` carries
id, title, workspace context, parent, archived/blank/running/completed,
pending interaction and `updatedAt`. `NotificationDetector` diffs successive
snapshots: a running→idle edge on a root session emits a completion event
(reply preview attached from the `session/page` probe when the turn landed),
a new approval or question emits a pending-interaction event, and one
declarative work-row decision per session drives the ongoing notification.
The first snapshot seeds the baseline and emits nothing. Archived sessions and
subagent children are never notification subjects.

## UI

One WebView per enabled host on one horizontal strip at exactly the viewport
width, so switching translates the strip and never resizes a page. `2c`: the
drawer floats over the page (96 px high) instead of pushing it, so opening it
writes no layout to any WebView. A 32×4 grabber opens it; 108×64 host bubbles
and a 40 px settings orb live inside. `HostPoolPolicy.maxLive` defaults to 3:
beyond that the least-recently-used page is released and reloads from its URL
when next selected, and the active host is never evicted. Settings, the host
editor (form sheet) and the error-log viewer are native screens that draw their
own header; there is no host bar, no bottom navigation, and no Material 3 port.
The host's page owns its pixels and its navigation state. Notifications do not
ride the page: each enabled host's snapshot folds through
`NotificationCoordinator`; the result is a system notification, an ongoing work
row, or a foreground toast. There is no JavaScript bridge. A tap brings the app
forward on the host that posted it.

## Security and Deployment

- `/api` trust is reachability-only, not authentication. A deployment that
  wants authentication uses `dsh-go-gateway`; the client performs none.
- Cleartext HTTP is permitted only for the loopback/emulator routes the app's
  own default uses (`127.0.0.1`, `localhost`, `10.0.2.2`) through the committed
  network security config; every other host must be HTTPS.
- A host may opt in, per host, to an exact-host TLS client that accepts an
  internal-CA or self-signed certificate. There is no global bypass.
- Production requires TLS termination in front of the backend.

## Testing

Vitest with the `vitest-native` React Native engine and RNTL: unit tests for
the pure domain, component tests for the real shell/screens, adapter fixture
tests through the real decoders. Kotlin JUnit covers the native module's value
types. CI runs the Python doc gates, the Node code gates and an Android
`compileDebugKotlin` job; the release pipeline re-runs
`pnpm --dir mobile run test` before signing. Policy:
[docs/testing.md](testing.md).

## Known Limitations

- **No bridge, so a notification is not a deep link.** A tap brings the app
  forward on the host that posted it; the page's navigation state stays private.
- **The pool caps warm pages at three.** A fourth host reloads when selected,
  and each live page costs roughly 100–200 MB.
- **Cookies ignore ports.** Two hosts on one domain at different ports share
  storage; a path-mounted single-origin gateway is not safe.
- **The page keeps the whole viewport.** The shell's chrome respects
  safe-area insets, the host's page owns its own edge handling.
- **Notification coverage is roster-shaped.** A finished turn arms from the
  `api-session/status` edge and reconciles on the reconnect pull; a pending
  approval or question notifies from the pending map.
- **iOS is a developer target.** The native modules have iOS
  implementations, but the release channel and the container APK checks are
  Android-only, and iOS pauses background network work.

## Wire Coverage

`declared = 5` unary routes (`session/list`, `session/page`,
`settings/describe`, `settings/mutate`, `$events/result` — the last declared
for the page/interaction surface and called by no adapter module),
`upstream = 184`,
`identical = 5`, `missing = 179`, `client-only = 0`; `streams-declared = 3`
(`workspace/follow`, `session/control`, `$events`), `streams-upstream = 22`
(21 `@Remote({ mode: 'stream' })` registrations plus the Gateway constant).
The machine-readable block and its per-kind accounting are
[spec.md §4.6](spec.md#46-wire-coverage); `scripts/verify_wire_pin.py` derives
both sides and fails any drift.
