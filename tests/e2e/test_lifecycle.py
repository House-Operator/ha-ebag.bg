"""End to end: the integration against a fake eBag site over real HTTP.

Nothing in the integration is replaced except the address of the site and the cookie jar's
refusal of IP hosts: the config flow, the real API client, the coordinator, the entities
and the services all run, from adding the account to removing it.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from functools import partial
from unittest.mock import patch

import pytest
from aiohttp import CookieJar
from homeassistant import config_entries
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er

from custom_components.ebag.api import EbagClient
from custom_components.ebag.const import DOMAIN

from ..conftest import EMAIL, PASSWORD, FakeEbag

pytestmark = [pytest.mark.e2e, pytest.mark.usefixtures("socket_enabled")]


@pytest.fixture
def site(fake_ebag: tuple[FakeEbag, str], clock: Callable[[], float]) -> Iterator[FakeEbag]:
    """Point the integration at the fake site (its address is an IP, so cookies are unsafe)."""
    ebag, url = fake_ebag
    client = partial(EbagClient, base_url=url, clock=clock)
    with (
        patch("custom_components.ebag.EbagClient", client),
        patch("custom_components.ebag.config_flow.EbagClient", client),
        patch("custom_components.ebag.CookieJar", partial(CookieJar, unsafe=True)),
        patch("custom_components.ebag.config_flow.CookieJar", partial(CookieJar, unsafe=True)),
    ):
        yield ebag


def _state(hass: HomeAssistant, entity_id: str) -> str:
    state = hass.states.get(entity_id)
    assert state is not None, entity_id
    return state.state


async def _add_account(hass: HomeAssistant, **overrides: object) -> config_entries.ConfigEntry:
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {"email": EMAIL, "password": PASSWORD, "scan_interval": 300, **overrides},
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY, result
    await hass.async_block_till_done()
    return result["result"]


async def test_an_account_lives_from_setup_to_removal(hass: HomeAssistant, site: FakeEbag) -> None:
    # Adding the account signs in for real and loads the entry.
    entry = await _add_account(hass)
    assert entry.state is ConfigEntryState.LOADED
    assert site.login_count >= 1
    assert entry.data["session_id"] == "session-1"

    # The entities show what the site said.
    assert _state(hass, "sensor.ebag_jane_doe_cart_items") == "3"
    assert _state(hass, "sensor.ebag_jane_doe_orders") == "7"
    assert _state(hass, "binary_sensor.ebag_jane_doe_delivery_subscription") == "on"
    registry = er.async_get(hass)
    assert len(er.async_entries_for_config_entry(registry, entry.entry_id)) >= 6

    # A service call changes the cart on the site, and the cart sensor follows.
    devices = dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
    assert len(devices) == 1
    device = devices[0]
    await hass.services.async_call(
        DOMAIN,
        "add_to_cart",
        {"device_id": device.id, "product_id": 414458, "quantity": 2},
        blocking=True,
    )
    assert (
        "add",
        {"product_id": "414458", "quantity": "2", "unit_type_override": "false"},
    ) in site.posts
    assert _state(hass, "sensor.ebag_jane_doe_cart_items") == "4"

    await hass.services.async_call(DOMAIN, "clear_cart", {"device_id": device.id}, blocking=True)
    # Refreshes that follow each other are debounced; ask for the read directly.
    await entry.runtime_data.async_refresh()
    assert _state(hass, "sensor.ebag_jane_doe_cart_items") == "0"

    # The site forgets the session: the next read signs in again by itself.
    logins = site.login_count
    site.expire_sessions()
    await entry.runtime_data.async_refresh()
    assert site.login_count == logins + 1
    assert entry.state is ConfigEntryState.LOADED

    # Changing the options reloads the entry with the new interval.
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"scan_interval": 600}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert entry.runtime_data.update_interval.total_seconds() == 600

    # Unloading leaves the entities unavailable; removing the account takes them away.
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert entry.state is ConfigEntryState.NOT_LOADED
    assert _state(hass, "sensor.ebag_jane_doe_cart_items") == "unavailable"
    assert await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.ebag_jane_doe_cart_items") is None


async def test_wrong_credentials_never_create_an_account(
    hass: HomeAssistant, site: FakeEbag
) -> None:
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"email": EMAIL, "password": "wrong", "scan_interval": 300}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_auth"}
    assert not hass.config_entries.async_entries(DOMAIN)

    # The same form accepts the right password afterwards.
    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"email": EMAIL, "password": PASSWORD, "scan_interval": 300}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert site.login_count == 2


async def test_an_account_with_two_factor_signs_in_with_the_generated_code(
    hass: HomeAssistant, site: FakeEbag
) -> None:
    site.otp_secret = "JBSWY3DPEHPK3PXP"
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    wrong = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            "email": EMAIL,
            "password": PASSWORD,
            "otp_secret": "GEZDGNBVGY3TQOJQ",
            "scan_interval": 300,
        },
    )
    assert wrong["errors"] == {"base": "invalid_auth"}, "a code from another secret is refused"

    right = await hass.config_entries.flow.async_configure(
        result["flow_id"],
        {
            "email": EMAIL,
            "password": PASSWORD,
            "otp_secret": "jbsw y3dp ehpk 3pxp",
            "scan_interval": 300,
        },
    )
    assert right["type"] is FlowResultType.CREATE_ENTRY
    assert right["data"]["otp_secret"] == "JBSWY3DPEHPK3PXP"
