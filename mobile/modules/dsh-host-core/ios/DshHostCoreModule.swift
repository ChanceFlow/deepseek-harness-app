import ExpoModulesCore

/**
 * `DshHostCore`: the native capabilities the DSH mobile shell needs and Expo
 * does not ship, in one local module.
 *
 * The surface mirrors `src/DshHostCore.types.ts` one-for-one and answers the
 * same names as the Android module, so app code never branches on the
 * platform. Nothing here reaches into app code; the module only answers calls
 * and emits six named events.
 *
 * Lifecycle: `OnCreate` installs the notification delegate and captures a
 * launch tap before JS asks, and `OnDestroy` releases the background task, the
 * sockets, the path monitor and telemetry. iOS has no `ApplicationExitInfo`
 * history and no battery-optimization switch, so those calls answer the empty
 * and `unsupported` shapes documented in the TypeScript types rather than
 * pretending to work.
 */
public class DshHostCoreModule: Module {
  private lazy var notifications = DshNotifications(emit: { [weak self] eventName, body in
    self?.sendEvent(eventName, body)
  })

  private lazy var keepAlive = DshKeepAlive()

  private lazy var networkMonitor = DshNetworkMonitor(onAvailable: { [weak self] in
    self?.sendEvent("onNetworkAvailable")
  })

  private lazy var trustedSockets = DshTrustedWebSockets(emit: { [weak self] eventName, body in
    self?.sendEvent(eventName, body)
  })

  private lazy var telemetry = DshTelemetry()

  public func definition() -> ModuleDefinition {
    Name("DshHostCore")

    Events(
      "onNotificationTarget",
      "onNetworkAvailable",
      "onTrustedWsOpen",
      "onTrustedWsMessage",
      "onTrustedWsError",
      "onTrustedWsClose"
    )

    OnCreate {
      // The delegate has to be installed as early as possible to receive a
      // cold-launch tap; the stored target is the fallback when the response
      // arrives before JS could listen.
      self.notifications.captureColdStartTarget()
    }

    OnDestroy {
      self.networkMonitor.stop()
      self.trustedSockets.closeAll()
      self.keepAlive.end()
      self.telemetry.shutdown()
    }

    // region Keep-alive

    AsyncFunction("startKeepAlive") { (_: KeepAliveCopyRecord) -> Bool in
      self.keepAlive.start()
    }
    .runOnQueue(.main)

    AsyncFunction("stopKeepAlive") {
      self.keepAlive.end()
    }
    .runOnQueue(.main)

    // endregion

    // region System notifications

    AsyncFunction("initializeNotifications") { (locale: NotificationLocaleRecord) -> [String: Any]? in
      self.notifications.initialize(locale: locale)
    }
    .runOnQueue(.main)

    AsyncFunction("updateNotificationLocale") { (locale: NotificationLocaleRecord) in
      self.notifications.updateLocale(locale: locale)
    }

    AsyncFunction("requestNotificationPermission") { (promise: Promise) in
      self.notifications.requestPermission(promise: promise)
    }
    .runOnQueue(.main)

    AsyncFunction("getNotificationChannelHealth") { (promise: Promise) in
      self.notifications.channelHealth(promise: promise)
    }

    AsyncFunction("openNotificationSettings") { (channelId: String?, promise: Promise) in
      self.notifications.openNotificationSettings(channelId: channelId, promise: promise)
    }
    .runOnQueue(.main)

    AsyncFunction("openAppSettings") { (promise: Promise) in
      self.notifications.openAppSettings(promise: promise)
    }
    .runOnQueue(.main)

    AsyncFunction("postNotification") { (request: NotificationPostRecord) in
      self.notifications.post(request: request)
    }

    AsyncFunction("showWorkNotification") { (request: WorkNotificationRecord) in
      self.notifications.showWork(request: request)
    }

    AsyncFunction("cancelWorkNotification") { (backendId: String, sessionId: String) in
      self.notifications.cancelWork(backendId: backendId, sessionId: sessionId)
    }

    AsyncFunction("cancelPendingNotification") { (backendId: String, sessionId: String) in
      self.notifications.cancelPending(backendId: backendId, sessionId: sessionId)
    }

    // endregion

    // region Network monitor

    AsyncFunction("startNetworkMonitor") {
      self.networkMonitor.start()
    }

    AsyncFunction("stopNetworkMonitor") {
      self.networkMonitor.stop()
    }

    // endregion

    // region Exit diagnostics

    AsyncFunction("getLastExitReasons") { () -> [[String: Any]] in
      // iOS keeps no per-process exit history; the caller records nothing.
      []
    }

    AsyncFunction("readExitTrace") { (_: Double, _: Double) -> String? in
      nil
    }

    // endregion

    // region Battery optimization

    AsyncFunction("getBatteryOptimizationStatus") { () -> String in
      // iOS has no per-app battery-optimization exemption switch.
      "unsupported"
    }

    AsyncFunction("requestIgnoreBatteryOptimizations") { () -> Bool in
      false
    }

    // endregion

    // region Trusted TLS HTTP and WebSocket

    AsyncFunction("trustedFetch") { (request: TrustedFetchRequestRecord) -> [String: Any] in
      try DshTrustedClient.fetch(request)
    }

    AsyncFunction("trustedWsOpen") { (request: TrustedWsOpenRecord) in
      try self.trustedSockets.open(request)
    }

    AsyncFunction("trustedWsSend") { (socketId: String, data: String) in
      try self.trustedSockets.send(socketId, data)
    }

    AsyncFunction("trustedWsClose") { (socketId: String, code: Int?, reason: String?) in
      self.trustedSockets.close(socketId, code: code, reason: reason)
    }

    // endregion

    // region Legacy migration

    AsyncFunction("readLegacyBackendsJson") { () -> String? in
      DshLegacyFiles.readBackendsJson()
    }

    // endregion

    // region Telemetry

    AsyncFunction("initializeTelemetry") { (config: TelemetryConfigRecord) in
      self.telemetry.initialize(config)
    }

    // Synchronous on purpose: the only work is building and enqueueing one
    // payload on the export queue.
    Function("recordTelemetryEvent") {
      (name: String, level: String, message: String, attrs: [String: Any]?) in
      self.telemetry.record(
        name: name,
        level: level,
        message: message,
        attributes: attrs ?? [:]
      )
    }

    // endregion
  }
}
