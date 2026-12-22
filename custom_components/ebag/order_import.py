"""Reads the delivered orders of an account into the price history."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from homeassistant.core import HomeAssistant
from homeassistant.util.hass_dict import HassKey

from .api import EbagAuthError, EbagClient, EbagError, OrderSummary
from .history import PriceHistory

_LOGGER = logging.getLogger(__name__)

# A pause between two orders, so reading years of orders is not a burst of requests.
IMPORT_PAUSE_SECONDS = 1.0
# The history is written after this many orders, so an interrupted import loses little.
SAVE_EVERY = 10

DATA_IMPORT_LOCK: HassKey[asyncio.Lock] = HassKey("ebag_import_lock")


@dataclass(slots=True)
class ImportResult:
    """What an import did."""

    imported: int = 0  # orders read now
    known: int = 0  # delivered orders that had been read before
    failed: int = 0  # orders that could not be read; they are tried again next time
    skipped: int = 0  # orders not delivered yet

    def as_dict(self) -> dict[str, int]:
        """The result as plain data, for the action's response."""
        return {
            "imported": self.imported,
            "already_known": self.known,
            "failed": self.failed,
            "not_delivered": self.skipped,
        }


def is_importing(hass: HomeAssistant) -> bool:
    """Whether an import is running."""
    lock = hass.data.get(DATA_IMPORT_LOCK)
    return lock is not None and lock.locked()


def has_unread_orders(history: PriceHistory, orders: Iterable[OrderSummary]) -> bool:
    """Whether a page of the order list has a delivered order that was not read yet."""
    return any(
        order.is_finished and order.key is not None and not history.has_order(order.key)
        for order in orders
    )


async def async_import_orders(
    hass: HomeAssistant,
    client: EbagClient,
    history: PriceHistory,
    *,
    full: bool = False,
    pause: float | None = None,
    on_change: Callable[[], None] | None = None,
) -> ImportResult:
    """Read the delivered orders that are not in the history yet.

    The newest orders come first. After one complete read, the walk through the pages
    stops at the first page that has nothing new; `full` reads every page again (orders
    already read are skipped without a request, so it only costs the list requests).
    Only one import runs at a time: a second call returns at once with an empty result.

    Raises:
        EbagAuthError: if eBag rejects the credentials.
    """
    pause = IMPORT_PAUSE_SECONDS if pause is None else pause
    lock = hass.data.setdefault(DATA_IMPORT_LOCK, asyncio.Lock())
    result = ImportResult()
    if lock.locked():
        return result
    async with lock:
        page_number = 1
        finished_run = False
        try:
            while True:
                page = await client.async_get_order_page(page_number)
                unread_before = result.imported + result.failed
                for order in page.orders:
                    await _import_order(client, history, order, result, pause)
                    if result.imported and result.imported % SAVE_EVERY == 0:
                        await history.async_save()
                nothing_new = result.imported + result.failed == unread_before
                if page_number >= page.pages or not page.orders:
                    finished_run = True
                    break
                if nothing_new and history.complete and not full:
                    finished_run = True
                    break
                page_number += 1
        except EbagError as err:
            if result.imported:
                await history.async_save()
            _LOGGER.warning("Reading the orders stopped early: %s", err)
            raise
        # Complete once every page was walked and every order could be read.
        await history.async_save(complete=history.complete or (finished_run and not result.failed))
        if result.imported and on_change is not None:
            on_change()
    _LOGGER.info(
        "Order history: %d read, %d already known, %d failed",
        result.imported,
        result.known,
        result.failed,
    )
    return result


async def _import_order(
    client: EbagClient,
    history: PriceHistory,
    order: OrderSummary,
    result: ImportResult,
    pause: float,
) -> None:
    if not order.is_finished:
        result.skipped += 1
        return
    if order.key is None:
        result.failed += 1
        return
    if history.has_order(order.key):
        result.known += 1
        return
    if pause:
        await asyncio.sleep(pause)
    try:
        detail = await client.async_get_order_detail(order)
    except EbagError as err:
        # Auth problems stop the whole import; anything else only skips this order.
        if isinstance(err, EbagAuthError):
            raise
        _LOGGER.warning("Could not read an order from %s: %s", order.shipping_date, err)
        result.failed += 1
        return
    if history.record_order(order.key, detail):
        result.imported += 1
