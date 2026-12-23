"""The scanner panel in the sidebar and the websocket command it reads its data with."""

from __future__ import annotations

import hashlib
import logging
from decimal import Decimal
from pathlib import Path
from typing import Any

import voluptuous as vol
from aiohttp import web
from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.util.hass_dict import HassKey

from .api import EbagAuthError, EbagError, EbagNotFoundError
from .barcodes import DATA_BARCODES, BarcodeConflict, barcode_problem, normalize_barcode
from .cart_view import cart_as_list
from .catalog import FILTERS, known_products_page
from .const import DOMAIN
from .coordinator import EbagConfigEntry, EbagData, EbagDataUpdateCoordinator
from .history import DATA_HISTORY
from .images import ImageError, images_for
from .order_import import is_importing
from .reorder import async_check_order, async_reorder
from .search import (
    SearchError,
    async_live_search,
    async_lookup_id,
    local_search,
    merge_results,
)
from .services import async_edit_barcode, async_map_barcode

PANEL_URL_PATH = "ebag-scanner"
PANEL_ELEMENT = "ebag-scanner"
STATIC_URL = "/ebag_static"
FRONTEND_DIR = Path(__file__).parent / "frontend"
# What the panel may load from its folder. Everything else (the licence, notes) is not served.
SERVED_SUFFIXES = frozenset({".js", ".css", ".svg"})

WS_OVERVIEW = "ebag/overview"
WS_RETRY = "ebag/retry"
WS_REFRESH = "ebag/refresh"
WS_PRODUCT = "ebag/product"
WS_LOOKUP_BARCODE = "ebag/lookup_barcode"
WS_FORGET_UNKNOWN = "ebag/forget_unknown"
WS_KNOWN_PRODUCTS = "ebag/known_products"
WS_MAP_BARCODE = "ebag/map_barcode"
WS_EDIT_MAPPING = "ebag/edit_mapping"
WS_SEARCH_PRODUCTS = "ebag/search_products"
WS_PRICE_HISTORY = "ebag/price_history"
WS_ORDERS = "ebag/orders"
WS_ORDER = "ebag/order"
WS_SPEND = "ebag/spend"
WS_REORDER = "ebag/reorder"


_LOGGER = logging.getLogger(__name__)

MIN_LIVE_QUERY = 2

# The fingerprint the panel was registered with; the open page compares it with its own.
DATA_ASSETS_VERSION: HassKey[str] = HassKey("ebag_assets_version")


class FrontendFilesView(HomeAssistantView):
    """Serves the panel's scripts and styles.

    Every file is sent with `Cache-Control: no-cache`: the browser keeps a copy but asks
    whether it is still current (`ETag`) before using it. The panel is made of several
    modules and only the first carries a version in its address, so without this a phone
    could run a new entry script with old modules from its cache.
    """

    url = STATIC_URL + "/{path:.+}"
    name = "ebag:static"
    requires_auth = False

    async def get(self, request: web.Request, path: str) -> web.StreamResponse:
        """Return one file of the panel."""
        hass = request.app[KEY_HASS]
        file = await hass.async_add_executor_job(_served_file, path)
        if file is None:
            raise web.HTTPNotFound
        return web.FileResponse(file, headers={"Cache-Control": "no-cache"})


def _served_file(path: str) -> Path | None:
    """The file in the panel's folder that `path` names; None when there is none to serve."""
    try:
        file = (FRONTEND_DIR / path).resolve()
        if file.suffix not in SERVED_SUFFIXES or not file.is_file():
            return None
        file.relative_to(FRONTEND_DIR.resolve())  # not outside the folder, whatever `path` says
    except (ValueError, OSError):
        return None
    return file


