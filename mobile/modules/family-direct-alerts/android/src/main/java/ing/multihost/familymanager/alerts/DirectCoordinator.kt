package ing.multihost.familymanager.alerts

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

internal class DirectInvalidInputException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_INVALID_INPUT",
  "Direct alerts configuration is invalid.",
  null,
)

internal class DirectNotPermittedException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_NOT_PERMITTED",
  "Notifications are not permitted.",
  null,
)

internal class DirectRevokedException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_REVOKED",
  "Direct alerts are not authorized.",
  null,
)

internal class DirectUnavailableException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_UNAVAILABLE",
  "Direct alerts are temporarily unavailable.",
  null,
)

internal class DirectDisabledException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_DISABLED",
  "Direct alerts are disabled.",
  null,
)

internal class DirectOperationCancelledException : expo.modules.kotlin.exception.CodedException(
  "ERR_DIRECT_CANCELLED",
  "Direct alerts operation was cancelled.",
  null,
)

internal class DirectCoordinator private constructor(context: Context) {
  private val applicationContext = context.applicationContext
  private val lock = Any()
  private val networkLock = ReentrantLock()
  private val store = DirectStateStore(applicationContext)
  private val notifications = requireNotNull(applicationContext.getSystemService(NotificationManager::class.java))
  private val alarms = requireNotNull(applicationContext.getSystemService(AlarmManager::class.java))
  private var state = store.read()

