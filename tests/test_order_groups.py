"""Tests for grouping the products by the order they came in."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import MagicMock

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.barcodes import DATA_BARCODES
from custom_components.ebag.catalog import known_products_page
from custom_components.ebag.history import DATA_HISTORY, PriceHistory
from custom_components.ebag.order_import import async_import_orders, has_unread_orders

from .conftest import make_entry
from .test_barcodes import _panel_ws
from .test_history import _client, _detail, _summary
from .test_init import _setup

KEY = "2026-12-10|45.10"


def _two_orders(hass: HomeAssistant) -> PriceHistory:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(date(2026, 12, 10)), "718A1BAFC21FA921")
    # A second order with only one of the products, so the groups differ.
    small = _detail(date(2026, 11, 1))
    history.record_order(
        "2026-11-01|3.58",
        type(small)(small.shipping_date, small.final_amount_eur, small.lines[:1]),
        "AAAA0000BBBB1111",
    )
    return history


async def test_an_order_keeps_which_products_it_had_and_how_many(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(date(2026, 12, 10)), "718A1BAFC21FA921")

    products = history.order_products(KEY)

    assert products is not None
    assert products[4618] == Decimal("2.000")
    assert set(products) == {line.product_id for line in _detail().lines}


async def test_an_order_is_found_by_the_sites_id_in_any_case_and_by_its_key(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(date(2026, 12, 10)), "718A1BAFC21FA921")

    by_id = history.order_products("718a1bafc21fa921")
    by_key = history.order_products(KEY)

    assert by_id is not None
    assert by_id == by_key
    assert history.order_products("nope") is None


async def test_the_same_product_on_two_lines_of_an_order_is_added_up(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    detail = _detail(date(2026, 12, 10))
    twice = type(detail)(
        detail.shipping_date, detail.final_amount_eur, (detail.lines[0], detail.lines[0])
    )
    history.record_order(KEY, twice, "X")

    assert history.order_products(KEY)[detail.lines[0].product_id] == detail.lines[0].quantity * 2  # type: ignore[index]


async def test_the_orders_are_listed_newest_first_with_their_id_and_total(
    hass: HomeAssistant,
) -> None:
    history = _two_orders(hass)

    orders = history.orders()

    assert [o["date"] for o in orders] == ["2026-12-10", "2026-11-01"]
    assert orders[0]["id"] == "718A1BAFC21FA921"
    assert orders[0]["total"] == "45.10"
    assert orders[0]["products"] == len(_detail().lines)
    assert orders[1]["products"] == 1


async def test_the_groups_survive_a_restart(hass: HomeAssistant) -> None:
    history = _two_orders(hass)
    await history.async_save()
    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    assert reloaded.orders() == history.orders()
    assert reloaded.order_products("718A1BAFC21FA921") == history.order_products(KEY)


async def test_an_order_read_before_the_groups_existed_is_read_again_without_counting_twice(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(date(2026, 12, 10)), "718A1BAFC21FA921")
    await history.async_save()
    stored = await history._store.async_load()
    stored.pop("order_lines")  # as saved before
    await history._store.async_save(stored)
    old = PriceHistory(hass)
    await old.async_load()
    assert old.unlinked_count == 1
    assert old.orders() == []
    summary = _summary("2026-12-10", "45.10", order_id="718A1BAFC21FA921")
    assert has_unread_orders(old, [summary])
    client = _client({1: [summary]})

    result = await async_import_orders(hass, client, old, pause=0)

    assert (result.imported, result.linked) == (0, 1)
    assert old.unlinked_count == 0
    assert old.order_products("718A1BAFC21FA921") is not None
    known = old.product(4618)
    assert known is not None
    assert known.orders == 1  # not counted again
    assert len(old.points(4618)) == 1
    assert not has_unread_orders(old, [summary])


async def test_the_site_id_is_refreshed_when_the_list_is_read_again(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(date(2026, 12, 10)), "OLDID")
    client = _client({1: [_summary("2026-12-10", "45.10", order_id="NEWID")]})

    await async_import_orders(hass, client, history, pause=0)

    assert history.order_products("NEWID") is not None
    assert history.order_products("OLDID") is None


async def test_the_listing_shows_only_the_products_of_the_chosen_order(
    hass: HomeAssistant,
) -> None:
    history = _two_orders(hass)
    store = hass.data[DATA_BARCODES]

    everything = known_products_page(history, store, query="", only="all", offset=0, limit=50)
    first = known_products_page(
        history, store, query="", only="all", offset=0, limit=50, order="718a1bafc21fa921"
    )
    second = known_products_page(
        history, store, query="", only="all", offset=0, limit=50, order="AAAA0000BBBB1111"
    )

    assert everything["total"] == len(_detail().lines)
    assert first["total"] == len(_detail().lines)
    assert second["total"] == 1
    assert {i["in_order"] for i in second["items"]} == {"2.000"}
    assert first["order_found"] is True


async def test_an_unknown_order_shows_nothing_not_everything(hass: HomeAssistant) -> None:
    history = _two_orders(hass)

    page = known_products_page(
        history, hass.data[DATA_BARCODES], query="", only="all", offset=0, limit=50, order="nope"
    )

    assert (page["items"], page["total"], page["order_found"]) == ([], 0, False)


async def test_the_panel_lists_the_orders_and_filters_by_one(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())
    history = hass.data[DATA_HISTORY]
    history.record_order(KEY, _detail(date(2026, 12, 10)), "718A1BAFC21FA921")

    orders = await _panel_ws(hass, hass_ws_client, {"type": "ebag/orders"})
    page = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/known_products", "order": "718A1BAFC21FA921", "filter": "all"},
    )

    assert orders["result"]["orders"][0]["id"] == "718A1BAFC21FA921"
    assert orders["result"]["unlinked"] == 0
    assert page["result"]["total"] == len(_detail().lines)
