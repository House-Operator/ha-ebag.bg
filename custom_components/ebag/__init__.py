"""The eBag integration."""

from __future__ import annotations

from aiohttp import CookieJar
from homeassistant.const import CONF_EMAIL, CONF_PASSWORD
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_create_clientsession
from homeassistant.helpers.typing import ConfigType

from .api import Credentials, EbagClient
from .barcodes import DATA_BARCODES, BarcodeStore
from .const import CONF_OTP_SECRET, CONF_SESSION_ID, DOMAIN, PLATFORMS
from .coordinator import EbagConfigEntry, EbagDataUpdateCoordinator
from .history import DATA_HISTORY, PriceHistory
from .panel import async_register_panel, async_remove_panel, async_setup_frontend
from .services import async_register_services
from .session_store import ConfigEntrySessionStore

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up what is shared by all accounts: services, barcodes, price history, panel files."""
    barcodes = BarcodeStore(hass)
    await barcodes.async_load()
    hass.data[DATA_BARCODES] = barcodes
    history = PriceHistory(hass)
    await history.async_load()
    hass.data[DATA_HISTORY] = history
    async_register_services(hass)
    await async_setup_frontend(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: EbagConfigEntry) -> bool:
    """Set up eBag from a config entry."""
    # The sidebar entry must not depend on eBag being reachable: it is also where the
    # user sees that an account is waiting to retry, and can ask for a retry.
    await async_register_panel(hass)
    # The session cookie lives in the client session's cookie jar, so every
    # account needs a session of its own.
    session = async_create_clientsession(hass, cookie_jar=CookieJar())
    client = EbagClient(
        session,
        Credentials(
            email=entry.data[CONF_EMAIL],
            password=entry.data[CONF_PASSWORD],
            otp_secret=entry.data.get(CONF_OTP_SECRET),
        ),
        session_id=entry.data.get(CONF_SESSION_ID),
        store=ConfigEntrySessionStore(hass, entry),
    )
    coordinator = EbagDataUpdateCoordinator(hass, entry, client)
    await coordinator.async_config_entry_first_refresh()

    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    # A renewed session cookie is written to entry.data, which also notifies
    # update listeners. Only reload when the options changed.
    options = dict(entry.options)

    async def _async_options_updated(hass: HomeAssistant, updated: EbagConfigEntry) -> None:
        if dict(updated.options) != options:
            await hass.config_entries.async_reload(updated.entry_id)

    entry.async_on_unload(entry.add_update_listener(_async_options_updated))
    return True


async def async_migrate_entry(hass: HomeAssistant, entry: EbagConfigEntry) -> bool:
    """Migrate an entry to the current version."""
    if entry.version == 1:
        # Sessions saved by version 1 were signed in without the fetch-metadata
        # headers, which the site only half-trusts. Sign in again.
        data = {key: value for key, value in entry.data.items() if key != CONF_SESSION_ID}
        hass.config_entries.async_update_entry(entry, data=data, version=2)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: EbagConfigEntry) -> bool:
    """Unload a config entry."""
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: EbagConfigEntry) -> None:
    """Take the sidebar entry away with the last account."""
    if not any(
        other.entry_id != entry.entry_id for other in hass.config_entries.async_entries(DOMAIN)
    ):
        async_remove_panel(hass)
