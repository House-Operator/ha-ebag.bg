"""Typed views of the eBag responses this integration uses."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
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


def _image_id(product: dict[str, Any]) -> int | None:
    """The id of the product's main picture; the site sends it as a number or a string."""
    raw = product.get("main_image_id")
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw if raw > 0 else None
    if isinstance(raw, str) and raw.isascii() and raw.isdigit():
        return int(raw) or None
    return None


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
            available=product.get("is_available") is True,
            image_id=image_id,
            image_url=_image_url(image_id),
        )


@dataclass(frozen=True, slots=True)
class CartItem:
    """One line of the cart."""

    product_id: int
    name: str
    quantity: float
    unit_price_eur: Decimal | None
    available: bool
    unit_weight_text: str | None
    name_en: str | None = None
    image_url: str | None = None
    image_id: int | None = None

    @property
    def line_total_eur(self) -> Decimal | None:
        """Unit price times quantity, or None without a price."""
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
        return cls(
            product_id=product_id,
            name=_text(product.get("name")) or _text(product.get("name_en")) or str(product_id),
            quantity=float(quantity) if isinstance(quantity, int | float) else 0.0,
            unit_price_eur=_amount(item.get("price_eur")),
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
