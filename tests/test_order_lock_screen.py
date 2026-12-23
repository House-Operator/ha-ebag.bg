"""The blueprint that shows the open order on the lock screen of a phone."""

from __future__ import annotations

import asyncio
import shutil
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import device_registry as dr
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

BLUEPRINT = Path(__file__).parent.parent / "blueprints/automation/ebag/order_lock_screen.yaml"
SENSOR = "sensor.ebag_test_active_order"
NOTIFY = "mobile_app_test_phone"


def _attributes(**more: Any) -> dict[str, Any]:
    now = dt_util.now()
    return {
        "order_id": "ORDER1",
        "delivery_start": (now + timedelta(hours=2)).isoformat(),
        "delivery_end": (now + timedelta(hours=3)).isoformat(),
        "total_eur": "86.21",
        "status": "new",
        "stage": "picking",
        "headline": "Подготвяме поръчката ти",
        "can_add_products": True,
        "add_products_until": (now + timedelta(hours=1)).isoformat(),
        **more,
    }


@pytest.fixture
def sent(hass: HomeAssistant) -> list[ServiceCall]:
    calls: list[ServiceCall] = []

    async def record(call: ServiceCall) -> None:
        calls.append(call)

    hass.services.async_register("notify", NOTIFY, record)
    return calls


async def _until_waiting(sent: list[ServiceCall], count: int) -> None:
    """Let a run get as far as its wait for the card to be cleared.

    `async_block_till_done` would wait for the whole delay, so look at what was sent instead.
    """
    for _ in range(100):
        if len(sent) >= count:
            break
        await asyncio.sleep(0)


def _install_blueprint(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(BLUEPRINT, folder / "order_lock_screen.yaml")


async def _automation(hass: HomeAssistant, **inputs: Any) -> None:
    folder = Path(hass.config.path("blueprints/automation/ebag"))
    await hass.async_add_executor_job(_install_blueprint, folder)
    entry = MockConfigEntry(domain="mobile_app", data={})
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id, identifiers={("mobile_app", "x")}, name="Test Phone"
    )
    hass.states.async_set(SENSOR, "none", {})
    assert await async_setup_component(
        hass,
        "automation",
        {
            "automation": {
                "alias": "Order on the lock screen",
                "use_blueprint": {
                    "path": "ebag/order_lock_screen.yaml",
                    "input": {
                        "phones": [device.id],
                        "order_sensor": SENSOR,
                        "open_on_tap": "https://hass.lan/ebag-scanner",
                        "keep_minutes": 5,
                        **inputs,
                    },
                },
            }
        },
    )
    await hass.async_block_till_done()


async def test_an_active_order_shows_its_stage_slot_and_countdown(
    hass: HomeAssistant, sent: list[ServiceCall]
) -> None:
    await _automation(hass)

    hass.states.async_set(SENSOR, "active", _attributes())
    await hass.async_block_till_done()

    assert len(sent) == 1
    call = sent[0].data
    card = call["data"]
    assert call["title"] == "eBag"
    assert call["message"].startswith("Подготвяме поръчката ти")
    assert "добавяне до" in call["message"]
    assert "86.21\u00a0€" in call["message"]
    assert card["tag"] == "ebag-order-ORDER1"
    assert card["live_update"] is True
    assert (card["progress"], card["progress_max"]) == (2, 4)
    assert card["critical_text"].startswith("Събира се")
    assert card["chronometer"] is True
    assert 7000 < card["when"] <= 7200  # the slot starts in two hours
    assert card["when_relative"] is True
    assert card["url"] == "/ebag-scanner"


async def test_the_countdown_goes_to_the_end_once_the_slot_has_started(
    hass: HomeAssistant, sent: list[ServiceCall]
) -> None:
    await _automation(hass)
    now = dt_util.now()

    hass.states.async_set(
        SENSOR,
        "active",
        _attributes(
            delivery_start=(now - timedelta(minutes=10)).isoformat(),
            delivery_end=(now + timedelta(minutes=50)).isoformat(),
            can_add_products=False,
        ),
    )
    await hass.async_block_till_done()

    assert 2900 < sent[0].data["data"]["when"] <= 3000
    assert "добавяне" not in sent[0].data["message"]


@pytest.mark.parametrize(
    ("attrs", "step"),
    [
        ({"stage": "confirmed"}, 1),
        ({"stage": "ready_for_transit"}, 3),
        ({"stage": "in_transit"}, 4),
        ({"stage": None, "status": "out_for_delivery"}, 4),
        ({"stage": None, "status": "new"}, 1),
    ],
)
async def test_the_bar_follows_the_stage(
    hass: HomeAssistant, sent: list[ServiceCall], attrs: dict[str, Any], step: int
) -> None:
    await _automation(hass)

    hass.states.async_set(SENSOR, "active", _attributes(**attrs))
    await hass.async_block_till_done()

    assert sent[0].data["data"]["progress"] == step


async def test_a_card_missing_its_details_is_still_shown(
    hass: HomeAssistant, sent: list[ServiceCall]
) -> None:
    await _automation(hass)

    hass.states.async_set(SENSOR, "active", {"order_id": "ORDER1"})
    await hass.async_block_till_done()

    card = sent[0].data["data"]
    assert sent[0].data["message"].startswith("Поръчка")
    assert card["chronometer"] is False
    assert card["progress"] == 1


async def test_a_delivered_order_is_shown_as_done_and_cleared_later(
    hass: HomeAssistant, sent: list[ServiceCall]
) -> None:
    await _automation(hass)
    hass.states.async_set(SENSOR, "active", _attributes(stage="in_transit"))
    await hass.async_block_till_done()
    sent.clear()

    hass.states.async_set(SENSOR, "none", {})
    await _until_waiting(sent, 1)

    assert len(sent) == 1
    assert sent[0].data["message"].startswith("✓ Доставена")
    assert sent[0].data["data"]["progress"] == 4
    assert sent[0].data["data"]["tag"] == "ebag-order-ORDER1"

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=6))
    await _until_waiting(sent, 2)

    assert sent[-1].data["message"] == "clear_notification"
    assert sent[-1].data["data"]["tag"] == "ebag-order-ORDER1"


async def test_a_turned_down_order_says_so(hass: HomeAssistant, sent: list[ServiceCall]) -> None:
    await _automation(hass)
    hass.states.async_set(SENSOR, "active", _attributes(status="rejected"))
    await hass.async_block_till_done()
    sent.clear()

    hass.states.async_set(SENSOR, "none", {})
    await _until_waiting(sent, 1)

    assert sent[0].data["message"].startswith("Поръчката е отказана")
    assert sent[0].data["data"]["progress"] == 0


@pytest.mark.parametrize("to", ["unavailable", "unknown"])
async def test_an_unavailable_sensor_does_not_end_the_card(
    hass: HomeAssistant, sent: list[ServiceCall], to: str
) -> None:
    await _automation(hass)
    hass.states.async_set(SENSOR, "active", _attributes())
    await hass.async_block_till_done()
    sent.clear()

    hass.states.async_set(SENSOR, to, {})
    await hass.async_block_till_done()

    assert sent == []
