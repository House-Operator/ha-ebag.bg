"""Sensor platform for the eBag integration."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .coordinator import EbagConfigEntry, EbagData, EbagDataUpdateCoordinator
from .entity import EbagEntity

CURRENCY = "EUR"


@dataclass(frozen=True, kw_only=True)
class EbagSensorEntityDescription(SensorEntityDescription):
    """Describes an eBag sensor."""

    value_fn: Callable[[EbagData], Any]
    attributes_fn: Callable[[EbagData], dict[str, Any]] | None = None


def _latest_order_date(data: EbagData) -> date | None:
    order = data.latest_order
    return order.shipping_date if order else None


def _latest_order_slot(data: EbagData) -> str | None:
    order = data.latest_order
    return order.time_slot if order else None


def _latest_order_total(data: EbagData) -> Decimal | None:
    order = data.latest_order
    return order.total_eur if order else None


def _cart_attributes(data: EbagData) -> dict[str, Any]:
    return {
        "items": [
            {
                "product_id": item.product_id,
                "name": item.name,
                "quantity": item.quantity,
                "unit_price_eur": str(item.unit_price_eur)
                if item.unit_price_eur is not None
                else None,
                "line_total_eur": str(item.line_total_eur)
                if item.line_total_eur is not None
                else None,
                "available": item.available,
            }
            for item in data.cart.items
        ]
    }


SENSORS: tuple[EbagSensorEntityDescription, ...] = (
    EbagSensorEntityDescription(
        key="order_count",
        translation_key="order_count",
        state_class=SensorStateClass.TOTAL_INCREASING,
        value_fn=lambda data: data.profile.order_count,
    ),
    EbagSensorEntityDescription(
        key="latest_order_date",
        translation_key="latest_order_date",
        device_class=SensorDeviceClass.DATE,
        value_fn=_latest_order_date,
    ),
    EbagSensorEntityDescription(
        key="latest_order_slot",
        translation_key="latest_order_slot",
        value_fn=_latest_order_slot,
    ),
    EbagSensorEntityDescription(
        key="latest_order_total",
        translation_key="latest_order_total",
        device_class=SensorDeviceClass.MONETARY,
        native_unit_of_measurement=CURRENCY,
        value_fn=_latest_order_total,
    ),
    EbagSensorEntityDescription(
        key="cart_items",
        translation_key="cart_items",
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=lambda data: data.cart.item_count,
        attributes_fn=_cart_attributes,
    ),
    EbagSensorEntityDescription(
        key="cart_total",
        translation_key="cart_total",
        device_class=SensorDeviceClass.MONETARY,
        native_unit_of_measurement=CURRENCY,
        value_fn=lambda data: data.cart.total_eur,
    ),
    EbagSensorEntityDescription(
        key="unseen_notifications",
        translation_key="unseen_notifications",
        state_class=SensorStateClass.MEASUREMENT,
        entity_category=EntityCategory.DIAGNOSTIC,
        value_fn=lambda data: data.profile.unseen_notifications,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EbagConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up eBag sensors."""
    coordinator = entry.runtime_data
    async_add_entities(EbagSensor(coordinator, description) for description in SENSORS)


class EbagSensor(EbagEntity, SensorEntity):
    """A single eBag account value as a sensor."""

    entity_description: EbagSensorEntityDescription
    # The cart lines can be long; keep them out of the recorder database.
    _unrecorded_attributes = frozenset({"items"})

    def __init__(
        self,
        coordinator: EbagDataUpdateCoordinator,
        description: EbagSensorEntityDescription,
    ) -> None:
        super().__init__(coordinator, description.key)
        self.entity_description = description

    @property
    def native_value(self) -> Any:
        """Return the current value."""
        return self.entity_description.value_fn(self.coordinator.data)

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        """Return the sensor's attributes, if it has any."""
        attributes_fn = self.entity_description.attributes_fn
        return attributes_fn(self.coordinator.data) if attributes_fn else None
