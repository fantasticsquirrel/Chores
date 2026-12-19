import { describe, expect, it, vi } from "vitest";

import { ApiClient as WebClient } from "../../../../frontend/src/api/client";
import { ApiClient as NativeClient } from "../../../../mobile/src/api/client";
import type { CalendarTemplateWrite } from "../models";

const saved: CalendarTemplateWrite = {
  name: "Library club",
  title: "Library club",
  color: "#6d5bd0",
  tags: ["school"],
  all_day: false,
  duration_minutes: 60,
  reminder_rules: [
    {
      kind: "offset",
      amount: 15,
      unit: "minutes",
      channels: ["in_app"],
    },
  ],
};

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

describe("calendar template client contract", () => {
  it.each([
    ["web", WebClient],
    ["native", NativeClient],
  ] as const)("is inherited by the %s ApiClient", (_label, Client) => {
    const client = new Client({
      baseUrl: "https://family.example.test/chore-api",
      fetchImpl: vi.fn(),
    });
    expect(typeof client.calendarTemplates).toBe("function");
    expect(typeof client.calendarTemplateCreate).toBe("function");
    expect(typeof client.calendarTemplateDelete).toBe("function");
  });

  it.each([
    ["web", WebClient],
    ["native", NativeClient],
  ] as const)(
    "round-trips the allowlisted shape through the %s transport",
    async (_label, Client) => {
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
            result: { id: "template-1", version: 1, ...saved },
            operation_id: "create-template",
            replayed: false,
            affected_dates: [],
          }),
        )
        .mockResolvedValueOnce(
          json({ items: [{ id: "template-1", version: 1, ...saved }] }),
        )
        .mockResolvedValueOnce(
          json({
            result: { id: "template-1", version: 1 },
            operation_id: "delete-template",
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
      const created = await client.calendarTemplateCreate({
        operation_id: "create-template",
        template: saved,
      });
      const listed = await client.calendarTemplates();
      const deleted = await client.calendarTemplateDelete("template-1", {
        operation_id: "delete-template",
        expected_version: 1,
      });

      expect(created.result).toEqual({
        id: "template-1",
        version: 1,
        ...saved,
      });
      expect(listed.items).toEqual([created.result]);
      expect(deleted.result).toEqual({ id: "template-1", version: 1 });
      expect(
        fetchImpl.mock.calls.map(([url, init]) => [url, init?.method]),
      ).toEqual([
        ["https://family.example.test/chore-api/auth/login", "POST"],
        ["https://family.example.test/chore-api/calendar/templates", "POST"],
        ["https://family.example.test/chore-api/calendar/templates", "GET"],
        [
          "https://family.example.test/chore-api/calendar/templates/template-1",
          "DELETE",
        ],
      ]);
    },
  );
});
