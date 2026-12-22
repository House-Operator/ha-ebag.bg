"""Tests for one-time password generation."""

from __future__ import annotations

import base64

import pytest

from custom_components.ebag.api import InvalidOtpSecretError, generate_totp, normalize_secret

# RFC 6238 appendix B: SHA-1 secret "12345678901234567890", 8 digits.
RFC_SECRET = base64.b32encode(b"12345678901234567890").decode()


@pytest.mark.parametrize(
    ("at", "expected"),
    [
        (59, "94287082"),
        (1111111109, "07081804"),
        (1111111111, "14050471"),
        (1234567890, "89005924"),
        (2000000000, "69279037"),
    ],
)
def test_rfc_6238_vectors(at: int, expected: str) -> None:
    assert generate_totp(RFC_SECRET, at, digits=8) == expected


def test_default_is_six_digits_and_keeps_leading_zeros() -> None:
    assert generate_totp(RFC_SECRET, 1111111109) == "081804"


def test_code_changes_every_period() -> None:
    assert generate_totp(RFC_SECRET, 59) == generate_totp(RFC_SECRET, 30)
    assert generate_totp(RFC_SECRET, 59) != generate_totp(RFC_SECRET, 60)


@pytest.mark.parametrize(
    "raw",
    [
        "gezd gnbv gy3t qojq gezd gnbv gy3t qojq",
        " GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ ",
        "GEZD-GNBV-GY3T-QOJQ-GEZD-GNBV-GY3T-QOJQ",
        "otpauth://totp/eBag:jane?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=eBag",
    ],
)
def test_normalize_secret_accepts_common_formats(raw: str) -> None:
    assert normalize_secret(raw) == RFC_SECRET


@pytest.mark.parametrize("raw", ["", "   ", "not base32!", "otpauth://totp/x?issuer=y", "1890"])
def test_normalize_secret_rejects_garbage(raw: str) -> None:
    with pytest.raises(InvalidOtpSecretError):
        normalize_secret(raw)
