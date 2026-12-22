"""Tests for finding products by name: the saved history, and eBag's own search."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from unittest.mock import MagicMock

import aiohttp
import pytest
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.api import EbagNotFoundError, Product
from custom_components.ebag.barcodes import DATA_BARCODES
from custom_components.ebag.history import DATA_HISTORY
from custom_components.ebag.search import (
    SEARCH_URL,
    SearchError,
    async_live_search,
    live_hit,
    merge_results,
)

from .conftest import make_entry
from .test_barcodes import _panel_ws
from .test_history import _detail
from .test_init import _setup

BANANAS = {
    "id": 531871,
    "name_bg": "Банани",
    "name_en": "Bananas",
    "main_image_id": 84318,
    "current_price_eur": 1.86,
    "price_eur": 1.86,
    "price_promo_eur": None,
    "is_available": True,
    "unit_weight_text_value_bg": "1 кг",
}
ORGANIC = {
    "id": 649386,
    "name_bg": "Био Банани от Балев Био",
    "main_image_id": 208902,
    "current_price_eur": 3.79,
    "is_available": False,
}


def _answer(*hits: dict[str, Any]) -> dict[str, Any]:
    return {"results": [{"hits": list(hits), "nbHits": len(hits)}]}


async def _search(hass: HomeAssistant, ws: WebSocketGenerator, **data: object) -> dict[str, Any]:
    reply = await _panel_ws(hass, ws, {"type": "ebag/search_products", **data})
    assert reply["success"], reply
    return reply["result"]  # type: ignore[no-any-return]


# ---- one hit of eBag's search -------------------------------------------------


def test_a_hit_becomes_a_product_with_a_price_text() -> None:
    hit = live_hit(BANANAS)

    assert hit == {
        "product_id": 531871,
        "name": "Банани",
        "name_en": "Bananas",
        "image_id": 84318,
        "unit_weight_text": "1 кг",
        "price_eur": "1.86",
        "available": True,
        "back_on": None,
        "gone": False,
    }


def test_an_unavailable_hit_says_so() -> None:
    hit = live_hit(ORGANIC)

    assert hit is not None
    assert (hit["available"], hit["price_eur"], hit["image_id"]) == (False, "3.79", 208902)


@pytest.mark.parametrize(
    "raw",
    [
        None,
        "x",
        {},
        {"id": 5},
        {"name_bg": "Хляб"},
        {"id": True, "name_bg": "Хляб"},
        {"id": 0, "name_bg": "x"},
    ],
)
def test_a_hit_without_an_id_or_a_name_is_dropped(raw: object) -> None:
    assert live_hit(raw) is None


@pytest.mark.parametrize("price", [0, 0.0, None, "abc", True, -1, [1]])
def test_a_price_that_is_not_a_price_is_left_out(price: object) -> None:
    hit = live_hit({"id": 1, "name_bg": "Хляб", "current_price_eur": price, "price_eur": price})

    assert hit is not None
    assert hit["price_eur"] is None


def test_the_regular_price_is_used_when_there_is_no_current_one() -> None:
    hit = live_hit({"id": 1, "name_bg": "Хляб", "price_eur": 2.5})

    assert hit is not None
    assert hit["price_eur"] == "2.50"


# ---- asking eBag ----------------------------------------------------------------


async def test_the_live_search_sends_the_query_and_returns_the_hits(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(SEARCH_URL, json=_answer(BANANAS, ORGANIC, {"id": "bad"}))

    found = await async_live_search(hass, "банани", 10)

    assert [hit["product_id"] for hit in found] == [531871, 649386]
    _method, _url, body, headers = aioclient_mock.mock_calls[0]
    assert "%D0%B1%D0%B0%D0%BD%D0%B0%D0%BD%D0%B8" in body["requests"][0]["params"]
    assert body["requests"][0]["indexName"] == "products"
    assert "x-algolia-api-key" in headers  # the site's public, search-only key


async def test_the_live_search_returns_no_more_than_asked(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(SEARCH_URL, json=_answer(BANANAS, ORGANIC))

    assert len(await async_live_search(hass, "банани", 1)) == 1


@pytest.mark.parametrize(
    "mock",
    [
        {"status": 403},
        {"status": 500},
        {"exc": aiohttp.ClientError("down")},
        {"exc": TimeoutError()},
        {"text": "not json"},
        {"json": {"results": []}},
        {"json": {"results": [{"hits": "no"}]}},
        {"json": []},
    ],
)
async def test_a_search_that_fails_is_an_error_not_a_crash(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, mock: dict[str, Any]
) -> None:
    aioclient_mock.post(SEARCH_URL, **mock)

    with pytest.raises(SearchError):
        await async_live_search(hass, "банани", 10)


# ---- putting the two together ----------------------------------------------------


def _bought(product_id: int, name: str, **changes: object) -> dict[str, Any]:
    return {
        "product_id": product_id,
        "name": name,
        "name_en": None,
        "image_id": None,
        "unit_weight_text": None,
        "price_eur": "1.00",
        "available": None,
        "barcodes": ["3800082900567"],
        "orders": 3,
        "bought_before": True,
        **changes,
    }


def test_bought_products_come_first_and_each_product_once() -> None:
    bought = [_bought(531871, "Банани")]
    live = [live_hit(ORGANIC), live_hit(BANANAS)]

    merged = merge_results(bought, [hit for hit in live if hit], 10)

    assert [item["product_id"] for item in merged] == [531871, 649386]
    assert merged[0]["bought_before"] is True
    assert merged[1]["bought_before"] is False
    assert merged[1]["barcodes"] == []


def test_a_product_found_both_ways_keeps_its_barcodes_and_takes_todays_price() -> None:
    bought = [_bought(531871, "Банани", price_eur="1.50")]
    hit = live_hit(BANANAS)
    assert hit is not None

    (item,) = merge_results(bought, [hit], 10)

    assert item["barcodes"] == ["3800082900567"]
    assert item["price_eur"] == "1.86"
    assert item["available"] is True
    assert item["image_id"] == 84318


def test_the_limit_applies_to_the_whole_list() -> None:
    bought = [_bought(i, f"Банан {i}") for i in range(1, 6)]

    assert len(merge_results(bought, [], 3)) == 3


# ---- the panel's command -----------------------------------------------------------


async def _with_history(hass: HomeAssistant, client: MagicMock) -> None:
    await _setup(hass, make_entry())
    history = hass.data[DATA_HISTORY]
    history.record_order("a", _detail(date(2026, 11, 1)))
    await hass.data[DATA_BARCODES].async_map(client, "3800082900567", 4618)


async def test_a_name_finds_what_was_bought_without_asking_eBag(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)

    result = await _search(hass, hass_ws_client, query="салата")

    assert [item["product_id"] for item in result["items"]] == [4618]
    assert result["items"][0]["barcodes"] == ["3800082900567"]
    assert result["items"][0]["bought_before"] is True
    assert (result["live"], result["live_error"]) == (False, None)
    assert aioclient_mock.call_count == 0


async def test_with_live_the_search_adds_what_eBag_finds(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer(BANANAS, ORGANIC))

    result = await _search(hass, hass_ws_client, query="банани", live=True)

    assert [item["product_id"] for item in result["items"]] == [531871, 649386]
    assert result["live"] is True
    assert not any(item["bought_before"] for item in result["items"])


async def test_when_eBag_cannot_be_reached_the_bought_products_are_still_returned(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, exc=aiohttp.ClientError("down"))

    result = await _search(hass, hass_ws_client, query="салата", live=True)

    assert [item["product_id"] for item in result["items"]] == [4618]
    assert result["live_error"] is not None


async def test_one_letter_is_not_sent_to_eBag(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)

    result = await _search(hass, hass_ws_client, query=" с ", live=True)

    assert result["live"] is False
    assert aioclient_mock.call_count == 0


async def test_an_empty_query_finds_nothing(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _with_history(hass, client)

    result = await _search(hass, hass_ws_client, query="   ")

    assert result["items"] == []


async def test_a_price_found_for_a_product_bought_before_joins_its_history(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    history = hass.data[DATA_HISTORY]
    paid = [p for p in history.points(4618) if p.source == "order"]
    # eBag's search finds the product at a price that is not the last one paid.
    aioclient_mock.post(
        SEARCH_URL,
        json=_answer(
            {"id": 4618, "name_bg": "Салата Кенар Руска с Шунка", "current_price_eur": 2.49}
        ),
    )

    await _search(hass, hass_ws_client, query="салата", live=True)

    points = history.points(4618)
    assert (points[-1].source, points[-1].unit_price_eur) == ("seen", Decimal("2.49"))
    assert [p for p in points if p.source == "order"] == paid  # what was paid is untouched


async def test_a_product_never_bought_is_not_added_to_the_history_by_a_search(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer(BANANAS))

    await _search(hass, hass_ws_client, query="банани", live=True)

    assert hass.data[DATA_HISTORY].points(531871) == []


async def test_a_search_never_changes_the_cart(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer(BANANAS))

    await _search(hass, hass_ws_client, query="банани", live=True)

    client.async_add_to_cart.assert_not_awaited()
    client.async_set_cart_quantity.assert_not_awaited()


async def test_a_very_long_query_is_refused(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/search_products", "query": "а" * 101}
    )

    assert reply["success"] is False


# ---- a product number, and products that eBag no longer has -------------------------------


async def test_a_product_number_is_looked_up_and_comes_first(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer())

    result = await _search(hass, hass_ws_client, query="414458", live=True)

    first = result["items"][0]
    assert (first["product_id"], first["gone"], first["bought_before"]) == (414458, False, False)
    assert first["name"] == "Хляб Добруджа"
    client.async_get_product.assert_awaited_with(414458)


async def test_a_number_that_is_in_the_history_is_found_without_asking_eBag(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _with_history(hass, client)

    result = await _search(hass, hass_ws_client, query="4618")

    assert [item["product_id"] for item in result["items"]] == [4618]
    assert result["items"][0]["gone"] is False


async def test_a_product_that_eBag_no_longer_has_is_marked_gone_and_stays_so(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer())
    client.async_get_product.side_effect = EbagNotFoundError("gone")

    live = await _search(hass, hass_ws_client, query="4618", live=True)
    later_local = await _search(hass, hass_ws_client, query="4618")

    assert live["items"][0]["gone"] is True
    assert later_local["items"][0]["gone"] is True  # remembered, from the history alone
    assert hass.data[DATA_HISTORY].product(4618).gone is True


async def test_a_number_eBag_never_had_is_reported_gone_too(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer())
    client.async_get_product.side_effect = EbagNotFoundError("gone")

    result = await _search(hass, hass_ws_client, query="999999", live=True)

    assert [(i["product_id"], i["gone"]) for i in result["items"]] == [(999999, True)]


async def test_a_product_that_is_back_is_no_longer_gone(
    hass: HomeAssistant,
    client: MagicMock,
    hass_ws_client: WebSocketGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    await _with_history(hass, client)
    aioclient_mock.post(SEARCH_URL, json=_answer())
    hass.data[DATA_HISTORY].set_gone(4618, True)

    result = await _search(hass, hass_ws_client, query="4618", live=True)

    assert result["items"][0]["gone"] is False
    assert hass.data[DATA_HISTORY].product(4618).gone is False


async def test_looking_a_product_up_for_adding_says_when_it_is_gone(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    entry = make_entry()
    await _setup(hass, entry)
    hass.data[DATA_HISTORY].record_order("a", _detail(date(2026, 11, 1)))
    client.async_get_product.side_effect = EbagNotFoundError("gone")

    reply = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/product", "entry_id": entry.entry_id, "product_id": 4618},
    )

    assert reply["success"] is False
    assert "no longer on eBag" in reply["error"]["message"]
    assert hass.data[DATA_HISTORY].product(4618).gone is True


# ---- a product that is "available" on the site but not in stock ---------------------------------

COMING_SOON = {
    "id": 200468,
    "name_bg": "Шоколад Loacker Napolitaner",
    "current_price_eur": 2.5,
    "is_available": True,
    "available_quantity": 0.0,
    "expected_supply_date": "2026-12-24",
}


def test_a_product_with_none_in_stock_is_not_orderable_and_says_when_it_is_expected() -> None:
    hit = live_hit(COMING_SOON)

    assert hit is not None
    assert (hit["available"], hit["back_on"]) == (False, "2026-12-24")


def test_a_product_in_stock_is_orderable_and_has_no_expected_date() -> None:
    hit = live_hit({**COMING_SOON, "available_quantity": 12.0})

    assert hit is not None
    assert (hit["available"], hit["back_on"]) == (True, None)


def test_a_product_without_a_stock_figure_is_judged_by_its_flag_alone() -> None:
    raw = {"id": 1, "name_bg": "Хляб", "is_available": True}

    assert live_hit(raw)["available"] is True  # type: ignore[index]
    assert live_hit({**raw, "is_available": False})["available"] is False  # type: ignore[index]


async def test_the_product_page_of_a_product_not_in_stock_says_so(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    entry = make_entry()
    await _setup(hass, entry)
    client.async_get_product.side_effect = None
    client.async_get_product.return_value = Product.from_api(
        {
            "id": 200468,
            "name": "Шоколад",
            "current_price_eur": "2.50",
            "is_available": True,
            "available_quantity": 0.0,
            "expected_supply_date": "2026-12-24",
        }
    )

    reply = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/product", "entry_id": entry.entry_id, "product_id": 200468},
    )

    assert (reply["result"]["available"], reply["result"]["back_on"]) == (False, "2026-12-24")
