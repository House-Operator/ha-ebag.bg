"""Tests for the price of one unit worked out from an order line."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from homeassistant.core import HomeAssistant

from custom_components.ebag.api import OrderDetail
from custom_components.ebag.history import PriceHistory
from custom_components.ebag.order_import import async_import_orders

from .test_history import _client, _summary


def _line(day: date, quantity: str, price: str, price_eur: str, **more: str) -> OrderDetail:
    return OrderDetail.from_api(
        {
            "grouped_items": [
                {
                    "group_items": [
                        {
                            "product": {"id": 531871, "name": "Банани"},
                            "quantity": quantity,
                            "price": price,
                            "price_eur": price_eur,
                            "regular_price": more.get("regular", price),
                            "regular_price_eur": more.get("regular_eur", price_eur),
                        }
                    ]
                }
            ],
            "overall_final_amount_eur": price_eur,
        },
        day,
    )


@pytest.mark.parametrize(
    ("quantity", "price"),
    [("0.954", "2.66"), ("1.100", "3.07"), ("0.870", "2.43"), ("2.000", "5.58")],
)
def test_one_shop_price_gives_one_unit_price_whatever_the_weight(quantity: str, price: str) -> None:
    # Bananas at 2.79 lev a kilo: the line price is rounded to the cent, so dividing it by the
    # weight gives a slightly different figure each time; the shop's price is one.
    line = _line(date(2022, 6, 11), quantity, price, "0.00").lines[0]

    assert line.unit_price_eur == (Decimal("2.79") / Decimal("1.95583")).quantize(Decimal("0.0001"))


def test_a_small_weight_stays_within_a_couple_of_cents_of_the_shops_price() -> None:
    # 0.302 kg at 2.79 lev is 0.84258, paid as 0.84: too little to tell 2.78 from 2.79.
    line = _line(date(2022, 6, 11), "0.302", "0.84", "0.00").lines[0]
    shop = Decimal("2.79") / Decimal("1.95583")

    assert abs(line.unit_price_eur - shop) < Decimal("0.01")


def test_a_price_in_euro_is_the_shops_price_to_the_cent() -> None:
    # 3.29 EUR for 1.1 kg, and 1.68 for 0.992 kg: the shop's 2.99 and 1.69 a kilo.
    assert _line(date(2026, 9, 26), "1.100", "6.43", "3.29").lines[0].unit_price_eur == Decimal(
        "2.99"
    )
    promo = _line(date(2026, 9, 20), "0.992", "3.29", "1.68", regular="4.24", regular_eur="2.17")
    assert promo.lines[0].unit_price_eur == Decimal("1.69")
    assert promo.lines[0].regular_unit_price_eur == Decimal("2.19")


def test_a_price_per_piece_is_unchanged() -> None:
    assert _line(date(2026, 3, 3), "10.000", "3.91", "2.00").lines[0].unit_price_eur == Decimal(
        "0.20"
    )


def test_the_line_total_is_still_what_the_line_cost() -> None:
    line = _line(date(2026, 9, 26), "1.100", "6.43", "3.29").lines[0]

    assert line.total_eur == Decimal("3.29")


async def test_orders_priced_the_old_way_are_read_again_and_their_prices_replaced(
    hass: HomeAssistant,
) -> None:
    # What an older version saved: noisy unit prices, no mark that they were worked out the new way.
    history = PriceHistory(hass)
    old = _line(date(2025, 8, 23), "0.954", "5.24", "2.68")
    summary = _summary("2025-08-23", "2.68", order_id="ID-A")
    history.record_order(summary.key, old, "ID-A")
    history._points[531871][0] = type(history._points[531871][0])(
        date(2025, 8, 23), Decimal("2.8084"), "order", None
    )
    history._priced.clear()
    assert history.unlinked_count == 1
    client = _client({1: [summary]})
    client.async_get_order_detail.side_effect = lambda order: old

    result = await async_import_orders(hass, client, history, pause=0)

    assert (result.imported, result.linked) == (0, 1)
    assert history.unlinked_count == 0
    points = history.points(531871)
    assert len(points) == 1  # replaced, not added to
    # 5.24 lev for 0.954 kg is the shop's 5.49 lev a kilo.
    assert points[0].unit_price_eur == (Decimal("5.49") / Decimal("1.95583")).quantize(
        Decimal("0.0001")
    )
    assert history.product(531871).orders == 1  # type: ignore[union-attr]


async def test_two_orders_of_one_day_both_keep_their_price_when_read_again(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    first = _line(date(2025, 8, 23), "0.954", "5.24", "2.68")
    second = _line(date(2025, 8, 23), "1.000", "5.49", "2.81")
    history.record_order("a", first)
    history.record_order("b", second)
    history._priced.clear()
    history._repriced_now.clear()

    history.record_order("a", first)
    history.record_order("b", second)

    assert len(history.points(531871)) == 2


async def test_the_new_prices_are_kept_after_a_restart(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _line(date(2025, 8, 23), "0.954", "5.24", "2.68"), "ID-A")
    await history.async_save()
    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    assert reloaded.has_lines("a")
    assert reloaded.unlinked_count == 0
