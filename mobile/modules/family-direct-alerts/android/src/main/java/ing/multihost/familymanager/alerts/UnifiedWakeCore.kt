package ing.multihost.familymanager.alerts

import java.net.URI

internal object UnifiedWakePolicy {
  val WAKE_BYTES = "fm-sync-v1".toByteArray(Charsets.UTF_8)

  fun validOrigin(value: String): Boolean = canonicalOrigin(value) == value

  fun endpointMatchesOrigin(endpoint: String, origin: String): Boolean {
    val expected = canonicalOrigin(origin)?.takeIf { it == origin } ?: return false
    val actual = try { URI(endpoint) } catch (_: Exception) { return false }
    return canonicalOrigin(actual) == expected &&
      actual.rawUserInfo == null &&
      actual.rawPath?.matches(Regex("^/up[A-Za-z0-9]{12}$")) == true &&
      actual.rawQuery == "up=1" &&
      actual.rawFragment == null
  }

  private fun canonicalOrigin(value: String): String? {
    val uri = try { URI(value) } catch (_: Exception) { return null }
    return canonicalOrigin(uri)?.takeIf { uri.rawPath.orEmpty().isEmpty() && uri.rawQuery == null && uri.rawFragment == null }
  }

  private fun canonicalOrigin(uri: URI): String? {
    val host = uri.host ?: return null
    if (uri.scheme != "https" || host.isBlank() || host.endsWith('.') || uri.rawUserInfo != null ||
      host.equals("ntfy.sh", ignoreCase = true) || uri.port == 0 || uri.port > 65_535
    ) return null
    val port = when (uri.port) { -1, 443 -> ""; else -> ":${uri.port}" }
    return "https://${host.lowercase()}$port"
  }
}

internal class UnifiedWakeGate(private val minimumIntervalMs: Long) {
  private var lastAcceptedMs = Long.MIN_VALUE

  @Synchronized fun accept(decrypted: Boolean, content: ByteArray, current: Boolean, nowMs: Long): Boolean {
    if (!decrypted || !current || !content.contentEquals(UnifiedWakePolicy.WAKE_BYTES)) return false
    if (lastAcceptedMs != Long.MIN_VALUE && nowMs - lastAcceptedMs < minimumIntervalMs) return false
    lastAcceptedMs = nowMs
    return true
  }
}

internal data class UnifiedWakeRegistration(
  val endpoint: String,
  val p256dh: String,
  val auth: String,
  val binding: String,
  val modules: List<String>,
) {
  fun asMap(): Map<String, Any> = mapOf(
    "endpoint" to endpoint,
    "p256dh" to p256dh,
    "auth" to auth,
    "binding" to binding,
    "modules" to modules,
  )
}
