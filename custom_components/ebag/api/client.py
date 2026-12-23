"""Client for the eBag website's JSON endpoints."""

from __future__ import annotations

import json
import logging
import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Protocol

import aiohttp
from yarl import URL

from .exceptions import (
    EbagApiError,
    EbagAuthError,
    EbagConnectionError,
    EbagNotFoundError,
    EbagParseError,
)
from .models import Cart, OrderDetail, OrderPage, OrderSummary, Product, Profile
from .totp import generate_totp

_LOGGER = logging.getLogger(__name__)

BASE_URL = "https://ebag.bg"

SESSION_COOKIE = "sessionid"
CSRF_COOKIE = "csrftoken"

REQUEST_TIMEOUT = aiohttp.ClientTimeout(total=30)
USER_AGENT = "ha-ebag (Home Assistant custom integration)"

# The headers a browser adds to the website's own script requests. Without them the
# site only half-trusts a signed-in session: the cart is hidden, and endpoints such as
# the current order answer 403.
_FETCH_METADATA = {
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
}

# HTTP statuses the site uses for a missing or expired session.
_UNAUTHENTICATED_STATUSES = frozenset({401, 403})
# Statuses on the sign-in request that mean the credentials were not accepted.
_LOGIN_REJECTED_STATUSES = _UNAUTHENTICATED_STATUSES | {400}


@dataclass(frozen=True, slots=True)
class Credentials:
    """What is needed to sign in. `otp_secret` is the base32 key of the 2FA app."""

    email: str
    password: str
    otp_secret: str | None = None


class SessionStore(Protocol):
    """Persists the session cookie so restarts do not need a new sign-in."""

    async def async_save(self, session_id: str) -> None:
        """Save the latest session cookie value."""