class ProductImageView(HomeAssistantView):
    """Serves a product picture, for the panel (which sends its access token).

    Going through Home Assistant means the picture loads whatever content security
    policy or proxy sits in front of Home Assistant. Each picture is fetched from eBag
    once and kept on disk (see `images.py`).
    """

    url = "/api/ebag/image/{image_id}"
    name = "api:ebag:image"

    async def get(self, request: web.Request, image_id: str) -> web.Response:
        """Return a picture, by the image id the cart and product data give."""
        if not (image_id.isascii() and image_id.isdigit()) or len(image_id) > 12:
            raise web.HTTPNotFound
        try:
            body, content_type = await images_for(request.app[KEY_HASS]).async_get(int(image_id))
        except ImageError as err:
            raise (web.HTTPNotFound if err.not_found else web.HTTPBadGateway) from err
        return web.Response(
            body=body,
            content_type=content_type,
            headers={"Cache-Control": "private, max-age=86400"},
        )


async def async_setup_frontend(hass: HomeAssistant) -> None:
    """Serve the panel's files and register its websocket commands."""
    hass.http.register_view(FrontendFilesView())
    hass.http.register_view(ProductImageView())
    for command in (
        _ws_overview,
        _ws_retry,
        _ws_refresh,
        _ws_product,
        _ws_lookup_barcode,
        _ws_forget_unknown,
        _ws_known_products,
        _ws_map_barcode,
        _ws_edit_mapping,
        _ws_search_products,
        _ws_price_history,
        _ws_orders,
        _ws_order,
        _ws_reorder,
        _ws_spend,
    ):
        websocket_api.async_register_command(hass, command)


def _assets_version() -> str:
    """A short fingerprint of the panel's files.

    It goes in the panel's address, so a phone or browser that cached an older script
    loads the new one as soon as the files change. The integration's version number
    cannot do this: it stays the same between updates.
    """
    digest = hashlib.sha256()
    files = (p for p in FRONTEND_DIR.rglob("*") if p.suffix in SERVED_SUFFIXES and p.is_file())
    for path in sorted(files):
        digest.update(path.relative_to(FRONTEND_DIR).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()[:12]


async def async_register_panel(hass: HomeAssistant) -> None:
    """Show the scanner in the sidebar (once, however many accounts there are)."""
    if PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        return
    version = await hass.async_add_executor_job(_assets_version)
    hass.data[DATA_ASSETS_VERSION] = version
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name=PANEL_ELEMENT,
        frontend_url_path=PANEL_URL_PATH,
        module_url=f"{STATIC_URL}/ebag-scanner.js?v={version}",
        sidebar_title="eBag cart",
        sidebar_icon="mdi:barcode-scan",
        require_admin=False,
        embed_iframe=False,
    )


@callback
def async_remove_panel(hass: HomeAssistant) -> None:
    """Remove the sidebar entry again, when the last account is unloaded."""
    if PANEL_URL_PATH in hass.data.get(frontend.DATA_PANELS, {}):
        frontend.async_remove_panel(hass, PANEL_URL_PATH)


def _account_view(hass: HomeAssistant, entry: EbagConfigEntry) -> dict[str, Any]:
    """One loaded account with its cart, as the panel shows it."""
    device = dr.async_get(hass).async_get_device_by_identifier(
        (DOMAIN, entry.entry_id), entry.entry_id
    )
    coordinator = entry.runtime_data
    data = coordinator.data
    cart = data.cart
    avatar = next(
        (
            e.entity_id
            for e in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id)
            if e.domain == "image"
        ),
        None,
    )
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "device_id": device.id if device else None,
        # The profile picture is an image entity: Home Assistant caches it and serves it
        # through its image proxy, the panel only shows `entity_picture` of that entity.
        "avatar_entity_id": avatar,
        "total_eur": str(cart.total_eur) if cart.total_eur is not None else None,
        "status": _status_view(coordinator),
        "profile": {
            "order_count": data.profile.order_count,
            "has_delivery_subscription": data.profile.has_delivery_subscription,
            "unseen_notifications": data.profile.unseen_notifications,
        },
        "latest_order": _latest_order_view(data),
        "items": cart_as_list(cart, hass.data[DATA_BARCODES], hass.data.get(DATA_HISTORY)),
    }


def _status_view(coordinator: EbagDataUpdateCoordinator) -> dict[str, Any]:
    """Whether the last poll of eBag worked, and when the data is from.

    The data stays in place when a poll fails, so `ok` false means what is shown may be
    older than `last_success`.
    """
    interval = coordinator.update_interval
    return {
        "ok": coordinator.last_update_success,
        "last_success": coordinator.last_success.isoformat() if coordinator.last_success else None,
        "interval_seconds": int(interval.total_seconds()) if interval else None,
    }


