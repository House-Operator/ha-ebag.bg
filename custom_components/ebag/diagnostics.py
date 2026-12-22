"""Diagnostics for the eBag integration."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant

from .const import CONF_OTP_SECRET, CONF_SESSION_ID
from .coordinator import EbagConfigEntry

TO_REDACT = {CONF_EMAIL, CONF_PASSWORD, CONF_OTP_SECRET, CONF_SESSION_ID, "unique_id", "title"}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: EbagConfigEntry
) -> dict[str, Any]:
    """Return diagnostics with credentials and account identifiers removed."""
    data = entry.runtime_data.data
    return {
        "entry": async_redact_data(entry.as_dict(), TO_REDACT),
        "order_count": data.profile.order_count,
        "orders_listed": len(data.orders),
        "has_profile_picture": data.profile.avatar_url is not None,
        "cart_items": data.cart.item_count,
    }
