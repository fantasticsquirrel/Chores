import { beforeEach, describe, expect, it, vi } from "vitest";

const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  deleteItemAsync: vi.fn(async (key: string) => {
    secure.delete(key);
  }),
  getItemAsync: vi.fn(async (key: string) => secure.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    secure.set(key, value);
  }),
}));

import { createApiClient } from "./client";

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

describe("native Calendar display transport", () => {
  beforeEach(() => secure.clear());

  it("isolates account cookies, captures exchange proof, and rotates it on feed", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            display_id: "display-1",
            credential_expires_at: "2027-01-01T00:00:00Z",
            policy_version: 1,
          },
          { headers: { "X-Calendar-Display-Credential": "secret-one" } },
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            feed: {
              generated_at: "2026-12-18T10:30:00Z",
              valid_until: "2026-12-18T10:35:00Z",
              credential_expires_at: "2027-01-01T00:00:00Z",
              items: [],
              policy_version: 1,
            },
            etag: "feed-1",
            refresh_after_seconds: 30,
            credential_expires_at: "2027-01-01T00:00:00Z",
          },
          { headers: { "X-Calendar-Display-Credential": "secret-two" } },
        ),
      );
    const client = createApiClient({
      baseUrl: "https://example.test/chore-api",
      fetchImpl,
    });

    await client.calendarDisplayPairExchange({
      pairing_id: "pair-1",
      device_challenge: "challenge",
      exchange_token: "exchange",
    });
    await client.calendarDisplayFeed({ display_id: "display-1" });

    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
    expect(
      new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("X-CSRF-Token"),
    ).toBeNull();
    expect(
      new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).get(
        "X-Calendar-Display-Credential",
      ),
    ).toBe("secret-one");
    expect([...secure.values()]).toEqual(["secret-two"]);
  });

  it("reads the server display metadata names on a valid 304", async () => {
    secure.set("family-manager-calendar-display-credential", "device-secret");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: {
          ETag: '"feed-v7"',
          "X-Calendar-Display-Policy-Version": "7",
          "X-Calendar-Display-Credential-Expires-At": "2027-01-18T10:30:00Z",
          "X-Calendar-Display-Refresh-After": "30",
          "X-Calendar-Display-Credential": "rotated-secret",
        },
      }),
    );
    const client = createApiClient({
      baseUrl: "https://example.test/chore-api",
      fetchImpl,
    });

    await expect(
      client.calendarDisplayFeed({
        display_id: "display-1",
        known_policy_version: 7,
        if_none_match: '"feed-v7"',
      }),
    ).resolves.toEqual({
      not_modified: true,
      etag: '"feed-v7"',
      policy_version: 7,
      credential_expires_at: "2027-01-18T10:30:00Z",
      refresh_after_seconds: 30,
    });
    expect(secure.get("family-manager-calendar-display-credential")).toBe(
      "rotated-secret",
    );
  });

  it("rejects non-finite 304 metadata instead of extending authorization", async () => {
    secure.set("family-manager-calendar-display-credential", "device-secret");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: {
          ETag: '"feed-v7"',
          "X-Calendar-Display-Policy-Version": "NaN",
          "X-Calendar-Display-Credential-Expires-At": "not-a-date",
          "X-Calendar-Display-Refresh-After": "Infinity",
        },
      }),
    );
    const client = createApiClient({
      baseUrl: "https://example.test/chore-api",
      fetchImpl,
    });

    await expect(
      client.calendarDisplayFeed({
        display_id: "display-1",
        known_policy_version: 7,
        if_none_match: '"feed-v7"',
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: "invalid_display_metadata",
    });
  });

  it("rejects a 200 feed whose authorization times are invalid", async () => {
    secure.set("family-manager-calendar-display-credential", "device-secret");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        feed: {
          generated_at: "not-a-date",
          valid_until: "not-a-date",
          credential_expires_at: "not-a-date",
          policy_version: 7,
        },
        etag: '"feed-v7"',
        refresh_after_seconds: 30,
        credential_expires_at: "not-a-date",
      }),
    );
    const client = createApiClient({
      baseUrl: "https://example.test/chore-api",
      fetchImpl,
    });

    await expect(
      client.calendarDisplayFeed({ display_id: "display-1" }),
    ).rejects.toMatchObject({
      status: 502,
      code: "invalid_display_metadata",
    });
  });
});
