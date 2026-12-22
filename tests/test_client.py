"""Tests for the API client, run against a fake eBag site."""

from __future__ import annotations

from collections.abc import Callable
from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock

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

from .conftest import EMAIL, OTP_SECRET, PASSWORD

pytestmark = pytest.mark.usefixtures("socket_enabled")


def _client(
    session: aiohttp.ClientSession,
    base_url: str,
    clock: Callable[[], float],
    *,
    password: str = PASSWORD,
    otp_secret: str | None = None,
    **kwargs: object,
) -> EbagClient:
    return EbagClient(
        session,
        Credentials(EMAIL, password, otp_secret),
        base_url=base_url,
        clock=clock,
        **kwargs,  # type: ignore[arg-type]
    )


async def test_login_returns_and_stores_the_session(fake_ebag, http_session, clock) -> None:
    _, url = fake_ebag
    store = AsyncMock()
    client = _client(http_session, url, clock, store=store)

    session_id = await client.async_login()

    assert session_id == "session-1" == client.session_id
    store.async_save.assert_awaited_once_with("session-1")


async def test_wrong_password_is_an_auth_error(fake_ebag, http_session, clock) -> None:
    _, url = fake_ebag

    with pytest.raises(EbagAuthError):
        await _client(http_session, url, clock, password="nope").async_login()


