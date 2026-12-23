"""Services that change the cart of an eBag account."""

from __future__ import annotations

import time
from collections.abc import Awaitable, Callable
from typing import Any

import voluptuous as vol
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_extract_config_entry_ids
from homeassistant.util.hass_dict import HassKey

from .api import EbagAuthError, EbagClient, EbagError, EbagNotFoundError
from .barcodes import (
    DATA_BARCODES,
    BarcodeConflict,
    BarcodeMapping,
    barcode_problem,
    normalize_barcode,
)
from .const import DOMAIN, EVENT_UNKNOWN_BARCODE
from .coordinator import EbagConfigEntry
from .explain import async_explain_price
from .history import DATA_HISTORY
from .order_import import async_import_details, async_import_orders

# Scanning the same barcode again for the same account within this many seconds does
# nothing: a camera reads a code many times a second, and a shortcut can fire twice.
SCAN_REPEAT_SECONDS = 2.0
DATA_RECENT_SCANS: HassKey[dict[tuple[str, str], float]] = HassKey("ebag_recent_scans")

ATTR_PRODUCT_ID = "product_id"
ATTR_QUANTITY = "quantity"
ATTR_BARCODE = "barcode"
ATTR_REPLACE = "replace"

SERVICE_ADD_TO_CART = "add_to_cart"
SERVICE_SET_CART_QUANTITY = "set_cart_quantity"
SERVICE_REMOVE_FROM_CART = "remove_from_cart"
SERVICE_CLEAR_CART = "clear_cart"
SERVICE_SCAN_BARCODE = "scan_barcode"
SERVICE_MAP_BARCODE = "map_barcode"
SERVICE_UNMAP_BARCODE = "unmap_barcode"
SERVICE_IMPORT_ORDERS = "import_orders"
SERVICE_PRICE_HISTORY = "price_history"
SERVICE_EXPLAIN_PRICE = "explain_price"

_PRODUCT_ID = {vol.Required(ATTR_PRODUCT_ID): cv.positive_int}
_QUANTITY = vol.All(vol.Coerce(float), vol.Range(min=0, min_included=False))
_BARCODE = vol.All(cv.string, vol.Length(min=1))

type _Action = Callable[[EbagClient, dict[str, Any]], Awaitable[None]]


async def _add(client: EbagClient, data: dict[str, Any]) -> None:
    await client.async_add_to_cart(data[ATTR_PRODUCT_ID], data[ATTR_QUANTITY])


async def _set_quantity(client: EbagClient, data: dict[str, Any]) -> None:
    await client.async_set_cart_quantity(data[ATTR_PRODUCT_ID], data[ATTR_QUANTITY])


async def _remove(client: EbagClient, data: dict[str, Any]) -> None:
    await client.async_remove_from_cart(data[ATTR_PRODUCT_ID])


async def _clear(client: EbagClient, data: dict[str, Any]) -> None:
    await client.async_clear_cart()


_SERVICES: dict[str, tuple[dict[Any, Any], _Action]] = {
    SERVICE_ADD_TO_CART: (
        {**_PRODUCT_ID, vol.Optional(ATTR_QUANTITY, default=1): _QUANTITY},
        _add,
    ),
    SERVICE_SET_CART_QUANTITY: (
        {**_PRODUCT_ID, vol.Required(ATTR_QUANTITY): _QUANTITY},
        _set_quantity,
    ),
    SERVICE_REMOVE_FROM_CART: (_PRODUCT_ID, _remove),
    SERVICE_CLEAR_CART: ({}, _clear),
}


