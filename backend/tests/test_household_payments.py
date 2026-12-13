from types import SimpleNamespace
import hashlib
import hmac
import json
import time
from unittest.mock import MagicMock

from sqlalchemy import event, func, select
from app.config import get_settings
from app.models.billing import BillingEvent
from app.services.ops.owner_management import list_households
from ops_owner_fixtures import owner_env, login, reauth, age_session

BASE = "/ops-api/owner"
SWITCH = BASE + "/households/101/payments"
BILLING = "/chore-api/billing"
ENABLE = {"enabled": True, "expected_enabled": False, "reason": "Requested by owner"}


def family(client, email="owner@example.com"):
    r = client.post(
        "/chore-api/auth/login", json={"email": email, "password": "fixture-password"}
    )
    return {"X-CSRF-Token": r.json()["csrf_token"]}


def configure(monkeypatch):
    for key, value in {
        "STRIPE_SECRET_KEY": "sk_test_fake",
        "STRIPE_WEBHOOK_SECRET": "whsec_fake",
        "STRIPE_PRODUCT_ID": "prod_test",
        "STRIPE_PORTAL_CONFIGURATION_ID": "bpc_test",
        "STRIPE_APP_URL": "https://family.example/chore",
    }.items():
        monkeypatch.setenv(key, value)
    get_settings.cache_clear()
    gateway = MagicMock()
    monkeypatch.setattr("app.services.stripe_payments.gateway", lambda: gateway)
    gateway.prices.create.side_effect = lambda params, options: SimpleNamespace(
        id=f"price_{params['unit_amount']}"
    )
    gateway.billing_portal.configurations.retrieve.return_value.features.subscription_update.enabled = False
    gateway.customers.create.return_value.id = "cus_test"
    gateway.checkout.sessions.create.return_value.id = "cs_test"
    gateway.checkout.sessions.create.return_value.url = (
        "https://checkout.stripe.com/pay/test"
    )
    gateway.checkout.sessions.retrieve.return_value.status = "open"
    gateway.checkout.sessions.retrieve.return_value.url = (
        "https://checkout.stripe.com/pay/test"
    )
    return gateway


def test_default_deny_and_bounded_directory(owner_env):
    c = owner_env["client"]
    headers = login(owner_env)
    reauth(owner_env, headers)
    assert c.get(SWITCH).json() == {"enabled": False, "configured": False}
    assert c.post(SWITCH, headers=headers, json=ENABLE).status_code == 503
    assert (
        c.post(
            BILLING + "/actions",
            headers=family(c),
            json={"action": "monthly", "rate_version": 1},
        ).status_code
        == 403
    )
    with owner_env["sf"]() as db:
        calls = []
        event.listen(
            db.connection(),
            "before_cursor_execute",
            lambda *args: calls.append(args[2]),
        )
        assert len(list_households(db, "", 0, 25)["items"]) == 2
        assert len(calls) <= 3


def test_support_and_nonowner_denied(owner_env, monkeypatch):
    configure(monkeypatch)
    c = owner_env["client"]
    headers = login(owner_env, 2)
    assert c.post(SWITCH, headers=headers, json=ENABLE).status_code == 403
    assert c.get(BASE + "/billing").status_code == 403
    assert (
        c.post(
            BILLING + "/actions",
            headers=family(c, "member-match@example.com"),
            json={"action": "monthly", "rate_version": 1},
        ).status_code
        == 403
    )


