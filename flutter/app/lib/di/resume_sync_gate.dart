/// Decides which app lifecycle transitions warrant a foreground re-sync.
///
/// A re-sync pulls every enabled backend's session roster — megabytes on a
/// warm host — and folds it on the UI isolate, so it belongs to the case it
/// exists for: the process was not visible, and sockets can have been
/// suspended or replaced without a TCP reset. Flutter reports `resumed`
/// several times in the first seconds of a launch (an `inactive` → `resumed`
/// flicker, an activity restart), and a connection that just reached
/// `connected` has already run its own resync; polling again on those
/// transitions only queues redundant roster reads.
library;

import 'package:flutter/widgets.dart' show AppLifecycleState;

/// Latches one app's foreground history and answers whether a transition
/// needs the roster re-polled.
///
/// The gate is a plain object with no clock and no I/O: one instance belongs
/// to one lifecycle subscription, and a test drives it with states alone.
final class ResumeSyncGate {
  /// Whether the app has been out of the foreground since the last sync.
  bool _leftForeground = false;

  /// Records [state] and reports whether it warrants a re-sync.
  ///
  /// Leaving the foreground — `paused`, `hidden` or `detached` — arms the
  /// latch and syncs nothing. The first `resumed` after it syncs once and
  /// clears the latch, so a later `inactive` → `resumed` flicker stays
  /// silent; an app that has never left the foreground (the launch state)
  /// reports false on every `resumed`, because the connection manager's own
  /// post-connect resync already reads the roster.
  bool shouldSync(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.paused:
      case AppLifecycleState.hidden:
      case AppLifecycleState.detached:
        _leftForeground = true;
        return false;
      case AppLifecycleState.resumed:
        if (!_leftForeground) return false;
        _leftForeground = false;
        return true;
      case AppLifecycleState.inactive:
        return false;
    }
  }
}
