"""The order that is on its way: what the site says about it, as a sensor's attributes.

The list of orders says when it is to be delivered, its total and its status. The order's own
page adds who it is for, how it is paid, until when products can be added and its products, and
a second small page tells how far the preparation has come. The names and the codes below are
the ones the site's own page uses for them.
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

# `order_status`, `last_payment_status` and `last_payment_method` as the site's page names them.
ORDER_STATUS = {0: "new", 2: "out_for_delivery", 3: "rejected", 4: "finished"}
PAYMENT_STATUS = {0: "initialized", 1: "paid", 2: "failed", 3: "cancelled"}
PAYMENT_METHOD = {
    3: "On delivery",
    6: "On delivery",
    11: "On delivery",
    10: "Card",
    12: "Postbank",
    13: "Apple Pay",
    16: "Google Pay",
    4: "PayPal",
    5: "ePay",
    14: "IIRIS pay",
}
PAY_ON_DELIVERY = 3
# How far the order has come, with the site's own words for it and for what follows.
STAGES = {
    "confirmed": ("Поръчката ти е потвърдена", "Следва: събиране на поръчката"),
    "picking": ("Подготвяме поръчката ти", "Следва: вземане от куриер"),
    "ready_for_transit": ("Поръчката ти е готова за доставка", "Следва: доставка"),
    "in_transit": ("Куриерът е на път", None),
    "delivered": ("Поръчката ти е доставена", None),
    "cancelled": ("Поръчката е отказана", None),
}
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


def order_status(code: int | None, stage: str | None = None) -> str | None:
    """The site shows a new order as out for delivery once the courier is on the way."""
    if code == 0 and stage == "in_transit":
        code = 2
    return ORDER_STATUS.get(code) if code is not None else None


def payment_status(status: int | None, method: int | None, finished: bool) -> str | None:
    """Paying on delivery is unpaid until the order is delivered."""
    if method == PAY_ON_DELIVERY:
        if status == 0:
            return "unpaid"
        if finished:
            return "paid"
    return PAYMENT_STATUS.get(status) if status is not None else None


def attributes(
    order: OrderSummary | None,
    raw: dict[str, Any] | None,
    others: int = 0,
    tracking: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """What the sensor says about the active order (nothing when there is none)."""
    if order is None:
        return {}
    start, end = delivery_window(order.shipping_date, order.time_slot)
    stage = _text(tracking.get("status")) if tracking else None
    stage = stage or order.tracking_status
    headline, next_step = STAGES.get(stage or "", (None, None))
    found: dict[str, Any] = {
        "order_id": order.order_id,
        "payment_id": order.pay_id if order.pay_id and order.pay_id != order.order_id else None,
        "delivery_date": order.shipping_date.isoformat() if order.shipping_date else None,
        "delivery_slot": order.time_slot,
        "delivery_start": start.isoformat() if start else None,
        "delivery_end": end.isoformat() if end else None,
        "total_eur": str(order.total_eur) if order.total_eur is not None else None,
        "status": order_status(order.status, stage),
        "stage": stage,
        "headline": headline,
        "next_step": next_step,
        "payment_status": payment_status(
            order.payment_status, order.payment_method, order.is_finished
        ),
        "paid": order.payment_status == 1 if order.payment_status is not None else None,
        "payment_method": PAYMENT_METHOD.get(order.payment_method)
        if order.payment_method is not None
        else None,
        "can_pay": order.can_pay,
        "phone": order.phone,
        "other_open_orders": others or None,
    }
    if raw is not None:
        found.update(_from_page(order, raw, now or dt_util.now()))
    if tracking:
        found["tracking"] = _from_tracking(tracking)
    return {key: value for key, value in found.items() if value not in (None, {}, "")}


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _from_tracking(tracking: dict[str, Any]) -> dict[str, Any] | None:
    """What the tracking page says besides the stage (nothing while the order is prepared)."""
    rest = {k: v for k, v in tracking.items() if k not in ("status", "expected_time_slot_range")}
    return flatten(rest) or None


def _moment(value: Any) -> datetime | None:
    return dt_util.parse_datetime(value) if isinstance(value, str) else None


def _from_page(order: OrderSummary, raw: dict[str, Any], now: datetime) -> dict[str, Any]:
    found: dict[str, Any] = {}
    page = raw.get("order") if isinstance(raw.get("order"), dict) else {}
    adding = raw.get("addition_details") if isinstance(raw.get("addition_details"), dict) else {}
    window = page.get("expected_time_slot_range")
    window = window if isinstance(window, list) and len(window) == 2 else [None, None]
    cutoff = _moment(adding.get("addition_cutoff"))
    found.update(
        {
            "ordered_at": _text(page.get("status_new_at")),
            "expected_start": _text(window[0]),
            "expected_end": _text(window[1]),
            "items_count": page.get("items_count"),
            "paid_eur": _text(raw.get("total_price_paid_all_orders_eur")),
            "amount_due_eur": _text(page.get("payment_difference_eur")),
            "savings_eur": _text(raw.get("overall_saved_eur")),
            "discount_eur": _text(page.get("discount_eur")),
            "voucher_discount_eur": _text(page.get("voucher_discount_eur")),
            "tip_eur": _text(page.get("tip_eur")),
            "pay_button_text": _text(page.get("pay_button_text")),
            "add_products_until": _text(adding.get("addition_cutoff")),
            "can_add_products": (
                bool(adding.get("can_have_additional_order")) and (cutoff is None or now < cutoff)
            )
            if adding
            else None,
            "can_move_order": page.get("user_can_move_order"),
            "substitution_choice": page.get("products_swap_choice"),
            "earlier_delivery_requested": page.get("is_earlier_delivery_requested"),
            "contactless_delivery": page.get("is_contactless_delivery_requested"),
            "returns_empty_bags": page.get("will_return_empty_bags"),
            "invoice_requested": page.get("is_invoice_requested"),
            "note": _text(page.get("note")),
            "recipient": _text(page.get("contact_name")),
            "address": _text(page.get("address_serialized")),
            "missing_items": len(raw["missing_items"])
            if isinstance(raw.get("missing_items"), list) and raw["missing_items"]
            else None,
        }
    )
    if _text(page.get("contact_phone")):
        found["phone"] = page["contact_phone"]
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
    return found
