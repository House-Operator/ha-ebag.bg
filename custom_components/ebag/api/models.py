"""Typed views of the eBag responses this integration uses."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from .exceptions import EbagParseError


def _as_dict(raw: Any, what: str) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise EbagParseError(f"{what} is not a JSON object")
    return raw


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _int(value: Any, default: int = 0) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def _amount(value: Any) -> Decimal | None:
    """Parse a decimal string such as "12.34"; None when missing or malformed."""
    try:
        return Decimal(value) if isinstance(value, str) else None
    except InvalidOperation:
        return None


def _date(value: Any) -> date | None:
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


@dataclass(frozen=True, slots=True)
class Profile:
    """The signed-in account, from `/user/json`."""

    user_id: int | None
    is_authenticated: bool
    email: str | None
    first_name: str | None
    last_name: str | None
    avatar_url: str | None
    order_count: int
    has_delivery_subscription: bool
    unseen_notifications: int

    @classmethod
    def from_api(cls, raw: Any) -> Profile:
        """Build from the `/user/json` response body."""
        user = _as_dict(_as_dict(raw, "Profile response").get("user"), "'user'")
        user_id = user.get("user_id")
        return cls(
            user_id=user_id if isinstance(user_id, int) else None,
            is_authenticated=user.get("is_authenticated") is True,
            email=_text(user.get("email")),
            first_name=_text(user.get("first_name")),
            last_name=_text(user.get("last_name")),
            avatar_url=_text(user.get("avatar_url")),
            order_count=_int(user.get("order_count")),
            has_delivery_subscription=user.get("has_active_delivery_subscription") is True,
            unseen_notifications=_int(user.get("unseen_notifications_count")),
        )


@dataclass(frozen=True, slots=True)
class OrderSummary:
    """One entry of `/orders/list/json`."""

    order_id: str
    shipping_date: date | None
    time_slot: str | None
    total_eur: Decimal | None

    @classmethod
    def from_api(cls, raw: Any) -> OrderSummary:
        """Build from one element of the `results` list."""
        order = _as_dict(raw, "Order")
        order_id = _text(order.get("encrypted_id"))
        if order_id is None:
            raise EbagParseError("Order has no 'encrypted_id'")
        return cls(
            order_id=order_id,
            shipping_date=_date(order.get("shipping_date")),
            time_slot=_text(order.get("time_slot_display")),
            total_eur=_amount(order.get("final_amount_eur")),
        )


@dataclass(frozen=True, slots=True)
class Cart:
    """The current shopping cart, from `/cart/json`."""

    item_count: int
    total_eur: Decimal | None

    @classmethod
    def from_api(cls, raw: Any) -> Cart:
        """Build from the `/cart/json` response body."""
        cart = _as_dict(raw, "Cart response")
        items = cart.get("items")
        if not isinstance(items, list):
            raise EbagParseError("Cart has no 'items' list")
        totals = cart.get("totals_and_savings")
        total = _amount(totals.get("total_eur")) if isinstance(totals, dict) else None
        return cls(item_count=len(items), total_eur=total)