async def test_login_sends_the_generated_one_time_password(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    site.otp_secret = OTP_SECRET

    assert await _client(http_session, url, clock, otp_secret=OTP_SECRET).async_login()


@pytest.mark.parametrize("secret", [None, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"])
async def test_missing_or_wrong_secret_is_an_auth_error(
    fake_ebag, http_session, clock, secret: str | None
) -> None:
    site, url = fake_ebag
    site.otp_secret = OTP_SECRET

    with pytest.raises(EbagAuthError):
        await _client(http_session, url, clock, otp_secret=secret).async_login()


async def test_profile_signs_in_when_there_is_no_session(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag

    profile = await _client(http_session, url, clock).async_get_profile()

    assert profile.user_id == 4242
    assert site.login_count == 1


async def test_restored_session_avoids_signing_in(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    site.sessions.add("session-kept")
    client = _client(http_session, url, clock, session_id="session-kept")

    assert (await client.async_get_profile()).is_authenticated
    assert len(await client.async_get_orders()) == 3
    assert (await client.async_get_cart()).item_count == 3
    assert site.login_count == 0


async def test_expired_session_on_profile_signs_in_again(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_get_profile()
    site.expire_sessions()

    assert (await client.async_get_profile()).user_id == 4242
    assert site.login_count == 2


async def test_expired_session_on_orders_signs_in_again(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()
    site.expire_sessions()

    orders = await client.async_get_orders()

    assert [o.order_id for o in orders] == ["order-b", "order-c", "order-a"]
    assert orders[1].shipping_date == date(2026, 12, 20)
    assert site.login_count == 2


async def test_session_that_stays_rejected_is_an_auth_error(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    site.orders_status = 403
    client = _client(http_session, url, clock)
    await client.async_login()

    with pytest.raises(EbagAuthError):
        await client.async_get_orders()
    assert site.login_count == 2


async def test_server_error(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    site.orders_status = 500
    client = _client(http_session, url, clock)
    await client.async_login()

    with pytest.raises(EbagApiError) as err:
        await client.async_get_orders()
    assert err.value.status == 500
    assert site.login_count == 1


async def test_non_json_body(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    site.cart_body = "<html>maintenance</html>"
    client = _client(http_session, url, clock)
    await client.async_login()

    with pytest.raises(EbagParseError):
        await client.async_get_cart()


async def test_unreachable_server(http_session, clock) -> None:
    client = _client(http_session, "http://127.0.0.1:1", clock)

    with pytest.raises(EbagConnectionError):
        await client.async_get_profile()


async def test_cart_lines(fake_ebag, http_session, clock) -> None:
    _, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()

    cart = await client.async_get_cart()

    assert [(i.product_id, i.quantity) for i in cart.items] == [
        (4618, 1.0),
        (4108, 2.0),
        (575652, 1.0),
    ]
    assert cart.total_eur == Decimal("6.76")


async def test_add_to_cart(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()

    await client.async_add_to_cart(999)
    await client.async_add_to_cart(4618, 2)

    assert site.posts == [
        ("add", {"product_id": "999", "quantity": "1", "unit_type_override": "false"}),
        ("add", {"product_id": "4618", "quantity": "2", "unit_type_override": "false"}),
    ]
    quantities = {i.product_id: i.quantity for i in (await client.async_get_cart()).items}
    assert quantities == {4618: 3.0, 4108: 2.0, 575652: 1.0, 999: 1.0}


async def test_set_remove_and_clear(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()

    await client.async_set_cart_quantity(4108, 0.5)
    await client.async_remove_from_cart(575652)
    assert {i.product_id: i.quantity for i in (await client.async_get_cart()).items} == {
        4618: 1.0,
        4108: 0.5,
    }
    assert site.posts[0] == (
        "update",
        {"product_id": "4108", "quantity": "0.5", "unit_type_override": "false"},
    )
    assert site.posts[1][1]["quantity"] == "0"

    await client.async_clear_cart()  # the site answers with an empty body
    assert (await client.async_get_cart()).item_count == 0


async def test_cart_change_fetches_the_csrf_cookie_after_a_restart(
    fake_ebag, http_session, clock
) -> None:
    site, url = fake_ebag
    site.sessions.add("session-kept")
    client = _client(http_session, url, clock, session_id="session-kept")  # no csrftoken cookie

    await client.async_add_to_cart(999)

    assert site.login_count == 0
    assert len(site.posts) == 1


async def test_cart_change_signs_in_again_when_the_session_expired(
    fake_ebag, http_session, clock
) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()
    site.expire_sessions()

    await client.async_add_to_cart(999)

    assert site.login_count == 2
    assert len(site.posts) == 1


async def test_requests_carry_the_fetch_metadata_headers(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)

    await client.async_login()

    sent = site.seen_headers[0]
    assert sent["Sec-Fetch-Site"] == "same-origin"
    assert sent["Sec-Fetch-Mode"] == "cors"
    assert sent["Sec-Fetch-Dest"] == "empty"
    # The site shows the cart, and accepts changes, only for such sessions.
    assert (await client.async_get_cart()).item_count == 3
    await client.async_add_to_cart(999)
    assert len(site.posts) == 1


async def test_a_session_signed_in_without_them_sees_no_cart(
    fake_ebag, http_session, clock
) -> None:
    site, url = fake_ebag
    site.half_trusted.add("session-kept")
    site.sessions.add("session-kept")
    client = _client(http_session, url, clock, session_id="session-kept")

    assert (await client.async_get_cart()).item_count == 0  # what version 1 saw


async def test_get_product_needs_no_sign_in(fake_ebag, http_session, clock) -> None:
    site, url = fake_ebag

    product = await _client(http_session, url, clock).async_get_product(414458)

    assert (product.product_id, product.name) == (414458, "Хляб Добруджа")
    assert site.login_count == 0


async def test_get_product_missing(fake_ebag, http_session, clock) -> None:
    _, url = fake_ebag

    with pytest.raises(EbagNotFoundError):
        await _client(http_session, url, clock).async_get_product(1)


async def test_reads_a_page_of_orders_and_the_products_of_an_order(
    fake_ebag, http_session, clock
) -> None:
    site, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()

    page = await client.async_get_order_page(1)

    assert (page.page, page.pages, len(page.orders)) == (1, 1, 3)
    assert all(order.is_finished for order in page.orders)

    detail = await client.async_get_order_detail(page.orders[0])

    assert len(detail.lines) == 4
    assert detail.lines_total_eur == detail.final_amount_eur
    assert site.detail_requests == [page.orders[0].order_id]
    assert (await client.async_get_order_page(2)).orders == []


async def test_a_page_past_the_end_is_an_empty_last_page_not_an_error(
    fake_ebag, http_session, clock
) -> None:
    """Django's paginator answers HTTP 404 for a page after the last one."""
    site, url = fake_ebag
    site.invalid_page_is_404 = True
    client = _client(http_session, url, clock)
    await client.async_login()

    page = await client.async_get_order_page(2)

    assert page.orders == []
    assert page.is_last


async def test_the_first_page_failing_with_404_is_still_an_error(
    fake_ebag, http_session, clock
) -> None:
    site, url = fake_ebag
    site.orders_status = 404
    client = _client(http_session, url, clock)
    await client.async_login()

    with pytest.raises(EbagApiError):
        await client.async_get_order_page(1)


async def test_the_sites_next_link_decides_which_page_is_last(
    fake_ebag, http_session, clock
) -> None:
    """`count` can include orders the list leaves out, so it only estimates the pages."""
    _, url = fake_ebag
    client = _client(http_session, url, clock)
    await client.async_login()

    page = await client.async_get_order_page(1)

    assert page.has_next is False  # the fixture's `next` is null
    assert page.is_last
