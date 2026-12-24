package ing.multihost.familymanager.alerts

import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** Receives only connector-decrypted wake constants; it never handles notification content. */
class UnifiedPushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) = UnifiedWakeCoordinator.get(applicationContext).onNewEndpoint(endpoint, instance)
  override fun onMessage(message: PushMessage, instance: String) = UnifiedWakeCoordinator.get(applicationContext).onMessage(message, instance)
  override fun onRegistrationFailed(reason: FailedReason, instance: String) = UnifiedWakeCoordinator.get(applicationContext).onRegistrationLost(instance)
  override fun onUnregistered(instance: String) = UnifiedWakeCoordinator.get(applicationContext).onRegistrationLost(instance)
}
