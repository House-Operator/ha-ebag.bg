"""Tests for the mapping rules: a barcode of another product is never replaced unasked."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.ebag.barcodes import DATA_BARCODES, BarcodeConflict
from custom_components.ebag.const import DOMAIN

from .test_barcodes import _panel_ws
from .test_init import _setup

FIRST = "3800082900567"
SECOND = "036000291452"  # a UPC: stored with a leading zero
SECOND_STORED = "0036000291452"
BREAD, SALAD = 414458, 4618


async def _ws(hass: HomeAssistant, hass_ws_client: WebSocketGenerator, **message: object) -> dict:  # type: ignore[type-arg]
    return await _panel_ws(hass, hass_ws_client, message)


async def _map(
    hass: HomeAssistant, ws: WebSocketGenerator, barcode: str, product_id: int, **extra: object
) -> dict:  # type: ignore[type-arg]
    reply = await _ws(
        hass, ws, type="ebag/map_barcode", barcode=barcode, product_id=product_id, **extra
    )
    assert reply["success"], reply
    return reply["result"]


@pytest.fixture
async def loaded(hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry) -> None:
    await _setup(hass, mock_entry)


async def test_a_new_barcode_is_mapped(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    result = await _map(hass, hass_ws_client, FIRST, BREAD)

    assert result["status"] == "mapped"
    assert result["mapping"]["product_id"] == BREAD
    assert result["replaced"] is None
    assert result["product_barcodes"] == [FIRST]


async def test_a_second_barcode_for_a_product_is_allowed_and_reported(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    result = await _map(hass, hass_ws_client, SECOND, BREAD)

    assert result["status"] == "mapped"
    assert result["product_barcodes"] == sorted([FIRST, SECOND_STORED])


async def test_a_barcode_of_another_product_is_not_replaced_unasked(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    result = await _map(hass, hass_ws_client, FIRST, SALAD)

    assert result["status"] == "conflict"
    assert result["existing"]["product_id"] == BREAD
    assert result["requested"]["product_id"] == SALAD
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == BREAD, "nothing was changed"


async def test_replacing_needs_an_explicit_yes(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    result = await _map(hass, hass_ws_client, FIRST, SALAD, replace=True)

    assert result["status"] == "mapped"
    assert result["replaced"]["product_id"] == BREAD
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == SALAD


async def test_mapping_the_same_product_again_is_not_a_conflict(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    result = await _map(hass, hass_ws_client, FIRST, BREAD)

    assert result["status"] == "mapped"
    assert result["replaced"] is None


@pytest.mark.parametrize(
    ("barcode", "product_id", "text"),
    [("3800082900568", BREAD, "check digit"), (FIRST, 999999, "no product")],
)
async def test_a_bad_barcode_or_product_is_an_error_not_a_conflict(
    hass: HomeAssistant,
    loaded: None,
    hass_ws_client: WebSocketGenerator,
    barcode: str,
    product_id: int,
    text: str,
) -> None:
    reply = await _ws(
        hass, hass_ws_client, type="ebag/map_barcode", barcode=barcode, product_id=product_id
    )

    assert reply["success"] is False
    assert text in reply["error"]["message"]
    assert hass.data[DATA_BARCODES].all() == []


async def test_the_action_still_replaces_by_default_and_can_refuse(
    hass: HomeAssistant, loaded: None
) -> None:
    async def call(product_id: int, **extra: object) -> None:
        await hass.services.async_call(
            DOMAIN,
            "map_barcode",
            {"barcode": FIRST, "product_id": product_id, **extra},
            blocking=True,
            return_response=True,
        )

    await call(BREAD)
    await call(SALAD)  # automations written before this rule keep working
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == SALAD

    with pytest.raises(ServiceValidationError, match="already mapped"):
        await call(BREAD, replace=False)
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == SALAD


async def test_the_store_says_what_a_barcode_is_mapped_to(
    hass: HomeAssistant, loaded: None, client: MagicMock
) -> None:
    store = hass.data[DATA_BARCODES]
    await store.async_map(client, FIRST, BREAD)

    with pytest.raises(BarcodeConflict) as raised:
        await store.async_map(client, FIRST, SALAD, replace=False)

    assert raised.value.existing.product_id == BREAD


# ---- editing -------------------------------------------------------------------


async def test_a_mapping_can_be_pointed_at_another_product(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    reply = await _ws(
        hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, product_id=SALAD
    )

    assert reply["result"]["status"] == "mapped"
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == SALAD
    assert len(hass.data[DATA_BARCODES].all()) == 1


async def test_a_mistyped_barcode_can_be_corrected(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    reply = await _ws(
        hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, new_barcode=SECOND
    )

    assert reply["result"]["mapping"]["barcode"] == SECOND_STORED
    store = hass.data[DATA_BARCODES]
    assert store.get(FIRST) is None
    assert store.get(SECOND).product_id == BREAD
    assert store.get(SECOND).name == store.get(SECOND_STORED).name


async def test_editing_onto_a_code_of_another_product_asks_first(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)
    await _map(hass, hass_ws_client, SECOND, SALAD)

    asked = await _ws(
        hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, new_barcode=SECOND
    )
    store = hass.data[DATA_BARCODES]
    assert asked["result"]["status"] == "conflict"
    assert asked["result"]["existing"]["product_id"] == SALAD
    assert store.get(FIRST).product_id == BREAD
    assert store.get(SECOND).product_id == SALAD

    done = await _ws(
        hass,
        hass_ws_client,
        type="ebag/edit_mapping",
        barcode=FIRST,
        new_barcode=SECOND,
        replace=True,
    )
    assert done["result"]["status"] == "mapped"
    assert done["result"]["replaced"]["product_id"] == SALAD
    assert store.get(FIRST) is None
    assert store.get(SECOND).product_id == BREAD


async def test_editing_a_barcode_that_is_not_mapped_is_an_error(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    reply = await _ws(
        hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, product_id=BREAD
    )

    assert reply["success"] is False
    assert "not mapped" in reply["error"]["message"]


async def test_editing_to_a_bad_barcode_changes_nothing(
    hass: HomeAssistant, loaded: None, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)

    reply = await _ws(
        hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, new_barcode="3800082900568"
    )

    assert reply["success"] is False
    assert hass.data[DATA_BARCODES].get(FIRST).product_id == BREAD


async def test_editing_does_not_touch_the_cart(
    hass: HomeAssistant, loaded: None, client: MagicMock, hass_ws_client: WebSocketGenerator
) -> None:
    await _map(hass, hass_ws_client, FIRST, BREAD)
    await _ws(hass, hass_ws_client, type="ebag/edit_mapping", barcode=FIRST, product_id=SALAD)

    client.async_add_to_cart.assert_not_awaited()
