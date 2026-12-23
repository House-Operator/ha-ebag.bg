"""Tests for the order that is on its way: choosing it, its sensor, and what is read of its page."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.active_order import (
    active_order,
    attributes,
    delivery_window,
    flatten,
    payment_status,
    shape,
)
from custom_components.ebag.api import EbagApiError, EbagAuthError, OrderSummary
from custom_components.ebag.diagnostics import async_get_config_entry_diagnostics

from .conftest import load_fixture
from .test_init import _setup, _state


def _order(
    day: date | None, status: int = 2, order_id: str = "ACTIVE1", **more: Any
) -> OrderSummary:
    return OrderSummary.from_api(
        {
            "encrypted_id": order_id,
            "shipping_date": day.isoformat() if day else None,
            "time_slot_display": "от 20:00 до 21:00",
            "final_amount_eur": "86.21",
            "order_status": status,
            **more,
        }
    )


TODAY = date(2026, 12, 23)

PAGE = {
    "order": {
        "status_new_at": "2026-12-23T13:21:22+02:00",
        "expected_time_slot_range": ["2026-12-23T19:00:00+02:00", "2026-12-23T21:00:00+02:00"],
        "items_count": 21,
        "payment_difference_eur": "0.00",
        "discount_eur": "0.00",
        "voucher_discount_eur": "1.50",
        "tip_eur": "0.00",
        "pay_button_text": "Поръчката е платена",
        "user_can_move_order": True,
        "products_swap_choice": 3,
        "is_earlier_delivery_requested": True,
        "is_contactless_delivery_requested": False,
        "will_return_empty_bags": False,
        "is_invoice_requested": False,
        "note": None,
        "contact_name": "Тест Тестов",
        "contact_phone": "+359000000",
        "address_serialized": "София, ул. Тест 1",
    },
    "addition_details": {
        "addition_cutoff": "2026-12-23T16:45:00+02:00",
        "can_have_additional_order": True,
    },
    "missing_items": [],
    "overall_saved_eur": "6.04",
    "total_price_paid_all_orders_eur": "86.21",
    "grouped_items": [
        {
            "group_name": "Плодове",
            "group_items": [
                {
                    "product": {"id": 4618, "name": "Салата"},
                    "quantity": "2.000",
                    "price": "7.00",
                    "price_eur": "3.58",
                }
            ],
        }
    ],
}

TRACKING = {
    "status": "picking",
    "arrival_window": None,
    "map": None,
    "courier": None,
    "delayed_until": None,
    "delay": None,
    "expected_time_slot_range": None,
}


# ---- which order is the active one ----------------------------------------------------


def test_an_order_not_delivered_yet_is_the_active_one() -> None:
    orders = (_order(TODAY - timedelta(days=3), status=4, order_id="OLD"), _order(TODAY))

    assert active_order(orders, TODAY).order_id == "ACTIVE1"


def test_no_active_order_when_every_order_is_delivered() -> None:
    assert active_order((_order(TODAY, status=4),), TODAY) is None
    assert active_order((), TODAY) is None


def test_the_newest_of_several_open_orders_is_the_active_one() -> None:
    orders = (_order(TODAY, order_id="A"), _order(TODAY + timedelta(days=1), order_id="B"))

    assert active_order(orders, TODAY).order_id == "B"


def test_an_old_order_left_open_and_an_additional_order_are_not_active() -> None:
    orders = (
        _order(TODAY - timedelta(days=5), order_id="STALE"),
        _order(TODAY, order_id="EXTRA", is_additional_order=True),
    )

    assert active_order(orders, TODAY) is None


def test_yesterdays_order_is_still_active_late_at_night() -> None:
    assert active_order((_order(TODAY - timedelta(days=1)),), TODAY) is not None


# ---- what the list says ----------------------------------------------------------------


def test_the_list_gives_the_status_and_payment_of_an_order() -> None:
    order = _order(
        TODAY,
        tracking_status="packing",
        last_payment_status=3,
        last_payment_method=7,
        pay_encrypted_id="PAY1",
        phone="+359000",
        show_pay_button=True,
    )

    assert (order.tracking_status, order.payment_status, order.payment_method) == ("packing", 3, 7)
    assert (order.pay_id, order.phone, order.can_pay, order.is_additional) == (
        "PAY1",
        "+359000",
        True,
        False,
    )


def test_an_order_without_those_fields_has_none_of_them() -> None:
    order = _order(TODAY)

    assert order.tracking_status is None
    assert order.payment_status is None
    assert order.can_pay is False


# ---- the slot ----------------------------------------------------------------------------


def test_the_slot_becomes_a_start_and_an_end() -> None:
    start, end = delivery_window(TODAY, "от 20:00 до 21:00")

    assert (start.hour, start.minute, end.hour, end.minute) == (20, 0, 21, 0)
    assert start.date() == end.date() == TODAY
    assert start.tzinfo is not None


def test_a_slot_that_ends_after_midnight_ends_the_next_day() -> None:
    start, end = delivery_window(TODAY, "от 23:00 до 00:00")

    assert end.date() == TODAY + timedelta(days=1)
    assert end > start


@pytest.mark.parametrize(
    ("day", "slot"), [(None, "от 20:00 до 21:00"), (TODAY, None), (TODAY, "soon")]
)
def test_no_window_without_a_day_or_a_readable_slot(day: date | None, slot: str | None) -> None:
    assert delivery_window(day, slot) == (None, None)


# ---- the page of the order -----------------------------------------------------------------


def test_the_page_is_flattened_without_the_products() -> None:
    flat = flatten(PAGE)

    assert flat["order.contact_name"] == "Тест Тестов"
    assert flat["addition_details.can_have_additional_order"] is True
    assert not any(name.startswith("grouped_items") for name in flat)


def test_flattening_is_bounded() -> None:
    flat = flatten({f"k{i}": "x" * 1000 for i in range(500)})

    assert len(flat) <= 80
    assert all(len(value) <= 300 for value in flat.values())


def test_the_shape_has_the_names_and_kinds_but_never_a_value() -> None:
    kinds = shape(PAGE)

    assert kinds["order"]["contact_name"] == "str"
    assert kinds["addition_details"]["can_have_additional_order"] == "bool"
    assert "Тестов" not in str(kinds)
    assert "+359000000" not in str(kinds)


def test_the_attributes_have_the_order_its_slot_and_its_products() -> None:
    attrs = attributes(_order(TODAY, last_payment_status=1, last_payment_method=13), PAGE, 1)

    assert attrs["order_id"] == "ACTIVE1"
    assert attrs["delivery_date"] == "2026-12-23"
    assert attrs["delivery_slot"] == "от 20:00 до 21:00"
    assert attrs["delivery_start"].startswith("2026-12-23T20:00")
    assert attrs["total_eur"] == "86.21"
    assert attrs["other_open_orders"] == 1
    assert attrs["products"] == [
        {"product_id": 4618, "name": "Салата", "quantity": "2.000", "line_total_eur": "3.58"}
    ]
    assert attrs["products_count"] == 1


def test_the_page_gives_who_it_is_for_how_it_is_paid_and_until_when_products_can_be_added() -> None:
    attrs = attributes(
        _order(TODAY, last_payment_status=1, last_payment_method=13, phone="+359111"),
        PAGE,
        now=datetime(2026, 12, 23, 14, 0, tzinfo=dt_util.get_default_time_zone()),
    )

    assert attrs["recipient"] == "Тест Тестов"
    assert attrs["phone"] == "+359000000"
    assert attrs["address"] == "София, ул. Тест 1"
    assert attrs["ordered_at"] == "2026-12-23T13:21:22+02:00"
    assert attrs["expected_start"] == "2026-12-23T19:00:00+02:00"
    assert attrs["expected_end"] == "2026-12-23T21:00:00+02:00"
    assert attrs["add_products_until"] == "2026-12-23T16:45:00+02:00"
    assert attrs["items_count"] == 21
    assert attrs["paid"] is True
    assert attrs["payment_status"] == "paid"
    assert attrs["payment_method"] == "Apple Pay"
    assert attrs["pay_button_text"] == "Поръчката е платена"
    assert attrs["paid_eur"] == "86.21"
    assert attrs["savings_eur"] == "6.04"
    assert attrs["voucher_discount_eur"] == "1.50"
    assert attrs["earlier_delivery_requested"] is True
    assert attrs["contactless_delivery"] is False
    assert attrs["substitution_choice"] == 3
    assert "note" not in attrs
    assert "missing_items" not in attrs


def test_products_can_be_added_only_until_the_cutoff() -> None:
    before = attributes(_order(TODAY), PAGE, now=datetime(2026, 12, 23, 10, 0, tzinfo=UTC))
    after = attributes(_order(TODAY), PAGE, now=datetime(2026, 12, 23, 15, 0, tzinfo=UTC))

    assert before["can_add_products"] is True
    assert after["can_add_products"] is False


def test_the_statuses_are_named_as_the_site_names_them() -> None:
    assert attributes(_order(TODAY, status=0), None)["status"] == "new"
    assert attributes(_order(TODAY, status=2), None)["status"] == "out_for_delivery"
    assert attributes(_order(TODAY, status=3), None)["status"] == "rejected"
    assert attributes(_order(TODAY, status=4), None)["status"] == "finished"
    assert "status" not in attributes(_order(TODAY, status=9), None)


def test_a_new_order_with_the_courier_on_the_way_is_out_for_delivery() -> None:
    attrs = attributes(_order(TODAY, status=0), None, tracking={"status": "in_transit"})

    assert attrs["status"] == "out_for_delivery"
    assert attrs["headline"] == "Куриерът е на път"


def test_the_tracking_gives_the_stage_in_the_sites_words() -> None:
    attrs = attributes(_order(TODAY, status=0), PAGE, tracking=TRACKING)

    assert attrs["status"] == "new"
    assert attrs["stage"] == "picking"
    assert attrs["headline"] == "Подготвяме поръчката ти"
    assert attrs["next_step"] == "Следва: вземане от куриер"
    assert "tracking" not in attrs


def test_the_tracking_details_are_kept_once_there_are_some() -> None:
    tracking = {**TRACKING, "status": "in_transit", "delay": 10, "courier": {"name": "Иван"}}
    attrs = attributes(_order(TODAY, status=0), None, tracking=tracking)

    assert attrs["tracking"] == {"delay": 10, "courier.name": "Иван"}


def test_paying_on_delivery_is_unpaid_until_it_is_delivered() -> None:
    assert payment_status(0, 3, False) == "unpaid"
    assert payment_status(0, 3, True) == "unpaid"
    assert payment_status(3, 3, True) == "paid"
    assert payment_status(1, 13, False) == "paid"
    assert payment_status(7, 13, False) is None


def test_attributes_say_only_what_is_known() -> None:
    attrs = attributes(_order(TODAY), None)

    assert "products" not in attrs
    assert "recipient" not in attrs
    assert "payment_method" not in attrs
    assert attributes(None, PAGE) == {}


# ---- the sensor ------------------------------------------------------------------------------


def _open_order() -> OrderSummary:
    return _order(
        dt_util.now().date(), phone="+359000", last_payment_status=1, last_payment_method=13
    )


async def test_the_sensor_is_none_without_an_active_order(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    assert _state(hass, "sensor.ebag_test_active_order") == "none"
    assert hass.states.get("sensor.ebag_test_active_order").attributes.get("order_id") is None
    client.async_get_order_raw.assert_not_awaited()


async def test_the_sensor_is_active_with_the_details_of_the_order(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = [
        OrderSummary.from_api(o) for o in load_fixture("orders.json")["results"]
    ] + [_open_order()]
    client.async_get_order_raw.return_value = PAGE
    client.async_get_order_tracking.return_value = TRACKING

    await _setup(hass, mock_entry)

    state = hass.states.get("sensor.ebag_test_active_order")
    assert state.state == "active"
    assert state.attributes["order_id"] == "ACTIVE1"
    assert state.attributes["total_eur"] == "86.21"
    assert state.attributes["products_count"] == 1
    assert state.attributes["recipient"] == "Тест Тестов"
    assert state.attributes["stage"] == "picking"
    assert state.attributes["headline"] == "Подготвяме поръчката ти"
    assert state.attributes["payment_method"] == "Apple Pay"
    client.async_get_order_raw.assert_awaited()


async def test_the_sensor_stays_active_when_the_page_cannot_be_read(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = [_open_order()]
    client.async_get_order_raw = AsyncMock(side_effect=EbagApiError(500))

    await _setup(hass, mock_entry)

    state = hass.states.get("sensor.ebag_test_active_order")
    assert state.state == "active"
    assert "products" not in state.attributes
    assert state.attributes["order_id"] == "ACTIVE1"


async def test_a_rejected_sign_in_while_reading_the_page_starts_a_reauth(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = [_open_order()]
    client.async_get_order_raw = AsyncMock(side_effect=EbagAuthError("no"))

    await _setup(hass, mock_entry)

    assert any(
        flow["context"]["source"] == "reauth" for flow in hass.config_entries.flow.async_progress()
    )


async def test_the_personal_attributes_are_not_recorded(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    from custom_components.ebag.sensor import EbagSensor

    assert {
        "phone",
        "recipient",
        "address",
        "products",
        "tracking",
    } <= EbagSensor._unrecorded_attributes


async def test_diagnostics_show_the_kinds_on_the_page_but_no_values(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = [_open_order()]
    client.async_get_order_raw.return_value = PAGE
    client.async_get_order_tracking.return_value = TRACKING
    await _setup(hass, mock_entry)

    diagnostics = await async_get_config_entry_diagnostics(hass, mock_entry)

    shown = diagnostics["active_order"]
    assert shown["page_shape"]["order"]["contact_name"] == "str"
    assert shown["tracking_shape"]["status"] == "str"
    assert shown["status"] == 2
    assert "Тестов" not in str(diagnostics)
    assert "picking" not in str(diagnostics)
    assert "+359000" not in str(diagnostics)
