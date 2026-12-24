import { FamilyTreeApiEndpoints } from "@family-manager/family-api/endpoints";
import {
  buildUrl,
  extractDomainError,
  extractDownloadFilename,
  extractErrorDetail,
  normalizeBaseUrl,
  requiresCsrfToken,
  type BinaryDownload,
  type PublicRequestOptions,
  type RequestQuery,
  type RequestOptions,
} from "@family-manager/family-api/client-core";

import {
  calendarDisplayPublicRequest,
  clearCalendarDisplayCredential,
} from "./calendarDisplayTransport";

export const DEFAULT_API_BASE_URL = "http://10.0.2.2:8000/chore-api";
export const CSRF_HEADER_NAME = "X-CSRF-Token";

export class ApiClientError extends Error {
  status: number;
  detail: string;
  code: string | null;
  data: unknown;

  constructor(status: number, detail: string, data: unknown) {
    super(detail);
    this.name = "ApiClientError";
    this.status = status;
    this.detail = detail;
    this.code = extractDomainError(data)?.code ?? null;
    this.data = data;
  }
}

export type ApiClientConfig = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
};

export class ApiClient extends FamilyTreeApiEndpoints {
  private baseUrl: string;
  private csrfToken: string | null;
  private fetchImpl: typeof fetch;

  constructor(config: ApiClientConfig = {}) {
    super();
    this.baseUrl = normalizeBaseUrl(
      config.baseUrl ?? resolveApiBaseUrl(),
      DEFAULT_API_BASE_URL,
      {
        allowRelative: false,
      },
    );
    this.fetchImpl = resolveFetchImpl(config.fetchImpl);
    this.csrfToken = null;
  }

  private authQueue: Promise<void> = Promise.resolve();
  private authEpoch = 0;
  private activeAuthEpoch: number | null = null;
  private authGeneration = 0;
  private authListeners = new Set<() => void>();
  private directAlertListeners = new Set<() => void>();

  private advanceAuthentication(): void {
    this.authGeneration += 1;
    this.authListeners.forEach((listener) => listener());
  }

  subscribeAuthentication(listener: () => void): () => void {
    this.authListeners.add(listener);
    return () => { this.authListeners.delete(listener); };
  }

  subscribeDirectAlertChanges(listener: () => void): () => void {
    this.directAlertListeners.add(listener);
    return () => { this.directAlertListeners.delete(listener); };
  }

  // Cookie mutations cannot overtake this operation. Auth invalidates immediately
  // on enqueue, so even same-user relogin cancels obsolete publication.
  withAuthentication<T>(generation: number, operation: () => Promise<T>, current: () => boolean = () => true): Promise<T> {
    return this.enqueueAuth(async () => {
      const check = () => {
        if (generation !== this.authGeneration || !current()) throw new Error("Authentication request was cancelled.");
      };
      check();
      const result = await operation();
      check();
      return result;
    }, false);
  }

