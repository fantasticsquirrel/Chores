package ing.multihost.familymanager.alerts

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UnifiedWakePolicyTest {
  @Test fun `requires an exact https origin`() {
    assertTrue(UnifiedWakePolicy.validOrigin("https://push.example"))
    assertTrue(UnifiedWakePolicy.endpointMatchesOrigin("https://push.example/upAb3dE5fG7hJ9?up=1", "https://push.example"))
    assertTrue(UnifiedWakePolicy.endpointMatchesOrigin("https://push.example:8443/up0123456789ab?up=1", "https://push.example:8443"))
    assertFalse(UnifiedWakePolicy.validOrigin("http://push.example"))
    assertFalse(UnifiedWakePolicy.validOrigin("https://ntfy.sh"))
    assertFalse(UnifiedWakePolicy.validOrigin("https://ntfy.sh."))
    assertFalse(UnifiedWakePolicy.validOrigin("https://push.example/path"))
  }

  @Test fun `rejects endpoints outside the exact ntfy unified push shape`() {
    val origin = "https://push.example"
    val invalid = listOf(
      "http://push.example/upAb3dE5fG7hJ9?up=1",
      "https://other.example/upAb3dE5fG7hJ9?up=1",
      "https://push.example.evil/upAb3dE5fG7hJ9?up=1",
      "https://push.example./upAb3dE5fG7hJ9?up=1",
      "https://push.example:0/upAb3dE5fG7hJ9?up=1",
      "https://push.example:65536/upAb3dE5fG7hJ9?up=1",
      "https://push.example@evil.example/upAb3dE5fG7hJ9?up=1",
      "https://user@push.example/upAb3dE5fG7hJ9?up=1",
      "https://push.example/upAb3dE5fG7hJ9?up=1#fragment",
      "https://push.example/upAb3dE5fG7hJ9",
      "https://push.example/upAb3dE5fG7hJ9?up=1&up=1",
      "https://push.example/upAb3dE5fG7hJ9?up%3D1",
      "https://push.example/upAb3dE5fG7hJ9?up=01",
      "https://push.example/upAb3dE5fG7hJ9/extra?up=1",
      "https://push.example/prefix/upAb3dE5fG7hJ9?up=1",
      "https://push.example/upAb3dE5fG7hJ?up=1",
      "https://push.example/upAb3dE5fG7hJ90?up=1",
      "https://push.example/upAb3dE5fG7hJ_?up=1",
      "https://push.example/%75pAb3dE5fG7hJ9?up=1",
      "https://push.example/upAb3dE5fG7hJ9%2fextra?up=1",
      "https://ntfy.sh/upAb3dE5fG7hJ9?up=1",
      "https://ntfy.sh./upAb3dE5fG7hJ9?up=1",
    )
    invalid.forEach { endpoint -> assertFalse(endpoint, UnifiedWakePolicy.endpointMatchesOrigin(endpoint, origin)) }
  }

  @Test fun `accepts only current decrypted constant wake bytes and rate limits them`() {
    val gate = UnifiedWakeGate(minimumIntervalMs = 30_000)
    assertFalse(gate.accept(decrypted = false, content = UnifiedWakePolicy.WAKE_BYTES, current = true, nowMs = 50_000))
    assertFalse(gate.accept(decrypted = true, content = "private payload".toByteArray(), current = true, nowMs = 50_000))
    assertFalse(gate.accept(decrypted = true, content = UnifiedWakePolicy.WAKE_BYTES, current = false, nowMs = 50_000))
    assertTrue(gate.accept(decrypted = true, content = UnifiedWakePolicy.WAKE_BYTES, current = true, nowMs = 50_000))
    assertFalse(gate.accept(decrypted = true, content = UnifiedWakePolicy.WAKE_BYTES, current = true, nowMs = 79_999))
    assertTrue(gate.accept(decrypted = true, content = UnifiedWakePolicy.WAKE_BYTES, current = true, nowMs = 80_000))
  }
}
