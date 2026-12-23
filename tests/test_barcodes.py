"""Tests for the barcode mappings: storage, services, options flow, panel data."""

from __future__ import annotations

import asyncio
import re
from datetime import timedelta
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from aiohttp import web
from homeassistant.components import websocket_api
from homeassistant.components.http.auth import async_sign_path
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_capture_events
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator, WebSocketGenerator

from custom_components.ebag.api import Cart, EbagApiError, EbagConnectionError, EbagNotFoundError
from custom_components.ebag.barcodes import (
    DATA_BARCODES,
    BarcodeStore,
    barcode_problem,
    has_valid_check_digit,
    normalize_barcode,
)
from custom_components.ebag.const import DOMAIN, EVENT_UNKNOWN_BARCODE
from custom_components.ebag.images import images_for
from custom_components.ebag.panel import (
    DATA_ASSETS_VERSION,
    ProductImageView,
    _ws_edit_mapping,
    _ws_forget_unknown,
    _ws_known_products,
    _ws_lookup_barcode,
    _ws_map_barcode,
    _ws_order,
    _ws_orders,
    _ws_overview,
    _ws_price_history,
    _ws_product,
    _ws_refresh,
    _ws_reorder,
    _ws_retry,
    _ws_search_products,
    _ws_spend,
    async_register_panel,
)

from .conftest import make_entry
from .test_init import _device_id, _setup

