"""Shared test fixtures: sample data, a fake eBag site and a mocked client."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, PropertyMock, patch

import aiohttp
import pytest
from aiohttp import web
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import (
    Cart,
    EbagNotFoundError,
    OrderDetail,
    OrderPage,
    OrderSummary,
    Product,
    Profile,
    generate_totp,
)
from custom_components.ebag.barcodes import DATA_BARCODES, BarcodeStore
from custom_components.ebag.const import (
    CONF_OTP_SECRET,
    CONF_SCAN_INTERVAL,
    CONF_SESSION_ID,
    DOMAIN,
)
from custom_components.ebag.history import DATA_HISTORY, PriceHistory

FIXTURES = Path(__file__).parent / "fixtures"

EMAIL = "jane.doe@example.com"
PASSWORD = "correct horse"
OTP_SECRET = "JBSWY3DPEHPK3PXP"
USER_ID = 4242


def load_fixture(name: str) -> Any:
    """Load a JSON fixture by file name."""
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture(autouse=True)
def picture_folder(tmp_path: Path) -> Iterator[None]:
    """Keep pictures in a folder of the test, not in the test config shared by every run."""
    with patch("custom_components.ebag.images.images_folder", lambda hass: tmp_path / "pictures"):
        yield


@pytest.fixture(autouse=True)
def no_picture_requests(request: pytest.FixtureRequest) -> Iterator[None]:
    """No test asks eBag for a picture, unless it says it wants the real fetch."""
    if request.node.get_closest_marker("real_pictures") or "aioclient_mock" in request.fixturenames:
        yield
        return
    with patch(
        "custom_components.ebag.images.ImageCache._fetch",
        AsyncMock(return_value=(b"RIFF----WEBP", "image/webp")),
    ):
        yield


@pytest.fixture(autouse=True)
def _enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Let Home Assistant load the integration under test."""


@pytest.fixture(autouse=True)
def mock_frontend(hass: HomeAssistant) -> Iterator[dict[str, MagicMock]]:
    """Stand in for the HTTP and frontend components, which are not installed for tests."""
    hass.config.components |= {"frontend", "panel_custom"}
    with (
        patch("custom_components.ebag.async_setup_frontend", new_callable=AsyncMock) as setup,
        patch("custom_components.ebag.async_register_panel", new_callable=AsyncMock) as register,
        patch("custom_components.ebag.async_remove_panel") as remove,
    ):
        yield {"setup": setup, "register": register, "remove": remove}


@pytest.fixture(autouse=True)
def barcode_store(hass: HomeAssistant) -> BarcodeStore:
    """The barcode store that `async_setup` would create, for tests that skip it."""
    hass.data[DATA_BARCODES] = store = BarcodeStore(hass)
    return store


@pytest.fixture(autouse=True)
def price_history(hass: HomeAssistant) -> PriceHistory:
    """The price history that `async_setup` would create, for tests that skip it."""
    hass.data[DATA_HISTORY] = history = PriceHistory(hass)
    return history


@pytest.fixture(autouse=True)
def no_pause_between_orders() -> Iterator[None]:
    """Reading orders waits between requests; tests do not."""
    with patch("custom_components.ebag.order_import.IMPORT_PAUSE_SECONDS", 0):
        yield


PRODUCTS = {
    414458: {
        "id": 414458,
        "name": "Хляб Добруджа",
        "name_en": "Bread Dobrudja",
        "unit_weight_text": "60 г",
        "current_price_eur": "0.79",
        "is_available": True,
        "main_image_id": "163422",
        "image_count": 1,
    },
    4618: {"id": 4618, "name": "Салата Кенар Руска с Шунка", "main_image_id": "163422"},
    7: {"id": 7, "name": "Out of stock", "is_available": False},
}


