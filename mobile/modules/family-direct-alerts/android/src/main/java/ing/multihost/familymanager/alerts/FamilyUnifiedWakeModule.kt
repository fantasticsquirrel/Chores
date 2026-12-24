package ing.multihost.familymanager.alerts

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FamilyUnifiedWakeModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("FamilyUnifiedWake")
    Events("onRegistration")
    OnStartObserving("onRegistration") { UnifiedWakeEvents.registrationListener = { sendEvent("onRegistration", it) } }
    OnStopObserving("onRegistration") { UnifiedWakeEvents.registrationListener = null }
    OnDestroy { UnifiedWakeEvents.registrationListener = null }
    AsyncFunction("status") { UnifiedWakeCoordinator.get(context).status() }
    AsyncFunction("pendingRegistration") { UnifiedWakeCoordinator.get(context).pendingRegistration() }
    AsyncFunction("enable") { origin: String -> UnifiedWakeCoordinator.get(context).enable(origin) }
    AsyncFunction("confirm") { endpoint: String, binding: String -> UnifiedWakeCoordinator.get(context).confirm(endpoint, binding) }
    AsyncFunction("disable") { UnifiedWakeCoordinator.get(context).disable() }
  }
}
