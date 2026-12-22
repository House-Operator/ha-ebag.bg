"""Services that change the cart of an eBag account."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import voluptuous as vol
from homeassistant.core import HomeAssistant, ServiceCall, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_extract_config_entry_ids

from .api import EbagAuthError, EbagClient, EbagError
from .const import DOMAIN
from .coordinator import EbagConfigEntry

ATTR_PRODUCT_ID = "product_id"
ATTR_QUANTITY = "quantity"

SERVICE_ADD_TO_CART = "add_to_cart"
SERVICE_SET_CART_QUANTITY = "set_cart_quantity"
SERVICE_REMOVE_FROM_CART = "remove_from_cart"
SERVICE_CLEAR_CART = "clear_cart"

_PRODUCT_ID = {vol.Required(ATTR_PRODUCT_ID): cv.positive_int}
_QUANTITY = vol.All(vol.Coerce(float), vol.Range(min=0, min_included=False))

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
    """Register the cart services; each targets one or more eBag accounts (devices)."""
    for name, (fields, action) in _SERVICES.items():

        async def _handle(call: ServiceCall, action: _Action = action) -> None:
            await _async_run(call, action)

        hass.services.async_register(
            DOMAIN, name, _handle, schema=cv.make_entity_service_schema(fields)
        )


async def _async_run(call: ServiceCall, action: _Action) -> None:
    entries = _targeted_entries(call.hass, await async_extract_config_entry_ids(call))
    if not entries:
        raise ServiceValidationError("Choose an eBag account as the target of this action.")
    for entry in entries:
        coordinator = entry.runtime_data
        try:
            await action(coordinator.client, call.data)
        except EbagAuthError as err:
            entry.async_start_reauth(call.hass)
            raise HomeAssistantError("eBag rejected the stored credentials") from err
        except EbagError as err:
            raise HomeAssistantError(f"eBag request failed: {err}") from err
        await coordinator.async_request_refresh()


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
