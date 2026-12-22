"""DataUpdateCoordinator for the eBag integration."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date, timedelta

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import Cart, EbagAuthError, EbagClient, EbagError, OrderSummary, Profile
from .const import CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL, DOMAIN

_LOGGER = logging.getLogger(__name__)

type EbagConfigEntry = ConfigEntry[EbagDataUpdateCoordinator]


@dataclass(frozen=True, slots=True)
class EbagData:
    """Snapshot of the account."""

    profile: Profile
    orders: tuple[OrderSummary, ...]
    cart: Cart

    @property
    def latest_order(self) -> OrderSummary | None:
        """The order with the most recent shipping date, if any order has one."""
        if not self.orders:
            return None
        latest = max(self.orders, key=lambda order: order.shipping_date or date.min)
        return latest if latest.shipping_date else None


class EbagDataUpdateCoordinator(DataUpdateCoordinator[EbagData]):
    """Poll the profile, order list and cart of one eBag account."""

    config_entry: EbagConfigEntry

    def __init__(self, hass: HomeAssistant, entry: EbagConfigEntry, client: EbagClient) -> None:
        super().__init__(
            hass,
            _LOGGER,
            name=f"{DOMAIN} {entry.title}",
            config_entry=entry,
            update_interval=timedelta(
                seconds=entry.options.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)
            ),
        )
        self._client = client

    @property
    def client(self) -> EbagClient:
        """The client of this account, used by the cart services."""
        return self._client

    async def _async_update_data(self) -> EbagData:
        try:
            profile = await self._client.async_get_profile()
            orders = await self._client.async_get_orders()
            cart = await self._client.async_get_cart()
        except EbagAuthError as err:
            raise ConfigEntryAuthFailed("eBag rejected the stored credentials") from err
        except EbagError as err:
            raise UpdateFailed(f"Error talking to eBag: {err}") from err
        return EbagData(profile=profile, orders=tuple(orders), cart=cart)
