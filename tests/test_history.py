"""Tests for the order import, the price history and the higher/lower indicator."""

from __future__ import annotations

import asyncio
import copy
from datetime import date
from decimal import Decimal
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.api import (
    EbagApiError,
    EbagAuthError,
    EbagParseError,
    OrderDetail,
    OrderPage,
    OrderSummary,
    Product,
)
from custom_components.ebag.const import DOMAIN
from custom_components.ebag.history import (
    DATA_HISTORY,
    MAX_POINTS,
    SOURCE_ORDER,
    SOURCE_SEEN,
    PriceHistory,
)
from custom_components.ebag.order_import import async_import_orders

from .conftest import load_fixture, make_entry
from .test_barcodes import _panel_ws
from .test_init import _setup

SHIPPED = date(2026, 12, 10)


def _detail(shipped: date | None = SHIPPED, **changes: Any) -> OrderDetail:
    raw = copy.deepcopy(load_fixture("order_detail.json"))
    raw.update(changes)
    return OrderDetail.from_api(raw, shipped)


def _summary(day: str, total: str, status: int = 4, order_id: str = "ID") -> OrderSummary:
    return OrderSummary.from_api(
        {
            "encrypted_id": order_id,
            "shipping_date": day,
            "final_amount_eur": total,
            "order_status": status,
            "time_slot_display": "13:00",
        }
    )


# ---- reading an order ------------------------------------------------------


def test_a_line_price_is_the_price_of_the_whole_line() -> None:
    detail = _detail()

    by_id = {line.product_id: line for line in detail.lines}
    # Two bought for 3.58, so one cost 1.79.
    assert by_id[4618].quantity == Decimal("2.000")
    assert by_id[4618].total_eur == Decimal("3.58")
    assert by_id[4618].unit_price_eur == Decimal("1.7900")
    # A weighed product: 0.665 (kg) for 8.17 is 12.2857 a kilo.
    assert by_id[7].unit_price_eur == Decimal("12.2900")
    # The lines add up to the order's final amount, which is how a wrong reading shows.
    assert detail.lines_total_eur == detail.final_amount_eur == Decimal("45.10")


def test_order_lines_carry_what_the_panel_needs() -> None:
    line = next(line for line in _detail().lines if line.product_id == 4618)

    assert line.name == "Салата Кенар Руска с Шунка"
    assert line.name_en == "Салата Кенар Руска с Шунка EN"
    assert line.image_id == 178320
    assert line.unit_weight_text == "250 г"


def test_a_discounted_line_keeps_the_regular_price() -> None:
    by_id = {line.product_id: line for line in _detail().lines}

    assert by_id[7].was_discounted
    assert by_id[7].regular_unit_price_eur == Decimal("14.7400")
    assert not by_id[4618].was_discounted


def test_orders_before_the_euro_are_converted_from_the_lev_they_were_paid_in() -> None:
    raw = {
        "grouped_items": [
            {
                "group_items": [
                    {
                        "product": {"id": 5, "name": "Хляб"},
                        "quantity": "1.000",
                        "price": "2.39",
                        "price_eur": "1.22",
                        "regular_price": "2.39",
                        "regular_price_eur": "1.22",
                    }
                ]
            }
        ],
        "overall_final_amount_eur": "1.22",
    }

    old = OrderDetail.from_api(raw, date(2020, 9, 1)).lines[0]
    new = OrderDetail.from_api(raw, date(2026, 3, 1)).lines[0]

    assert old.unit_price_eur == Decimal("1.2220")  # 2.39 / 1.95583, not the rounded 1.22
    assert old.total_eur == Decimal("1.22")
    assert new.unit_price_eur == Decimal("1.2200")  # euro era: the euro price is the price


