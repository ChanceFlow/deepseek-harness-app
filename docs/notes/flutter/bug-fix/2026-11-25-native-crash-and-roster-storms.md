# Agent Note: A native crash and a roster storm no longer stack on the UI isolate

Status: implemented

## Problem

Build `0.4.1-alpha.1672` (source `23104d0`) recorded a `process-exit:crash-native`
entry — `reason` 5, `status` 6 (`SIGABRT`) — for the app's own foreground
process 14.4 s after launch, and a `process-exit:other` warning for
`SwipeUpClean`. The crash carried no system trace: on Android 12+ a native
crash's trace stream is a protobuf tombstone, which
[DiagnosticsBridge.kt](../../../../flutter/app/android/app/src/main/kotlin/com/deepseek/harness/app/DiagnosticsBridge.kt)
rejects as binary, so the report could not name the aborting library.

The persisted operation ring named the work around it: the generation's own
resync, two further `decode session/list begin` passes per backend within
1.1 s (one at the launch's `resumed`, one at an `inactive` → `resumed`
flicker), a `session/list` exchange of 5,341,331 B that took 6,922 ms, and
seven `session/modelCatalog` exchanges inside 450 ms after each control
baseline. The pinned `cronet_http` 1.9.0 leaked a JNI global reference per
response chunk and never released a completed request
([dart-lang/http#1886](https://github.com/dart-lang/http/issues/1886),
[#1919](https://github.com/dart-lang/http/issues/1919),
[#2124](https://github.com/dart-lang/http/issues/2124)); the Android runtime
aborts the process when the 51,200-entry global-reference table fills, and each
leaked request pinned its body in the Java heap. The roster storms multiplied
that leak while the UI isolate decoded multi-megabyte lists.

## Decision

- **The engine carries the leak fixes.** `cronet_http` moves to `^1.10.2`:
  1.10.0 stops creating a reference per 10 KiB chunk, and 1.10.2 releases the
  request on completion. The resolution also picks up `jni` 1.2.1, which fixes
  the release-mode `UseAfterReleaseError` path.
- **One catalog read per generation, shared.** `_loadModelCatalog` returns the
  in-flight read to every later asker, and a catalog invalidation bumps an
  epoch so a read that was already in flight cannot refill the cache the
  invalidation just dropped, nor be shared with an asker that needs the surface
  the drop announced.
- **A session with no model observer starts no read.** `_notifySessionModels`
  answers a session only when its model stream exists. The shell renders the
  host's page and holds none, while a control baseline names `modelSelection`
  for every warm session.
- **One roster refresh at a time.** `refreshSessions` shares the read in
  flight, so the generation resync, a foreground return, a `turn/end` and a
  workspace increment join one transfer instead of starting one each.
- **Only an earned `resumed` re-syncs.** `ResumeSyncGate` arms on `paused`,
  `hidden` or `detached` and syncs on the next `resumed` only, so a launch and
  an `inactive` → `resumed` flicker — both already covered by the connection's
  post-connect resync — pull nothing.
- **One reconnect per settling window.** `NetworkReconnectBinder` drops
  availability hints inside a two-second window. Android reports several
  `onAvailable` callbacks as one network settles, and each hint tore down the
  generation the previous one had just dialed.
- **A task removal is deliberate.** `isAbnormalExit` treats `REASON_OTHER`
  carrying `SwipeUpClean` as a stop the user asked for, so the swipe no longer
  records a warning or shadows an older crash.

## Alternatives considered

- **Decode the tombstone protobuf.** That names the aborting library for the
  next report, but it changes diagnosis, not the reported crash; the leak fix
  is the correction and the tombstone reader stays a separate change.
- **Stay on 1.9.0 and serialise RPCs.** Serialising bounds how fast the table
  fills, not whether it fills; each request still leaks its reference.
- **Debounce the roster pull in the shell.** The triggers live in three layers
  (adapter resync, shell resume, adapter turn/end and workspace increments);
  one shared read in the seam they all call covers every one of them.
- **Let the exit trace store the tombstone undecoded.** The log is a bounded
  ring a user copies by hand; an opaque binary blob makes it larger and no more
  readable.

## Consequences

- The next `crash-native` still reports without a stack on Android 12+ until
  the tombstone reader lands; the operations ring and the reason vocabulary
  remain the on-device evidence.
- A user's swipe-out is no longer logged as an abnormal exit, so the newest
  abnormal record survives it.
- A reconnect burst costs one generation teardown instead of one per hint, and
  a roster change made while backgrounded still converges on the return that
  follows a real background gap.
- The adapter test suite pins the shared catalog read, the unobserved-session
  short circuit and the shared roster read; app tests pin the resume gate, the
  hint window and the task-removal classification
  ([harness_repository_integration_test.dart](../../../../flutter/packages/harness_adapter/test/harness_repository_integration_test.dart),
  [resume_sync_gate_test.dart](../../../../flutter/app/test/di/resume_sync_gate_test.dart),
  [network_reconnect_test.dart](../../../../flutter/app/test/platform/network_reconnect_test.dart),
  [exit_reasons_test.dart](../../../../flutter/app/test/logging/exit_reasons_test.dart)).
