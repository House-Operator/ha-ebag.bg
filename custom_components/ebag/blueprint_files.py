"""The automation blueprints the integration ships, kept in the user's blueprint folder.

HACS installs only ``custom_components/ebag``, so the blueprints travel inside it and are
copied on setup to ``blueprints/automation/ebag`` in the configuration folder. They then appear
under Settings -> Blueprints without an import, and an update of the integration updates them.
A copy imported by URL before sits in ``blueprints/automation/House-Operator`` (Home Assistant
names the folder after the GitHub user); it is updated by the same rule, but never created.

A file is replaced only while it is still what was written last. One edited by hand is left
alone from then on, and one the user deleted stays deleted. A file found without any record
(an import by URL from before) is taken over; one never written before is installed. Removing
the integration leaves the files, so automations made from them keep working.

No Home Assistant imports: ``__init__`` reads and saves the record and reloads automations.
"""

from __future__ import annotations

import hashlib
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

_LOGGER = logging.getLogger(__name__)

SHIPPED = Path(__file__).parent / "blueprints"
# Below the configuration folder.
TARGET = ("blueprints", "automation", "ebag")
# Where Home Assistant saves an import by URL from this repository.
IMPORTED = ("blueprints", "automation", "House-Operator")
IMPORTED_KEY = "House-Operator/"
# What marks an imported file as one of ours rather than another repository's.
SOURCE = b"github.com/House-Operator/ha-ebag.bg/"


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class Plan:
    """What to write, and what to remember having written."""

    write: tuple[str, ...]
    # An existing file is among them: automations made from it run the old version until
    # they are reloaded.
    replaces: bool
    record: dict[str, str]


def plan(
    shipped: Mapping[str, bytes],
    present: Mapping[str, bytes | None],
    record: Mapping[str, str],
) -> Plan:
    """Which shipped files to write, given what is on disk and what was written last."""
    write: list[str] = []
    replaces = False
    kept: dict[str, str] = {}
    for name, data in sorted(shipped.items()):
        new = digest(data)
        current = present.get(name)
        if current is None and name in record:
            # Written once and gone: the user deleted it. It stays deleted.
            kept[name] = record[name]
            continue
        if current is None:
            write.append(name)
            kept[name] = new
            continue
        found = digest(current)
        if found == new:
            kept[name] = new
        elif name in record and found != record[name]:
            # Changed since it was written: someone's own version, theirs from now on.
            kept[name] = record[name]
        else:
            write.append(name)
            replaces = True
            kept[name] = new
    return Plan(write=tuple(write), replaces=replaces, record=kept)


def sync(config_dir: str, record: Mapping[str, str]) -> Plan:
    """Bring the user's blueprint folder in line with the shipped files (blocking I/O)."""
    if not SHIPPED.is_dir():
        return Plan(write=(), replaces=False, record=dict(record))
    shipped = {path.name: path.read_bytes() for path in sorted(SHIPPED.glob("*.yaml"))}
    target = Path(config_dir).joinpath(*TARGET)
    present = {
        name: (target / name).read_bytes() if (target / name).is_file() else None
        for name in shipped
    }
    own_record = {k: v for k, v in record.items() if not k.startswith(IMPORTED_KEY)}
    result = plan(shipped, present, own_record)
    _write(target, shipped, result.write)

    imported = Path(config_dir).joinpath(*IMPORTED)
    found = {
        name: (imported / name).read_bytes() for name in shipped if (imported / name).is_file()
    }
    found = {name: data for name, data in found.items() if SOURCE in data}
    copies = plan(
        {name: shipped[name] for name in found},
        found,
        {
            key.removeprefix(IMPORTED_KEY): value
            for key, value in record.items()
            if key.startswith(IMPORTED_KEY)
        },
    )
    _write(imported, shipped, copies.write)
    return Plan(
        write=result.write + tuple(IMPORTED_KEY + name for name in copies.write),
        replaces=result.replaces or copies.replaces,
        record={
            **result.record,
            **{IMPORTED_KEY + name: value for name, value in copies.record.items()},
        },
    )


def _write(folder: Path, shipped: Mapping[str, bytes], names: tuple[str, ...]) -> None:
    if not names:
        return
    folder.mkdir(parents=True, exist_ok=True)
    for name in names:
        (folder / name).write_bytes(shipped[name])
    _LOGGER.info("Installed or updated blueprints in %s: %s", folder, ", ".join(names))
