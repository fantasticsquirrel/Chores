import { describe, expect, it, vi } from "vitest";

import {
  loadNativePairingQr,
  nativePairingVerificationUrl,
  validatedPngDataUri,
} from "./pairingQr";

function smallPng(): ArrayBuffer {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  new DataView(bytes.buffer).setUint32(16, 205);
  new DataView(bytes.buffer).setUint32(20, 205);
  return bytes.buffer;
}

describe("native display pairing QR", () => {
  it("derives only the fixed HTTPS parent landing page from the real API origin", () => {
    expect(
      nativePairingVerificationUrl("https://family.example.test/chore-api"),
    ).toBe("https://family.example.test/chore/calendar/displays/pair");
    expect(
      nativePairingVerificationUrl("http://family.example.test/chore-api"),
    ).toBeNull();
    expect(
      nativePairingVerificationUrl(
        "https://user:secret@family.example.test/chore-api",
      ),
    ).toBeNull();
    expect(
      nativePairingVerificationUrl(
        "https://family.example.test/chore-api?code=ABCDEFGH",
      ),
    ).toBeNull();
    expect(
      nativePairingVerificationUrl("https://family.example.test/other-api"),
    ).toBeNull();
  });

  it("accepts only a small square PNG and renders it in memory", () => {
    expect(validatedPngDataUri(smallPng(), "image/png")).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(validatedPngDataUri(smallPng(), "image/svg+xml")).toBeNull();
    expect(
      validatedPngDataUri(new Uint8Array([1, 2, 3]).buffer, "image/png"),
    ).toBeNull();
  });

  it("uses the native public transport and drops a late response", async () => {
    let current = true;
    const calendarDisplayPairQr = vi.fn().mockResolvedValue({
      bytes: smallPng(),
      content_type: "image/png",
      filename: null,
    });
    const promise = loadNativePairingQr(
      { calendarDisplayPairQr },
      "https://family.example.test/chore-api",
      new AbortController().signal,
      () => current,
    );
    current = false;

    await expect(promise).resolves.toBeNull();
    expect(calendarDisplayPairQr).toHaveBeenCalledWith(
      {
        verification_origin:
          "https://family.example.test/chore/calendar/displays/pair",
      },
      expect.objectContaining({ display_transport: "native" }),
    );
  });
});
