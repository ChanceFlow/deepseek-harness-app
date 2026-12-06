package expo.modules.dshhostcore.telemetry

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/** The telemetry bootstrap the JS layer passes from `DebugTelemetry`. */
data class TelemetrySettings(
  val enabled: Boolean,
  val endpoint: String,
  val serviceName: String,
  val serviceVersion: String,
  val commit: String,
  val repo: String,
  val buildNumber: String,
)

/**
 * Native events exported over OTLP/HTTP, in the same shape the Dart client
 * reports.
 *
 * `enabled == false` initializes nothing: no client, no executor task, no
 * socket — a build with telemetry off sends zero network traffic, and
 * [record] returns before building a payload. When enabled, one daemon worker
 * serializes exports so a burst of native events never blocks the caller, and
 * every failure is swallowed: telemetry must never break the app or surface an
 * error into the UI.
 *
 * The endpoint is the collector's base URL (`http://10.0.2.2:4318`), and the
 * module appends the OTLP logs path the same way the Dart SDK does.
 */
class DshTelemetry {
  private class Active(
    val endpoint: HttpUrl,
    val client: OkHttpClient,
    val resource: Map<String, String>,
  )

  @Volatile
  private var active: Active? = null

  private val worker: ExecutorService by lazy {
    Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "dsh-otlp").apply { isDaemon = true }
    }
  }

  /** Applies [settings]; disabling drops any live exporter immediately. */
  fun initialize(settings: TelemetrySettings) {
    if (!settings.enabled) {
      active = null
      return
    }
    val endpoint = resolveEndpoint(settings.endpoint) ?: return
    val client = OkHttpClient.Builder()
      .connectTimeout(EXPORT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      .callTimeout(EXPORT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      .build()
    active = Active(
      endpoint = endpoint,
      client = client,
      resource = resourceAttributes(settings),
    )
  }

  /** Enqueues one log record; a no-op when telemetry is off or unreachable. */
  fun record(name: String, level: String, message: String, attributes: Map<String, Any?>?) {
    val snapshot = active ?: return
    val payload = OtlpJson.payload(
      resourceAttributes = snapshot.resource,
      body = message,
      severityNumber = OtlpJson.severityNumber(level),
      severityText = OtlpJson.severityText(level),
      eventName = name.trim().ifEmpty { null },
      attributes = attributes.orEmpty(),
      timeUnixNano = System.currentTimeMillis() * NANOS_PER_MILLI,
    )
    try {
      worker.execute { post(snapshot, payload) }
    } catch (_: RejectedExecutionException) {
      // The module was destroyed between the snapshot and the enqueue.
    }
  }

  /** Stops the exporter; later records are dropped. */
  fun shutdown() {
    active = null
    worker.shutdownNow()
  }

  private fun post(snapshot: Active, payload: String) {
    try {
      val request = Request.Builder()
        .url(snapshot.endpoint)
        .post(payload.toRequestBody(JSON_MEDIA_TYPE))
        .build()
      snapshot.client.newCall(request).execute().use { response -> response.close() }
    } catch (_: Throwable) {
      // Export is best-effort: a collector outage is not an app event.
    }
  }

  /** The collector's logs URL, or null when the endpoint is not a URL. */
  private fun resolveEndpoint(raw: String): HttpUrl? {
    val base = raw.trim().trimEnd('/')
    if (base.isEmpty()) return null
    val candidate = if (base.endsWith(LOGS_PATH)) base else base + LOGS_PATH
    return candidate.toHttpUrlOrNull()
  }

  /**
   * The resource keys the Dart client reports, so native and JS events land in
   * one service stream. Blank values are omitted rather than sent as "".
   */
  private fun resourceAttributes(settings: TelemetrySettings): Map<String, String> =
    linkedMapOf<String, String>().apply {
      settings.serviceName.takeIf { it.isNotBlank() }?.let { put("service.name", it) }
      settings.serviceVersion.takeIf { it.isNotBlank() }?.let { put("service.version", it) }
      put("deployment.environment", DEPLOYMENT_ENVIRONMENT)
      settings.buildNumber.takeIf { it.isNotBlank() }?.let { put("build.number", it) }
      put("device.platform", "android")
      settings.repo.takeIf { it.isNotBlank() }?.let { put("source.repo", it) }
      settings.commit.takeIf { it.isNotBlank() }?.let { put("source.commit", it) }
    }

  companion object {
    /** The OTLP/HTTP logs path appended to the collector's base URL. */
    const val LOGS_PATH = "/v1/logs"

    private const val DEPLOYMENT_ENVIRONMENT = "dev"
    private const val EXPORT_TIMEOUT_SECONDS = 10L
    private const val NANOS_PER_MILLI = 1_000_000L
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
  }
}
