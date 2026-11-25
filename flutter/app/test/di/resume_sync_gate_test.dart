/// The foreground-return gate: which lifecycle transitions re-poll the
/// roster, and which ones the connection manager already covers.
library;

import 'package:app/di/resume_sync_gate.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a launch never syncs: the connect resync owns the first roster', () {
    final gate = ResumeSyncGate();

    // Flutter reports these in the first seconds of a cold start.
    expect(gate.shouldSync(AppLifecycleState.inactive), isFalse);
    expect(gate.shouldSync(AppLifecycleState.resumed), isFalse);
    expect(gate.shouldSync(AppLifecycleState.inactive), isFalse);
    expect(gate.shouldSync(AppLifecycleState.resumed), isFalse);
  });

  test('the first resumed after leaving the foreground syncs once', () {
    final gate = ResumeSyncGate();

    expect(gate.shouldSync(AppLifecycleState.inactive), isFalse);
    expect(gate.shouldSync(AppLifecycleState.hidden), isFalse);
    expect(gate.shouldSync(AppLifecycleState.paused), isFalse);
    expect(gate.shouldSync(AppLifecycleState.hidden), isFalse);
    expect(gate.shouldSync(AppLifecycleState.inactive), isFalse);
    expect(gate.shouldSync(AppLifecycleState.resumed), isTrue);

    // The resume that follows is the same return to the foreground, not a
    // second one: a dialogs/activity flicker must not pull the roster again.
    expect(gate.shouldSync(AppLifecycleState.inactive), isFalse);
    expect(gate.shouldSync(AppLifecycleState.resumed), isFalse);
  });

  test('every later return arms the gate again', () {
    final gate = ResumeSyncGate();

    for (var visit = 1; visit <= 3; visit++) {
      expect(gate.shouldSync(AppLifecycleState.paused), isFalse);
      expect(
        gate.shouldSync(AppLifecycleState.resumed),
        isTrue,
        reason: 'visit $visit leaves and returns, so it syncs once',
      );
      expect(gate.shouldSync(AppLifecycleState.resumed), isFalse);
    }
  });

  test('a detached process arms the gate like a pause', () {
    final gate = ResumeSyncGate();

    expect(gate.shouldSync(AppLifecycleState.detached), isFalse);
    expect(gate.shouldSync(AppLifecycleState.resumed), isTrue);
  });
}