def test_lines_without_a_product_a_quantity_or_a_price_are_skipped() -> None:
    raw = {
        "grouped_items": [
            {
                "group_items": [
                    {"quantity": "1.000", "price_eur": "1.00"},  # no product
                    {"product": {"id": 5}, "quantity": "0.000", "price_eur": "1.00"},
                    {"product": {"id": 6}, "quantity": "1.000"},  # no price
                    {
                        "product_saved": {"id": "7", "name_bg": "Само копие"},
                        "quantity": "2.000",
                        "price_eur": "4.00",
                    },  # only the saved copy
                    "junk",
                ]
            },
            "junk",
        ]
    }

    (line,) = OrderDetail.from_api(raw, SHIPPED).lines

    assert (line.product_id, line.name, line.unit_price_eur) == (7, "Само копие", Decimal("2.0000"))


@pytest.mark.parametrize("raw", [[], {}, {"grouped_items": "x"}])
def test_an_order_detail_without_lines_is_an_error(raw: Any) -> None:
    with pytest.raises(EbagParseError):
        OrderDetail.from_api(raw, SHIPPED)


def test_order_summary_status_and_key() -> None:
    done = _summary("2026-12-10", "45.10")

    assert done.is_finished
    assert done.key == "2026-12-10|45.10"
    assert not _summary("2026-12-10", "45.10", status=2).is_finished
    assert OrderSummary.from_api({"encrypted_id": "X"}).key is None


# ---- the history -------------------------------------------------------------


def test_recording_an_order_builds_the_product_database(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)

    assert history.record_order("a", _detail())
    assert not history.record_order("a", _detail())  # the same order is not counted twice

    product = history.product(4618)
    assert product is not None
    assert (product.orders, product.quantity) == (1, Decimal("2.000"))
    assert (product.first_ordered, product.last_ordered) == (SHIPPED, SHIPPED)
    assert (history.order_count, history.product_count) == (1, 4)
    assert history.has_order("a")
    assert not history.has_order("b")
    assert not history.has_order(None)


def test_products_add_up_over_orders_and_the_newest_order_names_them(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    newer = copy.deepcopy(load_fixture("order_detail.json"))
    newer["grouped_items"][0]["group_items"][0]["product"]["name"] = "Ново име"
    older = copy.deepcopy(load_fixture("order_detail.json"))
    older["grouped_items"][0]["group_items"][0]["product"]["name"] = "Старо име"

    history.record_order("new", OrderDetail.from_api(newer, date(2026, 12, 20)))
    history.record_order("old", OrderDetail.from_api(older, date(2026, 11, 1)))  # read later

    product = history.product(4618)
    assert product.name == "Ново име"
    assert (product.orders, product.quantity) == (2, Decimal("4.000"))
    assert (product.first_ordered, product.last_ordered) == (date(2026, 11, 1), date(2026, 12, 20))
    assert [p.day for p in history.points(4618)] == [date(2026, 11, 1), date(2026, 12, 20)]
    assert next(p.product_id for p in history.products()) in {4618, 4108, 7, 999}


def test_an_order_without_a_date_is_not_recorded(hass: HomeAssistant) -> None:
    assert not PriceHistory(hass).record_order("a", _detail(shipped=None))


@pytest.mark.parametrize(
    ("current", "direction", "diff", "percent"),
    [
        ("1.99", "higher", "0.20", 11.2),
        ("1.50", "lower", "-0.29", -16.2),
        ("1.79", "same", "0.00", 0.0),
        ("1.7949", "same", "0.00", 0.0),  # the same price once rounded to the cent
        ("1.80", "higher", "0.01", 0.6),  # a cent is a change
    ],
)
def test_trend_compares_with_the_price_paid_the_last_time(
    hass: HomeAssistant, current: str, direction: str, diff: str, percent: float
) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail())

    trend = history.trend(4618, Decimal(current))

    assert (trend.direction, str(trend.diff_eur), trend.diff_percent) == (direction, diff, percent)
    assert (trend.last_paid_eur, trend.last_paid_date) == (Decimal("1.79"), SHIPPED)


def test_trend_uses_the_last_order_not_prices_that_were_only_seen(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail())
    history.observe(4618, Decimal("2.49"))  # today the cart shows a higher price

    trend = history.trend(4618, Decimal("2.49"))

    assert trend.direction == "higher"
    assert trend.last_paid_eur == Decimal("1.79")
    assert (trend.lowest_eur, trend.highest_eur) == (Decimal("1.79"), Decimal("2.49"))
    assert history.last_paid(4618).source == SOURCE_ORDER


