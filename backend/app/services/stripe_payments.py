"""One hosted Stripe subscription per household. Never accept client prices or Stripe IDs."""

from contextlib import contextmanager
from datetime import UTC, datetime
from time import time
from uuid import uuid4

import stripe
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.config import get_settings
from app.services.billing_adapters import configured, gateway
from app.models.billing import (
    BillingAccount,
    BillingCustomerReference,
    BillingEvent,
    HouseholdEntitlement,
    PaymentSettings,
    Subscription,
)
from app.models.enums import EntitlementStatus as Status
from app.services import plan_rates
from app.services.billing import account_for_household, apply_event

PURCHASABLE = {Status.NONE, Status.EXPIRED, Status.REFUNDED, Status.REVOKED}
EVENTS = {
    "customer.subscription." + name
    for name in ("created", "updated", "deleted", "paused", "resumed")
}


def settings_for(db: Session, hid: int) -> dict:
    row = db.get(PaymentSettings, hid)
    return {"enabled": bool(row and row.enabled), "configured": configured()}


def customer_for(db, account):
    return db.scalar(
        select(BillingCustomerReference.provider_customer_id).where(
            BillingCustomerReference.billing_account_id == account.id,
            BillingCustomerReference.provider == "stripe",
        )
    )


def available(db, account, status):
    state = settings_for(db, account.household_id)
    if not (state["enabled"] and state["configured"]):
        return []
    actions = []
    rates = plan_rates.latest(db)
    if (
        rates
        and status in PURCHASABLE
        and not plan_rates.locked_rate(db, account.household_id)
    ):
        for key in ("monthly", "annual"):
            amount = getattr(rates, key)
            actions.append(
                {
                    "key": key,
                    "label": f"{key.title()} · ${amount // 100}.{amount % 100:02d} USD",
                    "rate_version": str(rates.version),
                }
            )
    if customer_for(db, account):
        actions.append({"key": "portal", "label": "Manage subscription and invoices"})
    return actions


@contextmanager
def operation(db, hid, *, checkout=False):
    """Serialize Stripe operations without holding the SQLite writer over HTTP."""
    now = int(time())
    lease = now + 120
    result = db.execute(
        update(PaymentSettings)
        .where(
            PaymentSettings.household_id == hid,
            PaymentSettings.busy_until <= now,
        )
        .values(busy_until=lease)
    )
    if result.rowcount != 1:
        raise HTTPException(409, "Billing is busy. Try again shortly.")
    row = db.get(PaymentSettings, hid)
    if checkout and not row.attempt:
        row.attempt = str(uuid4())
    db.commit()
    try:
        yield row
        # Fence late responses so an expired worker cannot overwrite newer state.
        result = db.execute(
            update(PaymentSettings)
            .where(
                PaymentSettings.household_id == hid, PaymentSettings.busy_until == lease
            )
            .values(busy_until=0)
        )
        if not result.rowcount:
            raise HTTPException(409, "Billing changed. Reload and try again.")
        db.commit()
    except Exception as exc:
        db.rollback()
        db.execute(
            update(PaymentSettings)
            .where(
                PaymentSettings.household_id == hid, PaymentSettings.busy_until == lease
            )
            .values(busy_until=0)
        )
        db.commit()
        if isinstance(exc, stripe.StripeError):
            raise HTTPException(
                502, "Stripe could not complete this request. Please retry."
            ) from None
        raise


def redirect(db, hid, action, version):
    state = settings_for(db, hid)
    if not state["enabled"]:
        raise HTTPException(403, "Payments are disabled.")
    if not state["configured"]:
        raise HTTPException(503, "Stripe is not configured.")
    with operation(db, hid, checkout=action != "portal") as row:
        db.refresh(row)
        account = account_for_household(db, hid)
        entitlement = db.get(HouseholdEntitlement, hid)
        status = entitlement.status if entitlement else Status.NONE
        if action not in {a["key"] for a in available(db, account, status)}:
            raise HTTPException(
                409, "This action is unavailable. Refresh your subscription."
            )
        client = gateway()
        customer = customer_for(db, account)
        url = get_settings().stripe_app_url + "/account?section=subscription"
        if action == "portal":
            config = get_settings().stripe_portal_configuration_id
            if client.billing_portal.configurations.retrieve(
                config
            ).features.subscription_update.enabled:
                raise HTTPException(
                    503,
                    "Portal plan switching must be disabled to protect locked prices.",
                )
            return client.billing_portal.sessions.create(
                params={
                    "customer": customer,
                    "return_url": url,
                    "configuration": config,
                }
            ).url
        rates = plan_rates.latest(db)
        if rates.version != version:
            raise HTTPException(
                409, "Rates changed. Refresh to review the current price."
            )
        price = getattr(rates, action + "_price")
        metadata = {"account": account.public_id, "attempt": row.attempt}
        if not customer:
            customer = client.customers.create(
                params={"metadata": {"account": account.public_id}},
                options={"idempotency_key": "customer-" + account.public_id},
            ).id
            db.add(
                BillingCustomerReference(
                    billing_account_id=account.id,
                    provider="stripe",
                    provider_customer_id=customer,
                )
            )
            db.commit()
        if row.checkout_id:
            previous = client.checkout.sessions.retrieve(row.checkout_id)
            if previous.status == "open":
                if price == row.checkout_price:
                    return previous.url
                client.checkout.sessions.expire(row.checkout_id)
            elif previous.status != "expired":
                raise HTTPException(
                    409, "Payment submitted. Refresh after Stripe confirms it."
                )
            row.attempt = metadata["attempt"] = str(uuid4())
            row.checkout_id = row.checkout_price = None
        if row.checkout_price and row.checkout_price != price and not row.checkout_id:
            row.attempt = metadata["attempt"] = str(uuid4())
        row.checkout_price = price
        db.commit()
        checkout = client.checkout.sessions.create(
            params={
                "mode": "subscription",
                "allow_promotion_codes": True,
                "customer": customer,
                "line_items": [{"price": price, "quantity": 1}],
                "subscription_data": {"metadata": metadata},
                "success_url": url + "&checkout=return",
                "cancel_url": url,
            },
            options={"idempotency_key": "checkout-" + row.attempt},
        )
        row.checkout_id = checkout.id
        return checkout.url


