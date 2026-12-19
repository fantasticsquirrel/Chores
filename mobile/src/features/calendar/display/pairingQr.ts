import type {
  BinaryDownload,
  PublicRequestOptions,
} from "@family-manager/family-api/client-core";
import type { CalendarDisplayQrRequest } from "@family-manager/family-api/models/calendar";

const PAIRING_PAGE_PATH = "/chore/calendar/displays/pair";
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;
const MAX_PNG_BYTES = 256_000;
const MAX_PNG_SIDE = 512;

type PairingQrClient = {
  calendarDisplayPairQr(
    request: CalendarDisplayQrRequest,
    options?: PublicRequestOptions,
  ): Promise<BinaryDownload>;
};

export function nativePairingVerificationUrl(
  apiBaseUrl: string,
): string | null {
  try {
    const api = new URL(apiBaseUrl);
    if (
      api.protocol !== "https:" ||
      api.username ||
      api.password ||
      api.search ||
      api.hash ||
      api.pathname.replace(/\/+$/, "") !== "/chore-api"
    ) {
      return null;
    }
    return `${api.origin}${PAIRING_PAGE_PATH}`;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const chunk = (first << 16) | (second << 8) | third;
    encoded += alphabet[(chunk >> 18) & 63] ?? "";
    encoded += alphabet[(chunk >> 12) & 63] ?? "";
    encoded +=
      index + 1 < bytes.length ? (alphabet[(chunk >> 6) & 63] ?? "") : "=";
    encoded += index + 2 < bytes.length ? (alphabet[chunk & 63] ?? "") : "=";
  }
  return encoded;
}

export function validatedPngDataUri(
  buffer: ArrayBuffer,
  contentType: string,
): string | null {
  const bytes = new Uint8Array(buffer);
  if (
    contentType.toLowerCase().split(";", 1)[0]?.trim() !== "image/png" ||
    bytes.length < 33 ||
    bytes.length > MAX_PNG_BYTES ||
    PNG_SIGNATURE.some((value, index) => bytes[index] !== value) ||
    bytes[12] !== 73 ||
    bytes[13] !== 72 ||
    bytes[14] !== 68 ||
    bytes[15] !== 82
  ) {
    return null;
  }
  const view = new DataView(buffer);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 21 || height < 21 || width !== height || width > MAX_PNG_SIDE) {
    return null;
  }
  return `data:image/png;base64,${bytesToBase64(bytes)}`;
}

export async function loadNativePairingQr(
  client: PairingQrClient,
  apiBaseUrl: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
): Promise<string | null> {
  const verificationUrl = nativePairingVerificationUrl(apiBaseUrl);
  if (!verificationUrl || !isCurrent()) return null;
  try {
    const download = await client.calendarDisplayPairQr(
      { verification_origin: verificationUrl },
      { signal, display_transport: "native" },
    );
    if (!isCurrent()) return null;
    return validatedPngDataUri(download.bytes, download.content_type);
  } catch {
    // The short code remains the complete pairing flow when QR is unavailable.
    return null;
  }
}
