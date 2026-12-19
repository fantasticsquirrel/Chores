import { describe, expect, it, vi } from "vitest";

import { ApiClient as WebClient } from "../../../../frontend/src/api/client";
import { ApiClient as NativeClient } from "../../../../mobile/src/api/client";

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("calendar child reminder defaults client contract", () => {
  it.each([
    ["web", WebClient],
    ["native", NativeClient],
  ] as const)(
    "uses the explicit GET/PATCH routes in the %s client",
    async (_label, Client) => {
      const memberId = "11111111-1111-1111-1111-111111111111";
      const defaults = {
        member_id: memberId,
        display_name: "Mira",
        version: 1,
        default_timed_rules: [{ kind: "offset", amount: 15, unit: "minutes" }],
        default_all_day_rules: [{ kind: "local_time", local_time: "18:00" }],
        timed_opted_out: false,
        all_day_opted_out: false,
      };
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          json({
            user: { id: 1, household_id: 1, role: "PARENT" },
            csrf_token: "synthetic-csrf",
          }),
        )
        .mockResolvedValueOnce(json({ defaults }))
        .mockResolvedValueOnce(
          json({
            result: { ...defaults, version: 2 },
            operation_id: "change-child-times",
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
      await client.calendarChildReminderDefaults(memberId);
      await client.calendarChildReminderDefaultsUpdate(memberId, {
        operation_id: "change-child-times",
        expected_version: 1,
        changes: {
          default_timed_rules: [
            { kind: "offset", amount: 30, unit: "minutes" },
          ],
        },
      });

      expect(
        fetchImpl.mock.calls.map(([url, init]) => [url, init?.method]),
      ).toEqual([
        ["https://family.example.test/chore-api/auth/login", "POST"],
        [
          `https://family.example.test/chore-api/calendar/members/${memberId}/reminder-defaults`,
          "GET",
        ],
        [
          `https://family.example.test/chore-api/calendar/members/${memberId}/reminder-defaults`,
          "PATCH",
        ],
      ]);
    },
  );
});
