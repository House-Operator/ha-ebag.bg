"""The cart as plain data for the cart sensor and the scanner panel."""

from __future__ import annotations

from typing import Any

from .api import Cart, CartItem
from .barcodes import BarcodeStore
from .history import PriceHistory


def cart_item_as_dict(
    item: CartItem, barcodes: BarcodeStore, history: PriceHistory | None = None
) -> dict[str, Any]:
    """One cart line, with the barcodes mapped to its product and its price compared with
    what was paid the last time."""
    trend = history.trend(item.product_id, item.unit_price_eur) if history else None
    mapped = [mapping.barcode for mapping in barcodes.for_product(item.product_id)]
    return {
        "product_id": item.product_id,
        "name": item.name,
        "name_en": item.name_en,
        "unit_weight_text": item.unit_weight_text,
        "quantity": item.quantity,
        "unit_price_eur": str(item.unit_price_eur) if item.unit_price_eur is not None else None,
        "line_total_eur": str(item.line_total_eur) if item.line_total_eur is not None else None,
        "available": item.available,
        "image_url": item.image_url,
        "image_id": item.image_id,
        "barcode": mapped[0] if mapped else None,
        "barcodes": mapped,
        "price_trend": trend.as_dict() if trend else None,
    }


def cart_as_list(
    cart: Cart, barcodes: BarcodeStore, history: PriceHistory | None = None
) -> list[dict[str, Any]]:
    """Every line of the cart."""
    return [cart_item_as_dict(item, barcodes, history) for item in cart.items]
