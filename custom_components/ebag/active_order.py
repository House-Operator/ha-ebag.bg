"""The order that is on its way: what the site says about it, as a sensor's attributes.

The list of orders says when it is to be delivered, its total and its status; the order's own
page says more (its products, and whatever else the site shows there). Which names the site
uses for the rest is not known for certain, so everything the page has besides the products is
also kept, flattened, under `details`, and nothing is invented.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Any

from homeassistant.util import dt as dt_util

from .api import EbagError, OrderDetail, OrderSummary

ACTIVE = "active"
NONE = "none"

MAX_DETAILS = 80
MAX_TEXT = 300
_SLOT = re.compile(r"(\d{1,2}):(\d{2})\D+(\d{1,2}):(\d{2})")


def active_order(orders: tuple[OrderSummary, ...], today: date) -> OrderSummary | None:
    """The newest order that is not delivered yet and is not an old one left open.

    Orders with a date before yesterday that are not delivered are taken to be cancelled or
    forgotten, not on their way.
    """
    open_orders = [
        order
        for order in orders
        if not order.is_finished
        and not order.is_additional
        and (order.shipping_date is None or order.shipping_date >= today - timedelta(days=1))
    ]
    if not open_orders:
        return None
    return max(open_orders, key=lambda order: order.shipping_date or date.min)


def delivery_window(day: date | None, slot: str | None) -> tuple[datetime | None, datetime | None]:
    """The start and end of a delivery slot such as "от 20:00 до 21:00" on `day`."""
    match = _SLOT.search(slot or "")
    if day is None or match is None:
        return None, None
    h1, m1, h2, m2 = (int(g) for g in match.groups())
    zone = dt_util.get_default_time_zone()
    try:
        start = datetime(day.year, day.month, day.day, h1, m1, tzinfo=zone)
        end = datetime(day.year, day.month, day.day, h2 % 24, m2, tzinfo=zone)
    except ValueError:
        return None, None
    if end <= start:
        end += timedelta(days=1)
    return start, end


def flatten(raw: Any, prefix: str = "", out: dict[str, Any] | None = None) -> dict[str, Any]:
    """The plain values of a JSON object under dotted names; the products are left out."""
    out = {} if out is None else out
    if len(out) >= MAX_DETAILS:
        return out
    if isinstance(raw, dict):
        for key, value in raw.items():
            if key in ("grouped_items", "items", "products"):
                continue
            flatten(value, f"{prefix}.{key}" if prefix else str(key), out)
    elif isinstance(raw, list):
        if all(not isinstance(item, (dict, list)) for item in raw):
            out[prefix] = [_short(item) for item in raw[:20]]
        else:
            for index, item in enumerate(raw[:10]):
                flatten(item, f"{prefix}.{index}", out)
    elif raw is not None and raw != "":
        out[prefix] = _short(raw)
    return out


def _short(value: Any) -> Any:
    return value[:MAX_TEXT] if isinstance(value, str) else value


def shape(raw: Any, depth: int = 0) -> Any:
    """The names and kinds of what a JSON value holds, without any of the values."""
    if isinstance(raw, dict):
        return {key: shape(value, depth + 1) if depth < 3 else "…" for key, value in raw.items()}
    if isinstance(raw, list):
        return [shape(raw[0], depth + 1)] if raw and depth < 3 else []
    return type(raw).__name__


def state(order: OrderSummary | None) -> str:
    return ACTIVE if order else NONE


def attributes(
    order: OrderSummary | None, raw: dict[str, Any] | None, others: int = 0
) -> dict[str, Any]:
    """What the sensor says about the active order (nothing when there is none)."""
    if order is None:
        return {}
    start, end = delivery_window(order.shipping_date, order.time_slot)
    found: dict[str, Any] = {
        "order_id": order.order_id,
        "payment_id": order.pay_id if order.pay_id and order.pay_id != order.order_id else None,
        "delivery_date": order.shipping_date.isoformat() if order.shipping_date else None,
        "delivery_slot": order.time_slot,
        "delivery_start": start.isoformat() if start else None,
        "delivery_end": end.isoformat() if end else None,
        "total_eur": str(order.total_eur) if order.total_eur is not None else None,
        "order_status": order.status,
        "tracking_status": order.tracking_status,
        "payment_status": order.payment_status,
        "payment_method": order.payment_method,
        "can_pay": order.can_pay,
        "phone": order.phone,
        "other_open_orders": others or None,
    }
    if raw is not None:
        found.update(_from_page(order, raw))
    return {key: value for key, value in found.items() if value is not None}


def _from_page(order: OrderSummary, raw: dict[str, Any]) -> dict[str, Any]:
    found: dict[str, Any] = {}
    try:
        detail = OrderDetail.from_api(raw, order.shipping_date)
    except EbagError:
        detail = None
    if detail is not None and detail.lines:
        found["products"] = [
            {
                "product_id": line.product_id,
                "name": line.name,
                "quantity": str(line.quantity),
                "line_total_eur": str(line.total_eur),
            }
            for line in detail.lines
        ]
        found["products_count"] = len(detail.lines)
        found["products_total_eur"] = str(detail.lines_total_eur)
    found["details"] = flatten(raw) or None
    return found
