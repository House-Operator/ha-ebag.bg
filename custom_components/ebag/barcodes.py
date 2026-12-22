"""Storage of the barcode to product mappings, shared by all eBag accounts."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util.hass_dict import HassKey

from .api import EbagClient

STORAGE_KEY = "ebag.barcodes"
STORAGE_VERSION = 1

MAX_BARCODE_LENGTH = 256

DATA_BARCODES: HassKey[BarcodeStore] = HassKey("ebag_barcodes")


def normalize_barcode(raw: str) -> str:
    """Return the canonical form of a scanned code, or "" when it is not usable.

    A UPC-A code is an EAN-13 code with a leading zero. Scanners report the two
    differently, so a 12-digit code is stored as the 13-digit one.
    """
    code = raw.strip()
    if not code or len(code) > MAX_BARCODE_LENGTH or any(c.isspace() for c in code):
        return ""
    if code.isascii() and code.isdigit() and len(code) == 12:
        return f"0{code}"
    return code


@dataclass(frozen=True, slots=True)
class BarcodeMapping:
    """One barcode and the product it stands for."""

    barcode: str
    product_id: int
    name: str

    def as_dict(self) -> dict[str, Any]:
        """The mapping as plain data, for storage, events and responses."""
        return {"barcode": self.barcode, "product_id": self.product_id, "name": self.name}


class BarcodeStore:
    """Persistent `{barcode: product}` map."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._mappings: dict[str, BarcodeMapping] = {}

    async def async_load(self) -> None:
        """Read the saved mappings."""
        data = await self._store.async_load() or {}
        self._mappings = {
            mapping["barcode"]: BarcodeMapping(
                mapping["barcode"], mapping["product_id"], mapping["name"]
            )
            for mapping in data.get("mappings", [])
        }

    def get(self, barcode: str) -> BarcodeMapping | None:
        """The mapping of a scanned code, if it has one."""
        return self._mappings.get(normalize_barcode(barcode))

    def for_product(self, product_id: int) -> list[BarcodeMapping]:
        """Every barcode mapped to a product, in the order they were added."""
        return [m for m in self._mappings.values() if m.product_id == product_id]

    def all(self) -> list[BarcodeMapping]:
        """All mappings, in the order they were added."""
        return list(self._mappings.values())

    async def async_map(self, client: EbagClient, barcode: str, product_id: int) -> BarcodeMapping:
        """Map a barcode to a product, replacing any earlier mapping of the barcode.

        The product is looked up on the site first, which validates the id and
        provides the name shown in lists.

        Raises:
            ValueError: if the barcode is empty or too long.
            EbagNotFoundError: if the site has no such product.
            EbagError: if the lookup fails otherwise.
        """
        code = normalize_barcode(barcode)
        if not code:
            raise ValueError("The barcode is empty, too long or contains spaces")
        product = await client.async_get_product(product_id)
        mapping = BarcodeMapping(code, product.product_id, product.name)
        self._mappings[code] = mapping
        await self._async_save()
        return mapping

    async def async_unmap(self, barcode: str) -> BarcodeMapping | None:
        """Forget a barcode; returns its mapping, or None if it had none."""
        mapping = self._mappings.pop(normalize_barcode(barcode), None)
        if mapping is not None:
            await self._async_save()
        return mapping

    async def _async_save(self) -> None:
        await self._store.async_save({"mappings": [m.as_dict() for m in self._mappings.values()]})
