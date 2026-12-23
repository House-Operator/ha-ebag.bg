"""Diagnostics for the eBag integration."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant

from .active_order import shape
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
        # The kinds of values on the active order's page, never the values themselves.
        "active_order": {
            "status": data.active_order.status if data.active_order else None,
            "tracking_status_set": bool(data.active_order and data.active_order.tracking_status),
            "payment_status": data.active_order.payment_status if data.active_order else None,
            "payment_method": data.active_order.payment_method if data.active_order else None,
            "page_shape": shape(data.active_raw) if data.active_raw is not None else None,
            "tracking_shape": (
                shape(data.active_tracking) if data.active_tracking is not None else None
            ),
        },
    }