def stop_renewal(db, row):
    account = account_for_household(db, row.household_id)
    sub_id = db.scalar(
        select(Subscription.provider_subscription_id).where(
            Subscription.billing_account_id == account.id,
            Subscription.provider == "stripe",
        )
    )
    client = gateway()
    if row.checkout_id:
        pending = client.checkout.sessions.retrieve(row.checkout_id)
        if pending.status == "open":
            client.checkout.sessions.expire(row.checkout_id)
        elif pending.status == "complete":
            sub_id = pending.subscription
    if sub_id:
        sub = client.subscriptions.retrieve(sub_id).to_dict()
        if sub["status"] not in ("canceled", "incomplete_expired") and not sub.get(
            "cancel_at_period_end"
        ):
            client.subscriptions.update(sub_id, params={"cancel_at_period_end": True})
    if not row.checkout_id or pending.status != "complete":
        row.checkout_price = row.attempt = None
    row.checkout_id = None


def projection(sub):
    status = {
        "active": Status.ACTIVE,
        "trialing": Status.TRIALING,
        "past_due": Status.BILLING_RETRY,
        "incomplete": Status.BILLING_RETRY,
        "unpaid": Status.BILLING_RETRY,
        "canceled": Status.EXPIRED,
        "incomplete_expired": Status.EXPIRED,
        "paused": Status.REVOKED,
    }.get(sub["status"], Status.REVOKED)
    if sub.get("cancel_at_period_end") and status in (Status.ACTIVE, Status.TRIALING):
        return Status.CANCELED_ACTIVE
    return status


def receive_event(db, raw: bytes, signature: str):
    s = get_settings()
    if not configured():
        raise HTTPException(503, "Stripe is not configured.")
    try:
        event = stripe.Webhook.construct_event(
            raw, signature, s.stripe_webhook_secret
        ).to_dict()
    except (ValueError, stripe.SignatureVerificationError):
        raise HTTPException(400, "Invalid Stripe event.") from None
    if event["livemode"] != ("_live_" in s.stripe_secret_key):
        raise HTTPException(400, "Wrong Stripe environment.")
    if event["type"] not in EVENTS:
        return
    obj = event["data"]["object"]
    account = db.scalar(
        select(BillingAccount)
        .join(BillingCustomerReference)
        .where(
            BillingCustomerReference.provider == "stripe",
            BillingCustomerReference.provider_customer_id == obj["customer"],
            BillingAccount.public_id == obj.get("metadata", {}).get("account"),
        )
    )
    if not account or db.scalar(
        select(BillingEvent.id).where(
            BillingEvent.source == "stripe", BillingEvent.idempotency_key == event["id"]
        )
    ):
        return
    hid = account.household_id
    with operation(db, hid) as row:
        # Stripe delivery can be delayed or reordered. Fetch the current state under the lease.
        client = gateway()
        sub = client.subscriptions.retrieve(obj["id"]).to_dict()
        items = sub["items"]["data"]
        if (
            sub["customer"] != obj["customer"]
            or sub["metadata"].get("account") != account.public_id
            or len(items) != 1
            or items[0].get("quantity", 1) != 1
        ):
            return
        current = db.scalar(
            select(Subscription).where(Subscription.billing_account_id == account.id)
        )
        attempt = sub["metadata"].get("attempt")
        price = items[0]["price"]["id"]
        same = bool(current and current.provider_subscription_id == sub["id"])
        if same and row.locked_price:
            if row.locked_price != price:
                raise HTTPException(
                    409,
                    "Subscription price differs from locked rate. Review in Stripe.",
                )
        elif not (attempt and attempt == row.attempt and row.checkout_price == price):
            return
        status = projection(sub)
        if (
            not row.enabled
            and not sub.get("cancel_at_period_end")
            and status
            in (
                Status.ACTIVE,
                Status.TRIALING,
                Status.BILLING_RETRY,
            )
        ):
            client.subscriptions.update(
                sub["id"], params={"cancel_at_period_end": True}
            )
            if status != Status.BILLING_RETRY:
                status = Status.CANCELED_ACTIVE
        end = items[0].get("current_period_end") or sub.get("current_period_end")
        billing_event, entitlement, _ = apply_event(
            db,
            household_id=hid,
            source="stripe",
            idempotency_key=event["id"],
            event_type=event["type"],
            occurred_at=datetime.fromtimestamp(event["created"], UTC),
            status=status,
            valid_until=datetime.fromtimestamp(end, UTC) if end else None,
            payload={"subscription": sub["id"], "customer": obj["customer"]},
        )
        if entitlement.projected_event_id == billing_event.id:
            current = db.scalar(
                select(Subscription).where(
                    Subscription.billing_account_id == account.id
                )
            )
            current.provider, current.provider_subscription_id = "stripe", sub["id"]
            row.locked_price = None if status == Status.EXPIRED else price
            row.discounted = bool(sub.get("discounts") or items[0].get("discounts"))
            if attempt == row.attempt and sub["status"] != "incomplete":
                row.checkout_id = row.checkout_price = row.attempt = None
