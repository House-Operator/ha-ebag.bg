"""Tests for looking at a past order again: today's prices, and putting it in the cart."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.api import EbagApiError, EbagAuthError, EbagNotFoundError, Product
from custom_components.ebag.history import DATA_HISTORY, PriceHistory
from custom_components.ebag.reorder import async_check_order, async_reorder, reorder_quantity

from .test_barcodes import _panel_ws
from .test_history import _detail
from .test_init import _setup

KEY = "2026-12-10|45.10"
SHOP = {
    # 4618 cost 1.79 each when bought: 1.89 now
    4618: {"id": 4618, "name": "Салата", "current_price_eur": "1.89", "is_available": True},
    # 4108 cost 1.39: cheaper now
    4108: {"id": 4108, "name": "Мляко", "current_price_eur": "1.29", "is_available": True},
    # 7 is sold by weight (0.665 kg for 8.17), not in stock now, back on a date
    7: {
        "id": 7,
        "name": "Сирене",
        "current_price_eur": "12.50",
        "is_available": True,
        "available_quantity": 0,
        "expected_supply_date": "2027-01-05",
    },
    # 999 is not on the site any more
}


def _shop(*, missing: tuple[int, ...] = (999,), shop: dict | None = None) -> AsyncMock:
    products = shop or SHOP

    async def get(product_id: int) -> Product:
        if product_id in products and product_id not in missing:
            return Product.from_api(products[product_id])
        raise EbagNotFoundError(f"No product {product_id}")

    return AsyncMock(side_effect=get)


def _order(hass: HomeAssistant) -> tuple[PriceHistory, dict]:
    history = PriceHistory(hass)
    history.record_order(KEY, _detail(), "718A1BAFC21FA921")
    order = history.order("718A1BAFC21FA921")
    assert order is not None
    return history, order


def _client(**kwargs: object) -> MagicMock:
    client = MagicMock()
    client.async_get_product = _shop(**kwargs)
    client.async_add_to_cart = AsyncMock()
    return client


# ---- what is kept of an order ------------------------------------------------


def test_an_order_keeps_what_each_product_cost(hass: HomeAssistant) -> None:
    _, order = _order(hass)

    assert order["id"] == "718A1BAFC21FA921"
    assert order["date"] == "2026-12-10"
    assert order["total"] == "45.10"
    by_id = {line["product_id"]: line for line in order["lines"]}
    assert by_id[4618]["quantity"] == "2.000"
    assert by_id[4618]["paid_unit_eur"] == "1.7900"
    assert by_id[4618]["paid_total_eur"] == "3.58"
    assert by_id[7]["paid_total_eur"] == "8.17"
    assert order["lines_total"] == "45.10"


def test_an_order_is_found_by_its_key_or_by_the_sites_id(hass: HomeAssistant) -> None:
    history, order = _order(hass)

    assert history.order(KEY)["key"] == order["key"]
    assert history.order("718a1bafc21fa921")["key"] == order["key"]
    assert history.order("nothing") is None


def test_an_order_read_before_prices_were_kept_is_read_again(hass: HomeAssistant) -> None:
    history, _ = _order(hass)
    del history._order_lines[KEY]["totals"]  # as saved by the version before

    assert history.order(KEY) is None
    assert not history.has_lines(KEY)
    assert history.unlinked_count == 1


async def test_what_each_product_cost_survives_a_restart(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    await history.async_save()
    again = PriceHistory(hass)
    await again.async_load()

    assert again.order(KEY) == order


# ---- today's prices ----------------------------------------------------------


async def test_each_line_gets_today_s_price_beside_what_was_paid(hass: HomeAssistant) -> None:
    history, order = _order(hass)

    checked = await async_check_order(_client(), history, order)

    by_id = {line["product_id"]: line for line in checked["lines"]}
    assert by_id[4618]["status"] == "ok"
    assert by_id[4618]["current_unit_eur"] == "1.89"
    assert by_id[4618]["current_total_eur"] == "3.78"  # 2 x 1.89, as 3.58 was paid
    assert by_id[4618]["difference_eur"] == "0.20"
    assert by_id[4108]["difference_eur"] == "-0.10"


async def test_products_that_cannot_be_bought_are_told_apart_and_left_out_of_the_total(
    hass: HomeAssistant,
) -> None:
    history, order = _order(hass)

    checked = await async_check_order(_client(), history, order)

    by_id = {line["product_id"]: line for line in checked["lines"]}
    assert by_id[7]["status"] == "out_of_stock"
    assert by_id[7]["back_on"] == "2027-01-05"
    assert "current_total_eur" not in by_id[7]
    assert by_id[999]["status"] == "gone"
    assert history.product(999) is None or history.product(999).gone
    assert (checked["buyable"], checked["out_of_stock"], checked["gone"]) == (2, 1, 1)
    # 3.58 + 1.39 paid for the two that can be bought, 3.78 + 1.29 now; like for like.
    assert checked["paid_buyable_eur"] == "4.97"
    assert checked["current_buyable_eur"] == "5.07"
    assert checked["difference_eur"] == "0.10"
    assert checked["paid_total_eur"] == "45.10"
    assert checked["unavailable_paid_eur"] == "40.13"  # 8.17 + 31.96


async def test_a_product_that_could_not_be_asked_about_is_not_counted(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    client = _client()
    inner = client.async_get_product.side_effect

    async def get(product_id: int) -> Product:
        if product_id == 4108:
            raise EbagApiError(503)
        return await inner(product_id)

    client.async_get_product = AsyncMock(side_effect=get)

    checked = await async_check_order(client, history, order)

    by_id = {line["product_id"]: line for line in checked["lines"]}
    assert by_id[4108]["status"] == "failed"
    assert checked["failed"] == 1
    assert checked["buyable"] == 1


async def test_a_rejected_sign_in_stops_the_check(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    client = _client()
    client.async_get_product = AsyncMock(side_effect=EbagAuthError("no"))

    with pytest.raises(EbagAuthError):
        await async_check_order(client, history, order)


async def test_looking_at_today_s_prices_notes_them_in_the_history(hass: HomeAssistant) -> None:
    history, order = _order(hass)

    await async_check_order(_client(), history, order)

    assert [str(p.unit_price_eur) for p in history.points(4618)][-1] == "1.89"


# ---- putting the order in the cart ---------------------------------------------


@pytest.mark.parametrize(
    ("bought", "put_in_cart"),
    [("2.000", "2"), ("1", "1"), ("0.665", "1"), ("1.100", "2"), ("0.000", "1")],
)
def test_a_weighed_product_goes_back_as_a_whole_unit(bought: str, put_in_cart: str) -> None:
    assert reorder_quantity(Decimal(bought)) == Decimal(put_in_cart)


async def test_reordering_adds_what_can_be_bought_and_reports_the_rest(
    hass: HomeAssistant,
) -> None:
    history, order = _order(hass)
    client = _client()

    results = await async_reorder(client, history, order)

    status = {r["product_id"]: r for r in results}
    assert status[4618]["status"] == "added"
    assert status[4108]["status"] == "added"
    assert status[7]["status"] == "out_of_stock"
    assert status[7]["back_on"] == "2027-01-05"
    assert status[999]["status"] == "gone"
    added = {call.args for call in client.async_add_to_cart.await_args_list}
    assert added == {(4618, 2.0), (4108, 1.0)}, "nothing refused by the site is even sent"


async def test_reordering_some_of_the_products_adds_only_those(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    client = _client()

    results = await async_reorder(client, history, order, {4108})

    assert [r["product_id"] for r in results] == [4108]
    assert [c.args for c in client.async_add_to_cart.await_args_list] == [(4108, 1.0)]


async def test_one_product_the_site_refuses_does_not_stop_the_others(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    client = _client()

    async def add(product_id: int, quantity: float) -> None:
        if product_id == 4618:
            raise EbagApiError(400)

    client.async_add_to_cart = AsyncMock(side_effect=add)

    results = await async_reorder(client, history, order)

    status = {r["product_id"]: r["status"] for r in results}
    assert status[4618] == "failed"
    assert status[4108] == "added"


async def test_a_rejected_sign_in_stops_the_reorder(hass: HomeAssistant) -> None:
    history, order = _order(hass)
    client = _client()
    client.async_add_to_cart = AsyncMock(side_effect=EbagAuthError("no"))

    with pytest.raises(EbagAuthError):
        await async_reorder(client, history, order)


# ---- the panel's commands ----------------------------------------------------


async def test_the_order_command_gives_the_paid_prices_and_then_today_s(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order(KEY, _detail(), "718A1BAFC21FA921")
    client.async_get_product = _shop()

    plain = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/order", "order": "718A1BAFC21FA921"}
    )
    assert plain["success"]
    assert plain["result"]["checked"] is False
    assert plain["result"]["id"] == "718A1BAFC21FA921"
    assert client.async_get_product.await_count == 0, "the paid prices need no request"

    now = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/order", "order": KEY, "current": True, "entry_id": mock_entry.entry_id},
    )
    assert now["result"]["checked"] is True
    assert now["result"]["difference_eur"] == "0.10"
    assert now["result"]["gone"] == 1


async def test_the_order_command_says_when_the_products_are_not_read_yet(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/order", "order": "nothing"})

    assert reply["success"] is False
    assert reply["error"]["code"] == "not_found"


async def test_the_reorder_command_adds_to_the_cart_and_reports_each_product(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order(KEY, _detail(), "718A1BAFC21FA921")
    client.async_get_product = _shop()
    fetches = client.async_get_cart.await_count

    reply = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/reorder", "entry_id": mock_entry.entry_id, "order": KEY},
    )

    results = {r["product_id"]: r["status"] for r in reply["result"]["results"]}
    assert results == {4618: "added", 4108: "added", 7: "out_of_stock", 999: "gone"}
    assert client.async_get_cart.await_count == fetches + 1, "the cart is read again"


async def test_the_reorder_command_needs_a_known_account_and_order(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    no_account = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/reorder", "entry_id": "nope", "order": KEY}
    )
    no_order = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/reorder", "entry_id": mock_entry.entry_id, "order": "nothing"},
    )

    assert no_account["error"]["code"] == "not_found"
    assert no_order["error"]["code"] == "not_found"
    assert date(2026, 12, 10)
