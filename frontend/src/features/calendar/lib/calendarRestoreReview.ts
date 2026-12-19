type RestoreError = {
  status: number;
  code: string | null;
  data: unknown;
};

export function restoreConflictToken(error: RestoreError): string | null {
  if (error.status !== 409 || error.code !== "conflict_ack_required")
    return null;
  if (typeof error.data !== "object" || error.data === null) return null;
  const envelope = error.data as Record<string, unknown>;
  if (typeof envelope.error !== "object" || envelope.error === null)
    return null;
  const token = (envelope.error as Record<string, unknown>).conflict_token;
  return typeof token === "string" && token.trim() ? token : null;
}
