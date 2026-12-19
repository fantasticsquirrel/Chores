import {
  buildUrl,
  extractDownloadFilename,
  extractErrorDetail,
  type BinaryDownload,
  type PublicRequestOptions,
} from "@family-manager/family-api/client-core";
import {
  hasValidCalendarDisplayFeedMetadata,
  parseCalendarDisplayNotModified,
} from "@family-manager/family-api/models/calendar-display";

const DISPLAY_CREDENTIAL_KEY = "family-manager-calendar-display-credential";
const DISPLAY_CREDENTIAL_HEADER = "X-Calendar-Display-Credential";

type DisplayResponseType = "json" | "binary" | "no-content";

type DisplayTransportErrorFactory = (
  status: number,
  detail: string,
  data: unknown,
) => Error;

export async function calendarDisplayPublicRequest<TResponse, TBody>({
  baseUrl,
  body,
  createError,
  fetchImpl,
  invalidMetadataError,
  options,
  path,
  responseType,
}: {
  baseUrl: string;
  body: TBody;
  createError: DisplayTransportErrorFactory;
  fetchImpl: typeof fetch;
  invalidMetadataError: () => Error;
  options: PublicRequestOptions | undefined;
  path: string;
  responseType: DisplayResponseType;
}): Promise<TResponse> {
  const secureStore = await import("expo-secure-store");
  const credential =
    options?.device_credential ??
    (await secureStore.getItemAsync(DISPLAY_CREDENTIAL_KEY));
  const response = await fetchImpl(buildUrl(baseUrl, path), {
    method: "POST",
    signal: options?.signal,
    cache: "no-store",
    credentials: "omit",
    headers: {
      Accept: responseType === "binary" ? "image/svg+xml" : "application/json",
      "Content-Type": "application/json",
      "X-Calendar-Display-Transport": options?.display_transport ?? "native",
      ...(credential ? { [DISPLAY_CREDENTIAL_HEADER]: credential } : {}),
    },
    body: JSON.stringify(body),
  });
  const rotated = response.headers.get(DISPLAY_CREDENTIAL_HEADER);
  if (rotated) await secureStore.setItemAsync(DISPLAY_CREDENTIAL_KEY, rotated);
  if (response.status === 401 && credential) {
    await secureStore.deleteItemAsync(DISPLAY_CREDENTIAL_KEY);
  }
  if (response.status === 304) {
    const metadata = parseCalendarDisplayNotModified(response.headers);
    if (metadata === null) throw invalidMetadataError();
    return metadata as TResponse;
  }
  const contentType = response.headers.get("content-type");
  if (!response.ok) {
    let data: unknown;
    if (contentType?.includes("application/json")) {
      try {
        data = await response.json();
      } catch {
        data = undefined;
      }
    }
    throw createError(
      response.status,
      extractErrorDetail(data, response.statusText),
      data,
    );
  }
  if (responseType === "no-content") return undefined as TResponse;
  if (responseType === "binary") {
    return {
      bytes: await response.arrayBuffer(),
      content_type: contentType ?? "application/octet-stream",
      filename: extractDownloadFilename(
        response.headers.get("content-disposition"),
      ),
    } as BinaryDownload as TResponse;
  }
  if (!contentType?.includes("application/json")) {
    throw createError(response.status, "Invalid server response.", undefined);
  }
  const data: unknown = await response.json();
  if (
    path === "/calendar/display/feed" &&
    !hasValidCalendarDisplayFeedMetadata(data)
  ) {
    throw invalidMetadataError();
  }
  return data as TResponse;
}

export async function clearCalendarDisplayCredential(): Promise<void> {
  const secureStore = await import("expo-secure-store");
  await secureStore.deleteItemAsync(DISPLAY_CREDENTIAL_KEY);
}