BARCODE = "3800082900567"  # a real EAN-13, with a correct check digit


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (" 3800082900567\n", "3800082900567"),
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

    assert response == {
        "barcode": BARCODE,
        "product_id": 414458,
        "name": "Хляб Добруджа",
        "image_id": 163422,
    }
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
    # The picture is addressed by its image id, not by the product id (4618).
    assert items[0]["image_url"] == "https://ebag.bg/products/images/178320/400/webp"
    assert items[0]["image_id"] == 178320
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
    hass.data[DATA_ASSETS_VERSION] = "testversion"

    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": "ebag/overview"})
    result = (await ws.receive_json())["result"]

    (account,) = result["accounts"]
    assert account["device_id"] == _device_id(hass, mock_entry)
    assert account["total_eur"] == "6.76"
    assert [i["product_id"] for i in account["items"]] == [4618, 4108, 575652]
    assert result["assets_version"] == "testversion"
    assert result["mappings"] == [
        {"barcode": BARCODE, "product_id": 414458, "name": "Хляб Добруджа", "image_id": 163422}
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
        ({"barcode": "has space", "product": "414458"}, "barcode", "invalid_barcode"),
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
    for command in (
        _ws_overview,
        _ws_retry,
        _ws_refresh,
        _ws_product,
        _ws_lookup_barcode,
        _ws_forget_unknown,
        _ws_known_products,
        _ws_map_barcode,
        _ws_edit_mapping,
        _ws_search_products,
        _ws_price_history,
        _ws_orders,
        _ws_order,
        _ws_reorder,
        _ws_spend,
    ):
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
        "back_on": None,
        "image_url": "https://ebag.bg/products/images/163422/400/webp",
        "image_id": 163422,
        "price_trend": None,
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
    assert unknown["result"] == {"barcode": "999", "problem": None, "mapping": None}
    client.async_add_to_cart.assert_not_awaited()


async def test_product_image_is_served_through_home_assistant_and_cached(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.get(
        "https://ebag.bg/products/images/163422/400/webp",
        content=b"\xff\xd8picture",
        headers={"Content-Type": "image/jpeg"},
    )
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()

    first = await client.get("/api/ebag/image/163422")
    second = await client.get("/api/ebag/image/163422")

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

    assert (await client.get(f"/api/ebag/image/{path}")).status == expected


async def test_product_image_needs_a_signed_in_user(
    hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator
) -> None:
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client_no_auth()

    assert (await client.get("/api/ebag/image/163422")).status == 401


async def test_product_image_loads_from_a_link_home_assistant_signed(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    aioclient_mock: AiohttpClientMocker,
) -> None:
    """The panel asks Home Assistant to sign the path (auth/sign_path), so the request
    needs no Authorization header."""
    aioclient_mock.get(
        "https://ebag.bg/products/images/163422/400/webp",
        content=b"RIFFpicture",
        headers={"Content-Type": "image/webp"},
    )
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client_no_auth()
    signed = async_sign_path(hass, "/api/ebag/image/163422", timedelta(minutes=5))

    reply = await client.get(signed)

    assert reply.status == 200
    assert reply.content_type == "image/webp"
    assert await reply.read() == b"RIFFpicture"


async def test_product_image_failure_is_logged(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    aioclient_mock: AiohttpClientMocker,
    caplog: pytest.LogCaptureFixture,
) -> None:
    aioclient_mock.get("https://ebag.bg/products/images/5/400/webp", status=403)
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()

    assert (await client.get("/api/ebag/image/5")).status == 404
    assert "eBag answered HTTP 403 for picture 5" in caplog.text


async def test_overview_names_the_profile_picture_entity(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    reply = await _panel_ws(hass, hass_ws_client, {"type": "ebag/overview"})

    (account,) = reply["result"]["accounts"]
    state = hass.states.get(account["avatar_entity_id"])
    assert state is not None
    assert account["avatar_entity_id"].startswith("image.")
    assert "entity_picture" in state.attributes


@pytest.mark.parametrize(
    ("code", "valid"),
    [
        ("3800082900567", True),  # EAN-13
        ("4006381333931", True),
        ("5901234123457", True),
        ("3800082900568", False),  # one digit off
        ("3800082900576", False),  # two digits swapped
        ("96385074", True),  # EAN-8
        ("96385075", False),
        ("036000291452", True),  # UPC-A
        ("036000291453", False),
        ("0036000291452", True),  # the same code as EAN-13
        ("04252614", True),  # UPC-E of 042100005264
        ("04252615", False),
        ("00012345678905", True),  # GTIN-14
        ("00012345678906", False),
        ("123456789", True),  # other lengths and text have no check digit
        ("ABC-123", True),
        ("https://example.com/p/1", True),
    ],
)
def test_check_digit(code: str, valid: bool) -> None:
    assert has_valid_check_digit(code) is valid


@pytest.mark.parametrize(
    ("raw", "problem"),
    [
        (BARCODE, None),
        (" 036000291452 ", None),
        ("3800082900568", "check_digit"),
        ("036000291453", "check_digit"),  # judged as the 13-digit form it is stored as
        ("", "unusable"),
        ("two words", "unusable"),
        ("ABC-123", None),
    ],
)
def test_barcode_problem(raw: str, problem: str | None) -> None:
    assert barcode_problem(raw) == problem


async def test_misread_code_is_rejected_before_any_request_to_eBag(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    with pytest.raises(ServiceValidationError, match="check digit"):
        await _map(hass, barcode="3800082900568")

    client.async_get_product.assert_not_awaited()
    assert hass.data[DATA_BARCODES].all() == []


async def test_scan_of_a_misread_code_does_nothing(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)
    events = async_capture_events(hass, EVENT_UNKNOWN_BARCODE)

    response = await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"device_id": _device_id(hass, mock_entry), "barcode": "3800082900568"},
        blocking=True,
        return_response=True,
    )
    await hass.async_block_till_done()

    assert response == {"status": "invalid", "barcode": "3800082900568", "problem": "check_digit"}
    client.async_add_to_cart.assert_not_awaited()
    assert events == []  # a misread is not an unknown product


async def _scan(hass: HomeAssistant, entry: MockConfigEntry, quantity: float = 1) -> dict:
    return await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"device_id": _device_id(hass, entry), "barcode": BARCODE, "quantity": quantity},
        blocking=True,
        return_response=True,
    )


async def test_the_same_barcode_is_not_added_again_within_a_moment(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)
    clock = {"now": 1000.0}

    with patch("custom_components.ebag.services.time.monotonic", lambda: clock["now"]):
        first = await _scan(hass, mock_entry)
        clock["now"] += 0.4
        second = await _scan(hass, mock_entry)  # the camera read it again
        third = await _scan(hass, mock_entry)
        clock["now"] += 2.0  # a deliberate second scan
        fourth = await _scan(hass, mock_entry)

    assert [r["status"] for r in (first, second, third, fourth)] == [
        "added",
        "duplicate",
        "duplicate",
        "added",
    ]
    assert client.async_add_to_cart.await_count == 2


