package ing.multihost.familymanager.alerts

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/** Private notification-tap bridge. Android launches this directly, never through a receiver. */
class DirectOpenActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val key = intent?.getStringExtra(DirectCoordinator.EXTRA_ALERT_KEY)
    val consumed = key != null && DirectCoordinator.get(applicationContext).notificationOpened(key)
    if (consumed) launchApplication()
    finish()
  }

  private fun launchApplication() {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
    val component = launch.component ?: return
    if (component.packageName != packageName || component.className == javaClass.name) return
    startActivity(
      Intent(launch)
        .setComponent(component)
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    )
  }
}
