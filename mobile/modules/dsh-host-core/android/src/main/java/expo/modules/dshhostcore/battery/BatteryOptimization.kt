package expo.modules.dshhostcore.battery

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/**
 * The Android battery-optimization exemption, as far as an app may observe and
 * request it.
 *
 * A foreground service keeps the process out of the cached state, but it does
 * not survive Doze or an OEM kill-list: for the mux connection to outlast the
 * screen going off, the device must put this app on the exemption list. The
 * state is readable through `PowerManager.isIgnoringBatteryOptimizations`; the
 * request is a system dialog that only resolves for a caller holding
 * `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`.
 */
object BatteryOptimization {
  /** The documented answer shape: no such switch on this platform/version. */
  const val UNSUPPORTED = "unsupported"

  /** The app is optimizable; Doze may cut the connection. */
  const val NOT_EXEMPT = "notExempt"

  /** The user exempted the app from battery optimization. */
  const val EXEMPT = "exempt"

  /** Whether the system currently exempts this app. */
  fun status(context: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return UNSUPPORTED
    val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
      ?: return UNSUPPORTED
    return if (power.isIgnoringBatteryOptimizations(context.packageName)) EXEMPT else NOT_EXEMPT
  }

  /**
   * Opens the "ignore battery optimizations" dialog and answers whether an
   * activity resolved and was started.
   *
   * The start is the authoritative probe: `resolveActivity` can answer null
   * for a handler that package-visibility filtering hides, and the system
   * gates this activity on the manifest permission — without it the activity
   * is filtered out and the start throws. Either way no dialog opened, so the
   * honest answer is false. `FLAG_ACTIVITY_NEW_TASK` is required because the
   * intent leaves the app's task even when started from an activity context.
   */
  @SuppressLint("BatteryLife")
  fun request(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return false
    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
      data = Uri.parse("package:${context.packageName}")
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    return try {
      context.startActivity(intent)
      true
    } catch (_: ActivityNotFoundException) {
      false
    } catch (_: SecurityException) {
      false
    }
  }
}
