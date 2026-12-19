import { ApiClient, CSRF_HEADER_NAME } from "./client";

describe("calendar web transports", () => {
  it("uses authenticated POST binary transport for calendar exports", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("BEGIN:VCALENDAR", {
        status: 200,
        headers: {
          "Content-Type": "text/calendar",
          "Content-Disposition": 'attachment; filename="family.ics"',
        },
      }),
    );
    const client = new ApiClient({ fetchImpl: fetchMock as typeof fetch });
    await client.calendarExport({
      operation_id: "export-1",
      start: "2026-12-01",
      end: "2027-01-01",
      timezone: "Europe/Berlin",
      filter: {
        member_ids: [],
        member_match: "any",
        include_visible_to: false,
        layers: ["events"],
        scopes: [],
        tags: [],
        statuses: [],
        busy_modes: [],
        homeschool_only: false,
        show_completed_chores: false,
      },
      include_cancelled: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/chore-api/calendar/exports",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: expect.stringContaining('"operation_id":"export-1"'),
      }),
    );
  });

  it("keeps display calls on isolated public transport without account CSRF", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          pairing_id: "pair-1",
          user_code: "ABCD1234",
          verification_path: "/calendar/displays/pair",
          expires_at: "2026-12-18T12:05:00Z",
          poll_interval_seconds: 5,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const client = new ApiClient({ fetchImpl: fetchMock as typeof fetch });
    await client.calendarDisplayPairStart({
      device_name: "Kitchen display",
      device_challenge: "a".repeat(43),
      capabilities: {
        orientations: ["landscape", "portrait"],
        wake_lock: true,
        fullscreen: true,
      },
    });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/chore-api/calendar/display/pair",
    );
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has(CSRF_HEADER_NAME)).toBe(false);
  });

  it("reads the authoritative display metadata headers on a 304", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 304,
        headers: {
          ETag: '"feed-v4"',
          "X-Calendar-Display-Policy-Version": "4",
          "X-Calendar-Display-Credential-Expires-At": "2027-01-18T10:30:00Z",
          "X-Calendar-Display-Refresh-After": "30",
        },
      }),
    );
    const client = new ApiClient({ fetchImpl: fetchMock as typeof fetch });

    await expect(
      client.calendarDisplayFeed({
        display_id: "display-1",
        known_policy_version: 4,
        if_none_match: '"feed-v4"',
      }),
    ).resolves.toEqual({
      not_modified: true,
      etag: '"feed-v4"',
      policy_version: 4,
      credential_expires_at: "2027-01-18T10:30:00Z",
      refresh_after_seconds: 30,
    });
  });

  it("rejects a 304 with missing display metadata instead of inventing defaults", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 304, headers: { ETag: '"feed-v4"' } }),
      );
    const client = new ApiClient({ fetchImpl: fetchMock as typeof fetch });

    await expect(
      client.calendarDisplayFeed({
        display_id: "display-1",
        known_policy_version: 4,
        if_none_match: '"feed-v4"',
      }),
    ).rejects.toMatchObject({
      status: 502,
      code: "invalid_display_metadata",
    });
  });

  it("rejects non-finite metadata in a 200 display feed", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          feed: {
            generated_at: "not-a-date",
            valid_until: "not-a-date",
            credential_expires_at: "not-a-date",
            policy_version: 4,
          },
          etag: '"feed-v4"',
          refresh_after_seconds: 30,
          credential_expires_at: "not-a-date",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const client = new ApiClient({ fetchImpl: fetchMock as typeof fetch });

    await expect(
      client.calendarDisplayFeed({ display_id: "display-1" }),
    ).rejects.toMatchObject({
      status: 502,
      code: "invalid_display_metadata",
    });
  });
});
