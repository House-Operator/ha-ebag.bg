"""Reads the delivered orders of an account into the price history."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from homeassistant.core import HomeAssistant
from homeassistant.util.hass_dict import HassKey

from .api import EbagAuthError, EbagClient, EbagError, EbagNotFoundError, OrderSummary
from .history import PriceHistory
from .images import async_save_pictures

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
    details: int = 0  # products whose page was read now
    details_failed: int = 0  # products whose page could not be read; tried again next time
    pictures: int = 0  # pictures saved now
    pictures_failed: int = 0  # pictures that could not be saved; tried again next time
    linked: int = 0  # orders read before whose products were kept now, for grouping

    def as_dict(self) -> dict[str, int]:
        """The result as plain data, for the action's response."""
        return {
            "imported": self.imported,
            "already_known": self.known,
            "failed": self.failed,
            "not_delivered": self.skipped,
            "product_pages_read": self.details,
            "product_pages_failed": self.details_failed,
            "pictures_saved": self.pictures,
            "pictures_failed": self.pictures_failed,
            "orders_linked": self.linked,
        }


@dataclass(slots=True)
class _Walk:
    """What one walk through every page of the order list found, to say how it adds up."""

    listed: int = 0  # orders the list has
    delivered: int = 0
    not_delivered: int = 0  # cancelled, or not delivered yet
    same_key: int = 0  # delivered orders with the day and total of another one: counted as one
    _keys: set[str] | None = None

    def add(self, order: OrderSummary) -> None:
        self.listed += 1
        if not order.is_finished:
            self.not_delivered += 1
            return
        self.delivered += 1
        if order.key is None:
            return
        if self._keys is None:
            self._keys = set()
        if order.key in self._keys:
            self.same_key += 1
        self._keys.add(order.key)

    def as_dict(self, failed: int) -> dict[str, int]:
        return {
            "listed": self.listed,
            "delivered": self.delivered,
            "not_delivered": self.not_delivered,
            "same_key": self.same_key,
            "failed": failed,
        }


def is_importing(hass: HomeAssistant) -> bool:
    """Whether an import is running."""
    lock = hass.data.get(DATA_IMPORT_LOCK)
    return lock is not None and lock.locked()


def has_unread_orders(history: PriceHistory, orders: Iterable[OrderSummary]) -> bool:
    """Whether a page of the order list has a delivered order that was not read yet."""
    return any(
        order.is_finished and order.key is not None and not history.has_lines(order.key)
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
    account: str = "",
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
        reached_end = False
        walk = _Walk()
        try:
            while True:
                page = await client.async_get_order_page(page_number)
                unread_before = result.imported + result.failed + result.linked
                for order in page.orders:
                    walk.add(order)
                    await _import_order(client, history, order, result, pause)
                    done = result.imported + result.linked
                    if done and done % SAVE_EVERY == 0:
                        await history.async_save()
                nothing_new = result.imported + result.failed + result.linked == unread_before
                if page.is_last:
                    finished_run = True
                    reached_end = True
                    break
                if nothing_new and history.complete and not full:
                    finished_run = True
                    break
                page_number += 1
        except EbagError as err:
            if result.imported or result.linked:
                await history.async_save()
            _LOGGER.warning("Reading the orders stopped early, at page %d: %s", page_number, err)
            raise
        if reached_end:
            history.set_walk(account, walk.as_dict(result.failed))
        # Complete once every page was walked and every order could be read.
        await history.async_save(complete=history.complete or (finished_run and not result.failed))
        if (result.imported or result.linked) and on_change is not None:
            on_change()
    _LOGGER.info(
        "Order history: %d read, %d already known, %d failed",
        result.imported,
        result.known,
        result.failed,
    )
    return result


async def async_import_details(
    hass: HomeAssistant,
    client: EbagClient,
    history: PriceHistory,
    *,
    pause: float | None = None,
    on_change: Callable[[], None] | None = None,
) -> ImportResult:
    """Read each bought product's page (description, category) and save its picture.

    The products come from the orders, each once however often it was bought. The pages
    and pictures are public, so no sign-in is needed. The most bought products come first,
    the work is saved as it goes, and what failed is tried again next time. A product the
    site no longer has is marked done, so it is not asked for again.
    """
    pause = IMPORT_PAUSE_SECONDS if pause is None else pause
    lock = hass.data.setdefault(DATA_IMPORT_LOCK, asyncio.Lock())
    result = ImportResult()
    if lock.locked():
        return result
    async with lock:
        for product_id in history.pending_details():
            if pause:
                await asyncio.sleep(pause)
            try:
                product = await client.async_get_product(product_id)
            except EbagNotFoundError:
                history.set_details(product_id, None, None, gone=True)
            except EbagError as err:
                _LOGGER.warning("Could not read product %s: %s", product_id, err)
                result.details_failed += 1
                continue
            else:
                history.set_details(product_id, product.description, product.category_id)
            result.details += 1
            if result.details % SAVE_EVERY == 0:
                await history.async_save()
        await history.async_save()
        wanted = [p.image_id for p in history.products() if p.image_id]
        result.pictures, result.pictures_failed = await async_save_pictures(hass, wanted, pause)
        if result.details and on_change is not None:
            on_change()
    _LOGGER.info(
        "Product pages: %d read, %d failed; pictures: %d saved, %d failed",
        result.details,
        result.details_failed,
        result.pictures,
        result.pictures_failed,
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
    if history.has_lines(order.key):
        history.note_order_id(order.key, order.order_id)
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
    if history.record_order(order.key, detail, order.order_id):
        result.imported += 1
    else:
        result.linked += 1
