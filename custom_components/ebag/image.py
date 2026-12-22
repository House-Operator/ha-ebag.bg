"""Image platform: the account's profile picture."""

from __future__ import annotations

from homeassistant.components.image import ImageEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import dt as dt_util

from .coordinator import EbagConfigEntry, EbagDataUpdateCoordinator
from .entity import EbagEntity

# Shown for accounts without a profile picture.
DEFAULT_AVATAR_CONTENT_TYPE = "image/svg+xml"
DEFAULT_AVATAR = b"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
<rect width="96" height="96" fill="#cfd8dc"/>
<circle cx="48" cy="37" r="17" fill="#90a4ae"/>
<path d="M14 96c0-22 15-36 34-36s34 14 34 36z" fill="#90a4ae"/>
</svg>"""


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EbagConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up the profile picture."""
    async_add_entities([EbagProfilePicture(hass, entry.runtime_data)])


class EbagProfilePicture(EbagEntity, ImageEntity):
    """The account's profile picture, or a generic avatar when it has none."""

    _attr_translation_key = "profile_picture"

    def __init__(self, hass: HomeAssistant, coordinator: EbagDataUpdateCoordinator) -> None:
        EbagEntity.__init__(self, coordinator, "profile_picture")
        ImageEntity.__init__(self, hass)
        self._avatar_url = self._current_url
        self._attr_image_last_updated = dt_util.utcnow()

    @property
    def _current_url(self) -> str | None:
        return self.coordinator.data.profile.avatar_url

    @property
    def image_url(self) -> str | None:
        """The profile picture URL, or None to use the generic avatar."""
        return self._current_url

    async def async_image(self) -> bytes | None:
        """Return the picture, or the generic avatar when there is none."""
        if self._current_url is None:
            self._attr_content_type = DEFAULT_AVATAR_CONTENT_TYPE
            return DEFAULT_AVATAR
        return await super().async_image()

    @callback
    def _handle_coordinator_update(self) -> None:
        if self._current_url != self._avatar_url:
            self._avatar_url = self._current_url
            self._cached_image = None
            self._attr_image_last_updated = dt_util.utcnow()
        super()._handle_coordinator_update()