class FakeEbag:
    """A small stand-in for the eBag site: CSRF and session cookies, 2FA, expiry."""

    def __init__(self, *, clock: Callable[[], float]) -> None:
        self.clock = clock
        self.sessions: set[str] = set()
        self.login_count = 0
        self.otp_secret: str | None = None
        self.orders_status = 200
        self.invalid_page_is_404 = False  # like Django's paginator past the last page
        self.cart_body: str | None = None
        # Sessions signed in without the fetch-metadata headers are only half-trusted.
        self.half_trusted: set[str] = set()
        self.seen_headers: list[dict[str, str]] = []
        self.cart = load_fixture("cart_filled.json")
        self.posts: list[tuple[str, dict[str, str]]] = []
        self.detail_requests: list[str] = []
        self._issued = 0

    def expire_sessions(self) -> None:
        """Invalidate every session, as the site does after a timeout."""
        self.sessions.clear()

    def _half_trusted(self, request: web.Request) -> bool:
        return request.cookies.get("sessionid") in self.half_trusted

    def is_signed_in(self, request: web.Request) -> bool:
        return request.cookies.get("sessionid") in self.sessions

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/", self._home)
        app.router.add_post("/login/complete", self._login)
        app.router.add_get("/user/json", self._user)
        app.router.add_get("/orders/list/json", self._orders)
        app.router.add_get("/orders/{order_id}/details/json", self._order_detail)
        app.router.add_get("/cart/json", self._cart)
        app.router.add_get("/products/{product_id}/json", self._product)
        for action in ("add", "update", "remove", "clear"):
            app.router.add_post(f"/cart/{action}", self._change_cart)
        return app

    async def _product(self, request: web.Request) -> web.Response:
        product = PRODUCTS.get(int(request.match_info["product_id"]))
        if product is None:
            return web.json_response({"detail": "Not found."}, status=404)
        return web.json_response(product)

    async def _home(self, request: web.Request) -> web.Response:
        response = web.Response(text="<html></html>", content_type="text/html")
        response.set_cookie("csrftoken", "csrf-token")
        return response

    async def _login(self, request: web.Request) -> web.Response:
        self.login_count += 1
        self.seen_headers.append(dict(request.headers))
        if request.headers.get("X-CSRFToken") != request.cookies.get("csrftoken"):
            return web.json_response({"detail": "CSRF"}, status=403)
        form = await request.post()
        valid = form.get("email") == EMAIL and form.get("password") == PASSWORD
        if self.otp_secret:
            valid = valid and form.get("totp_code") == generate_totp(self.otp_secret, self.clock())
        if not valid:
            return web.json_response({"valid": False})
        self._issued += 1
        session_id = f"session-{self._issued}"
        self.sessions.add(session_id)
        if request.headers.get("Sec-Fetch-Site") != "same-origin":
            self.half_trusted.add(session_id)
        response = web.json_response({"valid": True, "redirect": "/", "user_id": USER_ID})
        response.set_cookie("sessionid", session_id, httponly=True)
        return response

    async def _user(self, request: web.Request) -> web.Response:
        name = "profile.json" if self.is_signed_in(request) else "profile_anonymous.json"
        return web.json_response(load_fixture(name))

    async def _orders(self, request: web.Request) -> web.Response:
        if self.orders_status != 200:
            return web.Response(status=self.orders_status)
        if not self.is_signed_in(request):
            return web.json_response({"detail": "no credentials"}, status=403)
        if request.query["page"] != "1":
            if self.invalid_page_is_404:
                return web.json_response({"detail": "Invalid page."}, status=404)
            return web.json_response({"count": 3, "results": []})
        return web.json_response(load_fixture("orders.json"))

    async def _order_detail(self, request: web.Request) -> web.Response:
        if not self.is_signed_in(request):
            return web.json_response({"detail": "no credentials"}, status=403)
        self.detail_requests.append(request.match_info["order_id"])
        return web.json_response(load_fixture("order_detail.json"))

    async def _cart(self, request: web.Request) -> web.Response:
        if self.cart_body is not None:
            return web.Response(text=self.cart_body, content_type="application/json")
        if not self.is_signed_in(request) or self._half_trusted(request):
            return web.json_response(load_fixture("cart_empty.json"))
        return web.json_response(self._cart_with_total())

    def _cart_with_total(self) -> dict[str, Any]:
        # A cart line's `price_eur` is what the whole line costs, as in an order.
        total = sum(Decimal(i["price_eur"]) for i in self.cart["items"])
        self.cart["totals_and_savings"]["total_eur"] = str(total)
        return self.cart

    async def _change_cart(self, request: web.Request) -> web.Response:
        if not self.is_signed_in(request) or request.headers.get(
            "X-CSRFToken"
        ) != request.cookies.get("csrftoken"):
            return web.json_response({"detail": "forbidden"}, status=403)
        form = {k: str(v) for k, v in (await request.post()).items()}
        action = request.path.rsplit("/", 1)[1]
        self.posts.append((action, form))
        items = self.cart["items"]
        if action == "clear":
            items.clear()
            return web.Response(status=200)  # empty body
        product_id, quantity = int(form["product_id"]), float(form["quantity"])
        line = next((i for i in items if i["product"]["id"] == product_id), None)
        if action == "remove":
            items[:] = [i for i in items if i is not line]
        elif line is not None:
            unit = Decimal(line["price_eur"]) / Decimal(str(line["quantity"]))
            line["quantity"] = line["quantity"] + quantity if action == "add" else quantity
            line["price_eur"] = str(
                (unit * Decimal(str(line["quantity"]))).quantize(Decimal("0.01"))
            )
        elif action == "add":
            items.append(
                {
                    "id": 100 + product_id,
                    "product": {"id": product_id, "name": f"Product {product_id}"},
                    "quantity": quantity,
                    "price_eur": str(Decimal("3.00") * Decimal(str(quantity))),
                    "available": True,
                }
            )
        return web.json_response({"cart_id": self.cart["id"], "product_id": product_id})


