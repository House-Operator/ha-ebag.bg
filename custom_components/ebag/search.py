"""Finding products by name: what was bought before, and eBag's own search.

The products bought before are searched at once, from the saved history. eBag's search (the
one the website uses) finds the rest. A person who is offline from eBag, or whose search
is slow, still gets the first part.
"""

from __future__ import annotations

import logging
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlencode

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import EbagClient, EbagError, EbagNotFoundError
from .api.models import expected_back, is_orderable
from .barcodes import BarcodeStore
from .catalog import known_products_page
from .history import PriceHistory

_LOGGER = logging.getLogger(__name__)

# The website's own search service. Its application id and key are the public, search-only
# ones that every visitor's browser is given; they cannot change anything.
SEARCH_URL = "https://jmjmdq9hhx-dsn.algolia.net/1/indexes/*/queries"
SEARCH_APP_ID = "JMJMDQ9HHX"
SEARCH_KEY = "42ca9458d9354298c7016ce9155d8481"
SEARCH_INDEX = "products"
TIMEOUT = aiohttp.ClientTimeout(total=8)
MAX_LIVE_HITS = 30
MAX_BODY_BYTES = 2_000_000


class SearchError(Exception):
    """eBag's search could not be reached or gave an answer that was not understood."""


def _price(value: Any) -> str | None:
    """A price as the text "1.86"; the search sends numbers, and 0 or missing means none."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        amount = Decimal(str(value)).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    return str(amount) if amount > 0 else None


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _text(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def live_hit(raw: Any) -> dict[str, Any] | None:
    """One search hit as the panel shows a product; None when it has no id or name."""
    if not isinstance(raw, dict):
        return None
    product_id = _positive_int(raw.get("id"))
    name = _text(raw.get("name_bg")) or _text(raw.get("name_en"))
    if product_id is None or name is None:
        return None
    # A product on offer has a promotional price; the current one is what is charged.
    price = _price(raw.get("current_price_eur")) or _price(raw.get("price_eur"))
    return {
        "product_id": product_id,
        "name": name,
        "name_en": _text(raw.get("name_en")),
        "image_id": _positive_int(raw.get("main_image_id")),
        "unit_weight_text": _text(raw.get("unit_weight_text_value_bg")),
        "price_eur": price,
        "available": is_orderable(raw),
        "back_on": back.isoformat() if (back := expected_back(raw)) else None,
        "gone": False,
    }


async def async_live_search(hass: HomeAssistant, query: str, limit: int) -> list[dict[str, Any]]:
    """Ask eBag's search for products.

    Raises:
        SearchError: if the search could not be reached or its answer was not understood.
    """
    body = {
        "requests": [
            {
                "indexName": SEARCH_INDEX,
                "params": urlencode({"query": query, "hitsPerPage": min(limit, MAX_LIVE_HITS)}),
            }
        ]
    }
    try:
        async with async_get_clientsession(hass).post(
            SEARCH_URL,
            json=body,
            headers={
                "x-algolia-application-id": SEARCH_APP_ID,
                "x-algolia-api-key": SEARCH_KEY,
            },
            timeout=TIMEOUT,
        ) as response:
            if response.status != 200:
                raise SearchError(f"eBag search answered HTTP {response.status}")
            data = await response.json(content_type=None)
    except (aiohttp.ClientError, TimeoutError, ValueError) as err:
        raise SearchError(f"eBag search could not be reached: {err}") from err
    try:
        hits = data["results"][0]["hits"]
    except (KeyError, IndexError, TypeError) as err:
        raise SearchError("eBag search gave an answer that was not understood") from err
    if not isinstance(hits, list):
        raise SearchError("eBag search gave an answer that was not understood")
    found = [hit for raw in hits if (hit := live_hit(raw)) is not None]
    return found[:limit]


async def async_lookup_id(
    client: EbagClient, history: PriceHistory, product_id: int
) -> dict[str, Any]:
    """The product with this number, asked of eBag: found, or marked as gone.

    Raises:
        SearchError: if eBag could not be asked.
    """
    try:
        product = await client.async_get_product(product_id)
    except EbagNotFoundError:
        known = history.product(product_id)
        return {
            "product_id": product_id,
            "name": known.name if known else f"Product {product_id}",
            "name_en": known.name_en if known else None,
            "image_id": known.image_id if known else None,
            "unit_weight_text": known.unit_weight_text if known else None,
            "price_eur": None,
            "available": False,
            "back_on": None,
            "gone": True,
        }
    except EbagError as err:
        raise SearchError(f"eBag could not be asked about product {product_id}: {err}") from err
    return {
        "product_id": product.product_id,
        "name": product.name,
        "name_en": product.name_en,
        "image_id": product.image_id,
        "unit_weight_text": product.unit_weight_text,
        "price_eur": _price(str(product.price_eur)) if product.price_eur is not None else None,
        "available": product.available,
        "back_on": product.back_on.isoformat() if product.back_on else None,
        "gone": False,
    }


def local_search(
    history: PriceHistory, store: BarcodeStore, query: str, limit: int
) -> list[dict[str, Any]]:
    """The products bought before that match, the most bought first."""
    page = known_products_page(history, store, query=query, only="all", offset=0, limit=limit)
    return [
        {
            "product_id": item["product_id"],
            "name": item["name"],
            "name_en": item["name_en"],
            "image_id": item["image_id"],
            "unit_weight_text": item["unit_weight_text"],
            "price_eur": item["recent_prices"][-1]["p"] if item["recent_prices"] else None,
            "available": None,
            "barcodes": item["barcodes"],
            "orders": item["orders"],
            "bought_before": True,
            "gone": item["gone"],
        }
        for item in page["items"]
    ]


def merge_results(
    local: list[dict[str, Any]], live: list[dict[str, Any]], limit: int
) -> list[dict[str, Any]]:
    """Bought products first, then what eBag found; each product once.

    A product found both ways keeps what was bought (its barcodes) and takes eBag's
    price and availability, which are today's.
    """
    merged: dict[int, dict[str, Any]] = {item["product_id"]: dict(item) for item in local}
    for hit in live:
        existing = merged.get(hit["product_id"])
        if existing is None:
            merged[hit["product_id"]] = {**hit, "barcodes": [], "orders": 0, "bought_before": False}
            continue
        existing["price_eur"] = hit["price_eur"] or existing["price_eur"]
        existing["available"] = hit["available"]
        existing["back_on"] = hit["back_on"]
        existing["gone"] = hit["gone"]
        existing["image_id"] = existing["image_id"] or hit["image_id"]
    return list(merged.values())[:limit]
