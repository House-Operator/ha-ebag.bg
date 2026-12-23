"""Tests for what the panel's Overview page is told about an account."""

from __future__ import annotations

from datetime import datetime
from unittest.mock import MagicMock

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.api import EbagError

from .test_barcodes import _panel_ws
from .test_init import _setup


async def _account(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> dict:  # type: ignore[type-arg]
    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/overview"})
    return reply["result"]["accounts"][0]


async def test_overview_reports_the_connection(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    status = (await _account(hass, hass_ws_client))["status"]

    assert status["ok"] is True
    assert status["interval_seconds"] == 300
    assert datetime.fromisoformat(status["last_success"]).tzinfo is not None


async def test_a_failed_poll_is_reported_and_the_last_good_time_kept(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    before = (await _account(hass, hass_ws_client))["status"]["last_success"]
    client.async_get_cart.side_effect = EbagError("down")

    await mock_entry.runtime_data.async_refresh()
    account = await _account(hass, hass_ws_client)

    assert account["status"]["ok"] is False
    assert account["status"]["last_success"] == before
    assert account["items"], "the cart from the last good poll stays visible"


async def test_overview_reports_the_profile(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    profile = (await _account(hass, hass_ws_client))["profile"]

    assert profile["order_count"] == 7
    assert profile["unseen_notifications"] == 2
    assert isinstance(profile["has_delivery_subscription"], bool)
    assert "email" not in profile


async def test_overview_reports_the_latest_order_only_as_far_as_the_site_says(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    order = (await _account(hass, hass_ws_client))["latest_order"]

    assert order == {
        "id": "order-c",
        "key": "2026-12-20|62.35",
        "date": "2026-12-20",
        "time_slot": "от 17:00 до 18:00",
        "total_eur": "62.35",
        "delivered": True,
    }


async def test_no_orders_means_no_latest_order(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client.async_get_orders.return_value = []
    await _setup(hass, mock_entry)

    assert (await _account(hass, hass_ws_client))["latest_order"] is None
