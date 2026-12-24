package ing.multihost.familymanager.alerts

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal data class DirectState(
  val generation: Long = 0,
  val consent: DirectConsent? = null,
  val snapshot: DirectSnapshot? = null,
  val lastSyncMs: Long = 0,
  val displayed: Map<String, DisplayedAlert> = emptyMap(),
  val dismissedKeys: Set<String> = emptySet(),
  val opened: Boolean = false,
)

/** State is deliberately kept under noBackupFilesDir. It never contains a session cookie. */
internal class DirectStateStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "family-direct-alerts-v1.json"))

  fun read(): DirectState {
    if (!file.baseFile.exists()) return DirectState()
    return try {
      file.openRead().bufferedReader(Charsets.UTF_8).use { decode(JSONObject(it.readText())) }
    } catch (_: Exception) {
      file.delete()
      DirectState()
    }
  }

  fun write(state: DirectState) {
    val stream = file.startWrite()
    try {
      stream.write(encode(state).toString().toByteArray(Charsets.UTF_8))
      stream.fd.sync()
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  fun clear() = file.delete()

  private fun encode(state: DirectState): JSONObject = JSONObject().apply {
    put("version", 1)
    put("generation", state.generation)
    put("last_sync_ms", state.lastSyncMs)
    put("opened", state.opened)
    state.consent?.let { consent ->
      put("consent", JSONObject().apply {
        put("user_id", consent.userId)
        put("household_id", consent.householdId)
        put("binding", consent.binding)
        put("modules", JSONObject().apply {
          consent.moduleEnabledAt.toSortedMap().forEach { (key, value) -> put(key, value) }
        })
      })
    }
    state.snapshot?.let { snapshot ->
      put("snapshot", JSONObject().apply {
        put("user_id", snapshot.userId)
        put("household_id", snapshot.householdId)
        put("binding", snapshot.binding)
        put("now_ms", snapshot.nowMs)
        put("valid_until_ms", snapshot.validUntilMs)
        put("enabled", JSONArray(snapshot.enabled.sorted()))
        put("alerts", JSONArray().apply {
          snapshot.alerts.forEach { alert ->
            put(JSONObject().apply {
              put("key", alert.key)
              put("module", alert.module)
              put("due_ms", alert.dueMs)
              put("expires_ms", alert.expiresMs)
            })
          }
        })
      })
    }
    put("displayed", JSONArray().apply {
      state.displayed.values.sortedBy { it.key }.forEach { shown ->
        put(JSONObject().apply {
          put("key", shown.key)
          put("notification_id", shown.notificationId)
          put("expires_ms", shown.expiresMs)
        })
      }
    })
    put("dismissed", JSONArray(state.dismissedKeys.sorted().takeLast(MAX_DISMISSED_KEYS)))
  }

  private fun decode(root: JSONObject): DirectState {
    require(root.getInt("version") == 1)
    val consent = root.optJSONObject("consent")?.let { value ->
      val modules = value.getJSONObject("modules")
      DirectConsent(
        value.getLong("user_id"),
        value.getLong("household_id"),
        value.getString("binding"),
        modules.keys().asSequence().associateWith { modules.getLong(it) },
      )
    }
    val snapshot = root.optJSONObject("snapshot")?.let(::decodeSnapshot)
    val displayed = root.optJSONArray("displayed") ?: JSONArray()
    val shown = buildMap {
      for (index in 0 until displayed.length()) {
        val item = displayed.getJSONObject(index)
        val value = DisplayedAlert(item.getString("key"), item.getInt("notification_id"), item.getLong("expires_ms"))
        put(value.key, value)
      }
    }
    val dismissed = root.optJSONArray("dismissed") ?: JSONArray()
    return DirectState(
      generation = root.optLong("generation", 0),
      consent = consent,
      snapshot = snapshot,
      lastSyncMs = root.optLong("last_sync_ms", 0),
      displayed = shown,
      dismissedKeys = buildSet { for (index in 0 until dismissed.length()) add(dismissed.getString(index)) },
      opened = root.optBoolean("opened", false),
    )
  }

  private fun decodeSnapshot(value: JSONObject): DirectSnapshot {
    val enabled = value.getJSONArray("enabled")
    val alerts = value.getJSONArray("alerts")
    return DirectSnapshot(
      value.getLong("user_id"),
      value.getLong("household_id"),
      value.getString("binding"),
      value.getLong("now_ms"),
      value.getLong("valid_until_ms"),
      buildSet { for (index in 0 until enabled.length()) add(enabled.getString(index)) },
      buildList {
        for (index in 0 until alerts.length()) {
          val alert = alerts.getJSONObject(index)
          add(DirectAlert(alert.getString("key"), alert.getString("module"), alert.getLong("due_ms"), alert.getLong("expires_ms")))
        }
      },
    )
  }

  companion object {
    private const val MAX_DISMISSED_KEYS = 512
  }
}
