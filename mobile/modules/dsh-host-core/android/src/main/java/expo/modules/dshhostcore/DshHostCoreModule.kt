package expo.modules.dshhostcore

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import expo.modules.dshhostcore.battery.BatteryOptimization
import expo.modules.dshhostcore.diagnostics.ExitReasons
import expo.modules.dshhostcore.keepalive.DshKeepAliveService
import expo.modules.dshhostcore.keepalive.KeepAliveContent
import expo.modules.dshhostcore.legacy.LegacyBackendsJson
import expo.modules.dshhostcore.network.NetworkMonitor
import expo.modules.dshhostcore.notifications.ChannelCopy
import expo.modules.dshhostcore.notifications.DshNotifications
import expo.modules.dshhostcore.notifications.PostRequest
import expo.modules.dshhostcore.notifications.WorkRequest
import expo.modules.dshhostcore.telemetry.DshTelemetry
import expo.modules.dshhostcore.telemetry.TelemetrySettings
import expo.modules.dshhostcore.tls.TrustedFetchRequestModel
import expo.modules.dshhostcore.tls.TrustedHttpClient
import expo.modules.dshhostcore.tls.TrustedWebSockets
import expo.modules.dshhostcore.tls.TrustedWsOpenRequestModel
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `DshHostCore`: the native capabilities the DSH mobile shell needs and Expo
 * does not ship, in one local module.
 *
 * The surface is deliberately small and typed (`src/DshHostCore.types.ts`
 * mirrors it one-for-one): keep-alive, notifications, network hints, exit
 * diagnostics, the battery exemption, the per-host trusted TLS client, the
 * legacy `backends.json` read, and the OTLP bridge. Nothing here reaches into
 * app code; the module only answers calls and emits six named events.
 *
 * Lifecycle: `OnCreate` captures a notification-tap launch target before JS
 * asks, `OnNewIntent` routes warm taps, `OnActivityEntersForeground` catches
 * the launch target when the first resume is the earliest moment the activity
 * exists, and `OnDestroy` releases the service, sockets, monitor and telemetry
 * worker so a reloaded JS runtime starts from a clean process state.
 *
 * `startKeepAlive` is the only method that rejects by contract (`start_refused`
 * when Android refuses a background foreground-service start). Everything else
 * resolves, because a notification or a diagnostic row must never break the
 * chat surface that triggered it.
 */
class DshHostCoreModule : Module() {
  private val notifications: DshNotifications by lazy {
    DshNotifications(
      context = appContext.applicationContext,
      activityProvider = { appContext.currentActivity },
      emit = { eventName, payload -> sendEvent(eventName, payload) },
    )
  }

  private val networkMonitor: NetworkMonitor by lazy {
    NetworkMonitor(appContext.applicationContext) { payload ->
      sendEvent("onNetworkAvailable", payload)
    }
  }

  private val trustedHttp: TrustedHttpClient by lazy { TrustedHttpClient() }

  private val trustedSockets: TrustedWebSockets by lazy {
    TrustedWebSockets(trustedHttp) { eventName, payload -> sendEvent(eventName, payload) }
  }

  private val telemetry: DshTelemetry by lazy { DshTelemetry() }

