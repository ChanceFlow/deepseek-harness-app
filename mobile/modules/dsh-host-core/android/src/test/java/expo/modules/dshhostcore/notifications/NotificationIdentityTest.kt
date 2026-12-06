package expo.modules.dshhostcore.notifications

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The notification identity is a cross-process and cross-client contract: the
 * Flutter client's `lib/notifications/notification_key.dart` hashed the same
 * keys, so a row it posted must be addressed by the same id here. The golden
 * values below are FNV-1a 32 reference vectors and the exact ids the Dart
 * implementation produces for the same sessions.
 */
class NotificationIdentityTest {
  @Test
  fun `tags name the session and give the pending row its own identity`() {
    assertEquals("host-a/session-1", NotificationIdentity.workingTag("host-a", "session-1"))
    assertEquals(
      "host-a/session-1/pending",
      NotificationIdentity.pendingTag("host-a", "session-1"),
    )
    assertNotEquals(
      NotificationIdentity.workingTag("host-a", "session-1"),
      NotificationIdentity.pendingTag("host-a", "session-1"),
    )
  }

  @Test
  fun `fnv1a matches the published 32-bit reference vectors`() {
    // Offset basis, "a" and "foobar" as published for FNV-1a 32, masked to the
    // positive int32 range the ids use.
    assertEquals(18652613, NotificationIdentity.fnv1a(""))
    assertEquals(1678518572, NotificationIdentity.fnv1a("a"))
    assertEquals(1067252072, NotificationIdentity.fnv1a("foobar"))
  }

  @Test
  fun `session ids are the masked hash of their tag`() {
    assertEquals(1406167220, NotificationIdentity.workingId("host-a", "session-1"))
    assertEquals(1925332344, NotificationIdentity.pendingId("host-a", "session-1"))
  }

  @Test
  fun `the two rows of one session never share an id`() {
    val keys = listOf(
      "host-a" to "session-1",
      "10.0.2.2:3080" to "s-42",
      "" to "",
      "—" to "会话-1",
    )
    for ((backendId, sessionId) in keys) {
      val working = NotificationIdentity.workingId(backendId, sessionId)
      val pending = NotificationIdentity.pendingId(backendId, sessionId)
      assertNotEquals(working, pending)
      assertTrue(working >= 0)
      assertTrue(pending >= 0)
    }
  }

  @Test
  fun `the hash reads UTF-8 bytes rather than UTF-16 code units`() {
    assertEquals(865261986, NotificationIdentity.fnv1a("—/会话-1"))
  }
}
