"""Show where a recorded price came from, by reading the order it came from again.

The history keeps one price per product per order, not the figures it was worked out from.
To check a price, the order of that day is read from the site again and the line of the
product is shown as it was sent (quantity, prices in lev and in euro), with the sum that was
made of it.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from .api import EbagClient
from .api.models import BGN_PER_EUR, EURO_SINCE, OrderLine, OrderSummary
from .history import PriceHistory

MAX_PAGES = 60  # a safety stop; the list is newest first and is read only back to the date


async def async_find_orders(client: EbagClient, day: date) -> list[OrderSummary]:
    """The orders of the account that were delivered on `day` (the list is newest first)."""
    found: list[OrderSummary] = []
    for page_number in range(1, MAX_PAGES + 1):
        page = await client.async_get_order_page(page_number)
        found.extend(o for o in page.orders if o.shipping_date == day)
        dated = [o.shipping_date for o in page.orders if o.shipping_date is not None]
        if page.is_last or not page.orders or (dated and max(dated) < day):
            break
    return found


def explain_line(line: OrderLine, day: date) -> dict[str, Any]:
    """What the site sent for a line, and how the price of one unit was worked out."""
    raw = line.raw
    in_lev = day < EURO_SINCE and raw.get("price") is not None
    if in_lev:
        method = (
            f"price in lev {raw['price']} / {BGN_PER_EUR} (the fixed rate), "
            f"divided by the quantity {raw['quantity']}"
        )
    else:
        method = f"price in euro {raw.get('price_eur')}, divided by the quantity {raw['quantity']}"
    return {
        "name": line.name,
        "unit_weight_text": line.unit_weight_text,
        "sent_by_the_site": raw,
        "method": method,
        "line_total_eur": str(line.total_eur),
        "unit_price_eur": str(line.unit_price_eur),
        "unit_price_in_lev": (
            str((line.unit_price_eur * BGN_PER_EUR).quantize(Decimal("0.0001"))) if in_lev else None
        ),
    }


async def async_explain_price(
    client: EbagClient, history: PriceHistory, product_id: int, day: date
) -> list[dict[str, Any]]:
    """The orders of `day` that have the product, with the figures behind its price."""
    recorded = [p.as_dict() for p in history.points(product_id) if p.day == day]
    explained = []
    for order in await async_find_orders(client, day):
        detail = await client.async_get_order_detail(order)
        lines = [line for line in detail.lines if line.product_id == product_id]
        if not lines:
            continue
        explained.append(
            {
                "order_date": day.isoformat(),
                "order_total_eur": str(order.total_eur) if order.total_eur is not None else None,
                "order_totals_sent_by_the_site": detail.raw_totals,
                "lines_add_up_to_eur": str(detail.lines_total_eur.quantize(Decimal("0.01"))),
                "lines": [explain_line(line, day) for line in lines],
                "recorded_in_the_history": recorded,
            }
        )
    return explained
