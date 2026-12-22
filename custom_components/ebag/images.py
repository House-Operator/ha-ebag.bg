"""Product pictures: fetched from eBag once, kept in memory and on disk.

Pictures are public and small. Saving them means the panel does not depend on the site
being reachable, and they are not fetched again after a restart.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections import OrderedDict
from http import HTTPStatus
from pathlib import Path

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util.hass_dict import HassKey

from .api.models import product_image_url

_LOGGER = logging.getLogger(__name__)

MEMORY_SIZE = 256
MAX_IMAGE_BYTES = 2_000_000
CHUNK_BYTES = 65_536
TIMEOUT = aiohttp.ClientTimeout(total=10)
# Where a picture is kept, by the kind the site sent.
EXTENSIONS = {"image/webp": ".webp", "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif"}
DIRECTORY = (".storage", "ebag_images")

DATA_IMAGES: HassKey[ImageCache] = HassKey("ebag_images")


class ImageError(Exception):
    """A picture could not be had. `not_found` is true when the site has none to give."""

    def __init__(self, message: str, *, not_found: bool) -> None:
        super().__init__(message)
        self.not_found = not_found


def images_folder(hass: HomeAssistant) -> Path:
    """Where the pictures are kept."""
    return Path(hass.config.path(*DIRECTORY))


def images_for(hass: HomeAssistant) -> ImageCache:
    """The picture cache of this Home Assistant."""
    cache = hass.data.get(DATA_IMAGES)
    if cache is None:
        cache = hass.data[DATA_IMAGES] = ImageCache(hass)
    return cache


class ImageCache:
    """Pictures by image id: memory first, then the disk, then eBag."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._memory: OrderedDict[int, tuple[bytes, str]] = OrderedDict()
        self._folder = images_folder(hass)

    async def async_get(self, image_id: int) -> tuple[bytes, str]:
        """The picture and its content type.

        Raises:
            ImageError: if eBag has no such picture or could not be reached.
        """
        if image_id in self._memory:
            self._memory.move_to_end(image_id)
            return self._memory[image_id]
        found = await self._hass.async_add_executor_job(self._read, image_id)
        if found is None:
            found = await self._fetch(image_id)
            await self._hass.async_add_executor_job(self._write, image_id, *found)
        self._memory[image_id] = found
        while len(self._memory) > MEMORY_SIZE:
            self._memory.popitem(last=False)
        return found

    async def async_saved_ids(self) -> set[int]:
        """The ids of the pictures that are on disk."""
        return await self._hass.async_add_executor_job(self._saved_ids)

    # ---- disk (run in the executor) ---------------------------------------

    def _saved_ids(self) -> set[int]:
        if not self._folder.is_dir():
            return set()
        return {int(f.stem) for f in self._folder.iterdir() if f.stem.isdigit()}

    def _read(self, image_id: int) -> tuple[bytes, str] | None:
        for content_type, extension in EXTENSIONS.items():
            path = self._folder / f"{image_id}{extension}"
            with contextlib.suppress(OSError):
                return path.read_bytes(), content_type
        return None

    def _write(self, image_id: int, body: bytes, content_type: str) -> None:
        extension = EXTENSIONS.get(content_type)
        if extension is None:
            return
        try:
            self._folder.mkdir(parents=True, exist_ok=True)
            target = self._folder / f"{image_id}{extension}"
            partial = target.with_suffix(".part")
            partial.write_bytes(body)
            partial.replace(target)  # a half-written file is never taken for a picture
        except OSError as err:
            _LOGGER.warning("Could not save picture %s: %s", image_id, err)

    # ---- eBag ---------------------------------------------------------------

    async def _fetch(self, image_id: int) -> tuple[bytes, str]:
        session = async_get_clientsession(self._hass)
        try:
            async with session.get(product_image_url(image_id), timeout=TIMEOUT) as response:
                if response.status != HTTPStatus.OK:
                    _LOGGER.warning(
                        "eBag answered HTTP %s for picture %s", response.status, image_id
                    )
                    raise ImageError(f"HTTP {response.status}", not_found=True)
                content_type = response.content_type
                if not content_type.startswith("image/"):
                    _LOGGER.warning(
                        "eBag sent %s instead of a picture for picture %s", content_type, image_id
                    )
                    raise ImageError(f"not a picture: {content_type}", not_found=True)
                # `read(n)` returns whatever has arrived so far, which cut pictures off.
                # Read to the end; a connection that drops early raises ClientPayloadError.
                chunks: list[bytes] = []
                size = 0
                async for chunk in response.content.iter_chunked(CHUNK_BYTES):
                    size += len(chunk)
                    if size > MAX_IMAGE_BYTES:
                        raise ImageError("picture too large", not_found=True)
                    chunks.append(chunk)
        except (aiohttp.ClientError, TimeoutError) as err:
            _LOGGER.warning("Could not fetch picture %s from eBag: %s", image_id, err)
            raise ImageError(str(err) or type(err).__name__, not_found=False) from err
        return b"".join(chunks), content_type


async def async_save_pictures(
    hass: HomeAssistant, image_ids: list[int], pause: float
) -> tuple[int, int]:
    """Fetch the pictures that are not on disk. Returns (saved, failed)."""
    cache = images_for(hass)
    have = await cache.async_saved_ids()
    saved = failed = 0
    for image_id in dict.fromkeys(image_ids):
        if image_id in have:
            continue
        if pause:
            await asyncio.sleep(pause)
        try:
            await cache.async_get(image_id)
        except ImageError:
            failed += 1
        else:
            saved += 1
    return saved, failed