class EbagClient:
    """Read-only access to the signed-in account's profile, orders and cart.

    The session lives in the cookie jar of the `aiohttp` session passed in, so
    that session must not be shared with other accounts or integrations.
    """

    def __init__(
        self,
        session: aiohttp.ClientSession,
        credentials: Credentials,
        *,
        session_id: str | None = None,
        store: SessionStore | None = None,
        base_url: str = BASE_URL,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._session = session
        self._credentials = credentials
        self._store = store
        self._base_url = base_url.rstrip("/")
        self._clock = clock
        if session_id:
            self._set_cookie(SESSION_COOKIE, session_id)

    @property
    def session_id(self) -> str | None:
        """The current session cookie value, if signed in."""
        return self._get_cookie(SESSION_COOKIE)

    async def async_login(self) -> str:
        """Sign in with the credentials and return the new session cookie value.

        The 2FA code is generated from the secret key when one is configured.

        Raises:
            EbagAuthError: if the site rejects the credentials or the code.
        """
        await self._request("GET", "/", expect_json=False)  # issues the CSRF cookie
        csrf = self._get_cookie(CSRF_COOKIE)
        if csrf is None:
            raise EbagParseError("The site did not issue a CSRF cookie")

        creds = self._credentials
        otp = generate_totp(creds.otp_secret, self._clock()) if creds.otp_secret else ""
        try:
            body = await self._request(
                "POST",
                "/login/complete",
                data={"email": creds.email, "password": creds.password, "totp_code": otp},
                headers={
                    "X-CSRFToken": csrf,
                    "Origin": self._base_url,
                    "Referer": f"{self._base_url}/login",
                },
            )
        except EbagApiError as err:
            if err.status in _LOGIN_REJECTED_STATUSES:
                raise EbagAuthError("The site rejected the sign-in") from err
            raise
        if not isinstance(body, dict) or body.get("valid") is not True:
            raise EbagAuthError("The site rejected the sign-in")

        session_id = self.session_id
        if session_id is None:
            raise EbagParseError("The site did not issue a session cookie")
        if self._store is not None:
            await self._store.async_save(session_id)
        return session_id

    async def async_get_profile(self) -> Profile:
        """Return the signed-in account, signing in first if the session is not valid.

        The site answers `/user/json` with HTTP 200 and `is_authenticated: false`
        for an expired session, so that case is handled here.

        Raises:
            EbagAuthError: if the account is not signed in even after a new sign-in.
        """
        profile = Profile.from_api(await self._request("GET", "/user/json"))
        if not _is_signed_in(profile):
            await self.async_login()
            profile = Profile.from_api(await self._request("GET", "/user/json"))
            if not _is_signed_in(profile):
                raise EbagAuthError("Not signed in after signing in")
        return profile

    async def async_get_orders(self) -> list[OrderSummary]:
        """Return the first page of orders."""
        raw = await self._call(
            "GET", "/orders/list/json", params={"page": "1", "exclude_additional_order": "true"}
        )
        results = raw.get("results") if isinstance(raw, dict) else None
        if not isinstance(results, list):
            raise EbagParseError("Missing 'results' in the orders response")
        return [OrderSummary.from_api(order) for order in results]

    async def async_get_order_page(self, page: int) -> OrderPage:
        """Return one page of the order list, newest orders first, and how many pages exist."""
        try:
            raw = await self._call(
                "GET",
                "/orders/list/json",
                params={"page": str(page), "exclude_additional_order": "true"},
            )
        except EbagApiError as err:
            # Past the last page the site answers 404 ("Invalid page").
            if err.status == 404 and page > 1:
                return OrderPage(orders=[], page=page, pages=page - 1, has_next=False)
            raise
        results = raw.get("results") if isinstance(raw, dict) else None
        if not isinstance(results, list):
            raise EbagParseError("Missing 'results' in the orders response")
        count = raw.get("count")
        pages = (
            math.ceil(count / len(results))
            if isinstance(count, int) and not isinstance(count, bool) and results
            else page
        )
        return OrderPage(
            orders=[OrderSummary.from_api(order) for order in results],
            page=page,
            pages=max(pages, page),
            has_next=bool(raw["next"]) if "next" in raw else None,
        )

    async def async_get_order_detail(self, order: OrderSummary) -> OrderDetail:
        """Return the products and prices of one order."""
        raw = await self._call("GET", f"/orders/{order.order_id}/details/json")
        return OrderDetail.from_api(raw, order.shipping_date)

    async def async_get_order_raw(self, order: OrderSummary) -> dict[str, Any]:
        """Return everything the site says about one order, as it sent it.

        For an order that is not delivered yet, whose page shows more than its products.
        """
        raw = await self._call("GET", f"/orders/{order.order_id}/details/json")
        if not isinstance(raw, dict):
            raise EbagParseError("The order detail is not an object")
        return raw

    async def async_get_order_tracking(self, order: OrderSummary) -> dict[str, Any]:
        """Return how far the preparation of an order has come, as the site sent it."""
        raw = await self._call("GET", f"/order-tracking/{order.order_id}/json")
        if not isinstance(raw, dict):
            raise EbagParseError("The order tracking is not an object")
        return raw

    async def async_get_cart(self) -> Cart:
        """Return the current cart."""
        cart = Cart.from_api(await self._call("GET", "/cart/json"))
        _LOGGER.debug("Cart has %d lines", cart.item_count)
        return cart

    async def async_get_product(self, product_id: int) -> Product:
        """Return a catalogue product. The endpoint is public, so no sign-in is needed.

        Raises:
            EbagNotFoundError: if the site has no such product.
        """
        try:
            raw = await self._request("GET", f"/products/{product_id}/json")
        except EbagApiError as err:
            if err.status == 404:
                raise EbagNotFoundError(f"No product {product_id}") from err
            raise
        return Product.from_api(raw)

    async def async_add_to_cart(self, product_id: int, quantity: float = 1) -> None:
        """Add `quantity` of a product to the cart."""
        await self._post_cart("/cart/add", product_id, quantity)

    async def async_set_cart_quantity(self, product_id: int, quantity: float) -> None:
        """Set the quantity of a product already in the cart."""
        await self._post_cart("/cart/update", product_id, quantity)

    async def async_remove_from_cart(self, product_id: int) -> None:
        """Remove a product from the cart."""
        await self._post_cart("/cart/remove", product_id, 0)

    async def async_clear_cart(self) -> None:
        """Remove every product from the cart."""
        await self._call("POST", "/cart/clear")

    async def _post_cart(self, path: str, product_id: int, quantity: float) -> None:
        await self._call(
            "POST",
            path,
            data={
                "product_id": str(product_id),
                "quantity": f"{quantity:g}",
                "unit_type_override": "false",
            },
        )

    async def _call(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        data: Mapping[str, str] | None = None,
    ) -> Any:
        """Send a request, signing in again and retrying once if the session expired."""
        try:
            return await self._send(method, path, params, data)
        except EbagApiError as err:
            if err.status not in _UNAUTHENTICATED_STATUSES:
                raise
        await self.async_login()
        try:
            return await self._send(method, path, params, data)
        except EbagApiError as err:
            if err.status in _UNAUTHENTICATED_STATUSES:
                raise EbagAuthError("Not signed in") from err
            raise

    async def _send(
        self,
        method: str,
        path: str,
        params: Mapping[str, str] | None,
        data: Mapping[str, str] | None,
    ) -> Any:
        headers = await self._csrf_headers() if method != "GET" else None
        return await self._request(method, path, params=params, data=data, headers=headers)

    async def _csrf_headers(self) -> dict[str, str]:
        """Headers the site requires on requests that change data."""
        csrf = self._get_cookie(CSRF_COOKIE)
        if csrf is None:  # e.g. after a restart with a restored session
            await self._request("GET", "/", expect_json=False)
            csrf = self._get_cookie(CSRF_COOKIE)
        if csrf is None:
            raise EbagParseError("The site did not issue a CSRF cookie")
        return {"X-CSRFToken": csrf, "Origin": self._base_url, "Referer": f"{self._base_url}/"}

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, str] | None = None,
        data: Mapping[str, str] | None = None,
        headers: Mapping[str, str] | None = None,
        expect_json: bool = True,
    ) -> Any:
        try:
            async with self._session.request(
                method,
                f"{self._base_url}{path}",
                params=params,
                data=data,
                headers={
                    "Accept": "application/json",
                    "User-Agent": USER_AGENT,
                    **_FETCH_METADATA,
                    **(headers or {}),
                },
                timeout=REQUEST_TIMEOUT,
            ) as response:
                if response.status >= 400:
                    raise EbagApiError(response.status)
                text = await response.text()
                if not expect_json or not text.strip():
                    return None
                return json.loads(text)
        except (aiohttp.ClientError, TimeoutError) as err:
            raise EbagConnectionError(str(err) or type(err).__name__) from err
        except ValueError as err:  # json.JSONDecodeError
            raise EbagParseError("Response is not valid JSON") from err

    def _get_cookie(self, name: str) -> str | None:
        morsel = self._session.cookie_jar.filter_cookies(URL(self._base_url)).get(name)
        return morsel.value if morsel else None

    def _set_cookie(self, name: str, value: str) -> None:
        self._session.cookie_jar.update_cookies({name: value}, URL(self._base_url))


def _is_signed_in(profile: Profile) -> bool:
    return profile.is_authenticated and profile.user_id is not None
