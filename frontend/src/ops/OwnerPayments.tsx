import { useCallback, useState } from "react";
import { Button, Card, InlineNotice } from "../ui";
import { formatApiError } from "../lib/errors";
import { ModuleConfirmation } from "./ModuleConfirmation";
import { useOpsRead } from "./useOpsRead";
import { opsApi } from "./api/client";

export function OwnerPayments({
  id,
  name,
  onSaved,
}: {
  id: number;
  name: string;
  onSaved: () => void;
}) {
  const { data, pending, error, retry } = useOpsRead(
    useCallback(() => opsApi.getPayments(id), [id]),
  );
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const impact = data?.enabled
    ? "Block checkout, expire open sessions and stop automatic renewal at the end of the current period. Existing invoices remain due."
    : "The household owner can subscribe to Family Plus through Stripe. This does not charge the household or resume a canceled renewal.";
  return (
    <Card as="section" className="ops-stack">
      <h3>Family Plus payments</h3>
      {pending && <p role="status">Checking payment settings…</p>}
      {error && (
        <InlineNotice variant="error">
          {error} <Button onClick={retry}>Retry payments</Button>
        </InlineNotice>
      )}
      {failure && <InlineNotice variant="error">{failure}</InlineNotice>}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <>
          <p>
            <strong>{data.enabled ? "On" : "Off"}</strong> ·{" "}
            {data.configured
              ? impact
              : "Connect Stripe on the server to change payment settings."}
          </p>
          {data.locked_rate && (
            <p>
              Locked base rate · ${(data.locked_rate.cents / 100).toFixed(2)}{" "}
              USD {data.locked_rate.interval}
              {data.locked_rate.discounted ? " · Discount applied" : ""}
            </p>
          )}
          <div className="ops-actions">
            <Button
              variant={data.enabled ? "danger" : "primary"}
              disabled={!data.configured || saving}
              onClick={(event) => setTrigger(event.currentTarget)}
            >
              {data.enabled ? "Disable payments" : "Enable payments"}
            </Button>
          </div>
          {trigger && (
            <ModuleConfirmation
              module={{ name: "payments", enabled: data.enabled }}
              scope={name + " (#" + id + ")"}
              impact={impact}
              pending={saving}
              returnFocusTo={trigger}
              fallbackFocusTo={null}
              onClose={() => setTrigger(null)}
              onConfirm={async (reason, credentials) => {
                setSaving(true);
                setFailure("");
                setNotice("");
                try {
                  await opsApi.reauthenticate(credentials);
                  const result = await opsApi.setPayments(id, {
                    enabled: !data.enabled,
                    expected_enabled: data.enabled,
                    reason,
                  });
                  setNotice(
                    result.enabled ? "Payments enabled." : "Payments disabled.",
                  );
                  onSaved();
                } catch (e) {
                  setFailure(formatApiError(e));
                } finally {
                  setTrigger(null);
                  setSaving(false);
                  retry();
                }
              }}
            />
          )}
        </>
      )}
    </Card>
  );
}
