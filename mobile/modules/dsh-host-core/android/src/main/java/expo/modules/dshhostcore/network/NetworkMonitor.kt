package expo.modules.dshhostcore.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Reports the default network becoming available, so the client reconnects the
 * mux WebSocket immediately instead of waiting out its backoff.
 *
 * `registerDefaultNetworkCallback` delivers `onAvailable` when the default
 * network returns or is replaced: a screen unlock that restores the transport,
 * a Wi-Fi/cellular handover, and a Doze exit all arrive here. Availability —
 * not `NET_CAPABILITY_VALIDATED` — is the trigger, because a dsh host on a
 * local network without internet access is reachable while Android still
 * reports that network unvalidated.
 *
 * Registration reports the network that is already the default as its first
 * `onAvailable`. That report is current state, not a return, so its network is
 * marked announced before registering; only a network that appears afterwards
 * is a real transition and emits.
 */
class NetworkMonitor(
  private val context: Context,
  private val onAvailable: (Map<String, Any?>) -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())

  /** Networks that already produced a hint, cleared when one is lost. */
  private val announced = mutableSetOf<Network>()

  private var callback: ConnectivityManager.NetworkCallback? = null

  private val manager: ConnectivityManager?
    get() = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  /** Starts reporting; a second call while running is a no-op. */
  fun start() {
    mainHandler.post {
      if (callback != null) return@post
      val connectivity = manager ?: return@post
      // The active network is current state, not a return.
      connectivity.activeNetwork?.let(announced::add)
      val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          mainHandler.post {
            if (!announced.add(network)) return@post
            onAvailable(mapOf(EVENT_AVAILABLE_AT to System.currentTimeMillis()))
          }
        }

        override fun onLost(network: Network) {
          mainHandler.post { announced.remove(network) }
        }
      }
      try {
        register(connectivity, networkCallback)
      } catch (_: Exception) {
        // SecurityException without ACCESS_NETWORK_STATE, and RuntimeException
        // from the per-uid callback limit, both mean the hint is unavailable:
        // the monitor stays inert rather than crashing the app.
        announced.clear()
        return@post
      }
      callback = networkCallback
    }
  }

  /** Stops reporting; safe when never started. */
  fun stop() {
    mainHandler.post {
      announced.clear()
      val registered = callback ?: return@post
      callback = null
      val connectivity = manager ?: return@post
      try {
        connectivity.unregisterNetworkCallback(registered)
      } catch (_: Exception) {
        // Already unregistered, or the system service is gone.
      }
    }
  }

  private fun register(
    connectivity: ConnectivityManager,
    networkCallback: ConnectivityManager.NetworkCallback,
  ) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      connectivity.registerDefaultNetworkCallback(networkCallback)
    } else {
      // registerDefaultNetworkCallback is API 24+; below it, match any
      // internet-capable network instead.
      connectivity.registerNetworkCallback(
        NetworkRequest.Builder()
          .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
          .build(),
        networkCallback,
      )
    }
  }

  companion object {
    /** When the hint fired, so a consumer can order it against its backoff. */
    const val EVENT_AVAILABLE_AT = "at"
  }
}
