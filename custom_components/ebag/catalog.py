"""The products bought before, as the panel lists them: searchable, with their barcodes."""

from __future__ import annotations

from typing import Any

from .barcodes import BarcodeStore
from .history import KnownProduct, PriceHistory

FILTERS = ("all", "unmapped", "mapped")
RECENT_PRICES = 8


def _fold(text: str | None) -> str:
    return " ".join((text or "").casefold().split())


def _matches(product: KnownProduct, barcodes: list[str], words: list[str]) -> bool:
    haystack = _fold(
        " ".join([product.name, product.name_en or "", str(product.product_id), *barcodes])
    )
    return all(word in haystack for word in words)


def known_products_page(
    history: PriceHistory,
    store: BarcodeStore,
    *,
    query: str,
    only: str,
    offset: int,
    limit: int,
    order: str | None = None,
) -> dict[str, Any]:
    """One page of the bought products, the most bought first.

    Each product appears once however many orders it was in. `unmapped_total` is how many
    have no barcode yet, which is what the person is offered to map.
    """
    by_product: dict[int, list[str]] = {}
    for mapping in store.all():
        by_product.setdefault(mapping.product_id, []).append(mapping.barcode)
    products = sorted(
        history.products(), key=lambda p: (-p.orders, -p.last_ordered.toordinal(), p.product_id)
    )
    words = _fold(query).split()
    in_order: dict[int, Any] | None = None
    if order:
        in_order = history.order_products(order)
        # An order that is not known (or whose products are not kept yet) shows nothing, not
        # everything: the person asked for that order's products.
        products = [p for p in products if in_order is not None and p.product_id in in_order]
    chosen = [
        p
        for p in products
        if (only == "all" or (only == "mapped") == bool(by_product.get(p.product_id)))
        and _matches(p, by_product.get(p.product_id, []), words)
    ]
    items = []
    for product in chosen[offset : offset + limit]:
        points = history.points(product.product_id)
        items.append(
            {
                **product.as_dict(),
                "barcodes": sorted(by_product.get(product.product_id, [])),
                "recent_prices": [point.as_dict() for point in points[-RECENT_PRICES:]],
                "price_points": len(points),
                **({"in_order": str(in_order[product.product_id])} if in_order is not None else {}),
            }
        )
    return {
        "items": items,
        "total": len(chosen),
        "offset": offset,
        "all_total": len(products),
        "unmapped_total": sum(1 for p in products if not by_product.get(p.product_id)),
        "order_found": in_order is not None if order else None,
        "details_done": history.details_count,
    }
