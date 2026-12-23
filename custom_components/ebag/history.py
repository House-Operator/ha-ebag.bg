"""The products bought before, and what they cost each time.

Built from the delivered orders (see `order_import`) and from the prices seen in the
cart since. The current price always comes from eBag; this is only what it is compared
with, to say whether a product is dearer or cheaper than the last time it was bought.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, replace
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .api import OrderDetail, OrderLine

STORAGE_KEY = "ebag.history"
STORAGE_VERSION = 1

# The most prices kept for one product; the oldest go first.
MAX_POINTS = 500

SOURCE_ORDER = "order"  # the price paid in a delivered order
SOURCE_SEEN = "seen"  # the price the cart or the site showed on that day

TREND_HIGHER = "higher"
TREND_LOWER = "lower"
TREND_SAME = "same"

CENT = Decimal("0.01")

DATA_HISTORY: HassKey[PriceHistory] = HassKey("ebag_price_history")


_LOGGER = logging.getLogger(__name__)


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, ROUND_HALF_UP)


def _is_multiple(point: PricePoint, reference: PricePoint, following: PricePoint | None) -> bool:
    """Whether `point` is 2 to 20 times `reference`, and the price then goes back to it."""
    base = _cents(reference.unit_price_eur)
    if base <= 0:
        return False
    times = round(_cents(point.unit_price_eur) / base)
    if not 2 <= times <= 20:
        return False
    if abs(_cents(point.unit_price_eur) - times * base) > times * CENT:
        return False
    if following is None or following is reference:
        return True
    return abs(_cents(following.unit_price_eur) - base) <= base * Decimal("0.3")


@dataclass(frozen=True, slots=True)
class PricePoint:
    """The price of one unit of a product on a day."""

    day: date
    unit_price_eur: Decimal
    source: str
    regular_unit_price_eur: Decimal | None = None

    def as_dict(self) -> dict[str, str]:
        """The point as plain data, for storage and responses."""
        data = {"d": self.day.isoformat(), "p": str(self.unit_price_eur), "s": self.source}
        if self.regular_unit_price_eur is not None:
            data["r"] = str(self.regular_unit_price_eur)
        return data

    @classmethod
    def from_dict(cls, data: dict[str, str]) -> PricePoint:
        """Read a stored point."""
        return cls(
            day=date.fromisoformat(data["d"]),
            unit_price_eur=Decimal(data["p"]),
            source=data["s"],
            regular_unit_price_eur=Decimal(data["r"]) if "r" in data else None,
        )


@dataclass(frozen=True, slots=True)
class KnownProduct:
    """A product that was bought before."""

    product_id: int
    name: str
    name_en: str | None
    image_id: int | None
    unit_weight_text: str | None
    orders: int
    quantity: Decimal
    first_ordered: date
    last_ordered: date
    description: str | None = None
    category_id: int | None = None
    # Whether the product's page was read (it can be gone from the site: then it is done too).
    details_done: bool = False
    # Whether eBag no longer has the product: its page is gone, so it cannot be added.
    gone: bool = False

    def as_dict(self) -> dict[str, Any]:
        """The product as plain data, for storage and responses."""
        return {
            "product_id": self.product_id,
            "name": self.name,
            "name_en": self.name_en,
            "image_id": self.image_id,
            "unit_weight_text": self.unit_weight_text,
            "orders": self.orders,
            "quantity": str(self.quantity),
            "first_ordered": self.first_ordered.isoformat(),
            "last_ordered": self.last_ordered.isoformat(),
            "description": self.description,
            "category_id": self.category_id,
            "details_done": self.details_done,
            "gone": self.gone,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> KnownProduct:
        """Read a stored product."""
        return cls(
            product_id=data["product_id"],
            name=data["name"],
            name_en=data.get("name_en"),
            image_id=data.get("image_id"),
            unit_weight_text=data.get("unit_weight_text"),
            orders=data["orders"],
            quantity=Decimal(data["quantity"]),
            first_ordered=date.fromisoformat(data["first_ordered"]),
            last_ordered=date.fromisoformat(data["last_ordered"]),
            description=data.get("description"),
            category_id=data.get("category_id"),
            # Before `gone` was kept, a page the site did not have was "done" with no category.
            # Those are read once more, so the ones that are gone can be told apart.
            details_done=bool(data.get("details_done"))
            and ("gone" in data or data.get("category_id") is not None),
            gone=bool(data.get("gone")),
        )


@dataclass(frozen=True, slots=True)
class PriceTrend:
    """How a current price compares with the price paid the last time."""

    direction: str
    current_eur: Decimal
    last_paid_eur: Decimal
    last_paid_date: date
    diff_eur: Decimal
    diff_percent: float
    lowest_eur: Decimal
    highest_eur: Decimal

    def as_dict(self) -> dict[str, Any]:
        """The trend as plain data, for the cart sensor and the panel."""
        return {
            "direction": self.direction,
            "last_paid_eur": str(self.last_paid_eur),
            "last_paid_date": self.last_paid_date.isoformat(),
            "diff_eur": str(self.diff_eur),
            "diff_percent": self.diff_percent,
            "lowest_eur": str(self.lowest_eur),
            "highest_eur": str(self.highest_eur),
        }


class PriceHistory:
    """Persistent record of the delivered orders, their products and prices."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._orders: dict[str, date] = {}  # `OrderSummary.key` -> shipping date
        # `OrderSummary.key` -> {"id": the site's order id as last seen, "total": the final
        # amount, "products": {product id: quantity}}. Orders read before this was kept have
        # none until they are read again.
        self._order_lines: dict[str, dict[str, Any]] = {}
        # Orders whose prices were worked out the current way (see `_unit_price_eur`). The
        # others are read again and their prices replaced.
        self._priced: set[str] = set()
        self._repriced_now: set[tuple[int, date]] = set()
        self._products: dict[int, KnownProduct] = {}
        self._points: dict[int, list[PricePoint]] = {}
        self.complete = False  # every page of the order list was read once
        # What the last walk through every page of an account's order list found, by account
        # (config entry id): how many orders the list has, how many were delivered, and so on.
        self.walks: dict[str, dict[str, int]] = {}
        # Whether prices seen in cart lines of more than one were cleaned out (see
        # `drop_multiplied_cart_prices`); done once for the history of an earlier version.
        self._cart_prices_checked = False

    async def async_load(self) -> None:
        """Read what was saved."""
        data = await self._store.async_load() or {}
        self.complete = bool(data.get("complete"))
        self._cart_prices_checked = bool(data.get("cart_prices_checked"))
        self.walks = {
            str(account): {str(k): int(v) for k, v in walk.items()}
            for account, walk in (data.get("walks") or {}).items()
            if isinstance(walk, dict)
        }
        self._orders = {key: date.fromisoformat(day) for key, day in data.get("orders", {}).items()}
        self._priced = set(data.get("priced", []))
        self._order_lines = {
            key: {
                "id": lines.get("id"),
                "total": lines.get("total"),
                "products": {str(pid): str(qty) for pid, qty in lines.get("products", {}).items()},
                # What each product cost in the order; absent from orders read before it was kept.
                **(
                    {
                        "totals": {str(pid): str(t) for pid, t in lines["totals"].items()},
                        "units": {str(pid): str(u) for pid, u in lines.get("units", {}).items()},
                    }
                    if "totals" in lines
                    else {}
                ),
            }
            for key, lines in data.get("order_lines", {}).items()
        }
        self._products = {
            int(product_id): KnownProduct.from_dict(product)
            for product_id, product in data.get("products", {}).items()
        }
        self._points = {
            int(product_id): [PricePoint.from_dict(point) for point in points]
            for product_id, points in data.get("prices", {}).items()
        }
        if not self._cart_prices_checked:
            removed = self.drop_multiplied_cart_prices()
            if removed:
                _LOGGER.info("Removed %d prices that were those of several units", removed)

    # ---- reading ----------------------------------------------------------

    @property
    def order_count(self) -> int:
        """How many delivered orders were read."""
        return len(self._orders)

    @property
    def product_count(self) -> int:
        """How many different products were bought."""
        return len(self._products)

    def has_order(self, key: str | None) -> bool:
        """Whether an order (by `OrderSummary.key`) was already read."""
        return key is not None and key in self._orders

    def has_lines(self, key: str | None) -> bool:
        """Whether an order was read in full: its products kept and its prices worked out the
        current way. An order that was not is read again."""
        lines = self._order_lines.get(key) if key is not None else None
        return lines is not None and "totals" in lines and key in self._priced

    @property
    def unlinked_count(self) -> int:
        """How many read orders do not yet have their products kept (they are read again)."""
        return sum(1 for key in self._orders if not self.has_lines(key))

    def note_order_id(self, key: str, order_id: str | None) -> bool:
        """Keep the site's id of an order as last seen; True when it changed."""
        lines = self._order_lines.get(key)
        if lines is None or not order_id or lines["id"] == order_id:
            return False
        lines["id"] = order_id
        return True

    def orders(self) -> list[dict[str, Any]]:
        """The orders whose products are known, newest first."""
        found = [
            {
                "key": key,
                "date": self._orders[key].isoformat(),
                "total": lines["total"],
                "id": lines["id"],
                "products": len(lines["products"]),
            }
            for key, lines in self._order_lines.items()
            if key in self._orders
        ]
        found.sort(key=lambda order: (order["date"], order["key"]), reverse=True)
        return found

    def order_products(self, reference: str) -> dict[int, Decimal] | None:
        """The products of an order and how many of each, by its key or the site's id.

        None when no order matches (or its products are not known yet).
        """
        wanted = reference.strip().casefold()
        for key, lines in self._order_lines.items():
            if key.casefold() == wanted or (lines["id"] or "").casefold() == wanted:
                return {int(pid): Decimal(qty) for pid, qty in lines["products"].items()}
        return None

    def spend_by_month(self) -> list[dict[str, Any]]:
        """What the delivered orders cost, by the month they were delivered, oldest first.

        The total of an order is what was paid for it (its products, delivery and discounts),
        in euro. Months with no order are not listed. All accounts together: the history does
        not keep which account an order was made with. Two orders of one day with one total
        are one in the history, so they count once.
        """
        months: dict[str, dict[str, Any]] = {}
        for key, day in self._orders.items():
            total = self._order_total(key)
            if total is None:
                continue
            month = months.setdefault(day.strftime("%Y-%m"), {"total": Decimal(0), "orders": 0})
            month["total"] += total
            month["orders"] += 1
        return [
            {"month": name, "total": str(m["total"]), "orders": m["orders"]}
            for name, m in sorted(months.items())
        ]

    def _order_total(self, key: str) -> Decimal | None:
        # The total in the key is the one the order list gave; the order's own is the fallback.
        lines = self._order_lines.get(key)
        for text in (key.partition("|")[2], lines.get("total") if lines else None):
            try:
                return Decimal(text)  # type: ignore[arg-type]
            except (ArithmeticError, ValueError, TypeError):
                continue
        return None

    def order(self, reference: str) -> dict[str, Any] | None:
        """One order with its products and what each cost, by its key or the site's id.

        None when no order matches or its products were not read in full yet. Each line has
        the quantity bought, the price of one unit and of the whole line, as paid.
        """
        wanted = reference.strip().casefold()
        for key, lines in self._order_lines.items():
            if key.casefold() != wanted and (lines["id"] or "").casefold() != wanted:
                continue
            if not self.has_lines(key) or key not in self._orders:
                return None
            found = []
            for pid, quantity in lines["products"].items():
                product = self._products.get(int(pid))
                found.append(
                    {
                        "product_id": int(pid),
                        "name": product.name if product else pid,
                        "name_en": product.name_en if product else None,
                        "image_id": product.image_id if product else None,
                        "unit_weight_text": product.unit_weight_text if product else None,
                        "gone": bool(product and product.gone),
                        "quantity": quantity,
                        "paid_unit_eur": lines["units"].get(pid),
                        "paid_total_eur": lines["totals"][pid],
                    }
                )
            return {
                "key": key,
                "id": lines["id"],
                "date": self._orders[key].isoformat(),
                "total": lines["total"],
                "lines": found,
                "lines_total": str(sum((Decimal(t) for t in lines["totals"].values()), Decimal(0))),
            }
        return None

    def products(self) -> list[KnownProduct]:
        """Every product bought before, the most recently bought first."""
        return sorted(self._products.values(), key=lambda p: p.last_ordered, reverse=True)

    def pending_details(self) -> list[int]:
        """Products whose page was not read yet, the most bought first."""
        pending = [p for p in self._products.values() if not p.details_done]
        pending.sort(key=lambda p: (-p.orders, p.product_id))
        return [p.product_id for p in pending]

    def drop_multiplied_cart_prices(self) -> int:
        """Remove prices that were taken from a cart line of several units as the price of one.

        Before the cart's unit price was worked out properly, 3 of a product in the cart noted
        3 times its price as a price "seen". Such a point is recognised by being a whole
        multiple (2 to 20 times) of the price next to it, within a cent a unit, and by the price
        going back to that price afterwards (or there being nothing after it). A price paid in
        an order is never removed. Marks the check as done; returns how many were removed.
        """
        removed = 0
        for product_id, points in self._points.items():
            kept: list[PricePoint] = []
            for index, point in enumerate(points):
                following = points[index + 1] if index + 1 < len(points) else None
                reference = kept[-1] if kept else following
                if (
                    point.source == SOURCE_SEEN
                    and reference is not None
                    and _is_multiple(point, reference, following)
                ):
                    removed += 1
                    continue
                kept.append(point)
            points[:] = kept
            del product_id
        self._cart_prices_checked = True
        return removed

    def set_walk(self, account: str, walk: dict[str, int]) -> None:
        """Keep what the last walk through an account's whole order list found."""
        self.walks[account] = walk

    @property
    def details_count(self) -> int:
        """How many products have their page read."""
        return sum(1 for p in self._products.values() if p.details_done)

    def set_details(
        self,
        product_id: int,
        description: str | None,
        category_id: int | None,
        *,
        gone: bool = False,
    ) -> None:
        """Keep what the product's page says; `gone` marks a product the site no longer has."""
        known = self._products.get(product_id)
        if known is None:
            return
        self._products[product_id] = replace(
            known,
            description=description,
            category_id=category_id,
            details_done=True,
            gone=gone,
        )

    def set_gone(self, product_id: int, gone: bool) -> bool:
        """Note that eBag has, or no longer has, a product. True when that changed anything."""
        known = self._products.get(product_id)
        if known is None or known.gone == gone:
            return False
        self._products[product_id] = replace(known, gone=gone)
        return True

    def product(self, product_id: int) -> KnownProduct | None:
        """A product bought before."""
        return self._products.get(product_id)

    def points(self, product_id: int) -> list[PricePoint]:
        """The prices known for a product, oldest first."""
        return list(self._points.get(product_id, []))

    def last_paid(self, product_id: int) -> PricePoint | None:
        """The price paid in the most recent order of the product."""
        paid = [p for p in self._points.get(product_id, []) if p.source == SOURCE_ORDER]
        return max(paid, key=lambda p: p.day) if paid else None

    def trend(self, product_id: int, current: Decimal | None) -> PriceTrend | None:
        """Compare a current price with the one paid the last time; None without a history.

        Prices are compared in cents, as the site shows them: a price converted from
        the lev, or worked out from a weighed line, can differ from today's by a fraction
        of a cent without having changed.
        """
        last = self.last_paid(product_id)
        if last is None or current is None:
            return None
        now, before = _cents(current), _cents(last.unit_price_eur)
        diff = now - before
        if diff > 0:
            direction = TREND_HIGHER
        elif diff < 0:
            direction = TREND_LOWER
        else:
            direction = TREND_SAME
        prices = [_cents(p.unit_price_eur) for p in self._points[product_id]]
        return PriceTrend(
            direction=direction,
            current_eur=now,
            last_paid_eur=before,
            last_paid_date=last.day,
            diff_eur=diff,
            diff_percent=round(float(diff / before * 100), 1) if before else 0.0,
            lowest_eur=min([*prices, now]),
            highest_eur=max([*prices, now]),
        )

    # ---- changing ---------------------------------------------------------

    def record_order(self, key: str, detail: OrderDetail, order_id: str | None = None) -> bool:
        """Add the products and prices of a delivered order; False when it was read before.

        An order read before this kept which products it had gets that now, without its
        prices being counted a second time.
        """
        if detail.shipping_date is None:
            return False
        self._link_order(key, detail, order_id)
        if key in self._orders:
            if key not in self._priced:
                self._reprice(detail)
                self._priced.add(key)
            return False
        self._priced.add(key)
        day = detail.shipping_date
        self._orders[key] = day
        for line in detail.lines:
            self._remember_product(line, day)
            self._add_point(
                line.product_id,
                PricePoint(
                    day,
                    line.unit_price_eur,
                    SOURCE_ORDER,
                    line.regular_unit_price_eur if line.was_discounted else None,
                ),
            )
        return True

    def _reprice(self, detail: OrderDetail) -> None:
        """Replace the prices an order gave before with the ones worked out now."""
        day = detail.shipping_date
        if day is None:
            return
        for line in detail.lines:
            points = self._points.setdefault(line.product_id, [])
            if (line.product_id, day) not in self._repriced_now:
                # Dropped once per product and day, so two orders of one day both keep theirs.
                self._repriced_now.add((line.product_id, day))
                points[:] = [p for p in points if not (p.day == day and p.source == SOURCE_ORDER)]
            self._add_point(
                line.product_id,
                PricePoint(
                    day,
                    line.unit_price_eur,
                    SOURCE_ORDER,
                    line.regular_unit_price_eur if line.was_discounted else None,
                ),
            )

    def _link_order(self, key: str, detail: OrderDetail, order_id: str | None) -> None:
        products: dict[str, Decimal] = {}
        totals: dict[str, Decimal] = {}
        units: dict[str, Decimal] = {}
        for line in detail.lines:
            pid = str(line.product_id)
            products[pid] = products.get(pid, Decimal(0)) + line.quantity
            totals[pid] = totals.get(pid, Decimal(0)) + line.total_eur
            units[pid] = line.unit_price_eur
        self._order_lines[key] = {
            "id": order_id,
            "total": str(detail.final_amount_eur) if detail.final_amount_eur is not None else None,
            "products": {pid: str(qty) for pid, qty in products.items()},
            "totals": {pid: str(total) for pid, total in totals.items()},
            "units": {pid: str(unit) for pid, unit in units.items()},
        }

    def observe(
        self, product_id: int, unit_price: Decimal | None, *, only_known: bool = False
    ) -> bool:
        """Remember a price seen today; only when it differs from the last one known."""
        if unit_price is None or unit_price <= 0:
            return False
        if only_known and product_id not in self._points:
            return False
        points = self._points.setdefault(product_id, [])
        if points and _cents(points[-1].unit_price_eur) == _cents(unit_price):
            return False
        today = dt_util.now().date()
        # A price that changed again within the day replaces the one seen earlier that day.
        points[:] = [p for p in points if not (p.day == today and p.source == SOURCE_SEEN)]
        if points and _cents(points[-1].unit_price_eur) == _cents(unit_price):
            return False
        self._add_point(product_id, PricePoint(today, unit_price, SOURCE_SEEN))
        return True

    def _remember_product(self, line: OrderLine, day: date) -> None:
        known = self._products.get(line.product_id)
        if known is None:
            self._products[line.product_id] = KnownProduct(
                product_id=line.product_id,
                name=line.name,
                name_en=line.name_en,
                image_id=line.image_id,
                unit_weight_text=line.unit_weight_text,
                orders=1,
                quantity=line.quantity,
                first_ordered=day,
                last_ordered=day,
            )
            return
        # The newest order names the product; older ones only fill in what is missing.
        newest = day >= known.last_ordered
        self._products[line.product_id] = KnownProduct(
            product_id=line.product_id,
            name=line.name if newest else known.name,
            name_en=(line.name_en or known.name_en) if newest else (known.name_en or line.name_en),
            image_id=(line.image_id or known.image_id)
            if newest
            else (known.image_id or line.image_id),
            unit_weight_text=(
                (line.unit_weight_text or known.unit_weight_text)
                if newest
                else (known.unit_weight_text or line.unit_weight_text)
            ),
            orders=known.orders + 1,
            quantity=known.quantity + line.quantity,
            first_ordered=min(day, known.first_ordered),
            last_ordered=max(day, known.last_ordered),
            description=known.description,
            category_id=known.category_id,
            details_done=known.details_done,
            gone=known.gone,
        )

    def _add_point(self, product_id: int, point: PricePoint) -> None:
        points = self._points.setdefault(product_id, [])
        points.append(point)
        points.sort(key=lambda p: p.day)  # stable: points of one day keep their order
        del points[: max(0, len(points) - MAX_POINTS)]

    async def async_save(self, *, complete: bool | None = None) -> None:
        """Write everything to storage."""
        if complete is not None:
            self.complete = complete
        await self._store.async_save(
            {
                "complete": self.complete,
                "walks": self.walks,
                "cart_prices_checked": self._cart_prices_checked,
                "orders": {key: day.isoformat() for key, day in self._orders.items()},
                "order_lines": self._order_lines,
                "priced": sorted(self._priced),
                "products": {str(pid): p.as_dict() for pid, p in self._products.items()},
                "prices": {
                    str(pid): [point.as_dict() for point in points]
                    for pid, points in self._points.items()
                },
            }
        )
