package ing.multihost.familymanager.alerts

/**
 * Dependency-free deterministic smoke entry point. Compile with DirectCore.kt using kotlinc,
 * then run the resulting jar; it throws on any scheduling/merge regression.
 */
fun main() {
  val binding = "a".repeat(64)
  val consent = DirectConsent(1, 2, binding, mapOf("calendar" to 10_000L))
  val snapshot = DirectSnapshot(
    1,
    2,
    binding,
    10_000,
    100_000,
    setOf("calendar"),
    listOf(
      DirectAlert("old", "calendar", 9_999, 15_000),
      DirectAlert("due", "calendar", 10_000, 15_000),
      DirectAlert("z-next", "calendar", 10_001, 15_000),
      DirectAlert("a-next", "calendar", 10_001, 15_000),
    ),
  )
  val first = DirectPlanner.reconcile(10_000, consent, snapshot, emptyList(), emptySet())
  check(first.alerts.map { it.key } == listOf("due", "a-next", "z-next"))
  check(first.dueNow.map { it.key } == listOf("due"))
  check(first.nextAlarmMs == 10_001L)
  val second = DirectPlanner.reconcile(
    10_000,
    consent,
    snapshot,
    listOf(DisplayedAlert("due", DirectPlanner.stableNotificationId("due"), 15_000)),
    emptySet(),
  )
  check(second.dueNow.isEmpty())
  check(second.nextAlarmMs == 10_001L)
  val third = DirectPlanner.reconcile(
    10_001,
    consent,
    snapshot,
    listOf(DisplayedAlert("due", DirectPlanner.stableNotificationId("due"), 15_000)),
    emptySet(),
  )
  check(third.dueNow.map { it.key } == listOf("a-next", "z-next"))
  println("DirectPlanner CLI: OK")
}
