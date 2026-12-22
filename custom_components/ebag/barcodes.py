"""Storage of the barcode to product mappings, shared by all eBag accounts."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey

from .api import EbagClient

STORAGE_KEY = "ebag.barcodes"
STORAGE_VERSION = 1

MAX_BARCODE_LENGTH = 256
# How many unmapped barcodes are remembered for mapping later; the oldest go first.
MAX_UNKNOWN = 50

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
    # The product's picture; None for mappings saved before pictures were kept.
    image_id: int | None = None

    def as_dict(self) -> dict[str, Any]:
        """The mapping as plain data, for storage, events and responses."""
        return {
            "barcode": self.barcode,
            "product_id": self.product_id,
            "name": self.name,
            "image_id": self.image_id,
        }


class BarcodeConflict(Exception):
    """A barcode is already mapped to another product. `existing` is that mapping."""

    def __init__(self, existing: BarcodeMapping) -> None:
        super().__init__(
            f"The barcode {existing.barcode} is already mapped to {existing.name} "
            f"(product {existing.product_id})"
        )
        self.existing = existing


@dataclass(frozen=True, slots=True)
class UnknownBarcode:
    """A scanned code that has no mapping yet, kept so it can be mapped later."""

    barcode: str
    seen: datetime
    count: int

    def as_dict(self) -> dict[str, Any]:
        """The code as plain data, for storage and responses."""
        return {"barcode": self.barcode, "seen": self.seen.isoformat(), "count": self.count}


class BarcodeStore:
    """Persistent `{barcode: product}` map, plus the scanned codes still to be mapped."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._mappings: dict[str, BarcodeMapping] = {}
        self._unknown: dict[str, UnknownBarcode] = {}

    async def async_load(self) -> None:
        """Read the saved mappings."""
        data = await self._store.async_load() or {}
        self._mappings = {
            mapping["barcode"]: BarcodeMapping(
                mapping["barcode"],
                mapping["product_id"],
                mapping["name"],
                mapping.get("image_id"),
            )
            for mapping in data.get("mappings", [])
        }
        self._unknown = {}
        for item in data.get("unknown", []):
            seen = dt_util.parse_datetime(item["seen"])
            if seen is not None and item["barcode"] not in self._mappings:
                self._unknown[item["barcode"]] = UnknownBarcode(
                    item["barcode"], seen, item["count"]
                )

    def get(self, barcode: str) -> BarcodeMapping | None:
        """The mapping of a scanned code, if it has one."""
        return self._mappings.get(normalize_barcode(barcode))

    def for_product(self, product_id: int) -> list[BarcodeMapping]:
        """Every barcode mapped to a product, in the order they were added."""
        return [m for m in self._mappings.values() if m.product_id == product_id]

    def all(self) -> list[BarcodeMapping]:
        """All mappings, in the order they were added."""
        return list(self._mappings.values())

    def unknown(self) -> list[UnknownBarcode]:
        """Scanned codes that have no mapping yet, the most recently scanned first."""
        return sorted(self._unknown.values(), key=lambda item: item.seen, reverse=True)

    async def async_note_unknown(self, barcode: str) -> None:
        """Remember that a code without a mapping was scanned, so it can be mapped later."""
        code = normalize_barcode(barcode)
        if not code or code in self._mappings or barcode_problem(code):
            return
        earlier = self._unknown.get(code)
        self._unknown[code] = UnknownBarcode(
            code, dt_util.utcnow(), earlier.count + 1 if earlier else 1
        )
        for item in self.unknown()[MAX_UNKNOWN:]:
            del self._unknown[item.barcode]
        await self._async_save()

    async def async_forget_unknown(self, barcode: str) -> bool:
        """Drop a code from the list to map; returns whether it was on it."""
        if self._unknown.pop(normalize_barcode(barcode), None) is None:
            return False
        await self._async_save()
        return True

    def _checked(self, barcode: str) -> str:
        """The normalized barcode, or ValueError if it cannot be a barcode."""
        problem = barcode_problem(barcode)
        if problem == PROBLEM_UNUSABLE:
            raise ValueError("The barcode is empty, too long or contains spaces")
        if problem == PROBLEM_CHECK_DIGIT:
            raise ValueError(
                f"The check digit of {normalize_barcode(barcode)} is wrong, "
                "so the code was probably misread or mistyped"
            )
        return normalize_barcode(barcode)

    async def async_map(
        self, client: EbagClient, barcode: str, product_id: int, *, replace: bool = True
    ) -> BarcodeMapping:
        """Map a barcode to a product.

        A barcode that is already mapped to a *different* product is only remapped when
        `replace` is true; otherwise `BarcodeConflict` says what it is mapped to now.
        The product is looked up on the site first, which validates the id and
        provides the name shown in lists.

        Raises:
            ValueError: if the barcode is empty or too long, or its check digit is wrong
                (no request is made to the site in that case).
            BarcodeConflict: if the barcode belongs to another product and `replace` is false.
            EbagNotFoundError: if the site has no such product.
            EbagError: if the lookup fails otherwise.
        """
        code = self._checked(barcode)
        existing = self._mappings.get(code)
        if existing is not None and existing.product_id != product_id and not replace:
            raise BarcodeConflict(existing)
        product = await client.async_get_product(product_id)
        mapping = BarcodeMapping(code, product.product_id, product.name, product.image_id)
        self._mappings[code] = mapping
        self._unknown.pop(code, None)
        await self._async_save()
        return mapping

    async def async_edit(
        self,
        client: EbagClient,
        barcode: str,
        *,
        new_barcode: str | None = None,
        product_id: int | None = None,
        replace: bool = False,
    ) -> BarcodeMapping:
        """Change the code of a mapping, the product it stands for, or both.

        Raises:
            LookupError: if `barcode` has no mapping.
            ValueError: if the new barcode cannot be a barcode.
            BarcodeConflict: if the new barcode belongs to another mapping and `replace`
                is false.
            EbagNotFoundError, EbagError: as for `async_map`.
        """
        old_code = normalize_barcode(barcode)
        current = self._mappings.get(old_code)
        if current is None:
            raise LookupError(f"The barcode {old_code} is not mapped.")
        code = self._checked(new_barcode) if new_barcode is not None else old_code
        taken = self._mappings.get(code)
        if code != old_code and taken is not None and not replace:
            raise BarcodeConflict(taken)
        target = current.product_id if product_id is None else product_id
        if target == current.product_id:
            mapping = BarcodeMapping(code, current.product_id, current.name, current.image_id)
        else:
            product = await client.async_get_product(target)
            mapping = BarcodeMapping(code, product.product_id, product.name, product.image_id)
        self._mappings.pop(old_code, None)
        self._mappings[code] = mapping
        self._unknown.pop(code, None)
        await self._async_save()
        return mapping

    async def async_unmap(self, barcode: str) -> BarcodeMapping | None:
        """Forget a barcode; returns its mapping, or None if it had none."""
        mapping = self._mappings.pop(normalize_barcode(barcode), None)
        if mapping is not None:
            await self._async_save()
        return mapping

    async def _async_save(self) -> None:
        await self._store.async_save(
            {
                "mappings": [m.as_dict() for m in self._mappings.values()],
                "unknown": [item.as_dict() for item in self._unknown.values()],
            }
        )
