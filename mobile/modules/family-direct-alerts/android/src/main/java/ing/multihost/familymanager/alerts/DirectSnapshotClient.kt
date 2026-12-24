package ing.multihost.familymanager.alerts

import android.webkit.CookieManager
import okhttp3.CacheControl
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

internal sealed class SnapshotFailure(message: String) : Exception(message) {
  class Revoked : SnapshotFailure("Direct alerts are no longer authorized.")
  class Transient : SnapshotFailure("Direct alerts are temporarily unavailable.")
}

internal object DirectSnapshotClient {
  const val BASE_URL = "https://family.multihost.ing/chore-api"
  private const val SNAPSHOT_URL = "$BASE_URL/push/direct/snapshot"
  private const val SESSION_COOKIE = "chore_tracker_session"
  private const val MAX_RESPONSE_BYTES = 128 * 1024
  private const val MAX_CLOCK_SKEW_MS = 5 * 60 * 1000L
  private val sha256 = Regex("^[0-9a-f]{64}$")
  private val moduleKey = Regex("^[a-z][a-z0-9-]{0,63}$")
  private val client = OkHttpClient.Builder()
    .cookieJar(CookieJar.NO_COOKIES)
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    .writeTimeout(10, TimeUnit.SECONDS)
    .callTimeout(20, TimeUnit.SECONDS)
    .build()

  fun validateBaseUrl(value: String) {
    if (value != BASE_URL) throw IllegalArgumentException("Invalid API origin.")
  }

  fun fetch(): DirectSnapshot {
    val cookie = readSessionCookie() ?: throw SnapshotFailure.Revoked()
    val request = Request.Builder()
      .url(SNAPSHOT_URL)
      .get()
      .cacheControl(CacheControl.FORCE_NETWORK)
      .header("Accept", "application/json")
      .header("Cookie", "$SESSION_COOKIE=$cookie")
      .build()
    val response = try {
      client.newCall(request).execute()
    } catch (_: Exception) {
      throw SnapshotFailure.Transient()
    }
    response.use { result ->
      return parseResponse(result, System.currentTimeMillis())
    }
  }

  internal fun parseResponse(result: Response, deviceNowMs: Long): DirectSnapshot = try {
    parseResponseStrict(result, deviceNowMs)
  } catch (failure: SnapshotFailure) {
    throw failure
  } catch (_: Exception) {
    throw SnapshotFailure.Transient()
  }

