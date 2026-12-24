package ing.multihost.familymanager.alerts

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal data class UnifiedWakeState(
  val generation: Long = 0,
  val userId: Long = 0,
  val householdId: Long = 0,
  val binding: String? = null,
  val origin: String? = null,
  val instance: String? = null,
  val modules: List<String> = emptyList(),
  val registration: UnifiedWakeRegistration? = null,
  val confirmed: Boolean = false,
  val lastWakeMs: Long = 0,
)

/** Optional wake consent is install-local, contains no cookie/private key, and is never backed up. */
internal class UnifiedWakeStateStore(context: Context) {
  private val file = AtomicFile(File(context.noBackupFilesDir, "family-unified-wake-v1.json"))

  fun read(): UnifiedWakeState {
    if (!file.baseFile.exists()) return UnifiedWakeState()
    return try {
      file.openRead().bufferedReader(Charsets.UTF_8).use { decode(JSONObject(it.readText())) }
    } catch (_: Exception) {
      file.delete()
      UnifiedWakeState()
    }
  }

  fun write(value: UnifiedWakeState) {
    val stream = file.startWrite()
    try {
      stream.write(encode(value).toString().toByteArray(Charsets.UTF_8))
      stream.fd.sync()
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  fun clear() = file.delete()

  private fun encode(value: UnifiedWakeState) = JSONObject().apply {
    put("version", 1)
    put("generation", value.generation)
    put("user_id", value.userId)
    put("household_id", value.householdId)
    put("binding", value.binding)
    put("origin", value.origin)
    put("instance", value.instance)
    put("modules", JSONArray(value.modules))
    put("confirmed", value.confirmed)
    put("last_wake_ms", value.lastWakeMs)
    value.registration?.let { registration ->
      put("registration", JSONObject().apply {
        put("endpoint", registration.endpoint)
        put("p256dh", registration.p256dh)
        put("auth", registration.auth)
      })
    }
  }

  private fun decode(root: JSONObject): UnifiedWakeState {
    require(root.getInt("version") == 1)
    val binding = root.optString("binding").takeIf { it.matches(Regex("^[0-9a-f]{64}$")) }
    val origin = root.optString("origin").takeIf(UnifiedWakePolicy::validOrigin)
    val instance = root.optString("instance").takeIf { it.isNotBlank() }
    val modulesJson = root.optJSONArray("modules") ?: JSONArray()
    val modules = buildList { for (index in 0 until modulesJson.length()) modulesJson.getString(index).takeIf { it == "calendar" || it == "chores" }?.let(::add) }
    val registration = root.optJSONObject("registration")?.let { item ->
      if (binding == null) null else UnifiedWakeRegistration(
        item.getString("endpoint"), item.getString("p256dh"), item.getString("auth"), binding, modules,
      ).takeIf { UnifiedWakePolicy.endpointMatchesOrigin(it.endpoint, origin.orEmpty()) && it.p256dh.isNotBlank() && it.auth.isNotBlank() }
    }
    return UnifiedWakeState(
      generation = root.optLong("generation"),
      userId = root.optLong("user_id"),
      householdId = root.optLong("household_id"),
      binding = binding,
      origin = origin,
      instance = instance,
      modules = modules,
      registration = registration,
      confirmed = root.optBoolean("confirmed") && registration != null,
      lastWakeMs = root.optLong("last_wake_ms"),
    )
  }
}