  fun createChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      notifications.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_DEFAULT).apply {
          description = "Private reminders from Family Manager"
          lockscreenVisibility = Notification.VISIBILITY_PRIVATE
          setShowBadge(true)
        },
      )
    }
  }

  fun status(): Map<String, Any?> {
    createChannel()
    return synchronized(lock) {
      val now = System.currentTimeMillis()
      reconcileLocked(now)
      statusLocked(now)
    }
  }

  fun enable(baseUrl: String, userId: Long, householdId: Long, binding: String, moduleKey: String): Map<String, Any?> {
    validateConfiguration(baseUrl, userId, householdId, binding, moduleKey)
    createChannel()
    if (!isPermitted()) throw DirectNotPermittedException()

    val generation = synchronized(lock) {
      val existing = state.consent
      if (existing != null && (existing.userId != userId || existing.householdId != householdId || existing.binding != binding)) {
        purgeLocked()
      }
      state.generation
    }
    return networkLock.withLock {
      synchronized(lock) { if (state.generation != generation) throw DirectOperationCancelledException() }
      val snapshot = fetchOrThrow(generation)
      if (snapshot.userId != userId || snapshot.householdId != householdId || snapshot.binding != binding || moduleKey !in snapshot.enabled) {
        synchronized(lock) { if (state.generation == generation) purgeLocked() }
        throw DirectRevokedException()
      }
      synchronized(lock) {
        if (state.generation != generation) throw DirectOperationCancelledException()
        if (!isPermitted()) throw DirectNotPermittedException()
        val existing = state.consent
        val enabledAt = existing?.moduleEnabledAt.orEmpty().filterKeys { it in snapshot.enabled }.toMutableMap()
        enabledAt.putIfAbsent(moduleKey, snapshot.nowMs)
        state = state.copy(
          consent = DirectConsent(userId, householdId, binding, enabledAt),
          snapshot = snapshot.copy(alerts = snapshot.alerts.filter { it.module in snapshot.enabled }),
          lastSyncMs = System.currentTimeMillis(),
        )
        store.write(state)
        reconcileLocked(System.currentTimeMillis())
        if (!schedulePeriodicJobLocked()) {
          purgeLocked()
          throw DirectUnavailableException()
        }
        statusLocked(System.currentTimeMillis())
      }
    }
  }

  fun sync(): Map<String, Any?> {
    createChannel()
    val operation = synchronized(lock) {
      val consent = state.consent ?: throw DirectDisabledException()
      state.generation to consent
    }
    return networkLock.withLock {
      synchronized(lock) {
        if (state.generation != operation.first || state.consent != operation.second) throw DirectOperationCancelledException()
      }
      val snapshot = fetchOrThrow(operation.first)
      if (snapshot.userId != operation.second.userId || snapshot.householdId != operation.second.householdId ||
        snapshot.binding != operation.second.binding
      ) {
        synchronized(lock) { if (state.generation == operation.first) purgeLocked() }
        throw DirectRevokedException()
      }
      synchronized(lock) {
        if (state.generation != operation.first || state.consent != operation.second) throw DirectOperationCancelledException()
        val consent = operation.second.copy(
          moduleEnabledAt = operation.second.moduleEnabledAt.filterKeys { it in snapshot.enabled },
        )
        state = state.copy(
          consent = consent,
          snapshot = snapshot.copy(alerts = snapshot.alerts.filter { it.module in snapshot.enabled }),
          lastSyncMs = System.currentTimeMillis(),
        )
        store.write(state)
        reconcileLocked(System.currentTimeMillis())
        if (!schedulePeriodicJobLocked()) throw DirectUnavailableException()
        statusLocked(System.currentTimeMillis())
      }
    }
  }

  /** Returns true only for a transient failure that JobScheduler should retry. */
  fun backgroundSync(): Boolean {
    return try {
      sync()
      false
    } catch (_: DirectUnavailableException) {
      synchronized(lock) { reconcileLocked(System.currentTimeMillis()) }
      true
    } catch (_: Exception) {
      false
    }
  }

  fun disable() = synchronized(lock) { purgeLocked() }

  fun hasConsent(): Boolean = synchronized(lock) { state.consent != null }

  fun isActiveAndPermitted(): Boolean = synchronized(lock) { state.consent != null && isPermitted() }

  fun takeOpened(): Boolean = synchronized(lock) {
    val now = System.currentTimeMillis()
    val valid = state.opened && state.consent != null && state.snapshot?.let {
      now < it.validUntilMs && it.userId == state.consent?.userId && it.householdId == state.consent?.householdId &&
        it.binding == state.consent?.binding
    } == true
    if (state.opened) {
      state = state.copy(opened = false)
      store.write(state)
    }
    valid
  }

  fun onAlarm() = synchronized(lock) { reconcileLocked(System.currentTimeMillis()) }

  fun rearm() = synchronized(lock) {
    createChannel()
    reconcileLocked(System.currentTimeMillis())
    if (state.consent != null) schedulePeriodicJobLocked()
  }

  fun notificationOpened(key: String): Boolean = synchronized(lock) {
    val now = System.currentTimeMillis()
    val consent = state.consent
    val snapshot = state.snapshot
    val shown = state.displayed[key] ?: return@synchronized false
    val alert = snapshot?.alerts?.firstOrNull { it.key == key }
    val valid = consent != null && snapshot != null && alert != null &&
      now < snapshot.validUntilMs && now < shown.expiresMs && now < alert.expiresMs && alert.dueMs <= now &&
      consent.userId == snapshot.userId && consent.householdId == snapshot.householdId && consent.binding == snapshot.binding &&
      alert.module in consent.moduleEnabledAt && alert.module in snapshot.enabled
    if (!valid) {
      cancelNotification(shown.notificationId)
      state = state.copy(displayed = state.displayed - key)
      store.write(state)
      reconcileLocked(now)
      return@synchronized false
    }
    cancelNotification(shown.notificationId)
    state = state.copy(
      opened = true,
      displayed = state.displayed - key,
      dismissedKeys = (state.dismissedKeys + key).sorted().takeLast(MAX_DISMISSED_KEYS).toSet(),
    )
    store.write(state)
    reconcileLocked(now)
    true
  }

  fun notificationDismissed(key: String) = synchronized(lock) {
    val shown = state.displayed[key] ?: return@synchronized
    cancelNotification(shown.notificationId)
    state = state.copy(
      displayed = state.displayed - key,
      dismissedKeys = (state.dismissedKeys + key).sorted().takeLast(MAX_DISMISSED_KEYS).toSet(),
    )
    store.write(state)
    reconcileLocked(System.currentTimeMillis())
  }

  private fun fetchOrThrow(generation: Long): DirectSnapshot {
    return try {
      DirectSnapshotClient.fetch()
    } catch (_: SnapshotFailure.Revoked) {
      synchronized(lock) { if (state.generation == generation) purgeLocked() }
      throw DirectRevokedException()
    } catch (_: SnapshotFailure.Transient) {
      synchronized(lock) {
        if (state.generation == generation) reconcileLocked(System.currentTimeMillis())
      }
      throw DirectUnavailableException()
    }
  }

  private fun statusLocked(nowMs: Long): Map<String, Any?> {
    val plan = DirectPlanner.reconcile(nowMs, state.consent, state.snapshot, state.displayed.values, state.dismissedKeys)
    val permitted = isPermitted()
    val snapshot = state.snapshot
    val leaseMatches = snapshot != null && state.consent?.let {
      it.userId == snapshot.userId && it.householdId == snapshot.householdId && it.binding == snapshot.binding
    } == true
    return mapOf(
      "binding" to state.consent?.binding,
      "modules" to if (permitted) plan.armedModules.sorted() else emptyList<String>(),
      "permitted" to permitted,
      "lastSyncMs" to state.lastSyncMs.toDouble(),
      "validUntilMs" to (if (leaseMatches) snapshot?.validUntilMs ?: 0L else 0L).toDouble(),
    )
  }

  private fun reconcileLocked(nowMs: Long) {
    var plan = DirectPlanner.reconcile(nowMs, state.consent, state.snapshot, state.displayed.values, state.dismissedKeys)
    if (state.consent == null || !isPermitted()) {
      retireUnifiedWakeLocked()
      state.displayed.values.forEach { cancelNotification(it.notificationId) }
      state = state.copy(displayed = emptyMap())
      store.write(state)
      cancelAlarmLocked()
      return
    }
    val displayed = state.displayed.toMutableMap()
    plan.cancel.forEach { key ->
      displayed.remove(key)?.let { cancelNotification(it.notificationId) }
    }
    plan.dueNow.forEach { alert ->
      val id = allocateNotificationId(alert.key, displayed.values)
      notifications.notify(NOTIFICATION_TAG, id, buildNotification(alert, id))
      displayed[alert.key] = DisplayedAlert(alert.key, id, alert.expiresMs)
    }
    state = state.copy(displayed = displayed)
    store.write(state)
    plan = DirectPlanner.reconcile(nowMs, state.consent, state.snapshot, state.displayed.values, state.dismissedKeys)
    scheduleAlarmLocked(plan.nextAlarmMs)
  }

  private fun buildNotification(alert: DirectAlert, notificationId: Int): Notification {
    val open = PendingIntent.getActivity(
      applicationContext,
      notificationId,
      Intent(applicationContext, DirectOpenActivity::class.java).putExtra(EXTRA_ALERT_KEY, alert.key),
      pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT),
    )
    val dismiss = notificationPendingIntent(ACTION_DISMISS, alert.key, notificationId xor 0x40000000)
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(applicationContext, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION") Notification.Builder(applicationContext)
    }
    return builder
      .setSmallIcon(R.drawable.family_direct_alert_icon)
      .setContentTitle("Family Manager")
      .setContentText("You have a new notification.")
      .setCategory(Notification.CATEGORY_REMINDER)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setLocalOnly(true)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setWhen(alert.dueMs)
      .setShowWhen(true)
      .setContentIntent(open)
      .setDeleteIntent(dismiss)
      .build()
  }

  private fun allocateNotificationId(key: String, displayed: Collection<DisplayedAlert>): Int {
    val used = displayed.associateBy { it.notificationId }
    var candidate = DirectPlanner.stableNotificationId(key)
    while (used[candidate]?.key?.let { it != key } == true) candidate = (candidate + 1) and 0x7fffffff
    return candidate
  }

  private fun cancelNotification(notificationId: Int) = notifications.cancel(NOTIFICATION_TAG, notificationId)

  private fun notificationPendingIntent(action: String, key: String, requestCode: Int): PendingIntent {
    val intent = Intent(applicationContext, DirectNotificationReceiver::class.java)
      .setAction(action)
      .putExtra(EXTRA_ALERT_KEY, key)
    return PendingIntent.getBroadcast(applicationContext, requestCode, intent, pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT))
  }

  private fun scheduleAlarmLocked(atMs: Long?) {
    cancelAlarmLocked()
    if (atMs == null || state.consent == null) return
    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMs.coerceAtLeast(System.currentTimeMillis() + 1_000), alarmPendingIntent())
  }

  private fun cancelAlarmLocked() = alarms.cancel(alarmPendingIntent())

  private fun alarmPendingIntent(): PendingIntent = PendingIntent.getBroadcast(
    applicationContext,
    ALARM_REQUEST_CODE,
    Intent(applicationContext, DirectAlarmReceiver::class.java).setAction(ACTION_ALARM),
    pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT),
  )

  private fun schedulePeriodicJobLocked(): Boolean = DirectJobs.schedulePeriodic(applicationContext)

  private fun purgeLocked() {
    val displayed = state.displayed.values.toList()
    state = DirectState(generation = state.generation + 1)
    store.clear()
    displayed.forEach { runCatching { cancelNotification(it.notificationId) } }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      runCatching {
        notifications.activeNotifications.filter { it.tag == NOTIFICATION_TAG }.forEach {
          notifications.cancel(it.tag, it.id)
        }
      }
    }
    runCatching { cancelAlarmLocked() }
    DirectJobs.cancelAll(applicationContext)
    retireUnifiedWakeLocked()
  }

  // Lock order is DirectCoordinator -> UnifiedWakeCoordinator. Unified wake callbacks release
  // their own lock before requesting direct work and never acquire this coordinator from retire.
  private fun retireUnifiedWakeLocked() {
    UnifiedWakeCoordinator.get(applicationContext).retireForDirectChange()
  }

  private fun isPermitted(): Boolean {
    if (Build.VERSION.SDK_INT >= 33 && applicationContext.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
      return false
    }
    if (!notifications.areNotificationsEnabled()) return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      notifications.getNotificationChannel(CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE
    } else true
  }

  private fun validateConfiguration(baseUrl: String, userId: Long, householdId: Long, binding: String, moduleKey: String) {
    try {
      DirectSnapshotClient.validateBaseUrl(baseUrl)
      require(userId > 0 && householdId > 0)
      require(Regex("^[0-9a-f]{64}$").matches(binding))
      require(Regex("^[a-z][a-z0-9-]{0,63}$").matches(moduleKey))
    } catch (_: IllegalArgumentException) {
      throw DirectInvalidInputException()
    }
  }

  companion object {
    const val CHANNEL_ID = "family_direct_alerts_v1"
    const val CHANNEL_NAME = "Family notifications"
    const val NOTIFICATION_TAG = "family-direct-alerts-v1"
    const val ACTION_ALARM = "ing.multihost.familymanager.alerts.ALARM"
    const val ACTION_DISMISS = "ing.multihost.familymanager.alerts.DISMISS"
    const val EXTRA_ALERT_KEY = "alert_key"
    private const val ALARM_REQUEST_CODE = 0x464441
    private const val MAX_DISMISSED_KEYS = 512
    private val instance = AtomicReference<DirectCoordinator>()

    fun get(context: Context): DirectCoordinator {
      instance.get()?.let { return it }
      val created = DirectCoordinator(context)
      return if (instance.compareAndSet(null, created)) created else instance.get()!!
    }

    private fun pendingIntentFlags(flags: Int): Int = flags or PendingIntent.FLAG_IMMUTABLE
  }
}
