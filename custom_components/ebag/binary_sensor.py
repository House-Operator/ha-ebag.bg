"""Binary sensor platform for the eBag integration."""

from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .coordinator import EbagConfigEntry, EbagDataUpdateCoordinator
from .entity import EbagEntity


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EbagConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up eBag binary sensors."""
    async_add_entities([DeliverySubscriptionSensor(entry.runtime_data)])


class DeliverySubscriptionSensor(EbagEntity, BinarySensorEntity):
    """On while the account has an active delivery subscription."""

    _attr_translation_key = "delivery_subscription"

    def __init__(self, coordinator: EbagDataUpdateCoordinator) -> None:
        super().__init__(coordinator, "delivery_subscription")

    @property
    def is_on(self) -> bool:
        """Return True when a delivery subscription is active."""
        return self.coordinator.data.profile.has_delivery_subscription
