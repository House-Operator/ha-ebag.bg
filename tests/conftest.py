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
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import Cart, OrderSummary, Profile, generate_totp
from custom_components.ebag.const import (
    CONF_OTP_SECRET,
    CONF_SCAN_INTERVAL,
    CONF_SESSION_ID,
    DOMAIN,
)

FIXTURES = Path(__file__).parent / "fixtures"

EMAIL = "jane.doe@example.com"
PASSWORD = "correct horse"
OTP_SECRET = "JBSWY3DPEHPK3PXP"
USER_ID = 4242


def load_fixture(name: str) -> Any:
    """Load a JSON fixture by file name."""
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture(autouse=True)
def _enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Let Home Assistant load the integration under test."""


class FakeEbag:
    """A small stand-in for the eBag site: CSRF and session cookies, 2FA, expiry."""

    def __init__(self, *, clock: Callable[[], float]) -> None:
        self.clock = clock
        self.sessions: set[str] = set()
        self.login_count = 0
        self.otp_secret: str | None = None
        self.orders_status = 200
        self.cart_body: str | None = None
        # Models a site that only shows the cart after the session requested a page.
        self.cart_needs_page_view = False
        self.page_views: dict[str, list[str]] = {}
        self.cart = load_fixture("cart_filled.json")
        self.posts: list[tuple[str, dict[str, str]]] = []
        self._issued = 0

    def expire_sessions(self) -> None:
        """Invalidate every session, as the site does after a timeout."""
        self.sessions.clear()

    def is_signed_in(self, request: web.Request) -> bool:
        return request.cookies.get("sessionid") in self.sessions

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/", self._home)
        app.router.add_get("/cart/", self._home)
        app.router.add_post("/login/complete", self._login)
        app.router.add_get("/user/json", self._user)
        app.router.add_get("/orders/list/json", self._orders)
        app.router.add_get("/cart/json", self._cart)
        for action in ("add", "update", "remove", "clear"):
            app.router.add_post(f"/cart/{action}", self._change_cart)
        return app

    async def _home(self, request: web.Request) -> web.Response:
        if "metadata_only" in request.query:
            self.page_views.setdefault(request.cookies.get("sessionid", ""), []).append(
                request.path
            )
            return web.json_response({})
        response = web.Response(text="<html></html>", content_type="text/html")
        response.set_cookie("csrftoken", "csrf-token")
        return response

    async def _login(self, request: web.Request) -> web.Response:
        self.login_count += 1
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
        assert request.query["page"] == "1"
        return web.json_response(load_fixture("orders.json"))

    async def _cart(self, request: web.Request) -> web.Response:
        if self.cart_body is not None:
            return web.Response(text=self.cart_body, content_type="application/json")
        viewed = request.cookies.get("sessionid", "") in self.page_views
        if not self.is_signed_in(request) or (self.cart_needs_page_view and not viewed):
            return web.json_response(load_fixture("cart_empty.json"))
        return web.json_response(self._cart_with_total())

    def _cart_with_total(self) -> dict[str, Any]:
        total = sum(
            Decimal(i["price_eur"]) * Decimal(str(i["quantity"])) for i in self.cart["items"]
        )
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
            line["quantity"] = line["quantity"] + quantity if action == "add" else quantity
        elif action == "add":
            items.append(
                {
                    "id": 100 + product_id,
                    "product": {"id": product_id, "name": f"Product {product_id}"},
                    "quantity": quantity,
                    "price_eur": "3.00",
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
    instance.async_get_cart = AsyncMock(
        return_value=Cart.from_api(load_fixture("cart_filled.json"))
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
