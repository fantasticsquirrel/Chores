import { useCallback, useState } from "react";
import type { RateSheet } from "@family-manager/family-api/ops-models";
import { Button, Card, FormField, TextInput, InlineNotice } from "../ui";
import { formatApiError } from "../lib/errors";
import { ModuleConfirmation } from "./ModuleConfirmation";
import { useOpsRead } from "./useOpsRead";
import { opsApi } from "./api/client";

export function MasterRates() {
  const { data, error, retry } = useOpsRead(
    useCallback(() => opsApi.getRates(), []),
  );
  if (error)
    return (
      <InlineNotice variant="error">
        {error}
        <Button onClick={retry}>Retry rates</Button>
      </InlineNotice>
    );
  if (!data) return <p role="status">Loading rates…</p>;
  return <RateEditor key={data.version} rates={data} refresh={retry} />;
}

const dollars = (value: number | null) =>
  value === null ? "" : (value / 100).toFixed(2);
const cents = (value: string) => Math.round(Number(value) * 100);

function RateEditor({
  rates,
  refresh,
}: {
  rates: RateSheet;
  refresh: () => void;
}) {
  const [monthly, setMonthly] = useState(dollars(rates.monthly));
  const [annual, setAnnual] = useState(dollars(rates.annual));
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const same =
    rates.monthly === cents(monthly) && rates.annual === cents(annual);
  return (
    <Card as="section" className="ops-stack">
      <h3>Family Plus rates</h3>
      <p>
        {rates.version
          ? `Published · $${dollars(rates.monthly)} monthly or $${dollars(rates.annual)} annually`
          : "No rates published."}
      </p>
      <p>
        Changes apply to new checkouts. Existing subscriptions keep their base
        rate, including when a discount ends.
      </p>
      {!rates.configured && <p>Configure Stripe before publishing rates.</p>}
      {error && (
        <InlineNotice variant="error">
          {error} <Button onClick={refresh}>Reload rates</Button>
        </InlineNotice>
      )}
      <form
        className="ops-rate-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!same && rates.configured)
            setTrigger(e.currentTarget.querySelector("button"));
        }}
      >
        <FormField label="Monthly (USD)">
          <TextInput
            type="number"
            min="0.50"
            max="999999.99"
            required
            step="0.01"
            value={monthly}
            disabled={!rates.configured}
            onChange={(e) => setMonthly(e.target.value)}
          />
        </FormField>
        <FormField label="Annual (USD)">
          <TextInput
            type="number"
            min="0.50"
            max="999999.99"
            required
            step="0.01"
            value={annual}
            disabled={!rates.configured}
            onChange={(e) => setAnnual(e.target.value)}
          />
        </FormField>
        <Button type="submit" disabled={!rates.configured || same || saving}>
          Review rates
        </Button>
      </form>
      {trigger && (
        <ModuleConfirmation
          module={{ name: "Family Plus rates", enabled: false }}
          verb="Publish"
          scope="New checkouts"
          impact={`$${dollars(cents(monthly))} monthly or $${dollars(cents(annual))} annually in USD. Existing subscriptions keep their base rate.`}
          pending={saving}
          returnFocusTo={trigger}
          fallbackFocusTo={null}
          onClose={() => setTrigger(null)}
          onConfirm={async (reason, credentials) => {
            setSaving(true);
            setError("");
            try {
              await opsApi.reauthenticate(credentials);
              await opsApi.setRates({
                expected_version: rates.version,
                monthly: cents(monthly),
                annual: cents(annual),
                reason,
              });
              refresh();
            } catch (e) {
              setError(formatApiError(e));
            } finally {
              setSaving(false);
              setTrigger(null);
            }
          }}
        />
      )}
    </Card>
  );
}
