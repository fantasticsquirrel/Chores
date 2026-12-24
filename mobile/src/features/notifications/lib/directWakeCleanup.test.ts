import { describe, expect, it, vi } from "vitest";

import type { DirectWakeApi, DirectWakeNative } from "./directWakeController";
import { revokeDirectWake } from "./directWakeCleanup";

describe("revokeDirectWake", () => {
  it("revokes locally before server cleanup and suppresses offline details", async () => {
    const calls: string[] = [];
    const native = { disable: vi.fn(async () => { calls.push("local"); }) } as unknown as DirectWakeNative;
    const api = {
      authenticationGeneration: 4,
      deleteDirectWake: vi.fn(async () => { calls.push("server"); throw new Error("private transport detail"); }),
      withAuthentication: vi.fn(async (_generation: number, operation: () => Promise<void>) => operation()),
    } as unknown as DirectWakeApi;

    await expect(revokeDirectWake(api, native)).resolves.toBeUndefined();
    expect(calls).toEqual(["local", "server"]);
  });

  it("is inert where the optional Android module is absent", async () => {
    const api = { deleteDirectWake: vi.fn() } as unknown as DirectWakeApi;
    await revokeDirectWake(api, null);
    expect(api.deleteDirectWake).not.toHaveBeenCalled();
  });

  it("does not delete a replacement account registration after local revocation", async () => {
    let generation = 4;
    let finishDisable!: () => void;
    const native = {
      disable: vi.fn(() => new Promise<void>(resolve => { finishDisable = resolve; })),
    } as unknown as DirectWakeNative;
    const api = {
      get authenticationGeneration() { return generation; },
      deleteDirectWake: vi.fn(async () => undefined),
      withAuthentication: vi.fn(),
    } as unknown as DirectWakeApi;

    const revocation = revokeDirectWake(api, native);
    generation += 1;
    finishDisable();
    await revocation;

    expect(api.withAuthentication).not.toHaveBeenCalled();
    expect(api.deleteDirectWake).not.toHaveBeenCalled();
  });

  it("scopes server cleanup to the generation captured before local revocation", async () => {
    let generation = 8;
    const api = {
      get authenticationGeneration() { return generation; },
      deleteDirectWake: vi.fn(async () => undefined),
      withAuthentication: vi.fn(async (captured: number, operation: () => Promise<void>, current: () => boolean) => {
        expect(captured).toBe(8);
        generation += 1;
        if (current()) await operation();
      }),
    } as unknown as DirectWakeApi;
    const native = { disable: vi.fn(async () => undefined) } as unknown as DirectWakeNative;

    await revokeDirectWake(api, native);

    expect(api.deleteDirectWake).not.toHaveBeenCalled();
  });
});