def _latest_order_view(data: EbagData) -> dict[str, Any] | None:
    """The order with the latest shipping date, as far as the site says anything about it."""
    order = data.latest_order
    if order is None:
        return None
    return {
        "id": order.order_id,
        "key": order.key,
        "date": order.shipping_date.isoformat() if order.shipping_date else None,
        "time_slot": order.time_slot,
        "total_eur": str(order.total_eur) if order.total_eur is not None else None,
        "delivered": order.is_finished,
    }


def _history_view(hass: HomeAssistant) -> dict[str, Any] | None:
    """How much price history there is, and whether orders are being read now."""
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        return None
    return {
        "orders": history.order_count,
        "products": history.product_count,
        "complete": history.complete,
        "walks": history.walks,
        "details": history.details_count,
        "importing": is_importing(hass),
    }


def _any_client(hass: HomeAssistant) -> Any:
    """The client of any loaded account, for the pages every visitor of the site can read."""
    for entry in hass.config_entries.async_entries(DOMAIN):
        if hasattr(entry, "runtime_data"):
            return entry.runtime_data.client
    return None


def _loaded_entry(hass: HomeAssistant, entry_id: str) -> EbagConfigEntry | None:
    entry = hass.config_entries.async_get_entry(entry_id)
    if entry is None or entry.domain != DOMAIN or not hasattr(entry, "runtime_data"):
        return None
    return entry


@websocket_api.websocket_command({vol.Required("type"): WS_OVERVIEW})
@callback
def _ws_overview(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the loaded accounts with their carts, and all barcode mappings.

    Accounts that are not loaded (eBag unreachable, waiting to retry, needing a new
    password) come as `unavailable` with the reason, so the panel can say so.
    """
    entries = hass.config_entries.async_entries(DOMAIN)
    accounts = [_account_view(hass, entry) for entry in entries if hasattr(entry, "runtime_data")]
    unavailable = [
        {
            "entry_id": entry.entry_id,
            "title": entry.title,
            "state": entry.state.value,
            "reason": entry.reason,
        }
        for entry in entries
        if not hasattr(entry, "runtime_data")
    ]
    store = hass.data[DATA_BARCODES]
    connection.send_result(
        msg["id"],
        {
            "accounts": accounts,
            "unavailable": unavailable,
            "mappings": [m.as_dict() for m in store.all()],
            "unknown": [item.as_dict() for item in store.unknown()],
            "history": _history_view(hass),
            "assets_version": hass.data.get(DATA_ASSETS_VERSION),
        },
    )


@websocket_api.websocket_command({vol.Required("type"): WS_RETRY, vol.Required("entry_id"): str})
@websocket_api.async_response
async def _ws_retry(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Set an account up again now instead of waiting for the next automatic retry."""
    entry = hass.config_entries.async_get_entry(msg["entry_id"])
    if entry is None or entry.domain != DOMAIN:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "No such eBag account")
        return
    await hass.config_entries.async_reload(entry.entry_id)
    connection.send_result(msg["id"], None)


