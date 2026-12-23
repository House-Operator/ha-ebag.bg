"""Checking a past order against today's prices, and putting its products in the cart again.

A product of an old order may not be sold any more (its page is gone) or may be out of stock
for now (with a day it is expected back, sometimes). Those are told apart, never added, and
the rest of the order goes in.
"""

from __future__ import annotations

import asyncio
import logging
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import Any

from .api import EbagAuthError, EbagClient, EbagError, EbagNotFoundError
from .history import PriceHistory

_LOGGER = logging.getLogger(__name__)

CENT = Decimal("0.01")
CHECK_AT_ONCE = 4  # product pages read at the same time

# What became of a product of the order.
OK = "ok"  # can be bought; `current_unit_eur` is today's price
GONE = "gone"  # the site has no such product any more
OUT_OF_STOCK = "out_of_stock"  # the product exists but cannot be bought now
FAILED = "failed"  # the site could not be asked


def reorder_quantity(quantity: Decimal) -> Decimal:
    """How many to put in the cart for a quantity that was bought.

    A product sold by weight was bought as the weight that was picked (0.954 kg); that is
    not something to type into a cart, so it goes back as the next whole unit.
    """
    whole = quantity.to_integral_value(rounding=ROUND_CEILING)
    return max(Decimal(1), whole)


def _money(value: Decimal) -> str:
    return str(value.quantize(CENT, ROUND_HALF_UP))


async def _check_line(
    client: EbagClient, history: PriceHistory, line: dict[str, Any], gate: asyncio.Semaphore
) -> dict[str, Any]:
    """One line of the order with what the site says about the product now."""
    result = dict(line)
    async with gate:
        try:
            product = await client.async_get_product(line["product_id"])
        except EbagNotFoundError:
            history.set_gone(line["product_id"], True)
            return {**result, "status": GONE}
        except EbagAuthError:
            raise
        except EbagError as err:
            _LOGGER.warning("Could not read product %s: %s", line["product_id"], err)
            return {**result, "status": FAILED, "error": str(err)}
    history.set_gone(product.product_id, False)
    if product.price_eur is not None:
        history.observe(product.product_id, product.price_eur, only_known=True)
    result["current_unit_eur"] = str(product.price_eur) if product.price_eur is not None else None
    result["back_on"] = product.back_on.isoformat() if product.back_on else None
    result["status"] = OK if product.available else OUT_OF_STOCK
    return result


async def async_check_order(
    client: EbagClient, history: PriceHistory, order: dict[str, Any]
) -> dict[str, Any]:
    """The order with today's price beside what was paid, line by line and in total.

    The comparison is like for like: today's price of the same quantity as was paid for
    (a product sold by weight at the weight picked then), for the products that can be
    bought today. Products that cannot are counted apart, with what they cost then.
    """
    gate = asyncio.Semaphore(CHECK_AT_ONCE)
    checked = await asyncio.gather(
        *(_check_line(client, history, line, gate) for line in order["lines"])
    )
    paid_all = Decimal(0)
    paid_buyable = Decimal(0)
    now_buyable = Decimal(0)
    lines = []
    for line in checked:
        paid = Decimal(line["paid_total_eur"])
        paid_all += paid
        current = line.get("current_unit_eur")
        if line["status"] == OK and current is not None:
            now = (Decimal(current) * Decimal(line["quantity"])).quantize(CENT, ROUND_HALF_UP)
            paid_buyable += paid
            now_buyable += now
            line = {**line, "current_total_eur": str(now), "difference_eur": _money(now - paid)}
        lines.append(line)
    stuck = [line for line in lines if line["status"] != OK]
    return {
        **order,
        "lines": lines,
        "checked": True,
        "paid_total_eur": _money(paid_all),
        "buyable": len(lines) - len(stuck),
        "gone": sum(1 for line in stuck if line["status"] == GONE),
        "out_of_stock": sum(1 for line in stuck if line["status"] == OUT_OF_STOCK),
        "failed": sum(1 for line in stuck if line["status"] == FAILED),
        "unavailable_paid_eur": _money(
            sum((Decimal(line["paid_total_eur"]) for line in stuck), Decimal(0))
        ),
        "paid_buyable_eur": _money(paid_buyable),
        "current_buyable_eur": _money(now_buyable),
        "difference_eur": _money(now_buyable - paid_buyable),
    }


async def async_reorder(
    client: EbagClient,
    history: PriceHistory,
    order: dict[str, Any],
    product_ids: set[int] | None = None,
) -> list[dict[str, Any]]:
    """Put the order's products in the cart, those that can be bought, one by one.

    Each product is looked up first, so one that is gone or out of stock is reported and
    left out (not sent to the site to be refused), and a failure of one does not stop the
    others. `product_ids` limits it to some of the products. Only an authentication error
    stops everything.
    """
    results: list[dict[str, Any]] = []
    for line in order["lines"]:
        if product_ids is not None and line["product_id"] not in product_ids:
            continue
        quantity = reorder_quantity(Decimal(line["quantity"]))
        base = {
            "product_id": line["product_id"],
            "name": line["name"],
            "quantity": str(quantity),
        }
        try:
            product = await client.async_get_product(line["product_id"])
        except EbagNotFoundError:
            history.set_gone(line["product_id"], True)
            results.append({**base, "status": GONE})
            continue
        except EbagAuthError:
            raise
        except EbagError as err:
            results.append({**base, "status": FAILED, "error": str(err)})
            continue
        history.set_gone(product.product_id, False)
        if not product.available:
            results.append(
                {
                    **base,
                    "status": OUT_OF_STOCK,
                    "back_on": product.back_on.isoformat() if product.back_on else None,
                }
            )
            continue
        try:
            await client.async_add_to_cart(line["product_id"], float(quantity))
        except EbagAuthError:
            raise
        except EbagError as err:
            results.append({**base, "status": FAILED, "error": str(err)})
            continue
        results.append({**base, "status": "added"})
    return results
