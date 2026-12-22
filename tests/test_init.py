"""Tests for setup, entities, the profile picture and diagnostics."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import MagicMock, patch

from homeassistant.components.image import DATA_COMPONENT, Image, async_get_image
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import Cart, EbagAuthError, EbagConnectionError
from custom_components.ebag.const import DOMAIN, MANUFACTURER
from custom_components.ebag.diagnostics import async_get_config_entry_diagnostics
from custom_components.ebag.image import DEFAULT_AVATAR, DEFAULT_AVATAR_CONTENT_TYPE

from .conftest import EMAIL, OTP_SECRET, PASSWORD, make_profile

PICTURE = "image.ebag_test_profile_picture"


async def _setup(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


def _state(hass: HomeAssistant, entity_id: str) -> str:
    state = hass.states.get(entity_id)
    assert state is not None, entity_id
    return state.state


async def test_account_entities(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    assert mock_entry.state is ConfigEntryState.LOADED
    assert _state(hass, "sensor.ebag_test_orders") == "7"
    # The newest order by shipping date, not the first one in the list.
    assert _state(hass, "sensor.ebag_test_latest_order_date") == "2026-12-20"
    assert _state(hass, "sensor.ebag_test_latest_order_delivery_slot") == "от 17:00 до 18:00"
    assert _state(hass, "sensor.ebag_test_latest_order_total") == "62.35"
    assert _state(hass, "sensor.ebag_test_cart_items") == "3"
    assert _state(hass, "sensor.ebag_test_cart_total") == "12.50"
    assert _state(hass, "sensor.ebag_test_unseen_notifications") == "2"
    assert _state(hass, "binary_sensor.ebag_test_delivery_subscription") == "on"
    assert mock_entry.runtime_data.update_interval == timedelta(seconds=300)


async def test_empty_account(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = []
    client.async_get_cart.return_value = Cart(item_count=0, total_eur=None)

    await _setup(hass, mock_entry)

    assert _state(hass, "sensor.ebag_test_latest_order_date") == "unknown"
    assert _state(hass, "sensor.ebag_test_cart_total") == "unknown"
    assert _state(hass, "sensor.ebag_test_cart_items") == "0"


async def test_device_is_marked_unofficial(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, mock_entry.entry_id), mock_entry.entry_id
    )
    assert device is not None
    assert device.manufacturer == MANUFACTURER
    assert "not affiliated with eBag" in device.model


async def test_client_is_built_from_the_stored_credentials(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    args, kwargs = client.constructor.call_args
    credentials = args[1]
    assert (credentials.email, credentials.password) == (EMAIL, PASSWORD)
    assert credentials.otp_secret == OTP_SECRET
    assert kwargs["session_id"] == "session-old"


async def test_each_account_gets_its_own_session(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    other = MockConfigEntry(
        domain=DOMAIN,
        title="eBag Other",
        unique_id="99",
        data={**mock_entry.data, "email": "other@example.com"},
        options=dict(mock_entry.options),
    )

    await _setup(hass, mock_entry)
    await _setup(hass, other)

    sessions = [call.args[0] for call in client.constructor.call_args_list]
    assert len(sessions) == 2
    assert sessions[0] is not sessions[1]
    assert sessions[0].cookie_jar is not sessions[1].cookie_jar
    assert hass.states.get("sensor.ebag_other_orders") is not None


async def test_rejected_credentials_start_reauth(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_profile.side_effect = EbagAuthError("no")

    await _setup(hass, mock_entry)

    assert mock_entry.state is ConfigEntryState.SETUP_ERROR
    flows = hass.config_entries.flow.async_progress_by_handler(DOMAIN)
    assert [flow["context"]["source"] for flow in flows] == ["reauth"]


async def test_unreachable_site_retries_setup(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.side_effect = EbagConnectionError("down")

    await _setup(hass, mock_entry)

    assert mock_entry.state is ConfigEntryState.SETUP_RETRY


async def test_session_cookie_is_saved_without_reloading(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    store = client.constructor.call_args.kwargs["store"]

    with patch.object(hass.config_entries, "async_reload") as reload:
        await store.async_save("session-renewed")
        await hass.async_block_till_done()

    assert mock_entry.data["session_id"] == "session-renewed"
    assert mock_entry.data["password"] == PASSWORD
    reload.assert_not_called()


async def test_options_change_reloads_the_entry(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    with patch.object(hass.config_entries, "async_reload") as reload:
        hass.config_entries.async_update_entry(mock_entry, options={"scan_interval": 600})
        await hass.async_block_till_done()

    reload.assert_called_once_with(mock_entry.entry_id)


async def test_unload(hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry) -> None:
    await _setup(hass, mock_entry)

    assert await hass.config_entries.async_unload(mock_entry.entry_id)

    assert mock_entry.state is ConfigEntryState.NOT_LOADED


async def test_profile_picture_uses_the_account_photo(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    entity = hass.data[DATA_COMPONENT].get_entity(PICTURE)

    with patch.object(
        type(entity),
        "_async_load_image_from_url",
        return_value=Image("image/jpeg", b"photo"),
    ) as load:
        image = await async_get_image(hass, PICTURE)

    load.assert_awaited_once_with("https://lh3.googleusercontent.com/a/example=s99-c")
    assert (image.content_type, image.content) == ("image/jpeg", b"photo")
    assert hass.states.get(PICTURE).attributes["entity_picture"].startswith("/api/image_proxy/")


async def test_profile_picture_falls_back_to_a_generic_avatar(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_profile.return_value = make_profile(avatar_url=None)

    await _setup(hass, mock_entry)
    image = await async_get_image(hass, PICTURE)

    assert (image.content_type, image.content) == (DEFAULT_AVATAR_CONTENT_TYPE, DEFAULT_AVATAR)
    assert hass.states.get(PICTURE).attributes["entity_picture"].startswith("/api/image_proxy/")


async def test_profile_picture_refreshes_when_the_photo_changes(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    entity = hass.data[DATA_COMPONENT].get_entity(PICTURE)
    entity._cached_image = Image("image/jpeg", b"old")
    before = _state(hass, PICTURE)

    client.async_get_profile.return_value = make_profile(avatar_url="https://example.com/new.jpg")
    await mock_entry.runtime_data.async_refresh()
    await hass.async_block_till_done()

    assert entity._cached_image is None
    assert entity.image_url == "https://example.com/new.jpg"
    assert _state(hass, PICTURE) != before


async def test_diagnostics_hide_credentials(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    diagnostics = await async_get_config_entry_diagnostics(hass, mock_entry)

    assert diagnostics["order_count"] == 7
    assert diagnostics["has_profile_picture"] is True
    dumped = str(diagnostics)
    for secret in (EMAIL, PASSWORD, OTP_SECRET, "session-old", "4242"):
        assert secret not in dumped
