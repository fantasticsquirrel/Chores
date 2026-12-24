package ing.multihost.familymanager.alerts

import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class DirectSnapshotClientTest {
  @Test fun `strict parser accepts the bounded v1 schema`() {
    val parsed = DirectSnapshotClient.parseSnapshot(validSnapshot(), 1_000_000)
    assertEquals(13L, parsed.userId)
    assertEquals(setOf("chores"), parsed.enabled)
    assertEquals(1, parsed.alerts.size)
  }

  @Test fun `strict parser rejects unknown fields`() {
    val value = validSnapshot().put("unexpected", true)
    assertThrows(IllegalArgumentException::class.java) {
      DirectSnapshotClient.parseSnapshot(value, 1_000_000)
    }
  }

  @Test fun `strict parser rejects duplicate opaque keys`() {
    val value = validSnapshot()
    value.getJSONArray("alerts").put(JSONObject(value.getJSONArray("alerts").getJSONObject(0).toString()))
    assertThrows(IllegalArgumentException::class.java) {
      DirectSnapshotClient.parseSnapshot(value, 1_000_000)
    }
  }

  @Test fun `successful response without a body fails transiently`() {
    assertThrows(SnapshotFailure.Transient::class.java) {
      DirectSnapshotClient.parseResponse(response(), 1_000_000)
    }
  }

  @Test fun `unsupported and invalid response bodies fail transiently`() {
    val unsupported = response(body = "{}".toResponseBody("text/plain".toMediaType()))
    assertThrows(SnapshotFailure.Transient::class.java) {
      DirectSnapshotClient.parseResponse(unsupported, 1_000_000)
    }
    val invalid = response(body = "not-json".toResponseBody("application/json".toMediaType()))
    assertThrows(SnapshotFailure.Transient::class.java) {
      DirectSnapshotClient.parseResponse(invalid, 1_000_000)
    }
  }

  private fun response(body: okhttp3.ResponseBody? = null) = Response.Builder()
    .request(Request.Builder().url("https://family.multihost.ing/chore-api/push/direct/snapshot").build())
    .protocol(Protocol.HTTP_1_1)
    .code(200)
    .message("OK")
    .header("Cache-Control", "private, no-store")
    .body(body)
    .build()

  private fun validSnapshot() = JSONObject().apply {
    put("version", 1)
    put("user_id", 13)
    put("household_id", 7)
    put("binding", "b".repeat(64))
    put("now_ms", 1_000_000L)
    put("valid_until_ms", 2_000_000L)
    put("enabled", JSONArray().put("chores"))
    put("alerts", JSONArray().put(JSONObject().apply {
      put("key", "a".repeat(64))
      put("module", "chores")
      put("due_ms", 1_010_000L)
      put("expires_ms", 1_020_000L)
    }))
  }
}
