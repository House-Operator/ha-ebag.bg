"""Persist the eBag session cookie in the config entry."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .const import CONF_SESSION_ID


class ConfigEntrySessionStore:
    """A `SessionStore` backed by `ConfigEntry.data`."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self._hass = hass
        self._entry = entry

    async def async_save(self, session_id: str) -> None:
        """Write the session cookie into the entry so restarts reuse it."""
        self._hass.config_entries.async_update_entry(
            self._entry, data={**self._entry.data, CONF_SESSION_ID: session_id}
        )
