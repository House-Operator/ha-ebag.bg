"""Tests for the barcode mappings: storage, services, options flow, panel data."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_capture_events
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator, WebSocketGenerator

from custom_components.ebag.api import Cart, EbagApiError, EbagConnectionError, EbagNotFoundError
from custom_components.ebag.barcodes import DATA_BARCODES, BarcodeStore, normalize_barcode
from custom_components.ebag.const import DOMAIN, EVENT_UNKNOWN_BARCODE
from custom_components.ebag.panel import (
    ProductImageView,
    _ws_lookup_barcode,
    _ws_overview,
    _ws_product,
    _ws_refresh,
    _ws_retry,
)

from .conftest import make_entry
from .test_init import _device_id, _setup

BARCODE = "3800123456789"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (" 3800123456789\n", "3800123456789"),
        ("036000291452", "0036000291452"),  # UPC-A is EAN-13 with a leading zero
        ("12345678", "12345678"),
        ("AbC-1", "AbC-1"),  # QR payloads keep their case
        ("", ""),
        ("two words", ""),
        ("x" * 300, ""),
    ],
)
def test_normalize_barcode(raw: str, expected: str) -> None:
    assert normalize_barcode(raw) == expected


async def test_mappings_are_persisted(
    hass: HomeAssistant, client: MagicMock, hass_storage: dict
) -> None:
    store = BarcodeStore(hass)
    await store.async_map(client, BARCODE, 414458)

    reloaded = BarcodeStore(hass)
    await reloaded.async_load()

    mapping = reloaded.get(BARCODE)
    assert mapping is not None
    assert (mapping.product_id, mapping.name) == (414458, "Хляб Добруджа")
    assert [m.barcode for m in reloaded.for_product(414458)] == [BARCODE]
    assert reloaded.for_product(1) == []


async def test_mapping_replaces_an_earlier_one_and_can_be_removed(
    hass: HomeAssistant, client: MagicMock
) -> None:
    store = BarcodeStore(hass)
    await store.async_map(client, BARCODE, 414458)
    await store.async_map(client, BARCODE, 7)

    assert [m.product_id for m in store.all()] == [7]
    assert await store.async_unmap(BARCODE) is not None
    assert await store.async_unmap(BARCODE) is None
    assert store.all() == []


async def test_mapping_rejects_unusable_input(hass: HomeAssistant, client: MagicMock) -> None:
    store = BarcodeStore(hass)

    with pytest.raises(ValueError, match="barcode"):
        await store.async_map(client, "has space", 414458)
    assert store.all() == []


async def _map(hass: HomeAssistant, barcode: str = BARCODE, product_id: int = 414458) -> dict:
    return await hass.services.async_call(
        DOMAIN,
        "map_barcode",
        {"barcode": barcode, "product_id": product_id},
        blocking=True,
        return_response=True,
    )


async def test_map_barcode_service(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    response = await _map(hass)

    assert response == {"barcode": BARCODE, "product_id": 414458, "name": "Хляб Добруджа"}
    assert hass.data[DATA_BARCODES].get(BARCODE).product_id == 414458


async def test_map_barcode_checks_the_product_exists(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    with pytest.raises(ServiceValidationError, match="no product 99"):
        await _map(hass, product_id=99)
    assert hass.data[DATA_BARCODES].all() == []


async def test_map_barcode_reports_site_failures(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    client.async_get_product.side_effect = EbagConnectionError("down")

    with pytest.raises(HomeAssistantError, match="down"):
        await _map(hass)


async def test_map_barcode_needs_a_loaded_account(hass: HomeAssistant) -> None:
    await async_setup_component(hass, DOMAIN, {})  # the integration, but no account

    with pytest.raises(ServiceValidationError, match="account"):
        await _map(hass)


async def test_unmap_barcode_service(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)

    response = await hass.services.async_call(
        DOMAIN, "unmap_barcode", {"barcode": BARCODE}, blocking=True, return_response=True
    )

    assert response["product_id"] == 414458
    with pytest.raises(ServiceValidationError, match="not mapped"):
        await hass.services.async_call(DOMAIN, "unmap_barcode", {"barcode": BARCODE}, blocking=True)


async def test_scan_of_a_mapped_barcode_adds_the_product(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)

    response = await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"device_id": _device_id(hass, mock_entry), "barcode": BARCODE, "quantity": 2},
        blocking=True,
        return_response=True,
    )

    client.async_add_to_cart.assert_awaited_once_with(414458, 2.0)
    assert response["status"] == "added"
    assert response["name"] == "Хляб Добруджа"


async def test_scan_matches_upc_a_and_ean_13_alike(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass, barcode="0036000291452")

    await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"device_id": _device_id(hass, mock_entry), "barcode": "036000291452"},
        blocking=True,
        return_response=True,
    )

    client.async_add_to_cart.assert_awaited_once_with(414458, 1.0)


async def test_scan_of_an_unknown_barcode_fires_an_event(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    events = async_capture_events(hass, EVENT_UNKNOWN_BARCODE)

    response = await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"device_id": _device_id(hass, mock_entry), "barcode": BARCODE},
        blocking=True,
        return_response=True,
    )
    await hass.async_block_till_done()

    assert response == {"status": "unknown", "barcode": BARCODE}
    client.async_add_to_cart.assert_not_awaited()
    assert [e.data["barcode"] for e in events] == [BARCODE]
    assert events[0].data["entry_ids"] == [mock_entry.entry_id]


async def test_cart_sensor_shows_the_barcode_and_image(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    await _map(hass, barcode="111", product_id=4618)  # a product that is in the cart
    items = hass.states.get("sensor.ebag_test_cart_items").attributes["items"]

    assert items[0]["barcode"] == "111"
    assert items[0]["barcodes"] == ["111"]
    assert items[0]["image_url"] == "https://ebag.bg/products/images/4618/400/webp"
    assert items[1]["barcode"] is None
    assert items[1]["image_url"] is None
    assert items[2]["available"] is False


async def test_panel_is_registered_even_when_eBag_is_unreachable(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    mock_frontend: dict[str, MagicMock],
) -> None:
    client.async_get_profile.side_effect = EbagApiError(503)

    await _setup(hass, mock_entry)

    assert mock_entry.state is ConfigEntryState.SETUP_RETRY
    mock_frontend["register"].assert_awaited()


async def test_panel_stays_while_an_account_reloads_and_goes_with_the_last_one(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    mock_frontend: dict[str, MagicMock],
) -> None:
    await _setup(hass, mock_entry)
    other = make_entry()
    other.add_to_hass(hass)

    await hass.config_entries.async_unload(mock_entry.entry_id)
    await hass.config_entries.async_remove(other.entry_id)
    mock_frontend["remove"].assert_not_called()  # one account is left

    await hass.config_entries.async_remove(mock_entry.entry_id)

    mock_frontend["remove"].assert_called_once_with(hass)


async def test_overview_lists_accounts_that_are_not_loaded(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client.async_get_profile.side_effect = EbagApiError(503)
    await _setup(hass, mock_entry)

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/overview"})

    assert reply["result"]["accounts"] == []
    (waiting,) = reply["result"]["unavailable"]
    assert waiting["entry_id"] == mock_entry.entry_id
    assert waiting["state"] == "setup_retry"
    assert "503" in waiting["reason"]


async def test_retry_sets_the_account_up_again(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    client.async_get_profile.side_effect = EbagApiError(503)
    await _setup(hass, mock_entry)
    client.async_get_profile.side_effect = None

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/retry", "entry_id": mock_entry.entry_id}
    )
    await hass.async_block_till_done()

    assert reply["success"] is True
    assert mock_entry.state is ConfigEntryState.LOADED


async def test_retry_of_an_unknown_account(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/retry", "entry_id": "nope"})

    assert reply["error"]["code"] == "not_found"


async def test_overview_websocket_command(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)
    websocket_api.async_register_command(hass, _ws_overview)

    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": "ebag/overview"})
    result = (await ws.receive_json())["result"]

    (account,) = result["accounts"]
    assert account["device_id"] == _device_id(hass, mock_entry)
    assert account["total_eur"] == "6.76"
    assert [i["product_id"] for i in account["items"]] == [4618, 4108, 575652]
    assert result["mappings"] == [
        {"barcode": BARCODE, "product_id": 414458, "name": "Хляб Добруджа"}
    ]


async def test_options_flow_adds_and_removes_a_mapping(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    flows = hass.config_entries.options

    menu = await flows.async_init(mock_entry.entry_id)
    assert menu["type"] == "menu"
    assert menu["menu_options"] == ["settings", "add_barcode"]  # nothing to remove yet

    form = await flows.async_configure(menu["flow_id"], {"next_step_id": "add_barcode"})
    done = await flows.async_configure(form["flow_id"], {"barcode": BARCODE, "product": "414458"})
    assert done["type"] == "create_entry"
    assert hass.data[DATA_BARCODES].get(BARCODE).name == "Хляб Добруджа"
    assert dict(mock_entry.options) == {"scan_interval": 300}  # options are untouched

    menu = await flows.async_init(mock_entry.entry_id)
    assert menu["menu_options"] == ["settings", "add_barcode", "remove_barcode"]
    assert BARCODE in menu["description_placeholders"]["barcodes"]
    form = await flows.async_configure(menu["flow_id"], {"next_step_id": "remove_barcode"})
    done = await flows.async_configure(form["flow_id"], {"barcodes": [BARCODE]})
    assert done["type"] == "create_entry"
    assert hass.data[DATA_BARCODES].all() == []


@pytest.mark.parametrize(
    ("user_input", "error_key", "error"),
    [
        ({"barcode": BARCODE, "product": "abc"}, "product", "invalid_product"),
        ({"barcode": BARCODE, "product": "99"}, "base", "invalid_mapping"),
        ({"barcode": "has space", "product": "414458"}, "base", "invalid_mapping"),
    ],
)
async def test_options_flow_rejects_bad_mappings(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    user_input: dict,
    error_key: str,
    error: str,
) -> None:
    await _setup(hass, mock_entry)
    flows = hass.config_entries.options
    menu = await flows.async_init(mock_entry.entry_id)
    form = await flows.async_configure(menu["flow_id"], {"next_step_id": "add_barcode"})

    result = await flows.async_configure(form["flow_id"], user_input)

    assert result["type"] == "form"
    assert result["errors"] == {error_key: error}
    assert hass.data[DATA_BARCODES].all() == []


async def _panel_ws(hass: HomeAssistant, hass_ws_client: WebSocketGenerator, message: dict) -> dict:
    for command in (_ws_overview, _ws_retry, _ws_refresh, _ws_product, _ws_lookup_barcode):
        websocket_api.async_register_command(hass, command)
    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, **message})
    return await ws.receive_json()


async def test_refresh_fetches_the_cart_from_eBag_now(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    fetches = client.async_get_cart.await_count
    client.async_get_cart.return_value = Cart.from_api({"items": [], "totals_and_savings": {}})

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/refresh", "entry_id": mock_entry.entry_id}
    )

    assert client.async_get_cart.await_count == fetches + 1
    assert reply["result"]["items"] == []
    assert reply["result"]["device_id"] == _device_id(hass, mock_entry)


async def test_refresh_reports_a_failed_fetch(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    client.async_get_cart.side_effect = EbagConnectionError("down")

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/refresh", "entry_id": mock_entry.entry_id}
    )

    assert reply["success"] is False
    assert reply["error"]["code"] == "refresh_failed"


async def test_refresh_of_an_unknown_account(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/refresh", "entry_id": "nope"})

    assert reply["error"]["code"] == "not_found"


async def test_product_lookup(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    message = {"type": "ebag/product", "entry_id": mock_entry.entry_id, "product_id": 414458}

    reply = await _panel_ws(hass, hass_ws_client, message)

    assert reply["result"] == {
        "product_id": 414458,
        "name": "Хляб Добруджа",
        "name_en": "Bread Dobrudja",
        "unit_weight_text": "60 г",
        "price_eur": "0.79",
        "available": True,
        "image_url": "https://ebag.bg/products/images/414458/400/webp",
    }


@pytest.mark.parametrize(
    ("error", "code"),
    [(EbagNotFoundError("x"), "not_found"), (EbagConnectionError("down"), "request_failed")],
)
async def test_product_lookup_failures(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    error: Exception,
    code: str,
) -> None:
    await _setup(hass, mock_entry)
    client.async_get_product.side_effect = error

    reply = await _panel_ws(
        hass,
        hass_ws_client,
        {"type": "ebag/product", "entry_id": mock_entry.entry_id, "product_id": 1},
    )

    assert reply["error"]["code"] == code


async def test_barcode_lookup_does_not_touch_the_cart(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass, barcode="0036000291452")

    known = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": " 036000291452 "}
    )
    unknown = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": "999"}
    )

    assert known["result"]["barcode"] == "0036000291452"
    assert known["result"]["mapping"]["product_id"] == 414458
    assert unknown["result"] == {"barcode": "999", "mapping": None}
    client.async_add_to_cart.assert_not_awaited()


async def test_product_image_is_served_through_home_assistant_and_cached(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.get(
        "https://ebag.bg/products/images/414458/400/webp",
        content=b"\xff\xd8picture",
        headers={"Content-Type": "image/jpeg"},
    )
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()

    first = await client.get("/api/ebag/product_image/414458")
    second = await client.get("/api/ebag/product_image/414458")

    assert first.status == 200
    assert first.content_type == "image/jpeg"
    assert await first.read() == b"\xff\xd8picture"
    assert second.status == 200
    assert aioclient_mock.call_count == 1  # the second one came from the cache


@pytest.mark.parametrize(
    ("path", "upstream_status", "expected"),
    [
        ("abc", 200, 404),  # not a product number
        ("123456789012345", 200, 404),  # absurdly long
        ("5", 404, 404),  # eBag has no picture
        ("5", 500, 404),
    ],
)
async def test_product_image_errors(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    aioclient_mock: AiohttpClientMocker,
    path: str,
    upstream_status: int,
    expected: int,
) -> None:
    aioclient_mock.get(
        "https://ebag.bg/products/images/5/400/webp", status=upstream_status, content=b"x"
    )
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()

    assert (await client.get(f"/api/ebag/product_image/{path}")).status == expected


async def test_product_image_needs_a_signed_in_user(
    hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator
) -> None:
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client_no_auth()

    assert (await client.get("/api/ebag/product_image/414458")).status == 401
