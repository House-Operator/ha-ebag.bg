"""Typed views of the eBag responses this integration uses."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from html import unescape
from html.parser import HTMLParser
from typing import Any

from .exceptions import EbagParseError

SITE_URL = "https://ebag.bg"
PRODUCT_IMAGE_SIZE = 400


def product_image_url(image_id: int) -> str:
    """Address of a picture, by its image id (the site serves it without sign-in).

    The number in the address is the picture's own id (`main_image_id` of the product),
    not the product's. With a product id the site answers with a grey placeholder.
    """
    return f"{SITE_URL}/products/images/{image_id}/{PRODUCT_IMAGE_SIZE}/webp"


# Bulgaria's fixed conversion rate and the day the euro replaced the lev.
BGN_PER_EUR = Decimal("1.95583")
EURO_SINCE = date(2026, 1, 1)
ORDER_FINISHED = 4  # `order_status` of a delivered order
CENT = Decimal("0.01")
UNIT_PRICE = Decimal("0.0001")


def _as_dict(raw: Any, what: str) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise EbagParseError(f"{what} is not a JSON object")
    return raw


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


MAX_DESCRIPTION_CHARS = 4000
_BLOCK_TAGS = frozenset({"p", "br", "li", "ul", "ol", "div", "h1", "h2", "h3", "h4", "tr"})


class _TextExtractor(HTMLParser):
    """Turns the site's HTML description into plain text; tags are dropped, never kept."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def html_to_text(value: Any) -> str | None:
    """Plain text of an HTML description, with paragraphs on their own lines; None if empty."""
    if not isinstance(value, str) or not value.strip():
        return None
    parser = _TextExtractor()
    parser.feed(value)
    parser.close()
    lines = (
        re.sub(r"[ \t\u00a0]+", " ", unescape(line)).strip()
        for line in "".join(parser.parts).splitlines()
    )
    text = "\n".join(line for line in lines if line)
    return text[:MAX_DESCRIPTION_CHARS] or None


def _int(value: Any, default: int = 0) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def _optional_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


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
    status: int | None = None
    # More of what the list says about an order (what the site calls these is kept in the names).
    tracking_status: str | None = None
    payment_status: int | None = None
    payment_method: int | None = None
    pay_id: str | None = None
    phone: str | None = None
    is_additional: bool = False
    can_pay: bool = False  # the site shows a button to pay (more) for the order

    @property
    def is_finished(self) -> bool:
        """Whether the order was delivered, so its lines will not change any more."""
        return self.status == ORDER_FINISHED

    @property
    def key(self) -> str | None:
        """What identifies the order in the price history: its date and total.

        The site's own id is encrypted and not known to stay the same between sessions,
        so it is not used to tell whether an order was read before.
        """
        if self.shipping_date is None or self.total_eur is None:
            return None
        return f"{self.shipping_date.isoformat()}|{self.total_eur}"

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
            status=order["order_status"] if isinstance(order.get("order_status"), int) else None,
            tracking_status=_text(order.get("tracking_status")),
            payment_status=_optional_int(order.get("last_payment_status")),
            payment_method=_optional_int(order.get("last_payment_method")),
            pay_id=_text(order.get("pay_encrypted_id")),
            phone=_text(order.get("phone")),
            is_additional=order.get("is_additional_order") is True,
            can_pay=order.get("show_pay_button") is True,
        )


@dataclass(frozen=True, slots=True)
class OrderPage:
    """One page of the order list."""

    orders: list[OrderSummary]
    page: int
    pages: int
    # What the site's own `next` link says. `pages` is only an estimate from `count`,
    # which can include orders the list leaves out, so this wins when it is known.
    has_next: bool | None = None

    @property
    def is_last(self) -> bool:
        """Whether there is no page after this one."""
        if not self.orders:
            return True
        if self.has_next is not None:
            return not self.has_next
        return self.page >= self.pages