  override fun definition() = ModuleDefinition {
    Name("DshHostCore")

    Events(
      DshNotifications.EVENT_TARGET,
      EVENT_NETWORK_AVAILABLE,
      TrustedWebSockets.EVENT_OPEN,
      TrustedWebSockets.EVENT_MESSAGE,
      TrustedWebSockets.EVENT_ERROR,
      TrustedWebSockets.EVENT_CLOSE,
    )

    OnCreate {
      // The launch intent is available now; waiting for the first JS call can
      // lose it to a null activity, and a cold-start tap is a one-shot fact.
      notifications.captureColdStartTarget()
    }

    OnActivityEntersForeground {
      notifications.captureColdStartTarget()
    }

    OnNewIntent { intent: Intent ->
      notifications.handleNewIntent(intent)
    }

    OnDestroy {
      networkMonitor.stop()
      trustedSockets.closeAll()
      DshKeepAliveService.stop(appContext.applicationContext)
      telemetry.shutdown()
    }

    // region Keep-alive

    AsyncFunction("startKeepAlive") { copy: KeepAliveCopyRecord ->
      val content = KeepAliveContent(
        title = copy.title,
        text = copy.text,
        channelName = copy.channelName.ifBlank { copy.title.ifBlank { "DSH" } },
        channelDescription = copy.channelDescription.ifBlank { copy.text },
      )
      try {
        DshKeepAliveService.start(appContext.applicationContext, content)
        true
      } catch (error: Exception) {
        // Android 12+ refuses a foreground-service start from the background;
        // a missing manifest permission refuses it too. Both are refusals the
        // caller reports, neither may crash the process.
        throw KeepAliveRefusedException(
          error.message ?: "the foreground service start was refused",
        )
      }
    }

    AsyncFunction("stopKeepAlive") {
      DshKeepAliveService.stop(appContext.applicationContext)
    }

    // endregion

    // region System notifications

    AsyncFunction("initializeNotifications") { locale: NotificationLocaleRecord ->
      notifications.initialize(locale.toChannelCopy())
    }

    AsyncFunction("updateNotificationLocale") { locale: NotificationLocaleRecord ->
      notifications.updateLocale(locale.toChannelCopy())
    }

    AsyncFunction("requestNotificationPermission") { promise: Promise ->
      requestNotificationPermission(promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getNotificationChannelHealth") {
      val health = notifications.channelHealth()
      mapOf<String, Any?>(
        "appEnabled" to health.appEnabled,
        "replies" to health.replies,
        "attention" to health.attention,
      )
    }

    AsyncFunction("openNotificationSettings") { channelId: String? ->
      notifications.openNotificationSettings(channelId)
    }

    AsyncFunction("openAppSettings") {
      notifications.openAppSettings()
    }

    AsyncFunction("postNotification") { request: NotificationPostRecord ->
      notifications.post(
        PostRequest(
          kind = requireNotificationKind(request.kind),
          backendId = requireText(request.backendId, "backendId"),
          sessionId = requireText(request.sessionId, "sessionId"),
          title = request.title,
          body = request.body,
        ),
      )
    }

    AsyncFunction("showWorkNotification") { request: WorkNotificationRecord ->
      notifications.showWork(
        WorkRequest(
          backendId = requireText(request.backendId, "backendId"),
          sessionId = requireText(request.sessionId, "sessionId"),
          title = request.title,
          body = request.body,
          state = requireWorkState(request.state),
        ),
      )
    }

    AsyncFunction("cancelWorkNotification") { backendId: String, sessionId: String ->
      notifications.cancelWork(backendId, sessionId)
    }

    AsyncFunction("cancelPendingNotification") { backendId: String, sessionId: String ->
      notifications.cancelPending(backendId, sessionId)
    }

    // endregion

    // region Network monitor

    AsyncFunction("startNetworkMonitor") {
      networkMonitor.start()
    }

    AsyncFunction("stopNetworkMonitor") {
      networkMonitor.stop()
    }

    // endregion

    // region Exit diagnostics

    AsyncFunction("getLastExitReasons") {
      ExitReasons.lastReasons(appContext.applicationContext)
    }

    AsyncFunction("readExitTrace") { timestampMs: Double, pid: Double ->
      ExitReasons.readTrace(appContext.applicationContext, timestampMs.toLong(), pid.toInt())
    }

    // endregion

    // region Battery optimization

    AsyncFunction("getBatteryOptimizationStatus") {
      BatteryOptimization.status(appContext.applicationContext)
    }

    AsyncFunction("requestIgnoreBatteryOptimizations") {
      BatteryOptimization.request(appContext.applicationContext)
    }

    // endregion

    // region Trusted TLS HTTP and WebSocket

    AsyncFunction("trustedFetch") { request: TrustedFetchRequestRecord ->
      val response = trustedHttp.fetch(
        TrustedFetchRequestModel(
          url = request.url,
          method = request.method,
          headers = request.headers.orEmpty(),
          body = request.body,
          trustedHost = request.trustedHost,
          timeoutMs = request.timeoutMs?.toLong(),
        ),
      )
      mapOf<String, Any?>(
        "status" to response.status,
        "headers" to response.headers,
        "body" to response.body,
      )
    }

    AsyncFunction("trustedWsOpen") { request: TrustedWsOpenRecord ->
      trustedSockets.open(
        TrustedWsOpenRequestModel(
          socketId = request.socketId,
          url = request.url,
          trustedHost = request.trustedHost,
          headers = request.headers,
        ),
      )
    }

    AsyncFunction("trustedWsSend") { socketId: String, data: String ->
      trustedSockets.send(socketId, data)
    }

    AsyncFunction("trustedWsClose") { socketId: String, code: Int?, reason: String? ->
      trustedSockets.close(socketId, code, reason)
    }

    // endregion

    // region Legacy migration

    AsyncFunction("readLegacyBackendsJson") {
      LegacyBackendsJson.read(appContext.applicationContext)
    }

    // endregion

    // region Telemetry

    AsyncFunction("initializeTelemetry") { config: TelemetryConfigRecord ->
      telemetry.initialize(
        TelemetrySettings(
          enabled = config.enabled,
          endpoint = config.endpoint,
          serviceName = config.serviceName,
          serviceVersion = config.serviceVersion,
          commit = config.commit,
          repo = config.repo,
          buildNumber = config.buildNumber,
        ),
      )
    }

    // Synchronous on purpose: the caller must not pay a promise, and a record
    // is only enqueued on the export worker.
    Function("recordTelemetryEvent") {
      name: String, level: String, message: String, attrs: Map<String, Any?>? ->
      telemetry.record(name, level, message, attrs)
    }

    // endregion
  }

  /**
   * Asks for `POST_NOTIFICATIONS` once and answers the post-ask state.
   *
   * Below API 33 there is no runtime permission, so the app switch is the
   * truth. An already-granted permission resolves true without a dialog
   * (Android stops showing it after a couple of declines, and the settings
   * page is the documented way back).
   */
  private fun requestNotificationPermission(promise: Promise) {
    val context = appContext.applicationContext
    val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      promise.resolve(enabled)
      return
    }
    val granted = ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.POST_NOTIFICATIONS,
    ) == PackageManager.PERMISSION_GRANTED
    if (granted) {
      promise.resolve(true)
      return
    }
    val permissions = appContext.permissions
    if (permissions == null) {
      promise.resolve(false)
      return
    }
    try {
      permissions.askForPermissions(
        PermissionsResponseListener { result ->
          val status = result[Manifest.permission.POST_NOTIFICATIONS]?.status
          promise.resolve(status == PermissionsStatus.GRANTED)
        },
        Manifest.permission.POST_NOTIFICATIONS,
      )
    } catch (_: Exception) {
      // Another permission request is in flight, or there is no activity to
      // host the dialog; the honest answer is "not granted".
      promise.resolve(false)
    }
  }

  private fun requireText(value: String, field: String): String {
    if (value.isBlank()) {
      throw InvalidRequestException("$field is required.")
    }
    return value
  }

  private fun requireNotificationKind(kind: String): String = when (kind) {
    KIND_SELECTED_TURN_COMPLETE,
    KIND_OTHER_TURN_COMPLETE,
    KIND_TURN_FAILED,
    KIND_TURN_STOPPED,
    DshNotifications.KIND_APPROVAL,
    DshNotifications.KIND_PLAN_REVIEW -> kind

    else -> throw InvalidRequestException("Unsupported notification kind: $kind")
  }

  private fun requireWorkState(state: String): String = when (state) {
    DshNotifications.STATE_WORKING,
    DshNotifications.STATE_WAITING,
    DshNotifications.STATE_DONE -> state

    else -> throw InvalidRequestException("Unsupported work state: $state")
  }

  private fun NotificationLocaleRecord.toChannelCopy(): ChannelCopy = ChannelCopy(
    workingName = workingChannelName,
    workingDescription = workingChannelDescription,
    turnsName = turnsChannelName,
    turnsDescription = turnsChannelDescription,
    pendingName = pendingChannelName,
    pendingDescription = pendingChannelDescription,
  )

  companion object {
    /** The default network returned, was replaced, or was restored. */
    private const val EVENT_NETWORK_AVAILABLE = "onNetworkAvailable"

    private const val KIND_SELECTED_TURN_COMPLETE = "selectedTurnComplete"
    private const val KIND_OTHER_TURN_COMPLETE = "otherTurnComplete"
    private const val KIND_TURN_FAILED = "turnFailed"
    private const val KIND_TURN_STOPPED = "turnStopped"
  }
}

/** `startKeepAlive` was refused; the caller shows its own notice. */
private class KeepAliveRefusedException(message: String) :
  CodedException("start_refused", message, null)

/** A notification request named a kind or state this module does not post. */
private class InvalidRequestException(message: String) :
  CodedException("invalid_notification_request", message, null)
