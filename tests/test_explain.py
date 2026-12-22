"""Tests for showing the figures behind a recorded price."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import OrderDetail, OrderPage, OrderSummary
from custom_components.ebag.const import DOMAIN
from custom_components.ebag.explain import async_find_orders, explain_line
from custom_components.ebag.history import DATA_HISTORY

from .test_history import _summary
from .test_init import _setup

WEIGHED = {
    "grouped_items": [
        {
            "group_items": [
                {
                    "product": {"id": 638729, "name": "Домати", "unit_weight_text": "1 кг"},
                    "quantity": "0.870",
                    "price": "4.78",
                    "price_eur": "2.44",
                    "regular_price": "4.78",
                    "regular_price_eur": "2.44",
                }
            ]
        }
    ],
    "overall_final_amount": "4.78",
    "overall_final_amount_eur": "2.44",
}


def _line(day: date):  # type: ignore[no-untyped-def]
    return OrderDetail.from_api(WEIGHED, day).lines[0]


def test_a_line_keeps_the_figures_the_site_sent() -> None:
    raw = _line(date(2025, 8, 23)).raw

    assert raw == {
        "quantity": "0.870",
        "price": "4.78",
        "price_eur": "2.44",
        "regular_price": "4.78",
        "regular_price_eur": "2.44",
    }


def test_an_order_keeps_the_totals_the_site_sent() -> None:
    detail = OrderDetail.from_api(WEIGHED, date(2025, 8, 23))

    assert detail.raw_totals == {
        "overall_final_amount": "4.78",
        "overall_final_amount_eur": "2.44",
    }


def test_a_price_before_the_euro_is_explained_from_the_lev() -> None:
    shown = explain_line(_line(date(2025, 8, 23)), date(2025, 8, 23))

    assert "4.78 / 1.95583" in shown["method"]
    assert "0.870" in shown["method"]
    # 4.78 lev for 0.870 kg: 5.4943, which is the shop's 5.49 lev a kilo.
    assert shown["unit_price_eur"] == "2.8070"
    assert shown["unit_price_in_lev"] == "5.4900"


def test_a_price_since_the_euro_is_explained_from_the_euro() -> None:
    shown = explain_line(_line(date(2026, 3, 1)), date(2026, 3, 1))

    assert "price in euro 2.44" in shown["method"]
    assert shown["unit_price_eur"] == "2.8000"
    assert shown["unit_price_in_lev"] is None


async def test_only_the_orders_of_the_day_are_found_and_the_list_is_read_no_further() -> None:
    pages = {
        1: OrderPage(
            orders=[
                _summary("2026-03-01", "9.00", order_id="A"),
                _summary("2025-08-23", "4.78", order_id="B"),
            ],
            page=1,
            pages=3,
            has_next=True,
        ),
        2: OrderPage(
            orders=[_summary("2025-08-01", "5.00", order_id="C")], page=2, pages=3, has_next=True
        ),
    }
    client = MagicMock()
    client.async_get_order_page = AsyncMock(side_effect=lambda n: pages[n])

    found = await async_find_orders(client, date(2025, 8, 23))

    assert [o.order_id for o in found] == ["B"]
    assert client.async_get_order_page.await_count == 2  # page 2 is older: page 3 is not read


async def test_the_action_shows_the_line_and_what_the_history_recorded(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    day = date(2025, 8, 23)
    detail = OrderDetail.from_api(WEIGHED, day)
    hass.data[DATA_HISTORY].record_order("x", detail)
    summary: OrderSummary = _summary("2025-08-23", "2.44", order_id="B")
    client.async_get_order_page = AsyncMock(
        return_value=OrderPage(orders=[summary], page=1, pages=1, has_next=False)
    )
    client.async_get_order_detail = AsyncMock(return_value=detail)

    reply = await hass.services.async_call(
        DOMAIN,
        "explain_price",
        {"product_id": 638729, "date": "2025-08-23"},
        blocking=True,
        return_response=True,
    )

    (account,) = reply["accounts"].values()
    (order,) = account
    assert order["lines"][0]["sent_by_the_site"]["price"] == "4.78"
    assert order["lines"][0]["unit_price_eur"] == "2.8070"
    assert order["recorded_in_the_history"][0]["p"] == "2.8070"
    assert order["lines_add_up_to_eur"] == str(detail.lines_total_eur.quantize(Decimal("0.01")))


async def test_the_action_has_nothing_to_show_for_a_product_that_was_not_in_the_order(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    day = date(2025, 8, 23)
    client.async_get_order_page = AsyncMock(
        return_value=OrderPage(
            orders=[_summary("2025-08-23", "2.44", order_id="B")], page=1, pages=1, has_next=False
        )
    )
    client.async_get_order_detail = AsyncMock(return_value=OrderDetail.from_api(WEIGHED, day))

    reply = await hass.services.async_call(
        DOMAIN,
        "explain_price",
        {"product_id": 1, "date": "2025-08-23"},
        blocking=True,
        return_response=True,
    )

    assert list(reply["accounts"].values()) == [[]]
