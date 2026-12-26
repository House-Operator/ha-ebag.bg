"""The API client's error paths, with the transport replaced by scripted answers."""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import aiohttp
import pytest

from custom_components.ebag.api import (
    Credentials,
    EbagApiError,
    EbagAuthError,
    EbagClient,
    EbagConnectionError,
    EbagNotFoundError,
    EbagParseError,
)

from .conftest import EMAIL, PASSWORD


def _client(**kwargs: Any) -> EbagClient:
    session = MagicMock(spec=aiohttp.ClientSession)
    session.cookie_jar = aiohttp.CookieJar()
    return EbagClient(
        session, Credentials(EMAIL, PASSWORD, None), base_url="https://shop.test", **kwargs
    )


def _script(client: EbagClient, *answers: Any) -> AsyncMock:
    """Make `_request` answer in order; an exception in the list is raised."""
    request = AsyncMock(side_effect=list(answers))
    client._request = request  # type: ignore[method-assign]
    return request


async def test_login_needs_the_csrf_cookie_the_first_request_sets() -> None:
    client = _client()
    _script(client, None)

    with pytest.raises(EbagParseError, match="CSRF"):
        await client.async_login()


async def test_login_errors_other_than_a_rejection_are_raised_as_they_are() -> None:
    client = _client()
    client._set_cookie("csrftoken", "abc")
    _script(client, None, EbagApiError(500))

    with pytest.raises(EbagApiError) as raised:
        await client.async_login()

    assert raised.value.status == 500


async def test_login_rejected_by_status_is_an_auth_error() -> None:
    client = _client()
    client._set_cookie("csrftoken", "abc")
    _script(client, None, EbagApiError(403))

    with pytest.raises(EbagAuthError):
        await client.async_login()


async def test_login_without_a_session_cookie_is_a_parse_error() -> None:
    client = _client()
    client._set_cookie("csrftoken", "abc")
    _script(client, None, {"valid": True})

    with pytest.raises(EbagParseError, match="session cookie"):
        await client.async_login()


async def test_a_profile_that_is_still_anonymous_after_signing_in_is_an_auth_error() -> None:
    client = _client()
    anonymous = {"user": {"is_authenticated": False}}
    _script(client, anonymous, anonymous)
    client.async_login = AsyncMock(return_value="s")  # type: ignore[method-assign]

    with pytest.raises(EbagAuthError, match="after signing in"):
        await client.async_get_profile()


async def test_orders_without_results_are_a_parse_error() -> None:
    client = _client()
    _script(client, {"results": "nope"})
    with pytest.raises(EbagParseError, match="results"):
        await client.async_get_orders()
    _script(client, [])
    with pytest.raises(EbagParseError, match="results"):
        await client.async_get_order_page(2)


async def test_an_order_page_error_other_than_past_the_end_is_raised() -> None:
    client = _client()
    _script(client, EbagApiError(404))
    with pytest.raises(EbagApiError):
        await client.async_get_order_page(1)
    _script(client, EbagApiError(500))
    with pytest.raises(EbagApiError):
        await client.async_get_order_page(3)


async def test_past_the_last_page_is_an_empty_final_page() -> None:
    client = _client()
    _script(client, EbagApiError(404))

    page = await client.async_get_order_page(4)

    assert (page.orders, page.pages, page.has_next) == ([], 3, False)


@pytest.mark.parametrize("method", ["async_get_order_raw", "async_get_order_tracking"])
async def test_order_details_that_are_not_an_object_are_a_parse_error(method: str) -> None:
    client = _client()
    _script(client, [1, 2])
    order = MagicMock(order_id=7)

    with pytest.raises(EbagParseError, match="not an object"):
        await getattr(client, method)(order)


async def test_a_product_the_site_does_not_have_is_not_found_and_other_errors_pass_through() -> (
    None
):
    client = _client()
    _script(client, EbagApiError(404))
    with pytest.raises(EbagNotFoundError, match="No product 5"):
        await client.async_get_product(5)
    _script(client, EbagApiError(500))
    with pytest.raises(EbagApiError):
        await client.async_get_product(5)


async def test_a_second_refusal_after_signing_in_again_is_an_auth_error() -> None:
    client = _client()
    client.async_login = AsyncMock(return_value="s")  # type: ignore[method-assign]
    _script(client, EbagApiError(401), EbagApiError(401))

    with pytest.raises(EbagAuthError, match="Not signed in"):
        await client._call("GET", "/cart/json")

    client.async_login.assert_awaited_once()


async def test_a_failure_after_signing_in_again_is_raised_as_it_is() -> None:
    client = _client()
    client.async_login = AsyncMock(return_value="s")  # type: ignore[method-assign]
    _script(client, EbagApiError(403), EbagApiError(502))

    with pytest.raises(EbagApiError) as raised:
        await client._call("GET", "/cart/json")

    assert raised.value.status == 502


async def test_a_change_needs_the_csrf_cookie_and_fetches_it_when_missing() -> None:
    client = _client()
    request = _script(client, None)
    with pytest.raises(EbagParseError, match="CSRF"):
        await client._csrf_headers()
    request.assert_awaited_once()

    client = _client()
    client._set_cookie("csrftoken", "tok")
    assert (await client._csrf_headers())["X-CSRFToken"] == "tok"


async def test_the_transport_failures_become_the_library_errors() -> None:
    client = _client()
    response = MagicMock()
    response.__aenter__ = AsyncMock(return_value=response)
    response.__aexit__ = AsyncMock(return_value=False)
    response.status = 200
    response.text = AsyncMock(return_value="not json")
    client._session.request = MagicMock(return_value=response)
    with pytest.raises(EbagParseError, match="not valid JSON"):
        await client._request("GET", "/x")

    client._session.request = MagicMock(side_effect=TimeoutError())
    with pytest.raises(EbagConnectionError, match="TimeoutError"):
        await client._request("GET", "/x")

    response.text = AsyncMock(return_value="  ")
    client._session.request = MagicMock(return_value=response)
    assert await client._request("GET", "/x") is None
