/// Network-reconnect binder tests: one reconnect per hint window, listening is
/// idempotent, and a disposed binder stops listening (which is also the path
/// that unregisters the host's connectivity callback).
library;

import 'dart:async';

import 'package:app/platform/network_reconnect.dart';
import 'package:flutter_test/flutter_test.dart';

/// A window short enough to wait past inside a test, and long enough that a
/// burst of hints queued back to back is unambiguously inside it.
const Duration _window = Duration(milliseconds: 40);

void main() {
  test('a hint burst inside one window requests one reconnect', () async {
    final StreamController<void> hints = StreamController<void>.broadcast();
    var reconnects = 0;
    final binder = NetworkReconnectBinder(
      available: hints.stream,
      reconnectAll: () => reconnects += 1,
      window: _window,
    );

    binder.start();
    binder.start();
    expect(binder.isListening, isTrue);
    expect(reconnects, 0);

    // The field report's shape: several availability reports as one network
    // settles. Each used to tear down the generation the previous one had
    // just dialed.
    for (var i = 0; i < 4; i++) {
      hints.add(null);
      await pumpEventQueue();
    }
    expect(reconnects, 1, reason: 'a burst is one recovery, not four');

    // A loss that arrives after the window is a new recovery.
    await Future<void>.delayed(_window * 2);
    hints.add(null);
    await pumpEventQueue();
    expect(reconnects, 2, reason: 'the window only bounds one burst');

    binder.dispose();
    await pumpEventQueue();
    expect(binder.isListening, isFalse);

    hints.add(null);
    await pumpEventQueue();
    expect(reconnects, 2, reason: 'a disposed binder stops requesting');

    await hints.close();
  });

  test('a hint that arrives before start is dropped', () async {
    final StreamController<void> hints = StreamController<void>.broadcast();
    var reconnects = 0;
    final binder = NetworkReconnectBinder(
      available: hints.stream,
      reconnectAll: () => reconnects += 1,
      window: _window,
    );

    // The stream is not subscribed yet, so the hint cannot ask for anything.
    hints.add(null);
    await pumpEventQueue();
    expect(reconnects, 0);

    binder.start();
    hints.add(null);
    await pumpEventQueue();
    expect(reconnects, 1);

    binder.dispose();
    await hints.close();
  });

  test('dispose is safe to call twice', () async {
    final StreamController<void> hints = StreamController<void>.broadcast();
    final binder = NetworkReconnectBinder(
      available: hints.stream,
      reconnectAll: () {},
    );

    binder.start();
    binder.dispose();
    binder.dispose();

    expect(binder.isListening, isFalse);
    await hints.close();
  });
}
