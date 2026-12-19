import { ApiClientError } from "../../../api";
import type { CalendarDisplayClient } from "./types";

export function createDisplayChallenge(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function displayRefreshDelay(seconds: number): number {
  return Math.max(10, seconds) * 1_000 + Math.round(Math.random() * 2_500);
}

export async function createPairingQrUrl(
  client: CalendarDisplayClient,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<string | null> {
  try {
    const download = await client.calendarDisplayPairQr(
      {
        verification_origin: `${window.location.origin}/chore/calendar/displays/pair`,
      },
      { signal },
    );
    if (
      !isCurrent() ||
      !download.content_type.toLowerCase().startsWith("image/svg+xml")
    )
      return null;
    const url = URL.createObjectURL(
      new Blob([download.bytes], { type: "image/svg+xml" }),
    );
    if (isCurrent()) return url;
    URL.revokeObjectURL(url);
  } catch {
    // The short code remains usable if this optional convenience cannot load.
  }
  return null;
}

export function isDisplayAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

export function isDisplayAuthorizationFailure(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.status === 401 ||
      error.status === 403 ||
      error.code === "device_revoked" ||
      error.code === "not_authenticated" ||
      error.code === "forbidden")
  );
}

export function isDisplayMetadataFailure(error: unknown): boolean {
  return (
    error instanceof ApiClientError && error.code === "invalid_display_metadata"
  );
}
