import ExpoModulesCore

/*
 * Argument records of the `DshHostCore` module.
 *
 * Each one mirrors a TypeScript argument type in
 * `src/DshHostCore.types.ts`; `@Field` defaults keep a missing key from
 * throwing a conversion error.
 */

struct KeepAliveCopyRecord: Record {
  @Field var title: String = ""
  @Field var text: String = ""
  @Field var channelName: String = ""
  @Field var channelDescription: String = ""
}

struct NotificationLocaleRecord: Record {
  @Field var workingChannelName: String = ""
  @Field var workingChannelDescription: String = ""
  @Field var turnsChannelName: String = ""
  @Field var turnsChannelDescription: String = ""
  @Field var pendingChannelName: String = ""
  @Field var pendingChannelDescription: String = ""
}

struct NotificationPostRecord: Record {
  @Field var kind: String = ""
  @Field var backendId: String = ""
  @Field var sessionId: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
}

struct WorkNotificationRecord: Record {
  @Field var backendId: String = ""
  @Field var sessionId: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
  @Field var state: String = ""
}

struct TrustedFetchRequestRecord: Record {
  @Field var url: String = ""
  @Field var method: String = "GET"
  @Field var headers: [String: String]?
  @Field var body: String?
  @Field var trustedHost: String = ""
  @Field var timeoutMs: Double?
}

struct TrustedWsOpenRecord: Record {
  @Field var socketId: String = ""
  @Field var url: String = ""
  @Field var trustedHost: String = ""
  @Field var headers: [String: String]?
}

struct TelemetryConfigRecord: Record {
  @Field var enabled: Bool = false
  @Field var endpoint: String = ""
  @Field var serviceName: String = ""
  @Field var serviceVersion: String = ""
  @Field var commit: String = ""
  @Field var repo: String = ""
  @Field var buildNumber: String = ""
}
