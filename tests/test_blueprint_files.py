"""The blueprints the integration keeps in the user's blueprint folder."""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag import blueprint_files
from custom_components.ebag.blueprint_files import IMPORTED_KEY, SOURCE, digest, plan, sync

from .test_init import _setup

NAME = "order_lock_screen.yaml"
OLD = b"old " + SOURCE
NEW = b"new " + SOURCE


def test_the_two_copies_in_the_repository_are_the_same() -> None:
    root = Path(__file__).parent.parent
    published = (root / "blueprints/automation/ebag" / NAME).read_bytes()
    shipped = (root / "custom_components/ebag/blueprints" / NAME).read_bytes()

    assert published == shipped


def test_a_new_file_is_installed() -> None:
    result = plan({NAME: NEW}, {NAME: None}, {})

    assert result.write == (NAME,)
    assert not result.replaces
    assert result.record == {NAME: digest(NEW)}


def test_a_file_that_is_still_what_was_written_is_updated() -> None:
    result = plan({NAME: NEW}, {NAME: OLD}, {NAME: digest(OLD)})

    assert result.write == (NAME,)
    assert result.replaces


def test_a_file_edited_by_hand_is_left_alone_for_good() -> None:
    mine = b"mine"
    first = plan({NAME: NEW}, {NAME: mine}, {NAME: digest(OLD)})
    later = plan({NAME: NEW}, {NAME: mine}, first.record)

    assert first.write == later.write == ()
    assert later.record == {NAME: digest(OLD)}


def test_a_file_the_user_deleted_stays_deleted() -> None:
    result = plan({NAME: NEW}, {NAME: None}, {NAME: digest(OLD)})

    assert result.write == ()
    assert result.record == {NAME: digest(OLD)}


def test_a_file_without_a_record_is_taken_over() -> None:
    result = plan({NAME: NEW}, {NAME: OLD}, {})

    assert result.write == (NAME,)
    assert result.replaces


def test_the_same_file_is_not_written_again() -> None:
    result = plan({NAME: NEW}, {NAME: NEW}, {})

    assert result.write == ()
    assert result.record == {NAME: digest(NEW)}


def _ship(monkeypatch, tmp_path: Path, data: bytes) -> Path:
    shipped = tmp_path / "shipped"
    shipped.mkdir(exist_ok=True)
    (shipped / NAME).write_bytes(data)
    monkeypatch.setattr(blueprint_files, "SHIPPED", shipped)
    config = tmp_path / "config"
    config.mkdir(exist_ok=True)
    return config


def test_sync_installs_then_updates_and_keeps_the_record(monkeypatch, tmp_path: Path) -> None:
    config = _ship(monkeypatch, tmp_path, OLD)
    first = sync(str(config), {})
    target = config / "blueprints/automation/ebag" / NAME

    assert target.read_bytes() == OLD
    assert not (config / "blueprints/automation/House-Operator").exists()

    _ship(monkeypatch, tmp_path, NEW)
    second = sync(str(config), first.record)

    assert target.read_bytes() == NEW
    assert second.replaces


def test_an_import_by_url_is_updated_but_never_created(monkeypatch, tmp_path: Path) -> None:
    config = _ship(monkeypatch, tmp_path, NEW)
    imported = config / "blueprints/automation/House-Operator"
    imported.mkdir(parents=True)
    (imported / NAME).write_bytes(OLD)
    (imported / "other.yaml").write_bytes(b"from somewhere else")

    result = sync(str(config), {})

    assert (imported / NAME).read_bytes() == NEW
    assert (imported / "other.yaml").read_bytes() == b"from somewhere else"
    assert IMPORTED_KEY + NAME in result.write
    assert result.replaces


def test_a_file_from_another_repository_with_the_same_name_is_not_touched(
    monkeypatch, tmp_path: Path
) -> None:
    config = _ship(monkeypatch, tmp_path, NEW)
    imported = config / "blueprints/automation/House-Operator"
    imported.mkdir(parents=True)
    (imported / NAME).write_bytes(b"somebody else's")

    sync(str(config), {})

    assert (imported / NAME).read_bytes() == b"somebody else's"


async def test_setting_up_installs_the_blueprint(
    hass: HomeAssistant, client, mock_entry: MockConfigEntry
) -> None:
    await _setup(hass, mock_entry)

    installed = Path(hass.config.config_dir) / "blueprints/automation/ebag" / NAME
    assert installed.is_file()
    assert b"Active order" in installed.read_bytes()