async def test_a_duplicate_is_judged_per_account_and_barcode(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)
    await _map(hass, barcode="4006381333931", product_id=4618)
    clock = {"now": 1000.0}

    with patch("custom_components.ebag.services.time.monotonic", lambda: clock["now"]):
        await _scan(hass, mock_entry)
        other = await hass.services.async_call(
            DOMAIN,
            "scan_barcode",
            {"device_id": _device_id(hass, mock_entry), "barcode": "4006381333931"},
            blocking=True,
            return_response=True,
        )

    assert other["status"] == "added"  # a different barcode
    assert client.async_add_to_cart.await_count == 2


async def test_barcode_lookup_reports_a_misread(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": "3800082900568"}
    )

    assert reply["result"] == {
        "barcode": "3800082900568",
        "problem": "check_digit",
        "mapping": None,
    }


async def test_options_flow_rejects_a_misread_barcode_without_a_request(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)
    flows = hass.config_entries.options
    menu = await flows.async_init(mock_entry.entry_id)
    form = await flows.async_configure(menu["flow_id"], {"next_step_id": "add_barcode"})

    bad = await flows.async_configure(
        form["flow_id"], {"barcode": "3800082900568", "product": "414458"}
    )
    spaces = await flows.async_configure(
        form["flow_id"], {"barcode": "has space", "product": "414458"}
    )

    assert bad["errors"] == {"barcode": "bad_check_digit"}
    assert spaces["errors"] == {"barcode": "invalid_barcode"}
    client.async_get_product.assert_not_awaited()


async def test_unknown_scans_are_listed_and_counted(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)

    # Looked up by the panel, scanned through the service (an automation, a shortcut).
    await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": "4006381333931"}
    )
    await hass.services.async_call(
        DOMAIN,
        "scan_barcode",
        {"barcode": "4006381333931", "device_id": _device_id(hass, mock_entry)},
        blocking=True,
        return_response=True,
    )
    overview = await _panel_ws(hass, hass_ws_client, {"type": "ebag/overview"})

    (item,) = overview["result"]["unknown"]
    assert (item["barcode"], item["count"]) == ("4006381333931", 2)
    assert item["seen"]


async def test_misreads_and_mapped_codes_are_not_kept_as_unknown(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    await _map(hass)

    await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": "3800082900568"}
    )
    await _panel_ws(hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": BARCODE})

    assert hass.data[DATA_BARCODES].unknown() == []


async def test_mapping_a_code_removes_it_from_the_unknown_list(
    hass: HomeAssistant, client: MagicMock, hass_storage: dict
) -> None:
    store = BarcodeStore(hass)
    await store.async_note_unknown(BARCODE)
    assert [u.barcode for u in store.unknown()] == [BARCODE]

    await store.async_map(client, BARCODE, 414458)

    assert store.unknown() == []
    reloaded = BarcodeStore(hass)
    await reloaded.async_load()
    assert reloaded.unknown() == []
    assert reloaded.get(BARCODE).image_id == 163422


async def test_unknown_scans_are_persisted_newest_first_and_capped(
    hass: HomeAssistant, hass_storage: dict
) -> None:
    store = BarcodeStore(hass)
    for number in range(60):
        await store.async_note_unknown(f"code-{number}")

    reloaded = BarcodeStore(hass)
    await reloaded.async_load()

    codes = [u.barcode for u in reloaded.unknown()]
    assert len(codes) == 50
    assert codes[0] == "code-59"
    assert "code-0" not in codes


async def test_unknown_code_can_be_dismissed(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
) -> None:
    await _setup(hass, mock_entry)
    await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/lookup_barcode", "barcode": "4006381333931"}
    )

    reply = await _panel_ws(
        hass, hass_ws_client, {"type": "ebag/forget_unknown", "barcode": "4006381333931"}
    )

    assert reply["success"] is True
    assert hass.data[DATA_BARCODES].unknown() == []


