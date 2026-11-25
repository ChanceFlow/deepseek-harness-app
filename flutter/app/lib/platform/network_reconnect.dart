/// Bridges the platform's network-availability hints to the live connection
/// generations.
///
/// A network loss starts the connection manager's exponential backoff, but
/// the device coming back online (screen unlock, Wi-Fi/cellular switch, Doze
/// exit) invalidates whatever that backoff assumed about reachability. This
/// binder turns each hint into one immediate reconnect request across every
/// enabled backend, so recovery does not wait out a delay that was chosen for
/// a network that no longer exists.
///
/// Deliberately decoupled from the manager type: it takes a plain stream and
/// a callback, so the policy is unit-testable without a real socket and the
/// DI layer owns which managers the callback reaches.
library;

import 'dart:async';

/// How long one reconnect suppresses the next.
///
/// Android delivers several `onAvailable` callbacks as a network settles — the
/// same default network re-reported, a validated one replacing an unvalidated
/// one, a handover — and `reconnectNow` tears the live generation down. A
/// burst therefore cancels the handshakes it just started and ends in the
/// stream-open timeout; one reconnect per window is the recovery the hint
/// exists for, and a socket that is still lost lands in the retry loop anyway.
const Duration kNetworkHintWindow = Duration(seconds: 2);

/// Connects one availability stream to one reconnect action.
class NetworkReconnectBinder {
  NetworkReconnectBinder({
    required this._available,
    required this._reconnectAll,
    this._window = kNetworkHintWindow,
  });

  final Stream<void> _available;
  final void Function() _reconnectAll;
  final Duration _window;

  StreamSubscription<void>? _subscription;
  Timer? _windowTimer;

  /// Whether the hint stream is currently subscribed.
  bool get isListening => _subscription != null;

  /// Starts listening; idempotent. A hint that arrives before [start] is
  /// dropped — the connect loop is still dialing its first generation then,
  /// and a reconnect request would be redundant.
  void start() {
    _subscription ??= _available.listen((_) => _hint());
  }

  /// Requests one reconnect, or drops the hint when the previous one is still
  /// inside its window. The window starts on the hint that acted, so the first
  /// report after a real loss still recovers without waiting.
  void _hint() {
    if (_windowTimer != null) return;
    _reconnectAll();
    _windowTimer = Timer(_window, () {
      _windowTimer = null;
    });
  }

  /// Stops listening and releases the host callback through the stream's
  /// cancel path. Safe to call twice.
  void dispose() {
    _windowTimer?.cancel();
    _windowTimer = null;
    unawaited(_subscription?.cancel());
    _subscription = null;
  }
}
