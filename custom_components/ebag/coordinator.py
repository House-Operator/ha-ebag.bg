"""DataUpdateCoordinator for the eBag integration."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .active_order import active_order
from .api import Cart, EbagAuthError, EbagClient, EbagError, OrderSummary, Profile
from .const import CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL, DOMAIN
from .history import DATA_HISTORY
from .order_import import (
    async_import_details,
    async_import_orders,
    has_unread_orders,
    is_importing,
)

_LOGGER = logging.getLogger(__name__)

# A plain alias rather than a `type` statement: CodeQL does not follow the class below through
# the latter and reports the import of its base class as unused.
EbagConfigEntry = ConfigEntry["EbagDataUpdateCoordinator"]


@dataclass(frozen=True, slots=True)
class EbagData:
    """Snapshot of the account."""

    profile: Profile
    orders: tuple[OrderSummary, ...]
    cart: Cart
    # What the site says about the active order's page, as it sent it; None when there is no
    # active order or the page could not be read.
    active_raw: dict[str, Any] | None = None
    # Likewise for the order's tracking page.
    active_tracking: dict[str, Any] | None = None

    @property
    def active_order(self) -> OrderSummary | None:
        """The order that is on its way, if there is one."""
        return active_order(self.orders, dt_util.now().date())

    @property
    def open_orders(self) -> int:
        """How many orders are not delivered yet (the active one included)."""
        today = dt_util.now().date() - timedelta(days=1)
        return sum(
            1
            for order in self.orders
            if not order.is_finished
            and not order.is_additional
            and (order.shipping_date is None or order.shipping_date >= today)
        )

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
        self.last_success: datetime | None = None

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
        self._update_price_history(orders, cart)
        self.last_success = datetime.now(UTC)
        active = active_order(tuple(orders), dt_util.now().date())
        return EbagData(
            profile=profile,
            orders=tuple(orders),
            cart=cart,
            active_raw=await self._read_active_order(active, self._client.async_get_order_raw),
            active_tracking=await self._read_active_order(
                active, self._client.async_get_order_tracking
            ),
        )

    async def _read_active_order(
        self,
        order: OrderSummary | None,
        read: Callable[[OrderSummary], Awaitable[dict[str, Any]]],
    ) -> dict[str, Any] | None:
        """A page of the active order; failing to read it never fails the update."""
        if order is None:
            return None
        try:
            return await read(order)
        except EbagAuthError as err:
            raise ConfigEntryAuthFailed("eBag rejected the stored credentials") from err
        except EbagError as err:
            _LOGGER.debug("Could not read the active order: %s", err)
            return None

    def _update_price_history(self, orders: list[OrderSummary], cart: Cart) -> None:
        """Note today's cart prices, and read delivered orders the history does not have."""
        history = self.hass.data.get(DATA_HISTORY)
        if history is None:
            return
        for item in cart.items:
            history.observe(item.product_id, item.unit_price_eur)
        unread = has_unread_orders(history, orders) or bool(history.pending_details())
        if unread and not is_importing(self.hass):
            self.config_entry.async_create_background_task(
                self.hass, self._async_import_orders(), f"{DOMAIN} order history"
            )

    async def _async_import_orders(self) -> None:
        history = self.hass.data[DATA_HISTORY]
        try:
            await async_import_orders(
                self.hass,
                self._client,
                history,
                on_change=self.async_update_listeners,
                account=self.config_entry.entry_id,
            )
        except EbagError as err:
            _LOGGER.warning("Could not read the order history: %s", err)
        # The product pages and pictures are public, so they are read in any case.
        await async_import_details(
            self.hass, self._client, history, on_change=self.async_update_listeners
        )
