package expo.modules.dshhostcore

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/*
 * Argument records of the `DshHostCore` module.
 *
 * Each one mirrors a TypeScript argument type in
 * `src/DshHostCore.types.ts`; fields are mutable with defaults because Expo
 * fills them by reflection and a missing key must not throw a conversion
 * error. Plain `Record` (rather than `@OptimizedRecord`) keeps the module's
 * compilation independent of the pika annotation processor.
 */

/** `startKeepAlive(copy)`. */
class KeepAliveCopyRecord : Record {
  @Field var title: String = ""
  @Field var text: String = ""
  @Field var channelName: String = ""
  @Field var channelDescription: String = ""
}

/** `initializeNotifications(locale)` and `updateNotificationLocale(locale)`. */
class NotificationLocaleRecord : Record {
  @Field var workingChannelName: String = ""
  @Field var workingChannelDescription: String = ""
  @Field var turnsChannelName: String = ""
  @Field var turnsChannelDescription: String = ""
  @Field var pendingChannelName: String = ""
  @Field var pendingChannelDescription: String = ""
}

/** `postNotification(request)`. */
class NotificationPostRecord : Record {
  @Field var kind: String = ""
  @Field var backendId: String = ""
  @Field var sessionId: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
}

/** `showWorkNotification(request)`. */
class WorkNotificationRecord : Record {
  @Field var backendId: String = ""
  @Field var sessionId: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
  @Field var state: String = ""
}

/** `trustedFetch(request)`. */
class TrustedFetchRequestRecord : Record {
  @Field var url: String = ""
  @Field var method: String = "GET"
  @Field var headers: Map<String, String>? = null
  @Field var body: String? = null
  @Field var trustedHost: String = ""
  @Field var timeoutMs: Double? = null
}

/** `trustedWsOpen(request)`. */
class TrustedWsOpenRecord : Record {
  @Field var socketId: String = ""
  @Field var url: String = ""
  @Field var trustedHost: String = ""
  @Field var headers: Map<String, String>? = null
}

/** `initializeTelemetry(config)`. */
class TelemetryConfigRecord : Record {
  @Field var enabled: Boolean = false
  @Field var endpoint: String = ""
  @Field var serviceName: String = ""
  @Field var serviceVersion: String = ""
  @Field var commit: String = ""
  @Field var repo: String = ""
  @Field var buildNumber: String = ""
}
