"""Tests for setup, entities, the profile picture and diagnostics."""

from __future__ import annotations

from datetime import timedelta
from unittest.mock import MagicMock, patch

import pytest
import voluptuous as vol
from homeassistant.components.image import DATA_COMPONENT, Image, async_get_image
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import Cart, EbagAuthError, EbagConnectionError
from custom_components.ebag.const import DOMAIN, MANUFACTURER
from custom_components.ebag.diagnostics import async_get_config_entry_diagnostics
from custom_components.ebag.image import DEFAULT_AVATAR, DEFAULT_AVATAR_CONTENT_TYPE

from .conftest import EMAIL, OTP_SECRET, PASSWORD, make_client_mock, make_profile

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
    assert _state(hass, "sensor.ebag_test_cart_total") == "6.76"
    assert _state(hass, "sensor.ebag_test_unseen_notifications") == "2"
    assert _state(hass, "binary_sensor.ebag_test_delivery_subscription") == "on"
    assert mock_entry.runtime_data.update_interval == timedelta(seconds=300)


async def test_empty_account(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    client.async_get_orders.return_value = []
    client.async_get_cart.return_value = Cart(items=(), total_eur=None)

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
        version=2,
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


def _device_id(hass: HomeAssistant, entry: MockConfigEntry) -> str:
    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, entry.entry_id), entry.entry_id
    )
    assert device is not None
    return device.id


async def test_cart_sensor_lists_the_items(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    items = hass.states.get("sensor.ebag_test_cart_items").attributes["items"]

    assert [(i["product_id"], i["quantity"], i["line_total_eur"]) for i in items] == [
        (4618, 1.0, "1.99"),
        (4108, 2.0, "2.78"),
        (575652, 1.0, "1.99"),
    ]
    assert items[0]["name"] == "Салата Кенар Руска с Шунка"
    assert items[2]["available"] is False


async def test_add_to_cart_service(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    refreshes = client.async_get_cart.await_count

    await hass.services.async_call(
        DOMAIN,
        "add_to_cart",
        {"device_id": _device_id(hass, mock_entry), "product_id": 4618},
        blocking=True,
    )

    client.async_add_to_cart.assert_awaited_once_with(4618, 1.0)
    assert client.async_get_cart.await_count == refreshes + 1  # the cart is re-read


async def test_cart_services(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    target = {"device_id": _device_id(hass, mock_entry)}

    await hass.services.async_call(
        DOMAIN, "add_to_cart", {**target, "product_id": 7, "quantity": 2.5}, blocking=True
    )
    await hass.services.async_call(
        DOMAIN, "set_cart_quantity", {**target, "product_id": 7, "quantity": 4}, blocking=True
    )
    await hass.services.async_call(
        DOMAIN, "remove_from_cart", {**target, "product_id": 7}, blocking=True
    )
    await hass.services.async_call(DOMAIN, "clear_cart", target, blocking=True)

    client.async_add_to_cart.assert_awaited_once_with(7, 2.5)
    client.async_set_cart_quantity.assert_awaited_once_with(7, 4.0)
    client.async_remove_from_cart.assert_awaited_once_with(7)
    client.async_clear_cart.assert_awaited_once_with()


@pytest.mark.parametrize("quantity", [0, -1])
async def test_service_rejects_a_non_positive_quantity(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry, quantity: float
) -> None:
    await _setup(hass, mock_entry)

    with pytest.raises(vol.Invalid):
        await hass.services.async_call(
            DOMAIN,
            "add_to_cart",
            {"device_id": _device_id(hass, mock_entry), "product_id": 1, "quantity": quantity},
            blocking=True,
        )


async def test_service_needs_a_target(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    with pytest.raises(vol.Invalid):
        await hass.services.async_call(DOMAIN, "clear_cart", {}, blocking=True)
    client.async_clear_cart.assert_not_called()


async def test_service_target_must_be_an_ebag_account(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    hass.states.async_set("sensor.unrelated", "1")

    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(
            DOMAIN, "clear_cart", {"entity_id": "sensor.unrelated"}, blocking=True
        )
    client.async_clear_cart.assert_not_called()


async def test_service_only_touches_the_chosen_account(
    hass: HomeAssistant, mock_entry: MockConfigEntry
) -> None:
    other = MockConfigEntry(
        domain=DOMAIN,
        version=2,
        title="eBag Other",
        unique_id="99",
        data=dict(mock_entry.data),
        options=dict(mock_entry.options),
    )
    clients = [make_client_mock(), make_client_mock()]
    with (
        patch("custom_components.ebag.EbagClient", side_effect=clients),
    ):
        await _setup(hass, mock_entry)
        await _setup(hass, other)

    await hass.services.async_call(
        DOMAIN,
        "add_to_cart",
        {"device_id": _device_id(hass, other), "product_id": 5},
        blocking=True,
    )

    clients[0].async_add_to_cart.assert_not_called()
    clients[1].async_add_to_cart.assert_awaited_once_with(5, 1.0)


@pytest.mark.parametrize(
    ("error", "starts_reauth"),
    [(EbagAuthError("no"), True), (EbagConnectionError("down"), False)],
)
async def test_service_failures(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    error: Exception,
    starts_reauth: bool,
) -> None:
    await _setup(hass, mock_entry)
    client.async_add_to_cart.side_effect = error

    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(
            DOMAIN,
            "add_to_cart",
            {"device_id": _device_id(hass, mock_entry), "product_id": 1},
            blocking=True,
        )

    flows = hass.config_entries.flow.async_progress_by_handler(DOMAIN)
    assert bool(flows) is starts_reauth


async def test_version_1_entry_loses_its_saved_session(
    hass: HomeAssistant, client: MagicMock
) -> None:
    entry = MockConfigEntry(
        domain=DOMAIN,
        version=1,
        title="eBag Test",
        unique_id="4242",
        data={
            "email": EMAIL,
            "password": PASSWORD,
            "otp_secret": OTP_SECRET,
            "session_id": "session-from-version-1",
        },
        options={"scan_interval": 300},
    )

    await _setup(hass, entry)

    assert entry.version == 2
    assert "session_id" not in entry.data
    assert client.constructor.call_args.kwargs["session_id"] is None
    assert entry.data["email"] == EMAIL