@websocket_api.websocket_command({vol.Required("type"): WS_REFRESH, vol.Required("entry_id"): str})
@websocket_api.async_response
async def _ws_refresh(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Fetch the account's data from eBag now and send the account back."""
    entry = _loaded_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "No such eBag account")
        return
    coordinator = entry.runtime_data
    await coordinator.async_refresh()
    if not coordinator.last_update_success:
        connection.send_error(msg["id"], "refresh_failed", "Could not fetch the cart from eBag")
        return
    connection.send_result(msg["id"], _account_view(hass, entry))


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_PRODUCT,
        vol.Required("entry_id"): str,
        vol.Required("product_id"): int,
    }
)
@websocket_api.async_response
async def _ws_product(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Look a product up on the site."""
    entry = _loaded_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "No such eBag account")
        return
    try:
        product = await entry.runtime_data.client.async_get_product(msg["product_id"])
    except EbagNotFoundError:
        history = hass.data.get(DATA_HISTORY)
        # Remembered, so the panel blocks adding it again and says why.
        if history is not None and history.set_gone(msg["product_id"], True):
            await history.async_save()
        connection.send_error(
            msg["id"],
            websocket_api.ERR_NOT_FOUND,
            f"Product {msg['product_id']} is no longer on eBag, so it cannot be added.",
        )
        return
    except EbagError as err:
        connection.send_error(msg["id"], "request_failed", f"eBag request failed: {err}")
        return
    history = hass.data.get(DATA_HISTORY)
    if history is not None and history.set_gone(product.product_id, False):
        await history.async_save()
    trend = history.trend(product.product_id, product.price_eur) if history else None
    if history:
        history.observe(product.product_id, product.price_eur, only_known=True)
    connection.send_result(
        msg["id"],
        {
            "price_trend": trend.as_dict() if trend else None,
            "product_id": product.product_id,
            "name": product.name,
            "name_en": product.name_en,
            "unit_weight_text": product.unit_weight_text,
            "price_eur": str(product.price_eur) if product.price_eur is not None else None,
            "available": product.available,
            "back_on": product.back_on.isoformat() if product.back_on else None,
            "image_url": product.image_url,
            "image_id": product.image_id,
        },
    )


@websocket_api.websocket_command(
    {vol.Required("type"): WS_LOOKUP_BARCODE, vol.Required("barcode"): str}
)
@websocket_api.async_response
async def _ws_lookup_barcode(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Say which product a scanned code is mapped to, without changing the cart.

    A code whose check digit is wrong was misread; `problem` says so and the panel
    can ask for another scan without any request to eBag. A code without a mapping is
    remembered as unknown.
    """
    barcode = normalize_barcode(msg["barcode"])
    problem = barcode_problem(msg["barcode"])
    mapping = None if problem else hass.data[DATA_BARCODES].get(barcode)
    if not problem and mapping is None:
        # Kept, so the code can be mapped later from the barcodes page.
        await hass.data[DATA_BARCODES].async_note_unknown(barcode)
    connection.send_result(
        msg["id"],
        {
            "barcode": barcode or msg["barcode"].strip(),
            "problem": problem,
            "mapping": mapping.as_dict() if mapping else None,
        },
    )


@websocket_api.websocket_command(
    {vol.Required("type"): WS_FORGET_UNKNOWN, vol.Required("barcode"): str}
)
@websocket_api.async_response
async def _ws_forget_unknown(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Drop a scanned code from the list of codes waiting to be mapped."""
    await hass.data[DATA_BARCODES].async_forget_unknown(msg["barcode"])
    connection.send_result(msg["id"], None)


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_KNOWN_PRODUCTS,
        vol.Optional("query", default=""): vol.All(str, vol.Length(max=100)),
        vol.Optional("filter", default="all"): vol.In(FILTERS),
        vol.Optional("offset", default=0): vol.All(int, vol.Range(min=0)),
        vol.Optional("limit", default=30): vol.All(int, vol.Range(min=1, max=100)),
        vol.Optional("order"): vol.All(str, vol.Length(min=1, max=100)),
    }
)
@callback
def _ws_known_products(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The products bought before, once each, with their barcodes, for mapping."""
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    connection.send_result(
        msg["id"],
        known_products_page(
            history,
            hass.data[DATA_BARCODES],
            query=msg["query"],
            only=msg["filter"],
            offset=msg["offset"],
            limit=msg["limit"],
            order=msg.get("order"),
        ),
    )


@websocket_api.websocket_command({vol.Required("type"): WS_ORDERS})
@callback
def _ws_orders(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The delivered orders whose products are known, newest first, for grouping products."""
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    connection.send_result(
        msg["id"], {"orders": history.orders(), "unlinked": history.unlinked_count}
    )


@websocket_api.websocket_command({vol.Required("type"): WS_SPEND})
@callback
def _ws_spend(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """What the delivered orders cost per month, for the Overview's spending."""
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    connection.send_result(
        msg["id"], {"months": history.spend_by_month(), "complete": history.complete}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_ORDER,
        vol.Required("order"): str,  # the order's key or the site's id
        vol.Optional("entry_id"): str,
        vol.Optional("current", default=False): bool,
    }
)
@websocket_api.async_response
async def _ws_order(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The products of one order with what each cost; with `current`, today's prices too."""
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    order = history.order(msg["order"])
    if order is None:
        connection.send_error(
            msg["id"],
            websocket_api.ERR_NOT_FOUND,
            "The products of this order have not been read yet.",
        )
        return
    if not msg["current"]:
        connection.send_result(msg["id"], {**order, "checked": False})
        return
    entry = _loaded_entry(hass, msg["entry_id"]) if msg.get("entry_id") else None
    client = entry.runtime_data.client if entry else _any_client(hass)
    if client is None:
        connection.send_error(msg["id"], "not_ready", "No eBag account is loaded.")
        return
    try:
        checked = await async_check_order(client, history, order)
    except EbagAuthError as err:
        connection.send_error(msg["id"], "auth_failed", f"eBag rejected the sign-in: {err}")
        return
    await history.async_save()
    connection.send_result(msg["id"], checked)


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_REORDER,
        vol.Required("entry_id"): str,
        vol.Required("order"): str,
        vol.Optional("product_ids"): [vol.All(int, vol.Range(min=1))],
    }
)
@websocket_api.async_response
async def _ws_reorder(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Put the products of a past order in the cart; those that cannot be bought are reported."""
    entry = _loaded_entry(hass, msg["entry_id"])
    if entry is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "No such eBag account")
        return
    history = hass.data.get(DATA_HISTORY)
    order = history.order(msg["order"]) if history else None
    if order is None:
        connection.send_error(
            msg["id"],
            websocket_api.ERR_NOT_FOUND,
            "The products of this order have not been read yet.",
        )
        return
    wanted = set(msg["product_ids"]) if "product_ids" in msg else None
    try:
        results = await async_reorder(entry.runtime_data.client, history, order, wanted)
    except EbagAuthError as err:
        connection.send_error(msg["id"], "auth_failed", f"eBag rejected the sign-in: {err}")
        return
    await history.async_save()
    await entry.runtime_data.async_refresh()
    connection.send_result(msg["id"], {"order": order["key"], "results": results})


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_SEARCH_PRODUCTS,
        vol.Required("query"): vol.All(str, vol.Length(max=100)),
        vol.Optional("live", default=False): bool,
        vol.Optional("limit", default=20): vol.All(int, vol.Range(min=1, max=50)),
    }
)
@websocket_api.async_response
async def _ws_search_products(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Find products by name: the ones bought before, and with `live` also eBag's search.

    The panel asks without `live` first, which answers from the saved history at once, and
    then with it. If eBag's search cannot be reached the bought products are still
    returned, with `live_error` saying why the rest is missing.
    """
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    query = " ".join(msg["query"].split())
    limit = msg["limit"]
    bought = local_search(history, hass.data[DATA_BARCODES], query, limit) if query else []
    found: list[dict[str, Any]] = []
    live_error: str | None = None
    # One letter finds half the shop; eBag's search starts at two.
    live = msg["live"] and len(query) >= MIN_LIVE_QUERY
    if live:
        try:
            found = await async_live_search(hass, query, limit)
        except SearchError as err:
            _LOGGER.debug("eBag search failed: %s", err)
            live_error = str(err)
        # A product number is looked up on its own page: the search does not find numbers,
        # and a page that is gone is how a product no longer on eBag is told.
        if query.isdigit() and (client := _any_client(hass)) is not None:
            try:
                found.insert(0, await async_lookup_id(client, history, int(query)))
            except SearchError as err:
                live_error = live_error or str(err)
    changed = False
    for hit in found:
        # Today's price of a product bought before is one more point of its price history.
        if hit["price_eur"]:
            history.observe(hit["product_id"], Decimal(hit["price_eur"]), only_known=True)
        changed = history.set_gone(hit["product_id"], hit["gone"]) or changed
    if changed:
        await history.async_save()
    items = merge_results(bought, found, limit)
    if query.isdigit():
        # The product with exactly that number comes first.
        items.sort(key=lambda item: item["product_id"] != int(query))
    connection.send_result(
        msg["id"],
        {
            "query": query,
            "items": items,
            "bought": len(bought),
            "live": live,
            "live_error": live_error,
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_PRICE_HISTORY,
        vol.Required("product_id"): vol.All(int, vol.Range(min=1)),
    }
)
@callback
def _ws_price_history(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The prices known for one product over time, oldest first.

    The history is shared by every eBag account: a price paid in any account's order, or
    seen at eBag, is a point. A product with no history gets an empty list, not an error.
    """
    history = hass.data.get(DATA_HISTORY)
    if history is None:
        connection.send_error(msg["id"], "not_ready", "The order history is not loaded yet.")
        return
    known = history.product(msg["product_id"])
    connection.send_result(
        msg["id"],
        {
            "product_id": msg["product_id"],
            "name": known.name if known else None,
            "points": [point.as_dict() for point in history.points(msg["product_id"])],
        },
    )


def _mapping_result(hass: HomeAssistant, mapping: Any, replaced: Any = None) -> dict[str, Any]:
    """What the panel is told after a mapping was saved."""
    store = hass.data[DATA_BARCODES]
    return {
        "status": "mapped",
        "mapping": mapping.as_dict(),
        "replaced": replaced.as_dict() if replaced else None,
        # Every code of the product, so the panel can say when it now has several.
        "product_barcodes": sorted(m.barcode for m in store.for_product(mapping.product_id)),
    }


def _conflict_result(err: BarcodeConflict, requested: dict[str, Any]) -> dict[str, Any]:
    """A barcode that belongs to another product: nothing was changed, the person decides."""
    return {"status": "conflict", "existing": err.existing.as_dict(), "requested": requested}


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_MAP_BARCODE,
        vol.Required("barcode"): str,
        vol.Required("product_id"): vol.All(int, vol.Range(min=1)),
        vol.Optional("replace", default=False): bool,
    }
)
@websocket_api.async_response
async def _ws_map_barcode(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Map a barcode to a product. A barcode of another product is not replaced unless
    `replace` is true: the answer is `conflict` with what it is mapped to, and nothing changes.
    """
    store = hass.data[DATA_BARCODES]
    before = store.get(msg["barcode"])
    try:
        mapping = await async_map_barcode(
            hass, msg["barcode"], msg["product_id"], replace=msg["replace"]
        )
    except BarcodeConflict as err:
        connection.send_result(
            msg["id"],
            _conflict_result(
                err, {"barcode": err.existing.barcode, "product_id": msg["product_id"]}
            ),
        )
        return
    except HomeAssistantError as err:
        connection.send_error(msg["id"], "failed", str(err))
        return
    replaced = before if before and before.product_id != mapping.product_id else None
    connection.send_result(msg["id"], _mapping_result(hass, mapping, replaced))


@websocket_api.websocket_command(
    {
        vol.Required("type"): WS_EDIT_MAPPING,
        vol.Required("barcode"): str,
        vol.Optional("new_barcode"): str,
        vol.Optional("product_id"): vol.All(int, vol.Range(min=1)),
        vol.Optional("replace", default=False): bool,
    }
)
@websocket_api.async_response
async def _ws_edit_mapping(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Change the code or the product of a mapping; the same conflict rule as mapping."""
    new_code = msg.get("new_barcode")
    # What the new code was mapped to before, if this edit takes it over.
    target = hass.data[DATA_BARCODES].get(new_code) if new_code is not None else None
    try:
        mapping = await async_edit_barcode(
            hass,
            msg["barcode"],
            new_barcode=msg.get("new_barcode"),
            product_id=msg.get("product_id"),
            replace=msg["replace"],
        )
    except BarcodeConflict as err:
        connection.send_result(
            msg["id"],
            _conflict_result(
                err,
                {
                    "barcode": normalize_barcode(msg.get("new_barcode", "")),
                    "product_id": msg.get("product_id"),
                },
            ),
        )
        return
    except HomeAssistantError as err:
        connection.send_error(msg["id"], "failed", str(err))
        return
    replaced = target if target and target.barcode != normalize_barcode(msg["barcode"]) else None
    connection.send_result(msg["id"], _mapping_result(hass, mapping, replaced))
