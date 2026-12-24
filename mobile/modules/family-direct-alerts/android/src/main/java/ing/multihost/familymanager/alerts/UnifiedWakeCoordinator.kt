package ing.multihost.familymanager.alerts

import android.content.Context
import expo.modules.kotlin.exception.CodedException
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal class UnifiedWakeException : CodedException("ERR_UNIFIED_WAKE", "Fast wake is unavailable.", null)

internal object UnifiedWakeEvents {
  @Volatile var registrationListener: ((Map<String, Any>) -> Unit)? = null
}

internal class UnifiedWakeCoordinator private constructor(context: Context) {
  private val applicationContext = context.applicationContext
  private val store = UnifiedWakeStateStore(applicationContext)
  private val lock = Any()
  private var state = store.read()
  private var waiter: CompletableFuture<UnifiedWakeRegistration>? = null

  fun status(): Map<String, Any?> = synchronized(lock) {
    invalidateIfStaleLocked()
    mapOf("supported" to hasNtfyDistributor(), "active" to (state.confirmed && state.registration != null), "binding" to state.binding)
  }

  fun pendingRegistration(): Map<String, Any>? = synchronized(lock) {
    invalidateIfStaleLocked()
    state.registration?.takeUnless { state.confirmed }?.asMap()
  }

  fun enable(origin: String): Map<String, Any> {
    if (!UnifiedWakePolicy.validOrigin(origin) || !hasNtfyDistributor()) throw UnifiedWakeException()
    if (!DirectCoordinator.get(applicationContext).isActiveAndPermitted()) {
      retireForDirectChange()
      throw UnifiedWakeException()
    }
    val consent = currentConsent() ?: throw UnifiedWakeException()
    val modules = consent.moduleEnabledAt.keys.filter { it == "calendar" || it == "chores" }.sorted()
    if (modules.isEmpty()) throw UnifiedWakeException()
    val operation = synchronized(lock) {
      invalidateIfStaleLocked()
      state.registration?.takeIf { state.binding == consent.binding && state.origin == origin && currentStateMatchesConsent(state, consent) }
        ?.let { return it.asMap() }
      unregisterLocked()
      val generation = state.generation + 1
      val instance = "family-direct-wake-${consent.binding}"
      state = UnifiedWakeState(generation, consent.userId, consent.householdId, consent.binding, origin, instance, modules)
      store.write(state)
      val future = CompletableFuture<UnifiedWakeRegistration>()
      waiter = future
      Triple(generation, instance, future)
    }
    try {
      UnifiedPush.saveDistributor(applicationContext, NTFY_PACKAGE)
      UnifiedPush.register(applicationContext, operation.second, null, null)
      return operation.third.get(REGISTRATION_TIMEOUT_SECONDS, TimeUnit.SECONDS).asMap()
    } catch (_: Exception) {
      synchronized(lock) { if (state.generation == operation.first) unregisterLocked() }
      throw UnifiedWakeException()
    } finally {
      synchronized(lock) { if (waiter === operation.third) waiter = null }
    }
  }

  fun confirm(endpoint: String, binding: String) = synchronized(lock) {
    invalidateIfStaleLocked()
    val registration = state.registration
    if (registration == null || registration.endpoint != endpoint || registration.binding != binding) throw UnifiedWakeException()
    state = state.copy(confirmed = true)
    store.write(state)
  }

  fun disable() = synchronized(lock) { unregisterLocked() }

  /** Called by the direct-alert owner while its lock is held; this path never calls back into it. */
  fun retireForDirectChange() = synchronized(lock) {
    if (state.binding != null || state.instance != null || state.registration != null) unregisterLocked()
  }

  fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    if (!DirectCoordinator.get(applicationContext).isActiveAndPermitted()) {
      retireForDirectChange()
      return
    }
    val keys = endpoint.pubKeySet ?: return
    if (endpoint.temporary || keys.pubKey.isBlank() || keys.auth.isBlank()) return
    val registration = synchronized(lock) {
      invalidateIfStaleLocked()
      val origin = state.origin ?: return
      if (state.instance != instance || !UnifiedWakePolicy.endpointMatchesOrigin(endpoint.url, origin)) return
      val consent = currentConsent() ?: run { unregisterLocked(); return }
      if (!currentStateMatchesConsent(state, consent)) { unregisterLocked(); return }
      UnifiedWakeRegistration(endpoint.url, keys.pubKey, keys.auth, consent.binding, state.modules).also {
        state = state.copy(registration = it, confirmed = false)
        store.write(state)
        waiter?.complete(it)
      }
    }
    UnifiedWakeEvents.registrationListener?.invoke(registration.asMap())
  }

  fun onMessage(message: PushMessage, instance: String) {
    if (!DirectCoordinator.get(applicationContext).isActiveAndPermitted()) {
      retireForDirectChange()
      return
    }
    val accepted = synchronized(lock) {
      invalidateIfStaleLocked()
      val consent = currentConsent()
      val now = System.currentTimeMillis()
      val current = state.confirmed && state.instance == instance && consent != null && currentStateMatchesConsent(state, consent)
      if (!message.decrypted || !current || !message.content.contentEquals(UnifiedWakePolicy.WAKE_BYTES) ||
        (state.lastWakeMs > 0 && now - state.lastWakeMs < MIN_WAKE_INTERVAL_MS)
      ) false else {
        state = state.copy(lastWakeMs = now)
        store.write(state)
        true
      }
    }
    if (accepted) DirectWake.request(applicationContext)
  }

  fun onRegistrationLost(instance: String) = synchronized(lock) {
    if (state.instance == instance) unregisterLocked()
  }

  private fun currentConsent(): DirectConsent? = DirectStateStore(applicationContext).read().consent
  private fun currentStateMatchesConsent(value: UnifiedWakeState, consent: DirectConsent): Boolean =
    value.userId == consent.userId && value.householdId == consent.householdId && value.binding == consent.binding &&
      value.modules.isNotEmpty() && value.modules.all { it in consent.moduleEnabledAt }

  private fun invalidateIfStaleLocked() {
    if (state.binding == null) return
    val consent = currentConsent()
    if (consent == null || !currentStateMatchesConsent(state, consent)) unregisterLocked()
  }

  private fun unregisterLocked() {
    state.instance?.let { instance ->
      try { UnifiedPush.unregister(applicationContext, instance) } catch (_: Exception) { /* local revocation still wins */ }
    }
    waiter?.completeExceptionally(UnifiedWakeException())
    state = UnifiedWakeState(generation = state.generation + 1)
    store.clear()
  }

  private fun hasNtfyDistributor(): Boolean = try {
    UnifiedPush.getDistributors(applicationContext).any { it == NTFY_PACKAGE }
  } catch (_: Exception) { false }

  companion object {
    const val NTFY_PACKAGE = "io.heckel.ntfy"
    private const val REGISTRATION_TIMEOUT_SECONDS = 15L
    private const val MIN_WAKE_INTERVAL_MS = 30_000L
    private val instance = AtomicReference<UnifiedWakeCoordinator>()
    fun get(context: Context): UnifiedWakeCoordinator {
      instance.get()?.let { return it }
      val created = UnifiedWakeCoordinator(context)
      return if (instance.compareAndSet(null, created)) created else instance.get()!!
    }
  }
}
