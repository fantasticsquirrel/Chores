import type { DirectWakeApi, DirectWakeNative } from "./directWakeController";

/** Call before core-direct disable or logout; local revocation succeeds even offline. */
export async function revokeDirectWake(
  api: DirectWakeApi,
  native: DirectWakeNative | null,
): Promise<void> {
  if (native === null) return;
  const generation = api.authenticationGeneration;
  await native.disable().catch(() => undefined);
  if (api.authenticationGeneration !== generation) return;
  await api.withAuthentication(
    generation,
    () => api.deleteDirectWake(),
    () => api.authenticationGeneration === generation,
  ).catch(() => undefined);
}
