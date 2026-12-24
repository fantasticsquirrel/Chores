import { describe, expect, expectTypeOf, it } from "vitest";

import type { DirectAlertSnapshot } from "./models/notifications";
import { ApiClient as MobileApiClient } from "../../../mobile/src/api/client";
import { ApiClient as WebApiClient } from "../../../frontend/src/api/client";

describe("direct alert snapshot shared contract", () => {
  it("is exported by both API adapters with the content-free v1 shape", () => {
    expectTypeOf<WebApiClient["directAlertSnapshot"]>().returns.toEqualTypeOf<
      Promise<DirectAlertSnapshot>
    >();
    expectTypeOf<MobileApiClient["directAlertSnapshot"]>().returns.toEqualTypeOf<
      Promise<DirectAlertSnapshot>
    >();

    const snapshot: DirectAlertSnapshot = {
      version: 1,
      user_id: 13,
      household_id: 7,
      binding: "a".repeat(64),
      now_ms: 1_730_000_000_000,
      valid_until_ms: 1_730_086_400_000,
      enabled: ["calendar", "chores"],
      alerts: [
        {
          key: "b".repeat(64),
          module: "calendar",
          due_ms: 1_730_000_060_000,
          expires_ms: 1_730_003_660_000,
        },
      ],
    };

    expect(Object.keys(snapshot.alerts[0]).sort()).toEqual([
      "due_ms",
      "expires_ms",
      "key",
      "module",
    ]);
  });
});
