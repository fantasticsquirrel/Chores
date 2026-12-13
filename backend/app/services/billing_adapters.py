from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol
from urllib.parse import urlsplit
import stripe
from app.config import get_settings
from sqlalchemy.orm import Session


class BillingProviderDisabled(RuntimeError):
    """Raised when an external billing provider has not been configured."""


class BillingAdapter(Protocol):
    @property
    def provider(self) -> str: ...

    @property
    def enabled(self) -> bool: ...

    def start_checkout(
        self,
        *,
        household_id: int,
        plan_key: str,
        db: Session | None = None,
        version: int | None = None,
    ) -> str: ...


@dataclass(frozen=True, slots=True)
class DisabledBillingAdapter:
    provider: str
    enabled: bool = False

    def start_checkout(
        self,
        *,
        household_id: int,
        plan_key: str,
        db: Session | None = None,
        version: int | None = None,
    ) -> str:
        del household_id, plan_key
        raise BillingProviderDisabled(
            f"Billing provider '{self.provider}' is not configured."
        )


def configured() -> bool:
    s = get_settings()
    url = urlsplit(s.stripe_app_url)
    return bool(
        s.stripe_secret_key.startswith(("sk_test_", "sk_live_", "rk_test_", "rk_live_"))
        and s.stripe_webhook_secret.startswith("whsec_")
        and s.stripe_product_id.startswith("prod_")
        and s.stripe_portal_configuration_id.startswith("bpc_")
        and url.scheme == "https"
        and url.hostname
        and not (url.username or url.query or url.fragment)
    )


def gateway():
    return stripe.StripeClient(
        get_settings().stripe_secret_key,
        max_network_retries=0,
        http_client=stripe.RequestsClient(timeout=8),
    ).v1


class StripeBillingAdapter:
    provider = "stripe"
    enabled = True

    def start_checkout(
        self,
        *,
        household_id: int,
        plan_key: str,
        db: Session | None = None,
        version: int | None = None,
    ) -> str:
        from app.services.stripe_payments import redirect

        if db is None:
            raise ValueError("A billing session is required.")
        return redirect(db, household_id, plan_key, version)


_SUPPORTED_EXTERNAL_PROVIDERS = frozenset({"stripe", "revenuecat", "google_play"})


def get_billing_adapter(provider: str) -> BillingAdapter:
    normalized = provider.strip().lower()
    if normalized not in _SUPPORTED_EXTERNAL_PROVIDERS:
        raise ValueError(f"Unsupported billing provider: {provider}")
    if normalized == "stripe" and configured():
        return StripeBillingAdapter()
    return DisabledBillingAdapter(provider=normalized)