  private fun parseResponseStrict(result: Response, deviceNowMs: Long): DirectSnapshot {
    if (result.code == 401 || result.code == 403) throw SnapshotFailure.Revoked()
    if (result.code in 300..499 || !result.isSuccessful) throw SnapshotFailure.Transient()
    if (result.request.url.toString() != SNAPSHOT_URL) throw SnapshotFailure.Transient()
    val cacheControl = result.header("Cache-Control").orEmpty().lowercase()
    if (!cacheControl.split(',').map { it.trim() }.containsAll(listOf("private", "no-store"))) {
      throw SnapshotFailure.Transient()
    }
    val body = result.body ?: throw SnapshotFailure.Transient()
    val mediaType = body.contentType()
    if (mediaType?.type != "application" || mediaType.subtype != "json") throw SnapshotFailure.Transient()
    val length = body.contentLength()
    if (length > MAX_RESPONSE_BYTES) throw SnapshotFailure.Transient()
    val bytes = try {
      body.byteStream().use { input ->
        val output = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          if (output.size() + count > MAX_RESPONSE_BYTES) throw SnapshotFailure.Transient()
          output.write(buffer, 0, count)
        }
        output.toByteArray()
      }
    } catch (failure: SnapshotFailure) {
      throw failure
    } catch (_: IOException) {
      throw SnapshotFailure.Transient()
    }
    return try {
      parseSnapshot(JSONObject(bytes.toString(Charsets.UTF_8)), deviceNowMs)
    } catch (failure: SnapshotFailure) {
      throw failure
    } catch (_: Exception) {
      throw SnapshotFailure.Transient()
    }
  }

  internal fun parseSnapshot(root: JSONObject, deviceNowMs: Long): DirectSnapshot {
    requireExactKeys(root, setOf("version", "user_id", "household_id", "binding", "now_ms", "valid_until_ms", "enabled", "alerts"))
    require(root.get("version") is Int && root.getInt("version") == 1)
    val userId = strictPositiveLong(root, "user_id")
    val householdId = strictPositiveLong(root, "household_id")
    val binding = strictString(root, "binding")
    require(sha256.matches(binding))
    val nowMs = strictPositiveLong(root, "now_ms")
    val validUntilMs = strictPositiveLong(root, "valid_until_ms")
    require(kotlin.math.abs(deviceNowMs - nowMs) <= MAX_CLOCK_SKEW_MS)
    require(validUntilMs > nowMs && validUntilMs > deviceNowMs && validUntilMs - nowMs <= MAX_LEASE_MS)
    val enabledArray = root.getJSONArray("enabled")
    val enabled = parseUniqueStrings(enabledArray) { moduleKey.matches(it) }
    val alertArray = root.getJSONArray("alerts")
    require(alertArray.length() <= 256)
    val seen = mutableSetOf<String>()
    var previous: Pair<Long, String>? = null
    val alerts = buildList {
      for (index in 0 until alertArray.length()) {
        val item = alertArray.getJSONObject(index)
        requireExactKeys(item, setOf("key", "module", "due_ms", "expires_ms"))
        val key = strictString(item, "key")
        val module = strictString(item, "module")
        val dueMs = strictPositiveLong(item, "due_ms")
        val expiresMs = strictPositiveLong(item, "expires_ms")
        require(sha256.matches(key) && seen.add(key))
        require(module in enabled)
        require(dueMs >= nowMs - MAX_CATCH_UP_MS && dueMs <= nowMs + MAX_LEASE_MS)
        require(expiresMs > nowMs && expiresMs > dueMs && expiresMs - dueMs <= MAX_LEASE_MS)
        val ordering = dueMs to key
        require(previous == null || compareValuesBy(previous!!, ordering, { it.first }, { it.second }) <= 0)
        previous = ordering
        add(DirectAlert(key, module, dueMs, expiresMs))
      }
    }
    return DirectSnapshot(userId, householdId, binding, nowMs, validUntilMs, enabled, alerts)
  }

  private fun readSessionCookie(): String? {
    val header = try {
      CookieManager.getInstance().getCookie(SNAPSHOT_URL)
    } catch (_: RuntimeException) {
      null
    } ?: return null
    return header.split(';').asSequence().map { it.trim() }.mapNotNull { item ->
      val separator = item.indexOf('=')
      if (separator <= 0 || item.substring(0, separator) != SESSION_COOKIE) null else item.substring(separator + 1)
    }.singleOrNull()?.takeIf { it.isNotBlank() && it.length <= 4096 && !it.any { character -> character <= ' ' || character == ';' } }
  }

  private fun parseUniqueStrings(array: JSONArray, validator: (String) -> Boolean): Set<String> = buildSet {
    for (index in 0 until array.length()) {
      val raw = array.get(index)
      require(raw is String)
      val value = raw
      require(validator(value) && add(value))
    }
  }

  private fun strictString(value: JSONObject, key: String): String {
    val raw = value.get(key)
    require(raw is String)
    return raw
  }

  private fun strictPositiveLong(value: JSONObject, key: String): Long {
    val raw = value.get(key)
    require(raw is Long || raw is Int)
    return (raw as Number).toLong().also { require(it > 0) }
  }

  private fun requireExactKeys(value: JSONObject, expected: Set<String>) {
    require(value.keys().asSequence().toSet() == expected)
  }
}
