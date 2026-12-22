"""Tests for the price history the panel draws from a product's picture."""

from __future__ import annotations

from datetime import date
from unittest.mock import MagicMock

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.history import DATA_HISTORY

from .conftest import make_entry
from .test_barcodes import _panel_ws
from .test_history import _detail
from .test_init import _setup


async def _prices(hass: HomeAssistant, ws: WebSocketGenerator, product_id: int) -> dict:  # type: ignore[type-arg]
    reply = await _panel_ws(hass, ws, {"type": "ebag/price_history", "product_id": product_id})
    assert reply["success"], reply
    return reply["result"]  # type: ignore[no-any-return]


async def test_the_prices_of_a_product_come_oldest_first_from_every_orders_account(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())
    history = hass.data[DATA_HISTORY]
    # Two orders, as two accounts could have made them, far apart and in the wrong order.
    history.record_order("account-b-order", _detail(date(2026, 12, 10)))
    history.record_order("account-a-order", _detail(date(2026, 11, 1)))

    result = await _prices(hass, hass_ws_client, 4618)

    days = [point["d"] for point in result["points"] if point["s"] == "order"]
    assert days == ["2026-11-01", "2026-12-10"]
    assert result["name"] == "Салата Кенар Руска с Шунка"
    assert all(set(point) >= {"d", "p", "s"} for point in result["points"])


async def test_a_product_without_a_history_has_an_empty_list_not_an_error(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())

    result = await _prices(hass, hass_ws_client, 999999)

    assert result == {"product_id": 999999, "name": None, "points": []}


async def test_a_product_id_that_is_not_a_number_is_refused(
    hass: HomeAssistant, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _setup(hass, make_entry())

    for bad in (0, -1, "x"):
        reply = await _panel_ws(
            hass, hass_ws_client, {"type": "ebag/price_history", "product_id": bad}
        )
        assert reply["success"] is False
