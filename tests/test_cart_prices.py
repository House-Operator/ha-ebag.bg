"""Tests for the price of one unit of a cart line: more of a product is not dearer."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from homeassistant.core import HomeAssistant

from custom_components.ebag.api import CartItem
from custom_components.ebag.cart_view import cart_item_as_dict
from custom_components.ebag.history import SOURCE_ORDER, SOURCE_SEEN, PriceHistory, PricePoint


def _line(quantity: float, line_price: str, **product: Any) -> CartItem:
    return CartItem.from_api(
        {
            "id": 1,
            "product": {"id": 4618, "name": "Мляко", **product},
            "quantity": quantity,
            "price_eur": line_price,
            "available": True,
        }
    )


def test_the_unit_price_is_the_products_own_price_whatever_the_quantity() -> None:
    for quantity, line in ((1.0, "1.99"), (3.0, "5.97")):
        item = _line(quantity, line, current_price_eur="1.99", price_eur="2.55")
        assert item.unit_price_eur == Decimal("1.99"), quantity
        assert item.line_total_eur == Decimal(line)


def test_a_promotional_price_is_the_unit_price_when_there_is_no_current_one() -> None:
    assert _line(2.0, "3.98", price_promo_eur="1.99", price_eur="2.55").unit_price_eur == Decimal(
        "1.99"
    )


def test_without_a_price_in_the_product_the_line_is_divided_by_its_quantity() -> None:
    item = _line(3.0, "5.97")

    assert item.unit_price_eur == Decimal("1.99")
    assert item.line_total_eur == Decimal("5.97")


def test_a_line_with_no_quantity_has_no_unit_price() -> None:
    assert _line(0.0, "5.97").unit_price_eur is None


def test_three_of_a_product_are_not_dearer_than_one_when_compared_with_the_last_time(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    history.record_order("k", _paid(), "ID")
    barcodes = _Barcodes()

    one = cart_item_as_dict(_line(1.0, "1.79", current_price_eur="1.79"), barcodes, history)
    three = cart_item_as_dict(_line(3.0, "5.37", current_price_eur="1.79"), barcodes, history)
    derived = cart_item_as_dict(_line(3.0, "5.37"), barcodes, history)

    for line in (one, three, derived):
        assert line["price_trend"]["direction"] == "same", line
        assert line["unit_price_eur"] == "1.79"
    assert three["line_total_eur"] == "5.37"


def _paid() -> Any:
    from .test_history import _detail

    return _detail(date(2026, 12, 10))


class _Barcodes:
    def for_product(self, product_id: int) -> list[Any]:
        return []


# ---- prices of the earlier versions, kept from cart lines of more than one --------------


def _points(hass: HomeAssistant, *prices: tuple[str, str, str]) -> PriceHistory:
    history = PriceHistory(hass)
    history._points[589421] = [
        PricePoint(date.fromisoformat(day), Decimal(price), source) for day, price, source in prices
    ]
    return history


def test_a_price_that_is_a_multiple_of_the_one_before_and_then_back_is_dropped(
    hass: HomeAssistant,
) -> None:
    history = _points(
        hass,
        ("2026-10-01", "1.99", SOURCE_ORDER),
        ("2026-11-01", "5.97", SOURCE_SEEN),  # 3 in the cart, taken for one price
        ("2026-12-01", "1.99", SOURCE_ORDER),
    )

    assert history.drop_multiplied_cart_prices() == 1
    assert [str(p.unit_price_eur) for p in history.points(589421)] == ["1.99", "1.99"]


def test_the_last_price_that_is_a_multiple_is_dropped_too(hass: HomeAssistant) -> None:
    history = _points(
        hass, ("2026-10-01", "1.99", SOURCE_ORDER), ("2026-11-01", "3.98", SOURCE_SEEN)
    )

    assert history.drop_multiplied_cart_prices() == 1


def test_a_first_price_that_is_a_multiple_of_the_next_is_dropped(hass: HomeAssistant) -> None:
    history = _points(
        hass, ("2026-10-01", "5.97", SOURCE_SEEN), ("2026-11-01", "1.99", SOURCE_ORDER)
    )

    assert history.drop_multiplied_cart_prices() == 1
    assert [str(p.unit_price_eur) for p in history.points(589421)] == ["1.99"]


def test_real_changes_and_prices_paid_are_kept(hass: HomeAssistant) -> None:
    history = _points(
        hass,
        ("2026-10-01", "1.99", SOURCE_ORDER),
        ("2026-10-15", "2.49", SOURCE_SEEN),  # not a multiple
        ("2026-11-01", "4.98", SOURCE_SEEN),  # a multiple, but the price stayed there
        ("2026-12-01", "4.98", SOURCE_ORDER),  # and a price paid is never dropped
    )

    assert history.drop_multiplied_cart_prices() == 0
    assert len(history.points(589421)) == 4


async def test_the_clean_up_runs_once_for_an_old_history_and_is_remembered(
    hass: HomeAssistant,
) -> None:
    history = _points(
        hass,
        ("2026-10-01", "1.99", SOURCE_ORDER),
        ("2026-11-01", "5.97", SOURCE_SEEN),
        ("2026-12-01", "1.99", SOURCE_ORDER),
    )
    await history.async_save()
    data = await history._store.async_load()
    del data["cart_prices_checked"]  # as saved by the version before
    await history._store.async_save(data)

    once = PriceHistory(hass)
    await once.async_load()
    assert [str(p.unit_price_eur) for p in once.points(589421)] == ["1.99", "1.99"]
    await once.async_save()

    # Remembered: a price like that, saved later, is not touched on the next load.
    data = await once._store.async_load()
    data["prices"]["589421"].insert(1, {"d": "2026-11-15", "p": "5.97", "s": SOURCE_SEEN})
    await once._store.async_save(data)
    twice = PriceHistory(hass)
    await twice.async_load()
    assert len(twice.points(589421)) == 3
