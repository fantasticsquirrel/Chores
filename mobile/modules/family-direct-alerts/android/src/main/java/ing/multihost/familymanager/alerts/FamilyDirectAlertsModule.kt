package ing.multihost.familymanager.alerts

import android.content.Context
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FamilyDirectAlertsModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("FamilyDirectAlerts")

    OnCreate {
      runCatching { DirectCoordinator.get(context).rearm() }
    }

    AsyncFunction("status") {
      directCall { DirectCoordinator.get(context).status() }
    }

    AsyncFunction("enable") { baseUrl: String, userId: Double, householdId: Double, binding: String, moduleKey: String ->
      val user = strictId(userId)
      val household = strictId(householdId)
      directCall { DirectCoordinator.get(context).enable(baseUrl, user, household, binding, moduleKey) }
    }.runOnQueue(appContext.backgroundCoroutineScope)

    AsyncFunction("sync") {
      directCall { DirectCoordinator.get(context).sync() }
    }.runOnQueue(appContext.backgroundCoroutineScope)

    AsyncFunction("disable") {
      directCall { DirectCoordinator.get(context).disable() }
    }

    AsyncFunction("takeOpened") {
      directCall { DirectCoordinator.get(context).takeOpened() }
    }
  }

  private fun strictId(value: Double): Long {
    if (!value.isFinite() || value <= 0 || value % 1.0 != 0.0 || value > 9_007_199_254_740_991.0) {
      throw DirectInvalidInputException()
    }
    return value.toLong()
  }

  private inline fun <T> directCall(block: () -> T): T {
    return try {
      block()
    } catch (error: CodedException) {
      throw error
    } catch (_: Exception) {
      throw DirectUnavailableException()
    }
  }
}
