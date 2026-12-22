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


# Lengths of GS1 retail codes: EAN-8 and UPC-E, UPC-A, EAN-13, GTIN-14.
_GTIN_LENGTHS = frozenset({8, 12, 13, 14})

PROBLEM_UNUSABLE = "unusable"
PROBLEM_CHECK_DIGIT = "check_digit"


def _gs1_check_digit_ok(digits: str) -> bool:
    """Whether the last digit is the GS1 check digit of the others.

    Counting from the digit next to the check digit, the weights are 3, 1, 3, 1, ...
    """
    payload, check = digits[:-1], int(digits[-1])
    total = sum(int(d) * (3 if i % 2 == 0 else 1) for i, d in enumerate(reversed(payload)))
    return (10 - total % 10) % 10 == check


def _expand_upc_e(digits: str) -> str:
    """The 12-digit UPC-A code that an 8-digit UPC-E code stands for."""
    number_system, d1, d2, d3, d4, d5, d6, check = digits
    match d6:
        case "0" | "1" | "2":
            body = f"{d1}{d2}{d6}0000{d3}{d4}{d5}"
        case "3":
            body = f"{d1}{d2}{d3}00000{d4}{d5}"
        case "4":
            body = f"{d1}{d2}{d3}{d4}00000{d5}"
        case _:
            body = f"{d1}{d2}{d3}{d4}{d5}0000{d6}"
    return f"{number_system}{body}{check}"


def has_valid_check_digit(code: str) -> bool:
    """Whether a numeric retail code (EAN-8/13, UPC-A/E, GTIN-14) has the right check digit.

    A misread scan of such a code is almost always caught by this. Other codes (text,
    QR codes, other lengths) have no check digit to test and count as valid.
    """
    if not (code.isascii() and code.isdigit() and len(code) in _GTIN_LENGTHS):
        return True
    if _gs1_check_digit_ok(code):
        return True
    # Eight digits are an EAN-8 or a UPC-E code; UPC-E has its own check over the
    # UPC-A code it stands for.
    return len(code) == 8 and code[0] in "01" and _gs1_check_digit_ok(_expand_upc_e(code))


def barcode_problem(raw: str) -> str | None:
    """Why a scanned code cannot be used, or None when it can.

    `PROBLEM_UNUSABLE`: empty, too long or contains spaces.
    `PROBLEM_CHECK_DIGIT`: a retail code whose check digit is wrong, i.e. a misread.
    """
    code = normalize_barcode(raw)
    if not code:
        return PROBLEM_UNUSABLE
    if not has_valid_check_digit(code):
        return PROBLEM_CHECK_DIGIT
    return None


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
            ValueError: if the barcode is empty or too long, or its check digit is wrong
                (no request is made to the site in that case).
            EbagNotFoundError: if the site has no such product.
            EbagError: if the lookup fails otherwise.
        """
        problem = barcode_problem(barcode)
        if problem == PROBLEM_UNUSABLE:
            raise ValueError("The barcode is empty, too long or contains spaces")
        if problem == PROBLEM_CHECK_DIGIT:
            raise ValueError(
                f"The check digit of {normalize_barcode(barcode)} is wrong, "
                "so the code was probably misread or mistyped"
            )
        code = normalize_barcode(barcode)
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
