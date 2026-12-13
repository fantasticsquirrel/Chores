import { useEffect, useState, type ReactElement } from "react";

import { apiClient } from "../../../api";
import type { BillingStatus, BillingStatusResponse } from "../../../api/models";
import { formatApiError } from "../../../lib/errors";
import { Button, Card, InlineNotice } from "../../../ui";

const statusLabels: Record<BillingStatus, string> = {
  none: "No subscription",
  trialing: "Trial access",
  active: "Active subscription",
  grace_period: "Grace period",
  billing_retry: "Payment retry needed",
  canceled_active: "Canceled — access remains active",
  expired: "Subscription expired",
  refunded: "Subscription refunded",
  revoked: "Access revoked",
  complimentary: "Complimentary access",
};

export function SubscriptionCard(): ReactElement {
  const [billing, setBilling] = useState<BillingStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [opening, setOpening] = useState("");
  const [actionError, setActionError] = useState("");
  async function open(action: string, version?: string) {
    setOpening(action);
    setActionError("");
    try {
      const result = await apiClient.startBillingAction({
        action,
        rate_version: version ? Number(version) : undefined,
      });
      const url = new URL(result.redirect_url ?? "");
      const host =
        action !== "portal" ? "checkout.stripe.com" : "billing.stripe.com";
      if (url.origin !== "https://" + host)
        throw new Error("Invalid Stripe link.");
      window.location.assign(url.href);
    } catch (e) {
      setActionError(formatApiError(e));
      setOpening("");
    }
  }

  useEffect(() => {
    let active = true;
    void apiClient
      .getBillingStatus()
      .then((value) => {
        if (active) setBilling(value);
      })
      .catch((loadError: unknown) => {
        if (active) setError(formatApiError(loadError));
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <Card as="section" className="subscription-card">
      <h2>Subscription</h2>
      {billing === null && error === null ? (
        <p role="status">Loading subscription…</p>
      ) : null}
      {error !== null ? (
        <InlineNotice variant="error">
          Could not load subscription: {error}
        </InlineNotice>
      ) : null}
      {billing !== null ? (
        <>
          <p>
            <strong>{statusLabels[billing.status]}</strong>
          </p>
          {billing.plan_name ? <p>Plan: {billing.plan_name}</p> : null}
          {billing.expires_at ? (
            <p>Access expires {formatDate(billing.expires_at)}.</p>
          ) : null}
          {!billing.expires_at && billing.current_period_ends_at ? (
            <p>
              Current period ends {formatDate(billing.current_period_ends_at)}.
            </p>
          ) : null}
          {billing.locked_rate && (
            <p>
              Locked base rate · ${(billing.locked_rate.cents / 100).toFixed(2)}{" "}
              USD {billing.locked_rate.interval}.{" "}
              {billing.locked_rate.discounted
                ? "A discount applies separately. See your invoice for the amount due."
                : "New prices will not change this rate while you stay subscribed."}
            </p>
          )}
          {billing.provider === null ? (
            <p>No payment provider is connected.</p>
          ) : null}
          {billing.available_actions.length === 0 ? (
            <p>No subscription actions are currently available.</p>
          ) : (
            <div
              className="subscription-actions"
              aria-label="Subscription actions"
            >
              {billing.available_actions.map((action) => (
                <Button
                  key={action.key}
                  type="button"
                  disabled={
                    !!opening ||
                    !["monthly", "annual", "portal"].includes(action.key)
                  }
                  onClick={() => void open(action.key, action.rate_version)}
                >
                  {opening === action.key ? "Opening Stripe…" : action.label}
                </Button>
              ))}
            </div>
          )}
          {billing.provider === "stripe" && (
            <p>
              Stripe handles payment details. Review the price and renewal terms
              before subscribing.
            </p>
          )}
          {actionError && (
            <InlineNotice variant="error">
              Could not open Stripe. {actionError}
            </InlineNotice>
          )}
        </>
      ) : null}
    </Card>
  );
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}
