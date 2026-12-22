"""Tests for the product database built from the orders: pages, pictures, prices, listing."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.api import EbagApiError, EbagNotFoundError, Product
from custom_components.ebag.api.models import html_to_text
from custom_components.ebag.barcodes import DATA_BARCODES
from custom_components.ebag.history import DATA_HISTORY, PriceHistory
from custom_components.ebag.images import images_for
from custom_components.ebag.order_import import async_import_details

from .conftest import make_entry
from .test_barcodes import _panel_ws
from .test_history import _detail
from .test_init import _setup


def _product(product_id: int, **changes: object) -> Product:
    base = {
        "product_id": product_id,
        "name": f"Product {product_id}",
        "name_en": None,
        "unit_weight_text": None,
        "price_eur": Decimal("1.00"),
        "available": True,
        "image_id": None,
        "image_url": None,
        "description": f"About {product_id}",
        "category_id": 12,
    }
    return Product(**{**base, **changes})  # type: ignore[arg-type]


def _site(products: dict[int, Product | Exception]) -> MagicMock:
    client = MagicMock()

    async def get(product_id: int) -> Product:
        found = products[product_id]
        if isinstance(found, Exception):
            raise found
        return found

    client.async_get_product = AsyncMock(side_effect=get)
    return client


def _history_with_orders(hass: HomeAssistant) -> PriceHistory:
    """Two orders that both contain every product of the fixture order."""
    history = PriceHistory(hass)
    history.record_order("a", _detail(date(2026, 11, 1)))
    history.record_order("b", _detail(date(2026, 12, 10)))
    return history


# ---- description text -------------------------------------------------------


def test_a_description_becomes_plain_text() -> None:
    html = (
        "<p><strong>Съставки:</strong> Брашно &amp; вода.</p>\n"
        "<p>Съхранение:   на <em>сухо</em> място</p><ul><li>едно</li><li>две</li></ul>"
        "<script>alert(1)</script>"
    )

    text = html_to_text(html)

    assert text is not None
    assert text.splitlines()[:2] == ["Съставки: Брашно & вода.", "Съхранение: на сухо място"]
    assert "<" not in text
    assert "едно\nдве" in text


@pytest.mark.parametrize("value", [None, "", "   ", "<p> </p>", 5])
def test_an_empty_description_is_nothing(value: object) -> None:
    assert html_to_text(value) is None


def test_a_very_long_description_is_cut() -> None:
    assert len(html_to_text("<p>" + "а" * 10_000 + "</p>") or "") == 4000


def test_a_product_page_gives_the_description_and_category() -> None:
    product = Product.from_api(
        {"id": 5, "name": "Хляб", "description": "<p>Вкусен</p>", "main_category_id": 77}
    )

    assert (product.description, product.category_id) == ("Вкусен", 77)


# ---- one price per line of every order -------------------------------------


async def test_each_order_adds_the_price_it_paid_for_every_product(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    first = _detail(date(2026, 11, 1))
    cheaper = _detail(date(2026, 12, 10))
    history.record_order("a", first)
    history.record_order("b", cheaper)

    for line in first.lines:
        days = [p.day for p in history.points(line.product_id)]
        assert days == [date(2026, 11, 1), date(2026, 12, 10)], line.name
        assert all(p.source == "order" for p in history.points(line.product_id))
        assert history.points(line.product_id)[0].unit_price_eur == line.unit_price_eur


async def test_a_product_in_many_orders_is_kept_once_with_its_count(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    detail = _detail(date(2026, 11, 1))
    history.record_order("a", detail)
    history.record_order("b", _detail(date(2026, 12, 10)))

    assert history.product_count == len(detail.lines)
    known = history.product(4618)
    assert known is not None
    assert known.orders == 2
    assert known.quantity == Decimal("4.000")
    assert (known.first_ordered, known.last_ordered) == (date(2026, 11, 1), date(2026, 12, 10))


# ---- reading the product pages and saving pictures ---------------------------


async def test_each_product_page_is_read_once_however_often_it_was_bought(
    hass: HomeAssistant,
) -> None:
    history = _history_with_orders(hass)
    ids = history.pending_details()
    client = _site({pid: _product(pid, image_id=pid * 10) for pid in ids})

    result = await async_import_details(hass, client, history, pause=0)

    assert sorted(c.args[0] for c in client.async_get_product.await_args_list) == sorted(ids)
    assert result.details == len(ids)
    assert history.pending_details() == []
    known = history.product(4618)
    assert known is not None
    assert (known.description, known.category_id, known.details_done) == ("About 4618", 12, True)
    assert known.orders == 2, "reading the page does not touch what the orders said"


async def test_a_second_run_asks_for_nothing_again(hass: HomeAssistant) -> None:
    history = _history_with_orders(hass)
    client = _site({pid: _product(pid) for pid in history.pending_details()})
    await async_import_details(hass, client, history, pause=0)
    client.async_get_product.reset_mock()

    result = await async_import_details(hass, client, history, pause=0)

    client.async_get_product.assert_not_awaited()
    assert result.details == 0


async def test_most_bought_products_are_read_first(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail(date(2026, 11, 1)))
    history.record_order("b", _detail(date(2026, 12, 10)))
    history.set_details(7, "x", 1)
    order = history.pending_details()

    assert 7 not in order
    assert order == sorted(order, key=lambda pid: (-history.product(pid).orders, pid))  # type: ignore[union-attr]


async def test_a_product_the_site_lost_is_marked_done_and_not_asked_again(
    hass: HomeAssistant,
) -> None:
    history = _history_with_orders(hass)
    products: dict[int, Product | Exception] = {
        pid: _product(pid) for pid in history.pending_details()
    }
    products[4618] = EbagNotFoundError("gone")
    client = _site(products)

    result = await async_import_details(hass, client, history, pause=0)

    known = history.product(4618)
    assert known is not None
    assert known.details_done
    assert known.description is None
    assert result.details_failed == 0
    assert 4618 not in history.pending_details()


async def test_a_failed_page_is_tried_again_next_time(hass: HomeAssistant) -> None:
    history = _history_with_orders(hass)
    products: dict[int, Product | Exception] = {
        pid: _product(pid) for pid in history.pending_details()
    }
    products[4618] = EbagApiError(503)
    client = _site(products)

    result = await async_import_details(hass, client, history, pause=0)

    assert result.details_failed == 1
    assert history.pending_details() == [4618]
    products[4618] = _product(4618)
    again = await async_import_details(hass, client, history, pause=0)
    assert again.details == 1
    assert history.pending_details() == []


async def test_pictures_are_saved_once_each_and_not_fetched_again(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    history = _history_with_orders(hass)
    wanted = {p.image_id for p in history.products() if p.image_id}
    assert wanted, "the fixture products have pictures"
    client = _site({pid: _product(pid) for pid in history.pending_details()})
    cache = images_for(hass)
    fetched: list[int] = []

    async def fetch(image_id: int) -> tuple[bytes, str]:
        fetched.append(image_id)
        return b"RIFF----WEBP", "image/webp"

    monkeypatch.setattr(cache, "_fetch", fetch)

    first = await async_import_details(hass, client, history, pause=0)
    second = await async_import_details(hass, client, history, pause=0)

    assert sorted(fetched) == sorted(wanted)
    assert first.pictures == len(wanted)
    assert second.pictures == 0
    assert await cache.async_saved_ids() == wanted


async def test_a_picture_that_fails_is_counted_and_tried_next_time(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    from custom_components.ebag.images import ImageError

    history = _history_with_orders(hass)
    client = _site({pid: _product(pid) for pid in history.pending_details()})
    cache = images_for(hass)

    async def fail(image_id: int) -> tuple[bytes, str]:
        raise ImageError("down", not_found=False)

    monkeypatch.setattr(cache, "_fetch", fail)

    result = await async_import_details(hass, client, history, pause=0)

    assert result.pictures == 0
    assert result.pictures_failed == len({p.image_id for p in history.products() if p.image_id})
    assert await cache.async_saved_ids() == set()


async def test_details_survive_a_restart(hass: HomeAssistant, hass_storage: dict) -> None:  # type: ignore[type-arg]
    history = _history_with_orders(hass)
    history.set_details(4618, "About it", 9)
    await history.async_save()

    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    known = reloaded.product(4618)
    assert known is not None
    assert (known.description, known.category_id, known.details_done) == ("About it", 9, True)
    assert reloaded.details_count == 1


# ---- the list the panel shows -----------------------------------------------


async def _listing(hass: HomeAssistant, hass_ws_client: WebSocketGenerator, **data: object) -> dict:  # type: ignore[type-arg]
    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/known_products", **data})
    return reply["result"]


async def test_the_listing_has_each_product_once_with_prices_and_barcodes(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    entry = make_entry()
    await _setup(hass, entry)
    history = hass.data[DATA_HISTORY]
    history.record_order("a", _detail(date(2026, 11, 1)))
    history.record_order("b", _detail(date(2026, 12, 10)))
    history.set_details(4618, "About it", 9)
    await hass.data[DATA_BARCODES].async_map(client, "3800082900567", 4618)

    page = await _listing(hass, hass_ws_client)

    ids = [item["product_id"] for item in page["items"]]
    assert len(ids) == len(set(ids)) == page["all_total"]
    item = next(i for i in page["items"] if i["product_id"] == 4618)
    assert item["barcodes"] == ["3800082900567"]
    assert item["orders"] == 2
    assert item["description"] == "About it"
    paid = [p["d"] for p in item["recent_prices"] if p["s"] == "order"]
    assert paid == ["2026-11-01", "2026-12-10"]
    assert page["unmapped_total"] == page["all_total"] - 1
    assert page["details_done"] == 1


async def test_the_listing_can_be_filtered_searched_and_paged(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())
    history = hass.data[DATA_HISTORY]
    history.record_order("a", _detail(date(2026, 12, 10)))
    await hass.data[DATA_BARCODES].async_map(client, "3800082900567", 4618)

    unmapped = await _listing(hass, hass_ws_client, filter="unmapped")
    mapped = await _listing(hass, hass_ws_client, filter="mapped")
    by_name = await _listing(hass, hass_ws_client, query="  САЛАТА кенар ")
    by_barcode = await _listing(hass, hass_ws_client, query="3800082900567")
    by_id = await _listing(hass, hass_ws_client, query="4618")
    first = await _listing(hass, hass_ws_client, limit=1)
    second = await _listing(hass, hass_ws_client, limit=1, offset=1)
    nothing = await _listing(hass, hass_ws_client, query="няма такъв")

    assert 4618 not in [i["product_id"] for i in unmapped["items"]]
    assert [i["product_id"] for i in mapped["items"]] == [4618]
    assert [i["product_id"] for i in by_name["items"]] == [4618]
    assert [i["product_id"] for i in by_barcode["items"]] == [4618]
    assert 4618 in [i["product_id"] for i in by_id["items"]]
    assert first["total"] == second["total"] > 1
    assert first["items"][0]["product_id"] != second["items"][0]["product_id"]
    assert nothing["items"] == []
    assert nothing["total"] == 0


async def test_the_listing_refuses_a_page_size_that_is_too_big(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())
    ws = await hass_ws_client(hass)

    await ws.send_json({"id": 1, "type": "ebag/known_products", "limit": 5000})
    reply = await ws.receive_json()

    assert reply["success"] is False


# ---- products that eBag no longer has ---------------------------------------------------------


async def test_a_product_page_that_is_gone_marks_the_product_gone(hass: HomeAssistant) -> None:
    history = _history_with_orders(hass)
    ids = history.pending_details()
    gone_id = ids[0]
    site = {pid: _product(pid) for pid in ids}
    site[gone_id] = EbagNotFoundError("gone")

    await async_import_details(hass, _site(site), history, pause=0)

    assert history.product(gone_id).gone is True  # type: ignore[union-attr]
    assert all(not history.product(pid).gone for pid in ids if pid != gone_id)  # type: ignore[union-attr]


async def test_gone_survives_a_restart(hass: HomeAssistant) -> None:
    history = _history_with_orders(hass)
    history.set_details(4618, None, None, gone=True)
    await history.async_save()
    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    assert reloaded.product(4618).gone is True  # type: ignore[union-attr]


async def test_products_done_before_gone_was_kept_are_read_again_when_they_have_no_category(
    hass: HomeAssistant,
) -> None:
    history = _history_with_orders(hass)
    history.set_details(4618, "About it", 9)
    history.set_details(7, None, None, gone=True)
    await history.async_save()
    stored = await history._store.async_load()
    for product in stored["products"].values():
        product.pop("gone", None)  # as saved before the flag existed
    await history._store.async_save(stored)
    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    pending = reloaded.pending_details()

    assert 7 in pending  # no category: it may have been a missing page, so it is asked again
    assert 4618 not in pending  # it has a category: its page was read


async def test_the_listing_says_which_products_are_gone(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())
    history = hass.data[DATA_HISTORY]
    history.record_order("a", _detail(date(2026, 11, 1)))
    history.set_gone(4618, True)

    result = await _listing(hass, hass_ws_client, filter="all")

    flags = {item["product_id"]: item["gone"] for item in result["items"]}
    assert flags[4618] is True
    assert flags[7] is False