  private enqueueAuth<T>(operation: () => Promise<T>, replacesSession = true): Promise<T> {
    if (replacesSession) this.advanceAuthentication();
    const epoch = this.authEpoch;
    const run = async (): Promise<T> => {
      if (epoch !== this.authEpoch) throw new Error("Authentication request was cancelled.");
      this.activeAuthEpoch = epoch;
      try { return await operation(); } finally { this.activeAuthEpoch = null; }
    };
    const result = this.authQueue.then(run, run);
    this.authQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  override login(payload: Parameters<FamilyTreeApiEndpoints["login"]>[0]) {
    return this.enqueueAuth(() => super.login(payload));
  }

  override childLogin(payload: Parameters<FamilyTreeApiEndpoints["childLogin"]>[0]) {
    return this.enqueueAuth(() => super.childLogin(payload));
  }

  override getCurrentSession() {
    return this.enqueueAuth(() => super.getCurrentSession());
  }

  override logout() {
    return this.enqueueAuth(() => super.logout());
  }

  override changePassword(payload: Parameters<FamilyTreeApiEndpoints["changePassword"]>[0]) {
    const generation = this.authGeneration;
    return this.enqueueAuth(async () => {
      // A queued form must not change credentials for a replacement actor.
      if (generation !== this.authGeneration) throw new Error("Authentication request was cancelled.");
      await super.changePassword(payload);
      // The server deleted both cookies; clear CSRF before the next auth operation.
      this.csrfToken = null;
    }, false);
  }

  get authenticationGeneration(): number {
    return this.authGeneration;
  }

  clearAuthentication(): void {
    this.authEpoch += 1;
    this.advanceAuthentication();
    this.csrfToken = null;
  }

  get apiBaseUrl(): string {
    return this.baseUrl;
  }

  protected override afterAuthSession(
    session: import("./models").AuthSessionResponse,
  ): void {
    if (this.activeAuthEpoch === this.authEpoch) {
      this.advanceAuthentication();
      this.csrfToken = session.csrf_token ?? this.csrfToken;
    }
  }

  protected override afterLogout(): void {
    this.csrfToken = null;
  }

  protected async get<TResponse>(
    path: string,
    query?: RequestQuery,
    options?: RequestOptions,
  ): Promise<TResponse> {
    return this.request<TResponse>(path, { method: "GET", signal: options?.signal }, query);
  }

  protected async post<TResponse, TBody>(
    path: string,
    body: TBody,
    query?: RequestQuery,
    options?: RequestOptions,
  ): Promise<TResponse> {
    return this.request<TResponse>(
      path,
      {
        method: "POST",
        signal: options?.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      query,
    );
  }

  protected override postMultipart<TResponse>(
    path: string,
    body: FormData,
    options?: RequestOptions,
  ): Promise<TResponse> {
    // Browser/native fetch owns the multipart boundary and file representation.
    return this.request<TResponse>(
      path,
      { method: "POST", body, cache: "no-store", signal: options?.signal },
      undefined,
      "safe-json",
    );
  }

  protected override getBinary(path: string, options?: RequestOptions): Promise<BinaryDownload> {
    return this.request<BinaryDownload>(
      path,
      {
        method: "GET",
        signal: options?.signal,
        headers: { Accept: "*/*" },
        cache: "no-store",
      },
      undefined,
      "binary",
    );
  }

  protected override postBinary<TBody>(
    path: string,
    body: TBody,
    options?: RequestOptions,
  ): Promise<BinaryDownload> {
    return this.request<BinaryDownload>(
      path,
      {
        method: "POST",
        signal: options?.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/calendar",
        },
        body: JSON.stringify(body),
        cache: "no-store",
      },
      undefined,
      "binary",
    );
  }

  protected override postPublic<TResponse, TBody>(
    path: string,
    body: TBody,
    options?: PublicRequestOptions,
  ): Promise<TResponse> {
    return this.publicRequest<TResponse, TBody>(path, body, options, "json");
  }

  protected override async postPublicNoContent<TBody>(
    path: string,
    body: TBody,
    options?: PublicRequestOptions,
  ): Promise<void> {
    await this.publicRequest<void, TBody>(path, body, options, "no-content");
  }

  protected override postPublicBinary<TBody>(
    path: string,
    body: TBody,
    options?: PublicRequestOptions,
  ): Promise<BinaryDownload> {
    return this.publicRequest<BinaryDownload, TBody>(
      path,
      body,
      options,
      "binary",
    );
  }

  async clearCalendarDisplayCredential(): Promise<void> {
    await clearCalendarDisplayCredential();
  }

  private async publicRequest<TResponse, TBody>(
    path: string,
    body: TBody,
    options: PublicRequestOptions | undefined,
    responseType: "json" | "binary" | "no-content",
  ): Promise<TResponse> {
    return calendarDisplayPublicRequest<TResponse, TBody>({
      baseUrl: this.baseUrl,
      body,
      createError: (status, detail, data) =>
        new ApiClientError(status, detail, data),
      fetchImpl: this.fetchImpl,
      invalidMetadataError: invalidDisplayMetadataError,
      options,
      path,
      responseType,
    });
  }

  protected async postNoContent(path: string): Promise<void> {
    await this.request<void>(path, { method: "POST" });
  }

  protected async postNoContentWithBody<TBody>(
    path: string,
    body: TBody,
  ): Promise<void> {
    await this.request<void>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  protected async put<TResponse, TBody>(
    path: string,
    body: TBody,
    options?: RequestOptions,
  ): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: "PUT",
      signal: options?.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  protected async patch<TResponse, TBody>(
    path: string,
    body: TBody,
    options?: RequestOptions,
  ): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: "PATCH",
      signal: options?.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  protected override deleteWithBody<TResponse, TBody>(
    path: string,
    body: TBody,
    options?: RequestOptions,
  ): Promise<TResponse> {
    return this.request<TResponse>(path, {
      method: "DELETE",
      signal: options?.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  protected override deleteWithResponse<TResponse>(path: string, options?: RequestOptions): Promise<TResponse> {
    return this.request<TResponse>(path, { method: "DELETE", cache: "no-store", signal: options?.signal }, undefined, "safe-json");
  }

  protected async delete(path: string, query?: RequestQuery, options?: RequestOptions): Promise<void> {
    await this.request<void>(path, { method: "DELETE", signal: options?.signal }, query);
  }

  private async request<TResponse>(
    path: string,
    init: RequestInit,
    query?: RequestQuery,
    responseType: "json" | "safe-json" | "binary" = "json",
  ): Promise<TResponse> {
    const csrfToken = requiresCsrfToken(init.method) ? this.csrfToken : null;
    const response = await this.fetchImpl(buildUrl(this.baseUrl, path, query), {
      ...init,
      headers: {
        Accept: "application/json",
        ...init.headers,
        ...(csrfToken !== null ? { [CSRF_HEADER_NAME]: csrfToken } : {}),
      },
      credentials: "include",
    });

    const contentType = response.headers.get("content-type");
    const noBody = response.status === 204 || response.status === 205;
    const hasJsonBody =
      !noBody &&
      contentType !== null &&
      contentType.includes("application/json");
    let data: unknown;
    if (hasJsonBody && (responseType !== "binary" || !response.ok)) {
      try {
        data = await response.json();
      } catch (error) {
        // Cancellation during body consumption is not malformed server JSON.
        if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError") throw error;
        // Failed file responses can be HTML/truncated JSON with private paths.
        // Never surface a decoder exception (which may embed the raw body).
        if (response.ok) {
          if (responseType === "safe-json") {
            throw new ApiClientError(
              response.status,
              "Invalid server response.",
              undefined,
            );
          }
          throw error;
        }
      }
    }

    if (!response.ok) {
      const detail = extractErrorDetail(data, response.statusText);
      throw new ApiClientError(response.status, detail, data);
    }

    if (
      init.method !== undefined &&
      init.method !== "GET" &&
      /^\/(?:calendar|chores|notification-settings|notifications|submissions)(?:\/|$)/.test(path)
    ) this.directAlertListeners.forEach((listener) => listener());

    if (responseType === "safe-json" && !hasJsonBody) {
      throw new ApiClientError(response.status, "Invalid server response.", undefined);
    }

    if (responseType === "binary") {
      const download: BinaryDownload = {
        bytes: await response.arrayBuffer(),
        content_type: contentType ?? "application/octet-stream",
        filename: extractDownloadFilename(
          response.headers.get("content-disposition"),
        ),
      };
      return download as TResponse;
    }

    return data as TResponse;
  }
}

export function createApiClient(config: ApiClientConfig = {}): ApiClient {
  return new ApiClient(config);
}

function invalidDisplayMetadataError(): ApiClientError {
  const data = {
    error: {
      code: "invalid_display_metadata",
      message: "Invalid display response metadata.",
    },
  };
  return new ApiClientError(502, data.error.message, data);
}

export const apiClient = createApiClient();

export function resolveApiBaseUrl(): string {
  const rawValue = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return DEFAULT_API_BASE_URL;
  }
  return rawValue;
}

function resolveFetchImpl(fetchImpl?: typeof fetch): typeof fetch {
  if (fetchImpl !== undefined) {
    return fetchImpl;
  }

  if (typeof globalThis.fetch !== "function") {
    throw new Error("Global fetch is not available.");
  }

  return globalThis.fetch.bind(globalThis);
}
