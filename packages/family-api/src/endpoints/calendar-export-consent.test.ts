import { describe, expect, it, vi } from "vitest";

import { ApiClient as WebClient } from "../../../../frontend/src/api/client";
import { ApiClient as NativeClient } from "../../../../mobile/src/api/client";

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("calendar export-consent client contract", () => {
  it.each([
    ["web", WebClient],
    ["native", NativeClient],
  ] as const)(
    "inherits authenticated typed consent transport in the %s client",
    async (_label, Client) => {
      const item = {
        member_id: "11111111-1111-1111-1111-111111111111",
        display_name: "Mira",
        allowed: false,
        version: 0,
      };
      const actorMemberId = "22222222-2222-2222-2222-222222222222";
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          json({
            user: { id: 1, household_id: 1, role: "PARENT" },
            csrf_token: "synthetic-csrf",
          }),
        )
        .mockResolvedValueOnce(
          json({
            actor_member_id: actorMemberId,
            can_manage: true,
            items: [item],
          }),
        )
        .mockResolvedValueOnce(
          json({
            result: { ...item, allowed: true, version: 1 },
            operation_id: "allow-export",
            replayed: false,
            affected_dates: [],
          }),
        );
      const client = new Client({
        baseUrl: "https://family.example.test/chore-api",
        fetchImpl,
      });

      await client.login({
        email: "parent@example.test",
        password: "synthetic",
      });
      const current = await client.calendarExportConsent();
      const changed = await client.calendarExportConsentUpdate(item.member_id, {
        operation_id: "allow-export",
        expected_version: 0,
        enabled: true,
      });

      expect(current).toEqual({
        actor_member_id: actorMemberId,
        can_manage: true,
        items: [item],
      });
      expect(changed.result.allowed).toBe(true);
      expect(
        fetchImpl.mock.calls.map(([url, init]) => [url, init?.method]),
      ).toEqual([
        ["https://family.example.test/chore-api/auth/login", "POST"],
        [
          "https://family.example.test/chore-api/calendar/export-consent",
          "GET",
        ],
        [
          "https://family.example.test/chore-api/calendar/export-consent/11111111-1111-1111-1111-111111111111",
          "PUT",
        ],
      ]);
    },
  );
});
