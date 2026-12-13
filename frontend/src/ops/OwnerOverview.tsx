import { useCallback } from "react";
import { Link } from "react-router-dom";
import { Button, Card, InlineNotice } from "../ui";
import { opsApi } from "./api/client";
import { MasterRates } from "./MasterRates";
import { PaymentGraphs } from "./PaymentGraphs";
import { useOpsRead } from "./useOpsRead";

export function OwnerOverview() {
  const read = useOpsRead(useCallback(() => opsApi.getOwnerOverview(), []));
  return (
    <section className="ops-stack">
      <h2>Owner overview</h2>
      {read.pending ? (
        <p role="status">Loading overview…</p>
      ) : read.error ? (
        <InlineNotice variant="error">
          {read.error}
          <Button onClick={read.retry}>Retry overview</Button>
        </InlineNotice>
      ) : read.data ? (
        <dl className="ops-metrics">
          <Card as="div">
            <dt>Households</dt>
            <dd>{read.data.household_count}</dd>
            <Link to="/ops/households">Browse households →</Link>
          </Card>
          <Card as="div">
            <dt>Active accounts</dt>
            <dd>
              {read.data.active_account_count} of {read.data.account_count}
            </dd>
            <p>
              {read.data.account_count - read.data.active_account_count}{" "}
              inactive accounts
            </p>
          </Card>
          <Card as="div">
            <dt>Enabled modules</dt>
            <dd>
              {read.data.enabled_module_count} of {read.data.module_count}
            </dd>
            <Link to="/ops/modules">Manage global modules →</Link>
          </Card>
        </dl>
      ) : null}
      <PaymentGraphs />
      <MasterRates />
      <small>
        Global changes affect all households. Changes require a reason, password
        and MFA. Household content remains private.
      </small>
    </section>
  );
}