async def test_mappings_saved_before_pictures_were_kept_still_load(
    hass: HomeAssistant, hass_storage: dict
) -> None:
    hass_storage["ebag.barcodes"] = {
        "version": 1,
        "key": "ebag.barcodes",
        "data": {"mappings": [{"barcode": BARCODE, "product_id": 414458, "name": "Хляб"}]},
    }
    store = BarcodeStore(hass)
    await store.async_load()

    mapping = store.get(BARCODE)
    assert (mapping.product_id, mapping.image_id) == (414458, None)
    assert store.unknown() == []


async def test_panel_address_changes_when_the_script_changes(
    hass: HomeAssistant, tmp_path: Path
) -> None:
    (tmp_path / "ebag-scanner.js").write_text("// version one")
    registered: list[str] = []

    async def _register(hass: HomeAssistant, **kwargs: Any) -> None:
        registered.append(kwargs["module_url"])

    with (
        patch("custom_components.ebag.panel.FRONTEND_DIR", tmp_path),
        patch("custom_components.ebag.panel.panel_custom.async_register_panel", _register),
    ):
        await async_register_panel(hass)
        (tmp_path / "ebag-scanner.js").write_text("// version two")
        await async_register_panel(hass)
        (tmp_path / "ebag-scanner.js").write_text("// version two")
        await async_register_panel(hass)

    first, second, third = registered
    assert re.fullmatch(r"/ebag_static/ebag-scanner\.js\?v=[0-9a-f]{12}", first)
    assert first != second  # a changed script gets a new address, so caches are bypassed
    assert second == third  # the same script keeps its address
    # The open page compares this with the version in its own address.
    assert hass.data[DATA_ASSETS_VERSION] == third.rsplit("=", 1)[1]


async def _slow_picture_server(
    body: bytes, *, send: int | None = None
) -> tuple[web.AppRunner, str]:
    """A stand-in for the site that sends a picture in several pieces, as a network does.

    With `send` it promises the whole picture but stops after that many bytes.
    """

    async def picture(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse(headers={"Content-Type": "image/webp"})
        response.content_length = len(body)
        await response.prepare(request)
        data = body if send is None else body[:send]
        for start in range(0, len(data), 1000):
            await response.write(data[start : start + 1000])
            await asyncio.sleep(0.02)
        if send is not None:
            request.transport.close()  # type: ignore[union-attr]
        return response

    app = web.Application()
    app.router.add_get("/products/images/{image_id}/400/webp", picture)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    return runner, f"http://127.0.0.1:{port}"


@pytest.mark.real_pictures
async def test_a_picture_that_arrives_in_pieces_is_served_whole(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """One `read()` returns only what has arrived so far. A picture cut off that way was
    cached, and the browser could not show it."""
    picture = b"RIFF" + bytes(range(256)) * 40
    runner, base = await _slow_picture_server(picture)
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()
    try:
        with patch(
            "custom_components.ebag.images.product_image_url",
            lambda image_id: f"{base}/products/images/{image_id}/400/webp",
        ):
            reply = await client.get("/api/ebag/image/163422")
            body = await reply.read()
    finally:
        await runner.cleanup()

    assert reply.status == 200
    assert len(body) == len(picture)
    assert body == picture


@pytest.mark.real_pictures
async def test_a_picture_cut_off_on_the_way_is_an_error_and_is_not_cached(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    picture = b"RIFF" + bytes(range(256)) * 40
    runner, base = await _slow_picture_server(picture, send=3000)
    await async_setup_component(hass, "http", {})
    hass.http.register_view(ProductImageView())
    client = await hass_client()
    try:
        with patch(
            "custom_components.ebag.images.product_image_url",
            lambda image_id: f"{base}/products/images/{image_id}/400/webp",
        ):
            reply = await client.get("/api/ebag/image/163422")
    finally:
        await runner.cleanup()

    assert reply.status == 502
    assert 163422 not in images_for(hass)._memory
    assert 163422 not in await images_for(hass).async_saved_ids()
