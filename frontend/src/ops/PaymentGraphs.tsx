import { useCallback } from "react";
import { Link } from "react-router-dom";
import { Button, Card, InlineNotice } from "../ui";
import { useOpsRead } from "./useOpsRead";
import { opsApi } from "./api/client";

export function PaymentGraphs() {
  const { data, error, retry } = useOpsRead(
    useCallback(() => opsApi.getPaymentMetrics(), []),
  );
  if (error)
    return (
      <InlineNotice variant="error">
        {error}
        <Button onClick={retry}>Retry analytics</Button>
      </InlineNotice>
    );
  if (!data) return <p role="status">Loading analytics…</p>;
  const statuses = Object.entries(data.statuses).sort((a, b) => b[1] - a[1]);
  const total = statuses.reduce((n, [, v]) => n + v, 0);
  const high = Math.max(1, ...data.weeks.map((w) => w.count));
  return (
    <div className="ops-graphs">
      <Card as="section">
        <h3>Subscription status</h3>
        <p>
          {data.configured ? "Stripe configured" : "Stripe not configured"} ·{" "}
          <Link to="/ops/households?payments=on">
            {data.enabled} enabled for payments
          </Link>
        </p>
        {statuses.map(([status, n]) => (
          <Link
            key={status}
            className="ops-bar"
            to={"/ops/households?status=" + status}
          >
            <span>
              {status === "none"
                ? "No subscription"
                : status.replace(/_/g, " ")}
            </span>
            <span aria-hidden="true">
              <i style={{ width: (100 * n) / total + "%" }} />
            </span>
            <strong>{n}</strong>
          </Link>
        ))}
        {!total && <p>No households yet.</p>}
      </Card>
      <Card as="section">
        <h3>New households</h3>
        <p>Last 28 days · Weeks starting in UTC</p>
        {data.weeks.map(({ start, count }) => (
          <div className="ops-bar" key={start}>
            <time dateTime={start}>
              {new Date(start).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                timeZone: "UTC",
              })}
            </time>
            <span aria-hidden="true">
              <i style={{ width: (100 * count) / high + "%" }} />
            </span>
            <strong>{count}</strong>
          </div>
        ))}
      </Card>
    </div>
  );
}