@dataclass(frozen=True, slots=True)
class OrderLine:
    """One product of a delivered order, with what it cost."""

    product_id: int
    name: str
    name_en: str | None
    image_id: int | None
    unit_weight_text: str | None
    quantity: Decimal
    total_eur: Decimal
    unit_price_eur: Decimal
    regular_unit_price_eur: Decimal | None
    # The figures the site sent for the line, as text, so a price can be checked against them.
    raw: dict[str, str | None] = field(default_factory=dict, compare=False, repr=False)

    @property
    def was_discounted(self) -> bool:
        """Whether the product was cheaper than its regular price on that day."""
        return (
            self.regular_unit_price_eur is not None
            and self.regular_unit_price_eur > self.unit_price_eur
        )


@dataclass(frozen=True, slots=True)
class OrderDetail:
    """The products of one order, from `/orders/{id}/details/json`.

    On the site a line's `price` and `price_eur` are what the whole line cost (the
    quantity times the unit price; for weighed products the quantity is the weight
    picked), and the lines add up to the order's final amount. The price of one unit
    is therefore the line's price divided by its quantity.
    """

    shipping_date: date | None
    final_amount_eur: Decimal | None
    lines: tuple[OrderLine, ...]
    # The order's totals as the site sent them (in lev and in euro), for checking.
    raw_totals: dict[str, str | None] = field(default_factory=dict, compare=False, repr=False)

    @property
    def lines_total_eur(self) -> Decimal:
        """The sum of the lines; equals the order's final amount when every line was read."""
        return sum((line.total_eur for line in self.lines), Decimal(0))

    @classmethod
    def from_api(cls, raw: Any, shipping_date: date | None) -> OrderDetail:
        """Build from the detail response of an order that shipped on `shipping_date`."""
        detail = _as_dict(raw, "Order detail")
        groups = detail.get("grouped_items")
        if not isinstance(groups, list):
            raise EbagParseError("Missing 'grouped_items' in the order detail")
        lines = []
        for group in groups:
            entries = group.get("group_items") if isinstance(group, dict) else None
            for entry in entries if isinstance(entries, list) else []:
                line = _order_line(entry, shipping_date)
                if line is not None:
                    lines.append(line)
        return cls(
            shipping_date=shipping_date,
            final_amount_eur=_amount(detail.get("overall_final_amount_eur")),
            lines=tuple(lines),
            raw_totals={
                name: _raw_text(detail.get(name))
                for name in ("overall_final_amount", "overall_final_amount_eur")
            },
        )


def _raw_text(value: Any) -> str | None:
    """A figure the site sent, as text; None when it sent none."""
    return None if value is None or isinstance(value, (dict, list)) else str(value)


def _order_line(raw: Any, shipping_date: date | None) -> OrderLine | None:
    """One line of an order; None when it has no usable product, quantity or price."""
    if not isinstance(raw, dict):
        return None
    live = raw["product"] if isinstance(raw.get("product"), dict) else {}
    saved = raw["product_saved"] if isinstance(raw.get("product_saved"), dict) else {}
    product_id = _positive_int(live.get("id")) or _positive_int(saved.get("id"))
    quantity = _amount(raw.get("quantity"))
    total = _line_total_eur(raw, "price", shipping_date)
    if product_id is None or quantity is None or quantity <= 0 or total is None:
        return None
    regular = _line_total_eur(raw, "regular_price", shipping_date)
    name = (
        _text(live.get("name"))
        or _text(raw.get("product_saved_name"))
        or _text(saved.get("name_bg"))
        or _text(saved.get("name_en"))
        or str(product_id)
    )
    return OrderLine(
        product_id=product_id,
        name=name,
        name_en=_text(saved.get("name_en")),
        image_id=_image_id(live),
        unit_weight_text=_text(live.get("unit_weight_text")),
        quantity=quantity,
        total_eur=total.quantize(CENT, ROUND_HALF_UP),
        unit_price_eur=_unit_price_eur(raw, "price", shipping_date, quantity)
        or (total / quantity).quantize(UNIT_PRICE, ROUND_HALF_UP),
        regular_unit_price_eur=(
            _unit_price_eur(raw, "regular_price", shipping_date, quantity)
            if regular is not None
            else None
        ),
        raw={
            name: _raw_text(raw.get(name))
            for name in ("quantity", "price", "price_eur", "regular_price", "regular_price_eur")
        },
    )