def test_owner_checkout_signed_events_and_switch(owner_env, monkeypatch):
    s = configure(monkeypatch)
    c = owner_env["client"]
    headers = login(owner_env)
    age_session(owner_env)
    assert c.post(SWITCH, headers=headers, json=ENABLE).status_code == 403
    reauth(owner_env, headers)
    rates = {
        "monthly": 999,
        "annual": 9990,
        "expected_version": 0,
        "reason": "Approved launch prices",
    }
    assert c.post(BASE + "/rates", headers=headers, json=rates).status_code == 200
    assert c.post(BASE + "/rates", headers=headers, json=rates).status_code == 409
    assert c.post(SWITCH, headers=headers, json=ENABLE).json()["enabled"]
    assert c.post(SWITCH, headers=headers, json=ENABLE).status_code == 409
    assert c.get(BASE + "/billing").json()["enabled"] == 1
    assert c.get(BASE + "/households?payments=on").json()["total"] == 1
    auth = family(c)

    def action(key):
        return c.post(
            BILLING + "/actions", headers=auth, json={"action": key, "rate_version": 1}
        )

    assert (
        action("monthly")
        .json()["redirect_url"]
        .startswith("https://checkout.stripe.com/")
    )
    assert action("monthly").status_code == 200
    s.checkout.sessions.create.assert_called_once()
    params = s.checkout.sessions.create.call_args.kwargs["params"]
    assert params["line_items"] == [{"price": "price_999", "quantity": 1}]
    assert params["allow_promotion_codes"]
    assert (
        c.post(
            BASE + "/rates",
            headers=headers,
            json={**rates, "expected_version": 1, "monthly": 1299},
        ).status_code
        == 200
    )
    now = int(time.time())
    subscription = {
        "id": "sub_one",
        "customer": "cus_test",
        "status": "active",
        "discounts": ["di_123"],
        "metadata": params["subscription_data"]["metadata"],
        "items": {
            "data": [{"price": {"id": "price_999"}, "current_period_end": now + 86400}]
        },
    }
    s.subscriptions.retrieve.return_value.to_dict.return_value = subscription
    s.checkout.sessions.retrieve.return_value.status = "complete"
    s.checkout.sessions.retrieve.return_value.subscription = "sub_one"
    body = json.dumps(
        {
            "id": "evt_a",
            "object": "event",
            "type": "customer.subscription.created",
            "created": now,
            "livemode": False,
            "data": {"object": subscription},
        }
    )
    sig = hmac.new(b"whsec_fake", f"{now}.{body}".encode(), hashlib.sha256).hexdigest()
    c.cookies.delete("chore_tracker_session")

    def deliver(signature):
        return c.post(
            BILLING + "/stripe/webhook",
            content=body,
            headers={"stripe-signature": f"t={now},v1={signature}"},
        )

    assert deliver("bad").status_code == 400
    assert deliver(sig).status_code == 200
    assert deliver(sig).status_code == 200
    with owner_env["sf"]() as db:
        assert db.scalar(select(func.count()).select_from(BillingEvent)) == 1
    auth = family(c)
    assert c.get(BILLING).json()["status"] == "active"
    assert c.get(BILLING).json()["locked_rate"] == {
        "interval": "monthly",
        "cents": 999,
        "discounted": True,
    }
    subscription["discounts"] = []
    body = body.replace("evt_a", "evt_b")
    sig = hmac.new(b"whsec_fake", f"{now}.{body}".encode(), hashlib.sha256).hexdigest()
    c.cookies.delete("chore_tracker_session")
    assert deliver(sig).status_code == 200
    auth = family(c)
    assert c.get(BILLING).json()["locked_rate"] == {
        "interval": "monthly",
        "cents": 999,
        "discounted": False,
    }
    assert c.get(BASE + "/rates").json()["monthly"] == 1299
    assert c.get(BASE + "/households?status=active").json()["total"] == 1
    assert c.get(BASE + "/households?status=none").json()["total"] == 1
    assert c.get(SWITCH).json()["locked_rate"]["cents"] == 999
    assert c.get(BASE + "/billing").json()["statuses"] == {"active": 1, "none": 1}
    s.billing_portal.configurations.retrieve.return_value.features.subscription_update.enabled = True
    assert action("portal").status_code == 503
    s.billing_portal.configurations.retrieve.return_value.features.subscription_update.enabled = False
    assert action("monthly").status_code == 409
    s.billing_portal.sessions.create.return_value.url = (
        "https://billing.stripe.com/session/test"
    )
    assert action("portal").status_code == 200
    assert (
        c.post(
            SWITCH,
            headers=headers,
            json={**ENABLE, "enabled": False, "expected_enabled": True},
        ).status_code
        == 200
    )
    s.subscriptions.update.assert_called_once_with(
        "sub_one", params={"cancel_at_period_end": True}
    )
    assert action("monthly").status_code == 403


def test_annual_price_and_expire_open_checkout(owner_env, monkeypatch):
    s = configure(monkeypatch)
    c = owner_env["client"]
    headers = login(owner_env)
    reauth(owner_env, headers)
    assert (
        c.post(
            BASE + "/rates",
            headers=headers,
            json={
                "monthly": 1200,
                "annual": 9900,
                "expected_version": 0,
                "reason": "Initial rates",
            },
        ).status_code
        == 200
    )
    assert s.prices.create.call_args.kwargs["params"]["recurring"] == {
        "interval": "year"
    }
    assert c.post(SWITCH, headers=headers, json=ENABLE).status_code == 200
    auth = family(c)
    assert (
        c.post(
            BILLING + "/actions",
            headers=auth,
            json={"action": "annual", "rate_version": 0},
        ).status_code
        == 409
    )
    assert (
        c.post(
            BILLING + "/actions",
            headers=auth,
            json={"action": "annual", "rate_version": 1},
        ).status_code
        == 200
    )
    assert (
        s.checkout.sessions.create.call_args.kwargs["params"]["line_items"][0]["price"]
        == "price_9900"
    )
    assert (
        c.post(
            SWITCH,
            headers=headers,
            json={**ENABLE, "enabled": False, "expected_enabled": True},
        ).status_code
        == 200
    )
    s.checkout.sessions.expire.assert_called_once_with("cs_test")