@pytest.fixture
def clock() -> Callable[[], float]:
    """A fixed clock so one-time passwords are deterministic."""
    return lambda: 1_800_000_000.0


@pytest.fixture
async def fake_ebag(
    socket_enabled: None, aiohttp_server: Any, clock: Callable[[], float]
) -> tuple[FakeEbag, str]:
    """Run the fake site on a local port; yields it and its base URL."""
    site = FakeEbag(clock=clock)
    server = await aiohttp_server(site.app())
    return site, str(server.make_url("")).rstrip("/")


@pytest.fixture
async def http_session() -> aiohttp.ClientSession:
    """A client session with its own cookie jar (unsafe: the fake site is an IP)."""
    async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as session:
        yield session


def make_profile(**overrides: Any) -> Profile:
    """The profile fixture as a model, with optional field overrides."""
    base = Profile.from_api(load_fixture("profile.json"))
    return Profile(**{**{f: getattr(base, f) for f in base.__slots__}, **overrides})


def make_entry(**data_overrides: Any) -> MockConfigEntry:
    """A configured account."""
    return MockConfigEntry(
        domain=DOMAIN,
        version=2,
        title="eBag Test",
        unique_id=str(USER_ID),
        data={
            CONF_EMAIL: EMAIL,
            CONF_PASSWORD: PASSWORD,
            CONF_OTP_SECRET: OTP_SECRET,
            CONF_SESSION_ID: "session-old",
            **data_overrides,
        },
        options={CONF_SCAN_INTERVAL: 300},
    )


@pytest.fixture
def mock_entry() -> MockConfigEntry:
    """A configured account."""
    return make_entry()


def make_client_mock() -> MagicMock:
    """A stand-in for `EbagClient` whose reads return the fixture data."""
    instance = MagicMock()
    instance.async_login = AsyncMock(return_value="session-new")
    instance.async_get_profile = AsyncMock(return_value=make_profile())
    instance.async_get_orders = AsyncMock(
        return_value=[OrderSummary.from_api(o) for o in load_fixture("orders.json")["results"]]
    )
    # No pages: reading the order history is tested on its own.
    instance.async_get_order_page = AsyncMock(return_value=OrderPage(orders=[], page=1, pages=1))
    instance.async_get_order_detail = AsyncMock(
        side_effect=lambda order: OrderDetail.from_api(
            load_fixture("order_detail.json"), order.shipping_date
        )
    )
    instance.async_get_order_raw = AsyncMock(return_value={})
    instance.async_get_order_tracking = AsyncMock(return_value={})
    instance.async_get_cart = AsyncMock(
        return_value=Cart.from_api(load_fixture("cart_filled.json"))
    )
    instance.async_get_product = AsyncMock(
        side_effect=lambda product_id: (
            Product.from_api(PRODUCTS[product_id])
            if product_id in PRODUCTS
            else (_ for _ in ()).throw(EbagNotFoundError(f"No product {product_id}"))
        )
    )
    for method in (
        "async_add_to_cart",
        "async_set_cart_quantity",
        "async_remove_from_cart",
        "async_clear_cart",
    ):
        setattr(instance, method, AsyncMock())
    type(instance).session_id = PropertyMock(return_value="session-new")
    return instance


@pytest.fixture
def client() -> Iterator[MagicMock]:
    """Replace `EbagClient` with a mock whose methods return the fixture data."""
    instance = make_client_mock()
    with (
        patch("custom_components.ebag.EbagClient", return_value=instance) as in_init,
        patch("custom_components.ebag.config_flow.EbagClient", return_value=instance),
    ):
        instance.constructor = in_init
        yield instance