def _positive_int(value: Any) -> int | None:
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _line_total_eur(raw: dict[str, Any], field: str, shipping_date: date | None) -> Decimal | None:
    """What a line cost in euro, at full precision.

    The site shows euro prices next to lev (BGN) ones, converted at the fixed rate and
    rounded to the cent. Before the euro replaced the lev the shop's own price was the
    leva one, so for those orders it is converted back: that is the amount that was
    charged, without the second rounding.
    """
    eur = _amount(raw.get(f"{field}_eur"))
    bgn = _amount(raw.get(field))
    if bgn is not None and shipping_date is not None and shipping_date < EURO_SINCE:
        return bgn / BGN_PER_EUR
    return eur if eur is not None else (bgn / BGN_PER_EUR if bgn is not None else None)


def _unit_price_eur(
    raw: dict[str, Any], field: str, shipping_date: date | None, quantity: Decimal
) -> Decimal | None:
    """The shop's price of one unit (one piece, or one kilo), in euro.

    A line's price is the whole line: for a weighed product the price of the weight that was
    picked, rounded to the cent. Dividing it by the weight gives the shop's price plus a
    little noise (2.79 lev a kilo comes out as 5.4928 or 5.5020 depending on the weight). The
    shop's prices are whole cents in the currency of the day, so the quotient is rounded to
    the cent in that currency: the lev before 2026 (then converted at the fixed rate), the
    euro since. Every order that bought the product at one price then gives one figure.
    """
    eur = _amount(raw.get(f"{field}_eur"))
    bgn = _amount(raw.get(field))
    if bgn is not None and shipping_date is not None and shipping_date < EURO_SINCE:
        return ((bgn / quantity).quantize(CENT, ROUND_HALF_UP) / BGN_PER_EUR).quantize(
            UNIT_PRICE, ROUND_HALF_UP
        )
    if eur is not None:
        return (eur / quantity).quantize(CENT, ROUND_HALF_UP).quantize(UNIT_PRICE)
    if bgn is not None:
        return ((bgn / quantity).quantize(CENT, ROUND_HALF_UP) / BGN_PER_EUR).quantize(
            UNIT_PRICE, ROUND_HALF_UP
        )
    return None


def _image_id(product: dict[str, Any]) -> int | None:
    """The id of the product's main picture; the site sends it as a number or a string."""
    raw = product.get("main_image_id")
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw if raw > 0 else None
    if isinstance(raw, str) and raw.isascii() and raw.isdigit():
        return int(raw) or None
    return None


def is_orderable(raw: dict[str, Any]) -> bool:
    """Whether a product can be put in the cart now.

    The site can say a product is available while none is in stock ("Скоро в наличност",
    coming soon): its `available_quantity` is 0 and eBag refuses to add it.
    """
    quantity = raw.get("available_quantity")
    in_stock = (
        True
        if isinstance(quantity, bool) or not isinstance(quantity, (int, float))
        else quantity > 0
    )
    return raw.get("is_available") is True and in_stock


def expected_back(raw: dict[str, Any]) -> date | None:
    """The day a product that is not orderable now is expected to be in stock again."""
    return None if is_orderable(raw) else _date(raw.get("expected_supply_date"))


def _image_url(image_id: int | None) -> str | None:
    return product_image_url(image_id) if image_id is not None else None


@dataclass(frozen=True, slots=True)
class Product:
    """A catalogue product, from the public `/products/{id}/json`."""

    product_id: int
    name: str
    name_en: str | None
    unit_weight_text: str | None
    price_eur: Decimal | None
    available: bool
    image_id: int | None
    image_url: str | None
    description: str | None = None  # plain text: ingredients, storage, and so on
    category_id: int | None = None
    back_on: date | None = None  # when a product that is out of stock is expected again

    @classmethod
    def from_api(cls, raw: Any) -> Product:
        """Build from the product response body."""
        product = _as_dict(raw, "Product response")
        product_id = product.get("id")
        if not isinstance(product_id, int) or isinstance(product_id, bool):
            raise EbagParseError("Product has no id")
        image_id = _image_id(product)
        return cls(
            product_id=product_id,
            name=_text(product.get("name")) or _text(product.get("name_en")) or str(product_id),
            name_en=_text(product.get("name_en")),
            unit_weight_text=_text(product.get("unit_weight_text")),
            price_eur=_amount(product.get("current_price_eur")),
            available=is_orderable(product),
            back_on=expected_back(product),
            image_id=image_id,
            image_url=_image_url(image_id),
            description=html_to_text(product.get("description")),
            category_id=product.get("main_category_id")
            if isinstance(product.get("main_category_id"), int)
            and not isinstance(product.get("main_category_id"), bool)
            else None,
        )


