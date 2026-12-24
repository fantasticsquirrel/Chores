package ing.multihost.familymanager.alerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectPlannerTest {
  private val consent = DirectConsent(13, 7, "b".repeat(64), mapOf("chores" to 1_000L))

  @Test fun `first opt in excludes catch-up alerts older than server now`() {
    val snapshot = snapshot(alerts = listOf(alert("old", 999), alert("new", 1_001)))
    val plan = DirectPlanner.reconcile(1_000, consent, snapshot, emptyList(), emptySet())
    assertEquals(listOf("new"), plan.alerts.map { it.key })
  }

  @Test fun `merge deduplicates and never reposts displayed or dismissed alerts`() {
    val duplicate = alert("same", 1_000)
    val snapshot = snapshot(alerts = listOf(duplicate, duplicate, alert("dismissed", 1_000)))
    val displayed = listOf(DisplayedAlert("same", 42, 4_000))
    val plan = DirectPlanner.reconcile(1_500, consent, snapshot, displayed, setOf("dismissed"))
    assertEquals(listOf("dismissed", "same"), plan.alerts.map { it.key })
    assertTrue(plan.dueNow.isEmpty())
    assertTrue(plan.cancel.isEmpty())
  }

  @Test fun `obsolete and expired displayed notifications are cancelled`() {
    val displayed = listOf(DisplayedAlert("gone", 1, 4_000), DisplayedAlert("expired", 2, 900))
    val plan = DirectPlanner.reconcile(1_000, consent, snapshot(), displayed, emptySet())
    assertEquals(setOf("gone", "expired"), plan.cancel)
  }

  @Test fun `future alert is never posted early even inside the former batch window`() {
    val snapshot = snapshot(alerts = listOf(alert("later", 5_000), alert("first", 4_000), alert("exact", 1_010)))
    val beforeDue = DirectPlanner.reconcile(1_000, consent, snapshot, emptyList(), emptySet())
    assertTrue(beforeDue.dueNow.isEmpty())
    assertEquals(1_010L, beforeDue.nextAlarmMs)

    val exactlyDue = DirectPlanner.reconcile(1_010, consent, snapshot, emptyList(), emptySet())
    assertEquals(listOf("exact"), exactlyDue.dueNow.map { it.key })
    assertEquals(4_000L, exactlyDue.nextAlarmMs)
  }

  @Test fun `expired lease disarms modules and cancels all displayed notifications`() {
    val snapshot = snapshot(validUntilMs = 999, alerts = listOf(alert("x", 1_000)))
    val plan = DirectPlanner.reconcile(1_000, consent, snapshot, listOf(DisplayedAlert("x", 1, 2_000)), emptySet())
    assertTrue(plan.armedModules.isEmpty())
    assertEquals(setOf("x"), plan.cancel)
    assertNull(plan.nextAlarmMs)
  }

  @Test fun `displayed expiry is the next alarm when no future alert is pending`() {
    val snapshot = snapshot(alerts = listOf(alert("shown", 1_000)))
    val displayed = listOf(DisplayedAlert("shown", 1, 4_000))
    val plan = DirectPlanner.reconcile(1_500, consent, snapshot, displayed, emptySet())
    assertEquals(4_000L, plan.nextAlarmMs)
  }

  @Test fun `identity or binding replacement revokes rather than merging`() {
    val snapshot = snapshot(binding = "c".repeat(64), alerts = listOf(alert("x", 1_000)))
    val plan = DirectPlanner.reconcile(1_000, consent, snapshot, emptyList(), emptySet())
    assertTrue(plan.armedModules.isEmpty())
    assertFalse(plan.alerts.any())
  }

  @Test fun `offline snapshot remains usable only inside its lease and for its identity`() {
    val current = snapshot(validUntilMs = 2_000, alerts = listOf(alert("due", 1_000)))
    assertEquals(listOf("due"), DirectPlanner.reconcile(1_999, consent, current, emptyList(), emptySet()).dueNow.map { it.key })
    assertTrue(DirectPlanner.reconcile(2_000, consent, current, emptyList(), emptySet()).dueNow.isEmpty())

    val wrongActor = current.copy(userId = consent.userId + 1)
    val displayed = listOf(DisplayedAlert("due", 1, 3_000))
    assertEquals(setOf("due"), DirectPlanner.reconcile(1_500, consent, wrongActor, displayed, emptySet()).cancel)
  }

  @Test fun `module revocation and alert removal cancel displayed notifications`() {
    val displayed = listOf(DisplayedAlert("revoked", 1, 3_000), DisplayedAlert("removed", 2, 3_000))
    val revoked = DirectAlert("revoked", "calendar", 1_000, 3_000)
    val plan = DirectPlanner.reconcile(1_500, consent, snapshot(alerts = listOf(revoked)), displayed, emptySet())
    assertEquals(setOf("revoked", "removed"), plan.cancel)
    assertTrue(plan.dueNow.isEmpty())
  }

  @Test fun `snooze cancels the displayed copy and waits for the new due time`() {
    val snoozed = alert("same", 2_000)
    val displayed = listOf(DisplayedAlert("same", 1, 3_000))
    val plan = DirectPlanner.reconcile(1_500, consent, snapshot(alerts = listOf(snoozed)), displayed, emptySet())
    assertEquals(setOf("same"), plan.cancel)
    assertTrue(plan.dueNow.isEmpty())
    assertEquals(2_000L, plan.nextAlarmMs)
  }

  @Test fun `equal due alerts batch at due time in canonical key order`() {
    val alerts = listOf(alert("z", 2_000), alert("a", 2_000), alert("m", 2_000))
    val beforeDue = DirectPlanner.reconcile(1_999, consent, snapshot(alerts = alerts), emptyList(), emptySet())
    assertTrue(beforeDue.dueNow.isEmpty())
    assertEquals(2_000L, beforeDue.nextAlarmMs)

    val atDue = DirectPlanner.reconcile(2_000, consent, snapshot(alerts = alerts), emptyList(), emptySet())
    assertEquals(listOf("a", "m", "z"), atDue.dueNow.map { it.key })
  }

  @Test fun `preplanned to queued transition keeps one key at the earliest due`() {
    val preplanned = alert("same", 2_000)
    val queued = alert("same", 1_500)
    val plan = DirectPlanner.reconcile(1_500, consent, snapshot(alerts = listOf(preplanned, queued)), emptyList(), emptySet())
    assertEquals(listOf("same"), plan.alerts.map { it.key })
    assertEquals(1_500L, plan.alerts.single().dueMs)
    assertEquals(listOf("same"), plan.dueNow.map { it.key })
  }

  private fun alert(key: String, due: Long) = DirectAlert(key, "chores", due, due + 3_000)

  private fun snapshot(
    binding: String = "b".repeat(64),
    validUntilMs: Long = 100_000,
    alerts: List<DirectAlert> = emptyList(),
  ) = DirectSnapshot(13, 7, binding, 1_000, validUntilMs, setOf("chores"), alerts)
}
