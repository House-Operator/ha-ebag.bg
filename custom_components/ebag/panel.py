"""The scanner panel in the sidebar and the websocket command it reads its data with."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import voluptuous as vol
from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.loader import async_get_integration

from .barcodes import DATA_BARCODES
from .cart_view import cart_as_list
from .const import DOMAIN

PANEL_URL_PATH = "ebag-scanner"
PANEL_ELEMENT = "ebag-scanner"
STATIC_URL = "/ebag_static"
FRONTEND_DIR = Path(__file__).parent / "frontend"

WS_OVERVIEW = "ebag/overview"


async def async_setup_frontend(hass: HomeAssistant) -> None:
    """Serve the panel's files and register its websocket command."""
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, str(FRONTEND_DIR), cache_headers=False)]
    )
    websocket_api.async_register_command(hass, _ws_overview)


async def async_register_panel(hass: HomeAssistant) -> None:
    """Show the scanner in the sidebar (once, however many accounts there are)."""
    if PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        return
    version = (await async_get_integration(hass, DOMAIN)).version
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=PANEL_ELEMENT,
        frontend_url_path=PANEL_URL_PATH,
        module_url=f"{STATIC_URL}/ebag-scanner.js?v={version}",
        sidebar_title="eBag scanner",
        sidebar_icon="mdi:barcode-scan",
        require_admin=False,
        embed_iframe=False,
    )


@callback
def async_remove_panel(hass: HomeAssistant) -> None:
    """Remove the sidebar entry again, when the last account is unloaded."""
    if PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        frontend.async_remove_panel(hass, PANEL_URL_PATH)


@websocket_api.websocket_command({vol.Required("type"): WS_OVERVIEW})
@callback
def _ws_overview(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the loaded accounts with their carts, and all barcode mappings."""
    barcodes = hass.data[DATA_BARCODES]
    devices = dr.async_get(hass)
    accounts = []
    for entry in hass.config_entries.async_entries(DOMAIN):
        if not hasattr(entry, "runtime_data"):
            continue
        device = devices.async_get_device(identifiers={(DOMAIN, entry.entry_id)})
        cart = entry.runtime_data.data.cart
        accounts.append(
            {
                "entry_id": entry.entry_id,
                "title": entry.title,
                "device_id": device.id if device else None,
                "total_eur": str(cart.total_eur) if cart.total_eur is not None else None,
                "items": cart_as_list(cart, barcodes),
            }
        )
    connection.send_result(
        msg["id"], {"accounts": accounts, "mappings": [m.as_dict() for m in barcodes.all()]}
    )
