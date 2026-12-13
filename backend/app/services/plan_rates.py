"""Publishing never mutates a Stripe price or an existing subscription."""

import stripe
from fastapi import HTTPException
from sqlalchemy import select, or_

from app.config import get_settings
from app.models.billing import PlanRates, PaymentSettings


def latest(db):
    return db.scalar(select(PlanRates).order_by(PlanRates.version.desc()).limit(1))


def snapshot(row):
    if not row:
        return {"version": 0, "monthly": None, "annual": None}
    return {"version": row.version, "monthly": row.monthly, "annual": row.annual}


def publish(db, client, payload):
    previous = latest(db)
    if payload.expected_version != (previous.version if previous else 0):
        raise HTTPException(409, "Prices changed. Refresh and review the new rates.")
    if previous and (payload.monthly, payload.annual) == (
        previous.monthly,
        previous.annual,
    ):
        raise HTTPException(409, "These rates are already published.")
    version = payload.expected_version + 1
    product = get_settings().stripe_product_id

    def price(key, interval):
        amount = getattr(payload, key)
        if previous and getattr(previous, key) == amount:
            return getattr(previous, key + "_price")
        return client.prices.create(
            params={
                "product": product,
                "currency": "usd",
                "unit_amount": amount,
                "recurring": {"interval": interval},
            },
            options={"idempotency_key": f"{product}-{version}-{interval}-{amount}"},
        ).id

    try:
        row = PlanRates(
            version=version,
            monthly=payload.monthly,
            annual=payload.annual,
            monthly_price=price("monthly", "month"),
            annual_price=price("annual", "year"),
        )
    except stripe.StripeError:
        raise HTTPException(
            502, "Could not create Stripe prices. No rate change published."
        ) from None
    db.add(row)
    return row


def locked_rate(db, hid):
    row = db.get(PaymentSettings, hid)
    if not row or not row.locked_price:
        return None
    rates = db.scalar(
        select(PlanRates)
        .where(
            or_(
                PlanRates.monthly_price == row.locked_price,
                PlanRates.annual_price == row.locked_price,
            )
        )
        .limit(1)
    )
    if rates:
        key = "monthly" if rates.monthly_price == row.locked_price else "annual"
        return {
            "interval": key,
            "cents": getattr(rates, key),
            "discounted": row.discounted,
        }
    return None