def test_no_trend_without_a_history_or_a_price(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail())

    assert history.trend(12345, Decimal("1.00")) is None
    assert history.trend(4618, None) is None


def test_observing_a_price_remembers_only_changes(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)

    assert history.observe(5, Decimal("1.00"))
    assert not history.observe(5, Decimal("1.004"))  # the same price in cents
    assert history.observe(5, Decimal("1.20"))
    assert history.observe(5, Decimal("1.30"))  # changed again the same day: replaces 1.20

    assert [(p.unit_price_eur, p.source) for p in history.points(5)] == [
        (Decimal("1.30"), SOURCE_SEEN)
    ]
    assert not history.observe(5, None)
    assert not history.observe(5, Decimal(0))


def test_observing_can_be_limited_to_products_that_are_known(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail())

    assert not history.observe(555, Decimal("1.00"), only_known=True)
    assert history.points(555) == []
    assert history.observe(4618, Decimal("2.00"), only_known=True)


def test_a_product_keeps_a_bounded_number_of_prices(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    for number in range(MAX_POINTS + 20):
        raw = copy.deepcopy(load_fixture("order_detail.json"))
        history.record_order(f"o{number}", OrderDetail.from_api(raw, date(2020, 1, 1)))

    assert len(history.points(4618)) == MAX_POINTS


async def test_the_history_is_persisted(hass: HomeAssistant, hass_storage: dict) -> None:
    history = PriceHistory(hass)
    history.record_order("a", _detail())
    history.observe(4618, Decimal("2.49"))
    await history.async_save(complete=True)

    reloaded = PriceHistory(hass)
    await reloaded.async_load()

    assert reloaded.complete
    assert reloaded.has_order("a")
    assert reloaded.product(4618) == history.product(4618)
    assert reloaded.points(4618) == history.points(4618)
    assert reloaded.trend(4618, Decimal("1.79")).direction == "same"


# ---- the import --------------------------------------------------------------


def _client(pages: dict[int, list[OrderSummary]], total_pages: int | None = None) -> MagicMock:
    client = MagicMock()
    last = total_pages or max(pages)
    client.async_get_order_page = AsyncMock(
        side_effect=lambda number: OrderPage(pages.get(number, []), number, last)
    )
    client.async_get_order_detail = AsyncMock(
        side_effect=lambda order: _detail(order.shipping_date)
    )
    return client


async def test_import_reads_every_page_the_first_time(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    client = _client(
        {
            1: [_summary("2026-12-10", "45.10"), _summary("2026-12-01", "20.00", status=2)],
            2: [_summary("2026-11-01", "30.00")],
        }
    )
    changed = MagicMock()

    result = await async_import_orders(hass, client, history, pause=0, on_change=changed)

    assert {k: v for k, v in result.as_dict().items() if not k.startswith(("product", "pict"))} == {
        "imported": 2,
        "already_known": 0,
        "failed": 0,
        "not_delivered": 1,
        "orders_linked": 0,
    }
    assert history.order_count == 2
    assert history.complete
    changed.assert_called_once()


async def test_a_later_import_stops_at_the_first_page_with_nothing_new(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    pages = {
        1: [_summary("2026-12-10", "45.10")],
        2: [_summary("2026-11-01", "30.00")],
        3: [_summary("2026-10-01", "10.00")],
    }
    await async_import_orders(hass, _client(pages), history, pause=0)
    pages[1].insert(0, _summary("2026-12-20", "62.35"))  # a new order arrives

    client = _client(pages)
    result = await async_import_orders(hass, client, history, pause=0)

    assert result.imported == 1
    # Page 1 had the new order, page 2 had nothing new: page 3 is never asked for.
    assert [call.args[0] for call in client.async_get_order_page.await_args_list] == [1, 2]


async def test_a_full_import_goes_through_all_pages_again(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    pages = {1: [_summary("2026-12-10", "45.10")], 2: [_summary("2026-11-01", "30.00")]}
    await async_import_orders(hass, _client(pages), history, pause=0)

    client = _client(pages)
    result = await async_import_orders(hass, client, history, full=True, pause=0)

    assert (result.imported, result.known) == (0, 2)
    assert client.async_get_order_page.await_count == 2
    client.async_get_order_detail.assert_not_awaited()  # nothing is fetched twice


async def test_an_interrupted_import_continues_where_it_stopped(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    pages = {1: [_summary("2026-12-10", "45.10")], 2: [_summary("2026-11-01", "30.00")]}
    client = _client(pages)
    # The first run is cut short on page 2.
    client.async_get_order_page.side_effect = [
        OrderPage(pages[1], 1, 2),
        EbagApiError(503),
    ]
    with pytest.raises(EbagApiError):
        await async_import_orders(hass, client, history, pause=0)
    assert history.order_count == 1
    assert not history.complete

    # Page 1 is all known, but the history is not complete: the next run goes on to page 2.
    result = await async_import_orders(hass, _client(pages), history, pause=0)

    assert result.imported == 1
    assert history.order_count == 2
    assert history.complete


async def test_an_order_that_cannot_be_read_is_skipped_and_tried_again(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    pages = {1: [_summary("2026-12-10", "45.10"), _summary("2026-11-01", "30.00")]}
    client = _client(pages)
    calls = 0

    async def flaky(order: OrderSummary) -> OrderDetail:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise EbagParseError("bad")
        return _detail(order.shipping_date)

    client.async_get_order_detail.side_effect = flaky

    first = await async_import_orders(hass, client, history, pause=0)
    assert (first.imported, first.failed) == (1, 1)
    assert not history.complete  # not complete while an order could not be read

    second = await async_import_orders(hass, _client(pages), history, pause=0)
    assert (second.imported, second.known, second.failed) == (1, 1, 0)
    assert history.complete


async def test_import_stops_when_ebag_rejects_the_credentials(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    client = _client({1: [_summary("2026-12-10", "45.10")]})
    client.async_get_order_detail.side_effect = EbagAuthError("no")

    with pytest.raises(EbagAuthError):
        await async_import_orders(hass, client, history, pause=0)

    assert history.order_count == 0


async def test_only_one_import_runs_at_a_time(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    gate = asyncio.Event()
    client = _client({1: [_summary("2026-12-10", "45.10")]})

    async def slow(order: OrderSummary) -> OrderDetail:
        await gate.wait()
        return _detail(order.shipping_date)

    client.async_get_order_detail.side_effect = slow
    first = asyncio.create_task(async_import_orders(hass, client, history, pause=0))
    await asyncio.sleep(0)
    await asyncio.sleep(0)

    second = await async_import_orders(hass, client, history, pause=0)
    gate.set()
    result = await first

    assert second.as_dict() == dict.fromkeys(second.as_dict(), 0)
    assert result.imported == 1


# ---- in Home Assistant -----------------------------------------------------


async def test_setup_reads_new_orders_in_the_background(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    summaries = [OrderSummary.from_api(order) for order in load_fixture("orders.json")["results"]]
    client.async_get_order_page.side_effect = lambda number: OrderPage(summaries, number, 1)

    await _setup(hass, mock_entry)
    await hass.async_block_till_done()

    history = hass.data[DATA_HISTORY]
    assert history.order_count == 3
    assert history.complete
    assert history.product(4618) is not None


async def test_the_cart_shows_whether_a_price_went_up_or_down(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    history = hass.data[DATA_HISTORY]
    history.record_order("a", _detail())  # 4618 was bought for 1.79, 4108 for 1.39

    coordinator = mock_entry.runtime_data
    coordinator.async_update_listeners()
    state = hass.states.get("sensor.ebag_mariq_hp_cart_items") or next(
        s for s in hass.states.async_all("sensor") if "items" in s.attributes
    )
    by_id = {item["product_id"]: item for item in state.attributes["items"]}

    assert by_id[4618]["price_trend"]["direction"] == "higher"  # 1.99 now
    assert by_id[4618]["price_trend"]["last_paid_eur"] == "1.79"
    assert by_id[4618]["price_trend"]["last_paid_date"] == "2026-12-10"
    assert by_id[4108]["price_trend"]["direction"] == "same"  # 1.39 both times
    assert by_id[575652]["price_trend"] is None  # never bought


async def test_a_cart_refresh_notes_the_price_it_sees(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    points = hass.data[DATA_HISTORY].points(4618)

    assert [(p.unit_price_eur, p.source) for p in points] == [(Decimal("1.99"), SOURCE_SEEN)]


async def test_import_orders_action(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    summaries = [_summary("2026-12-10", "45.10"), _summary("2026-11-01", "30.00")]
    client.async_get_order_page.side_effect = lambda number: OrderPage(summaries, number, 1)

    response = await hass.services.async_call(
        DOMAIN, "import_orders", {}, blocking=True, return_response=True
    )

    assert response["imported"] == 2
    assert hass.data[DATA_HISTORY].order_count == 2


async def test_import_orders_action_needs_an_account(hass: HomeAssistant) -> None:
    entry = make_entry()
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)

    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(DOMAIN, "import_orders", {}, blocking=True)


async def test_import_orders_action_reports_a_failure(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    client.async_get_order_page.side_effect = EbagApiError(503)

    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "import_orders", {}, blocking=True)


async def test_import_orders_action_starts_reauth_on_rejected_credentials(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    client.async_get_order_page.side_effect = EbagAuthError("no")

    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "import_orders", {}, blocking=True)

    assert any(
        flow["context"]["source"] == "reauth" for flow in hass.config_entries.flow.async_progress()
    )


async def test_price_history_action(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order("a", _detail())

    known = await hass.services.async_call(
        DOMAIN, "price_history", {"product_id": 4618}, blocking=True, return_response=True
    )
    unknown = await hass.services.async_call(
        DOMAIN, "price_history", {"product_id": 1}, blocking=True, return_response=True
    )

    assert known["product"]["name"] == "Салата Кенар Руска с Шунка"
    assert known["last_paid"] == {"d": "2026-12-10", "p": "1.7900", "s": "order"}
    assert known["prices"][0]["p"] == "1.7900"
    assert unknown == {"product": None, "last_paid": None, "prices": []}


async def test_panel_product_lookup_includes_the_trend(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order("a", _detail())  # 4618 was 1.79
    client.async_get_product.side_effect = lambda _: Product.from_api(
        {"id": 4618, "name": "Салата", "current_price_eur": "1.99"}
    )

    reply = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/product", "entry_id": mock_entry.entry_id, "product_id": 4618},
    )

    trend = reply["result"]["price_trend"]
    assert (trend["last_paid_eur"], trend["direction"], trend["diff_eur"]) == (
        "1.79",
        "higher",
        "0.20",
    )


async def test_panel_overview_reports_the_history(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order("a", _detail())

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/overview"})

    history = reply["result"]["history"]
    assert (history["orders"], history["products"], history["importing"]) == (1, 4, False)


async def test_the_import_stops_at_the_sites_last_page_even_if_count_promised_more(
    hass: HomeAssistant,
) -> None:
    """The list's `count` can include orders it leaves out, which made page 3 a 404."""
    history = PriceHistory(hass)
    pages = {
        1: [_summary("2026-12-10", "45.10")],
        2: [_summary("2026-11-01", "30.00")],
    }
    client = MagicMock()
    asked: list[int] = []

    async def page(number: int) -> OrderPage:
        asked.append(number)
        if number > 2:
            raise EbagApiError(404)
        return OrderPage(pages[number], number, 3, has_next=number < 2)

    client.async_get_order_page = AsyncMock(side_effect=page)
    client.async_get_order_detail = AsyncMock(return_value=_detail())

    result = await async_import_orders(hass, client, history, pause=0)

    assert asked == [1, 2]
    assert (result.imported, result.failed) == (2, 0)
    assert history.complete


# ---- how the orders the site counts add up ---------------------------------------------


async def test_a_walk_through_every_page_says_how_the_orders_add_up(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    client = _client(
        {
            1: [
                _summary("2026-12-10", "45.10", order_id="A"),
                _summary("2026-12-01", "20.00", status=2, order_id="B"),
                _summary("2026-11-20", "9.99", status=6, order_id="C"),
            ],
            # Two delivered orders on one day with one total share a key, so count as one.
            2: [
                _summary("2026-11-01", "30.00", order_id="D"),
                _summary("2026-11-01", "30.00", order_id="E"),
            ],
        }
    )

    await async_import_orders(hass, client, history, pause=0, account="acc1")

    assert history.walks == {
        "acc1": {"listed": 5, "delivered": 3, "not_delivered": 2, "same_key": 1, "failed": 0}
    }
    assert history.order_count == 2, "the two orders of one key are one in the history"


async def test_each_account_keeps_its_own_walk(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    await async_import_orders(
        hass, _client({1: [_summary("2026-12-10", "45.10")]}), history, pause=0, account="a"
    )
    await async_import_orders(
        hass,
        _client({1: [_summary("2026-12-11", "10.00"), _summary("2026-12-12", "5.00", status=2)]}),
        history,
        pause=0,
        account="b",
    )

    assert history.walks["a"]["listed"] == 1
    assert history.walks["b"]["listed"] == 2


async def test_a_walk_that_stopped_early_does_not_replace_the_last_full_one(
    hass: HomeAssistant,
) -> None:
    history = PriceHistory(hass)
    pages = {
        1: [_summary("2026-12-10", "45.10")],
        2: [_summary("2026-11-01", "30.00")],
        3: [_summary("2026-10-01", "20.00")],
    }
    await async_import_orders(hass, _client(pages), history, pause=0, account="a")
    full = dict(history.walks["a"])
    assert full["listed"] == 3

    # Nothing new on page 1: the walk stops there and saw one order only.
    await async_import_orders(hass, _client(pages), history, pause=0, account="a")

    assert history.walks["a"] == full


async def test_a_walk_stopped_by_an_error_is_not_kept(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    client = _client({1: [_summary("2026-12-10", "45.10")]}, total_pages=2)
    client.async_get_order_page = AsyncMock(
        side_effect=[OrderPage([_summary("2026-12-10", "45.10")], 1, 2), EbagApiError(500)]
    )

    with pytest.raises(EbagApiError):
        await async_import_orders(hass, client, history, pause=0, account="a")

    assert history.walks == {}


async def test_the_walks_survive_a_restart(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    await async_import_orders(
        hass, _client({1: [_summary("2026-12-10", "45.10")]}), history, pause=0, account="a"
    )
    await history.async_save()
    again = PriceHistory(hass)
    await again.async_load()

    assert again.walks == history.walks != {}


# ---- spending per month ---------------------------------------------------------------


def test_the_orders_are_added_up_by_the_month_they_were_delivered(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    for day, total in (
        ("2026-11-30", "10.50"),
        ("2026-12-02", "45.10"),
        ("2026-12-19", "72.05"),
        ("2025-12-19", "20.00"),
    ):
        history.record_order(f"{day}|{total}", _detail(date.fromisoformat(day)), "ID")

    assert history.spend_by_month() == [
        {"month": "2025-12", "total": "20.00", "orders": 1},
        {"month": "2026-11", "total": "10.50", "orders": 1},
        {"month": "2026-12", "total": "117.15", "orders": 2},
    ]


def test_an_order_without_a_readable_total_is_left_out(hass: HomeAssistant) -> None:
    history = PriceHistory(hass)
    history._orders["2026-12-02|oops"] = date(2026, 12, 2)

    assert history.spend_by_month() == []
    assert PriceHistory(hass).spend_by_month() == []


async def test_the_spend_command_gives_the_months(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    hass.data[DATA_HISTORY].record_order("2026-12-02|45.10", _detail(date(2026, 12, 2)), "ID")

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/spend"})

    assert reply["result"]["months"] == [{"month": "2026-12", "total": "45.10", "orders": 1}]
