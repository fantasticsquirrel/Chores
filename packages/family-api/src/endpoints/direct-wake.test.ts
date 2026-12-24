import { describe, expect, it } from "vitest";

import type { RequestQuery } from "../client-core";
import { FamilyDirectWakeApiEndpoints } from "./direct-wake";

class Harness extends FamilyDirectWakeApiEndpoints {
  calls: Array<{ method: string; path: string; body?: unknown }> = [];
  response: unknown = { origin: "https://push.example", registered: false };

  protected get<T>(path: string): Promise<T> {
    this.calls.push({ method: "GET", path });
    return Promise.resolve(this.response as T);
  }
  protected post<T>(): Promise<T> {
    throw new Error("unused");
  }
  protected put<T, B>(path: string, body: B): Promise<T> {
    this.calls.push({ method: "PUT", path, body });
    return Promise.resolve(this.response as T);
  }
  protected patch<T>(): Promise<T> {
    throw new Error("unused");
  }
  protected delete(path: string, _query?: RequestQuery): Promise<void> {
    this.calls.push({ method: "DELETE", path });
    return Promise.resolve();
  }
  protected postNoContent(): Promise<void> {
    throw new Error("unused");
  }
  protected postNoContentWithBody(): Promise<void> {
    throw new Error("unused");
  }
}

describe("direct wake endpoints", () => {
  it("uses one authenticated resource for status, registration, and deletion", async () => {
    const api = new Harness();
    const registration = {
      endpoint: "https://push.example/topic",
      p256dh: "public-key",
      auth: "public-auth-secret",
      binding: "a".repeat(64),
      modules: ["calendar", "chores"] as const,
    };

    await expect(api.directWakeStatus()).resolves.toBe(api.response);
    await expect(api.registerDirectWake(registration)).resolves.toBe(
      api.response,
    );
    await api.deleteDirectWake();

    expect(api.calls).toEqual([
      { method: "GET", path: "/push/direct/wake" },
      { method: "PUT", path: "/push/direct/wake", body: registration },
      { method: "DELETE", path: "/push/direct/wake" },
    ]);
  });
});
