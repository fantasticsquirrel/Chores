package ing.multihost.familymanager.alerts

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class DirectAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != DirectCoordinator.ACTION_ALARM) return
    DirectCoordinator.get(context).onAlarm()
    DirectWake.request(context)
  }
}

class DirectLifecycleReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED,
      -> {
        DirectCoordinator.get(context).rearm()
        DirectWake.request(context)
      }
    }
  }
}

class DirectNotificationReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val key = intent.getStringExtra(DirectCoordinator.EXTRA_ALERT_KEY) ?: return
    when (intent.action) {
      DirectCoordinator.ACTION_DISMISS -> DirectCoordinator.get(context).notificationDismissed(key)
    }
  }
}