def _cart_unit_price(
    product: dict[str, Any], line_price: Decimal | None, quantity: float
) -> tuple[Decimal | None, Decimal | None]:
    """The price of ONE unit of a cart line, and the line's price when that was used.

    The product in the line carries its own price for one unit (`current_price_eur`, the one
    charged now, a promotion included); that is used when it is there. Otherwise the line's
    `price_eur` is taken as what the whole line costs, as in an order, and divided by the
    quantity, to the cent as the shop shows it. Comparing a line's price with a unit price
    without this made 3 of a product look three times as dear as 1.
    """
    for name in ("current_price_eur", "price_promo_eur", "price_eur"):
        unit = _amount(product.get(name))
        if unit is not None and unit > 0:
            return unit, None
    if line_price is None or quantity <= 0:
        return None, line_price
    return (line_price / Decimal(str(quantity))).quantize(CENT, ROUND_HALF_UP), line_price


@dataclass(frozen=True, slots=True)
class CartItem:
    """One line of the cart."""

    product_id: int
    name: str
    quantity: float
    # The price of ONE unit, never of the whole line (see `_cart_unit_price`).
    unit_price_eur: Decimal | None
    available: bool
    unit_weight_text: str | None
    name_en: str | None = None
    image_url: str | None = None
    image_id: int | None = None
    line_price_eur: Decimal | None = None  # the line's price, when the unit price came from it

    @property
    def line_total_eur(self) -> Decimal | None:
        """What the line costs: unit price times quantity (or the line's own price, when the
        unit price was worked out from it)."""
        if self.line_price_eur is not None:
            return self.line_price_eur
        if self.unit_price_eur is None:
            return None
        return (self.unit_price_eur * Decimal(str(self.quantity))).quantize(Decimal("0.01"))

    @classmethod
    def from_api(cls, raw: Any) -> CartItem:
        """Build from one element of the cart's `items` list."""
        item = _as_dict(raw, "Cart item")
        product = _as_dict(item.get("product"), "Cart item 'product'")
        product_id = product.get("id")
        if not isinstance(product_id, int) or isinstance(product_id, bool):
            raise EbagParseError("Cart item has no product id")
        quantity = item.get("quantity")
        image_id = _image_id(product)
        count = float(quantity) if isinstance(quantity, int | float) else 0.0
        unit_price, line_price = _cart_unit_price(product, _amount(item.get("price_eur")), count)
        return cls(
            product_id=product_id,
            name=_text(product.get("name")) or _text(product.get("name_en")) or str(product_id),
            quantity=count,
            unit_price_eur=unit_price,
            line_price_eur=line_price,
            available=item.get("available") is True,
            unit_weight_text=_text(product.get("unit_weight_text")),
            name_en=_text(product.get("name_en")),
            image_url=_image_url(image_id),
            image_id=image_id,
        )


@dataclass(frozen=True, slots=True)
class Cart:
    """The current shopping cart, from `/cart/json`."""

    items: tuple[CartItem, ...]
    total_eur: Decimal | None

    @property
    def item_count(self) -> int:
        """Number of lines in the cart."""
        return len(self.items)

    @classmethod
    def from_api(cls, raw: Any) -> Cart:
        """Build from the `/cart/json` response body."""
        cart = _as_dict(raw, "Cart response")
        items = cart.get("items")
        if not isinstance(items, list):
            raise EbagParseError("Cart has no 'items' list")
        totals = cart.get("totals_and_savings")
        total = _amount(totals.get("total_eur")) if isinstance(totals, dict) else None
        return cls(items=tuple(CartItem.from_api(item) for item in items), total_eur=total)