@callback
def async_register_services(hass: HomeAssistant) -> None:
    """Register the cart and barcode services.

    The cart services target one or more eBag accounts (devices). The barcode
    mappings are shared by all accounts.
    """
    for name, (fields, action) in _SERVICES.items():

        async def _handle(call: ServiceCall, action: _Action = action) -> None:
            entries = await _async_targets(call)
            for entry in entries:
                await _async_call(call.hass, entry, action, call.data)

        hass.services.async_register(
            DOMAIN, name, _handle, schema=cv.make_entity_service_schema(fields)
        )

    hass.services.async_register(
        DOMAIN,
        SERVICE_SCAN_BARCODE,
        _async_scan_barcode,
        schema=cv.make_entity_service_schema(
            {
                vol.Required(ATTR_BARCODE): _BARCODE,
                vol.Optional(ATTR_QUANTITY, default=1): _QUANTITY,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_MAP_BARCODE,
        _async_map_barcode,
        schema=vol.Schema(
            {
                vol.Required(ATTR_BARCODE): _BARCODE,
                **_PRODUCT_ID,
                vol.Optional(ATTR_REPLACE, default=True): cv.boolean,
            }
        ),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_IMPORT_ORDERS,
        _async_import_orders,
        schema=vol.Schema({vol.Optional("full", default=False): cv.boolean}),
        supports_response=SupportsResponse.OPTIONAL,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_PRICE_HISTORY,
        _async_price_history,
        schema=vol.Schema(_PRODUCT_ID),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_EXPLAIN_PRICE,
        _async_explain_price,
        schema=vol.Schema({**_PRODUCT_ID, vol.Required("date"): cv.date}),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_UNMAP_BARCODE,
        _async_unmap_barcode,
        schema=vol.Schema({vol.Required(ATTR_BARCODE): _BARCODE}),
        supports_response=SupportsResponse.OPTIONAL,
    )


async def _async_targets(call: ServiceCall) -> list[EbagConfigEntry]:
    entries = _targeted_entries(call.hass, await async_extract_config_entry_ids(call))
    if not entries:
        raise ServiceValidationError("Choose an eBag account as the target of this action.")
    return entries


async def _async_call(
    hass: HomeAssistant, entry: EbagConfigEntry, action: _Action, data: dict[str, Any]
) -> None:
    """Run a client action for one account, then refresh its data."""
    coordinator = entry.runtime_data
    try:
        await action(coordinator.client, data)
    except EbagAuthError as err:
        entry.async_start_reauth(hass)
        raise HomeAssistantError("eBag rejected the stored credentials") from err
    except EbagError as err:
        raise HomeAssistantError(f"eBag request failed: {err}") from err
    await coordinator.async_request_refresh()


async def _async_scan_barcode(call: ServiceCall) -> dict[str, Any]:
    """Add the product of a scanned barcode to the cart.

    A code whose check digit is wrong was misread: the response says `invalid` and
    nothing else happens. An unknown barcode is not an error either: the response says
    so, and the `ebag_unknown_barcode` event is fired so an automation or the scanner
    panel can ask for the product to map it to. The same barcode scanned again for
    the same account within `SCAN_REPEAT_SECONDS` is ignored (`duplicate`).
    """
    hass = call.hass
    entries = await _async_targets(call)
    barcode = normalize_barcode(call.data[ATTR_BARCODE])
    if problem := barcode_problem(call.data[ATTR_BARCODE]):
        return {"status": "invalid", ATTR_BARCODE: barcode, "problem": problem}
    mapping = hass.data[DATA_BARCODES].get(barcode)
    if mapping is None:
        await hass.data[DATA_BARCODES].async_note_unknown(barcode)
        hass.bus.async_fire(
            EVENT_UNKNOWN_BARCODE,
            {ATTR_BARCODE: barcode, "entry_ids": [entry.entry_id for entry in entries]},
        )
        return {"status": "unknown", ATTR_BARCODE: barcode}
    quantity = call.data[ATTR_QUANTITY]
    fresh = _entries_not_just_scanned(hass, entries, barcode)
    for entry in fresh:
        await _async_call(
            hass, entry, _add, {ATTR_PRODUCT_ID: mapping.product_id, ATTR_QUANTITY: quantity}
        )
    status = "added" if fresh else "duplicate"
    return {"status": status, ATTR_QUANTITY: quantity, **mapping.as_dict()}


def _entries_not_just_scanned(
    hass: HomeAssistant, entries: list[EbagConfigEntry], barcode: str
) -> list[EbagConfigEntry]:
    """The accounts this barcode was not already scanned for a moment ago; marks the rest."""
    recent = hass.data.setdefault(DATA_RECENT_SCANS, {})
    now = time.monotonic()
    for key in [key for key, at in recent.items() if now - at >= SCAN_REPEAT_SECONDS]:
        del recent[key]
    fresh = [entry for entry in entries if (entry.entry_id, barcode) not in recent]
    for entry in fresh:
        recent[(entry.entry_id, barcode)] = now
    return fresh


async def _async_map_barcode(call: ServiceCall) -> dict[str, Any]:
    """Map a barcode to a product (shared by all accounts)."""
    try:
        mapping = await async_map_barcode(
            call.hass,
            call.data[ATTR_BARCODE],
            call.data[ATTR_PRODUCT_ID],
            replace=call.data[ATTR_REPLACE],
        )
    except BarcodeConflict as err:
        raise ServiceValidationError(str(err)) from err
    return mapping.as_dict()


async def async_map_barcode(
    hass: HomeAssistant, barcode: str, product_id: int, *, replace: bool = True
) -> BarcodeMapping:
    """Map a barcode to a product, validating the product on the site.

    Raises:
        ServiceValidationError: if the barcode or product is not valid, or no
            account is loaded to look the product up with.
        BarcodeConflict: if the barcode belongs to another product and `replace` is false.
        HomeAssistantError: if the lookup fails.
    """
    entries = _loaded_entries(hass)
    if not entries:
        raise ServiceValidationError("Set up and load an eBag account first.")
    try:
        mapping = await hass.data[DATA_BARCODES].async_map(
            entries[0].runtime_data.client, barcode, product_id, replace=replace
        )
    except ValueError as err:
        raise ServiceValidationError(str(err)) from err
    except EbagNotFoundError as err:
        raise ServiceValidationError(f"eBag has no product {product_id}.") from err
    except EbagError as err:
        raise HomeAssistantError(f"eBag request failed: {err}") from err
    _refresh_cart_views(hass)
    return mapping


async def async_edit_barcode(
    hass: HomeAssistant,
    barcode: str,
    *,
    new_barcode: str | None = None,
    product_id: int | None = None,
    replace: bool = False,
) -> BarcodeMapping:
    """Change the code or the product of a mapping.

    Raises:
        ServiceValidationError: if the barcode is not mapped or not valid, or the product
            does not exist.
        BarcodeConflict: if the new barcode belongs to another mapping and `replace` is false.
        HomeAssistantError: if the lookup fails.
    """
    entries = _loaded_entries(hass)
    if not entries:
        raise ServiceValidationError("Set up and load an eBag account first.")
    try:
        mapping = await hass.data[DATA_BARCODES].async_edit(
            entries[0].runtime_data.client,
            barcode,
            new_barcode=new_barcode,
            product_id=product_id,
            replace=replace,
        )
    except (ValueError, LookupError) as err:
        raise ServiceValidationError(str(err)) from err
    except EbagNotFoundError as err:
        raise ServiceValidationError(f"eBag has no product {product_id}.") from err
    except EbagError as err:
        raise HomeAssistantError(f"eBag request failed: {err}") from err
    _refresh_cart_views(hass)
    return mapping


async def _async_import_orders(call: ServiceCall) -> dict[str, Any]:
    """Read the delivered orders of every loaded account into the price history."""
    hass = call.hass
    entries = _loaded_entries(hass)
    if not entries:
        raise ServiceValidationError("Set up and load an eBag account first.")
    totals = {
        "imported": 0,
        "already_known": 0,
        "failed": 0,
        "not_delivered": 0,
        "product_pages_read": 0,
        "product_pages_failed": 0,
        "pictures_saved": 0,
        "orders_linked": 0,
        "pictures_failed": 0,
    }
    for entry in entries:
        try:
            result = await async_import_orders(
                hass,
                entry.runtime_data.client,
                hass.data[DATA_HISTORY],
                full=call.data["full"],
                on_change=entry.runtime_data.async_update_listeners,
                account=entry.entry_id,
            )
        except EbagAuthError as err:
            entry.async_start_reauth(hass)
            raise HomeAssistantError("eBag rejected the stored credentials") from err
        except EbagError as err:
            raise HomeAssistantError(f"eBag request failed: {err}") from err
        for key, value in result.as_dict().items():
            totals[key] += value
    # One product database for all accounts: read each product page and picture once.
    details = await async_import_details(
        hass,
        entries[0].runtime_data.client,
        hass.data[DATA_HISTORY],
        on_change=entries[0].runtime_data.async_update_listeners,
    )
    for key, value in details.as_dict().items():
        totals[key] += value
    return {**totals, "order_lists": hass.data[DATA_HISTORY].walks}


async def _async_price_history(call: ServiceCall) -> dict[str, Any]:
    """The prices known for a product, and what is known about buying it."""
    history = call.hass.data[DATA_HISTORY]
    product_id = call.data[ATTR_PRODUCT_ID]
    product = history.product(product_id)
    last = history.last_paid(product_id)
    return {
        "product": product.as_dict() if product else None,
        "last_paid": last.as_dict() if last else None,
        "prices": [point.as_dict() for point in history.points(product_id)],
    }


async def _async_explain_price(call: ServiceCall) -> dict[str, Any]:
    """Read the orders of a day again and show the figures behind a recorded price."""
    entries = _loaded_entries(call.hass)
    if not entries:
        raise ServiceValidationError("Set up and load an eBag account first.")
    history = call.hass.data[DATA_HISTORY]
    result: dict[str, Any] = {}
    for entry in entries:
        try:
            result[entry.title] = await async_explain_price(
                entry.runtime_data.client,
                history,
                call.data[ATTR_PRODUCT_ID],
                call.data["date"],
            )
        except EbagError as err:
            raise HomeAssistantError(f"eBag request failed: {err}") from err
    return {"accounts": result}


async def _async_unmap_barcode(call: ServiceCall) -> dict[str, Any]:
    """Forget a barcode."""
    mapping = await async_unmap_barcode(call.hass, call.data[ATTR_BARCODE])
    return mapping.as_dict()


async def async_unmap_barcode(hass: HomeAssistant, barcode: str) -> BarcodeMapping:
    """Forget a barcode.

    Raises:
        ServiceValidationError: if the barcode has no mapping.
    """
    mapping = await hass.data[DATA_BARCODES].async_unmap(barcode)
    if mapping is None:
        raise ServiceValidationError(f"The barcode {barcode} is not mapped.")
    _refresh_cart_views(hass)
    return mapping


@callback
def _refresh_cart_views(hass: HomeAssistant) -> None:
    """Re-render the cart sensors, which show each line's barcode."""
    for entry in _loaded_entries(hass):
        entry.runtime_data.async_update_listeners()


def _loaded_entries(hass: HomeAssistant) -> list[EbagConfigEntry]:
    return [
        entry
        for entry in hass.config_entries.async_entries(DOMAIN)
        if hasattr(entry, "runtime_data")
    ]


def _targeted_entries(hass: HomeAssistant, entry_ids: set[str]) -> list[EbagConfigEntry]:
    entries = [
        entry
        for entry_id in entry_ids
        if (entry := hass.config_entries.async_get_entry(entry_id)) and entry.domain == DOMAIN
    ]
    for entry in entries:
        if not hasattr(entry, "runtime_data"):
            raise ServiceValidationError(f"The eBag account {entry.title} is not loaded.")
    return entries
