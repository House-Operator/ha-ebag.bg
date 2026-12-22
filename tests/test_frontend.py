"""Tests for how the panel's files are served and fingerprinted."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.ebag.panel import FRONTEND_DIR, FrontendFilesView, _assets_version


@pytest.fixture
def frontend_dir(tmp_path: Path) -> Path:
    (tmp_path / "lib").mkdir()
    (tmp_path / "ebag-scanner.js").write_text("// entry")
    (tmp_path / "lib" / "format.js").write_text("// module")
    (tmp_path / "styles.css").write_text("body {}")
    (tmp_path / "zxing.LICENSE").write_text("licence text")
    (tmp_path.parent / "outside.js").write_text("// not in the folder")
    return tmp_path


async def _client(hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator):
    await async_setup_component(hass, "http", {})
    hass.http.register_view(FrontendFilesView())
    return await hass_client_no_auth()


async def test_files_are_served_and_always_revalidated(
    hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator, frontend_dir: Path
) -> None:
    client = await _client(hass, hass_client_no_auth)

    with patch("custom_components.ebag.panel.FRONTEND_DIR", frontend_dir):
        entry = await client.get("/ebag_static/ebag-scanner.js")
        module = await client.get("/ebag_static/lib/format.js")
        style = await client.get("/ebag_static/styles.css")

    assert (entry.status, await entry.text()) == (200, "// entry")
    assert (module.status, await module.text()) == (200, "// module")
    assert style.status == 200
    for reply in (entry, module, style):
        # The browser may keep a copy, but must ask whether it is current before using it.
        assert reply.headers["Cache-Control"] == "no-cache"
        assert reply.headers["ETag"]
    assert "javascript" in entry.headers["Content-Type"]


@pytest.mark.parametrize(
    "path",
    [
        "missing.js",
        "lib",  # a folder
        "zxing.LICENSE",  # not a script or a style
        "../outside.js",
        "lib/../../outside.js",
        "%2e%2e/outside.js",
        "%2e%2e%2foutside.js",
        "lib/%2e%2e/%2e%2e/outside.js",
    ],
)
async def test_only_the_panels_own_scripts_and_styles_are_served(
    hass: HomeAssistant,
    hass_client_no_auth: ClientSessionGenerator,
    frontend_dir: Path,
    path: str,
) -> None:
    client = await _client(hass, hass_client_no_auth)

    with patch("custom_components.ebag.panel.FRONTEND_DIR", frontend_dir):
        reply = await client.get(f"/ebag_static/{path}")

    # Home Assistant's own request filter answers 400 to some encodings; either way nothing is sent.
    assert reply.status in {400, 404}
    assert "not in the folder" not in await reply.text()


async def test_the_real_entry_script_is_served(
    hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator
) -> None:
    client = await _client(hass, hass_client_no_auth)

    reply = await client.get("/ebag_static/ebag-scanner.js")

    assert reply.status == 200
    assert "ebag-scanner" in await reply.text()


def test_the_fingerprint_covers_every_module_and_style(frontend_dir: Path) -> None:
    with patch("custom_components.ebag.panel.FRONTEND_DIR", frontend_dir):
        first = _assets_version()
        (frontend_dir / "lib" / "format.js").write_text("// module changed")
        second = _assets_version()
        (frontend_dir / "styles.css").write_text("body { margin: 0 }")
        third = _assets_version()
        (frontend_dir / "zxing.LICENSE").write_text("not part of the panel")
        fourth = _assets_version()
        (frontend_dir / "lib" / "format.js").rename(frontend_dir / "lib" / "money.js")
        fifth = _assets_version()

    assert len({first, second, third}) == 3
    assert third == fourth
    assert fifth != third  # a renamed module is a change too


def test_the_frontend_folder_exists() -> None:
    assert (FRONTEND_DIR / "ebag-scanner.js").is_file()
