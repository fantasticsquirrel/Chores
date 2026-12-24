package ing.multihost.familymanager.alerts

internal const val MAX_LEASE_MS = 24L * 60L * 60L * 1000L
internal const val MAX_CATCH_UP_MS = 24L * 60L * 60L * 1000L

internal data class DirectAlert(
  val key: String,
  val module: String,
  val dueMs: Long,
  val expiresMs: Long,
)

internal data class DirectSnapshot(
  val userId: Long,
  val householdId: Long,
  val binding: String,
  val nowMs: Long,
  val validUntilMs: Long,
  val enabled: Set<String>,
  val alerts: List<DirectAlert>,
)

internal data class DirectConsent(
  val userId: Long,
  val householdId: Long,
  val binding: String,
  val moduleEnabledAt: Map<String, Long>,
)

internal data class DisplayedAlert(
  val key: String,
  val notificationId: Int,
  val expiresMs: Long,
)

internal data class ReconcilePlan(
  val armedModules: Set<String>,
  val alerts: List<DirectAlert>,
  val cancel: Set<String>,
  val dueNow: List<DirectAlert>,
  val nextAlarmMs: Long?,
)

/** Pure, deterministic scheduling and merge rules shared by Android and JVM tests. */
internal object DirectPlanner {
  fun reconcile(
    nowMs: Long,
    consent: DirectConsent?,
    snapshot: DirectSnapshot?,
    displayed: Collection<DisplayedAlert>,
    dismissedKeys: Set<String>,
  ): ReconcilePlan {
    if (consent == null || snapshot == null || nowMs >= snapshot.validUntilMs ||
      consent.userId != snapshot.userId || consent.householdId != snapshot.householdId ||
      consent.binding != snapshot.binding
    ) {
      return ReconcilePlan(emptySet(), emptyList(), displayed.mapTo(mutableSetOf()) { it.key }, emptyList(), null)
    }

    val armed = consent.moduleEnabledAt.keys.intersect(snapshot.enabled)
    val eligible = snapshot.alerts.asSequence()
      .filter { it.module in armed }
      .filter { it.dueMs >= (consent.moduleEnabledAt[it.module] ?: Long.MAX_VALUE) }
      .filter { it.expiresMs > nowMs }
      .sortedWith(compareBy<DirectAlert> { it.dueMs }.thenBy { it.key })
      .distinctBy { it.key }
      .toList()
    val eligibleByKey = eligible.associateBy { it.key }
    val eligibleKeys = eligible.mapTo(mutableSetOf()) { it.key }
    val cancel = displayed.asSequence()
      .filter {
        val alert = eligibleByKey[it.key]
        alert == null || alert.dueMs > nowMs
      }
      .mapTo(mutableSetOf()) { it.key }
    val alreadyDisplayed = displayed.asSequence()
      .filter { it.key !in cancel }
      .mapTo(mutableSetOf()) { it.key }
    val due = eligible.filter {
      it.dueMs <= nowMs && it.key !in alreadyDisplayed && it.key !in dismissedKeys
    }
    val nextDue = eligible.asSequence()
      .filter { it.dueMs > nowMs && it.key !in alreadyDisplayed && it.key !in dismissedKeys }
      .minOfOrNull { it.dueMs }
    val nextExpiry = displayed.asSequence()
      .filter { it.key in eligibleKeys && it.key !in cancel }
      .mapNotNull { eligibleByKey[it.key]?.expiresMs?.takeIf { expiresMs -> expiresMs > nowMs } }
      .minOrNull()
    // Lease expiry is itself a scheduling boundary: offline state must disarm promptly.
    val next = listOfNotNull(nextDue, nextExpiry, snapshot.validUntilMs.takeIf { it > nowMs }).minOrNull()
    return ReconcilePlan(armed, eligible, cancel, due, next)
  }

  fun stableNotificationId(key: String): Int {
    var hash = 0x45d9f3b
    for (character in key) hash = hash * 31 + character.code
    return hash and 0x7fffffff
  }
}
