"""Time-based one-time passwords (RFC 6238) from an authenticator secret key."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import struct
from urllib.parse import parse_qs, urlsplit

from .exceptions import InvalidOtpSecretError

DEFAULT_DIGITS = 6
DEFAULT_PERIOD = 30


def normalize_secret(raw: str) -> str:
    """Return the secret as canonical upper-case base32 without separators.

    Accepts the key as shown next to a QR code (often grouped with spaces) as
    well as a full ``otpauth://`` URI.

    Raises:
        InvalidOtpSecretError: if the result is not valid base32.
    """
    text = raw.strip()
    if text.lower().startswith("otpauth://"):
        text = next(iter(parse_qs(urlsplit(text).query).get("secret", [])), "")
    secret = "".join(text.replace("-", " ").split()).upper().rstrip("=")
    if not secret:
        raise InvalidOtpSecretError("Secret is empty")
    try:
        base64.b32decode(_pad(secret))
    except binascii.Error as err:
        raise InvalidOtpSecretError("Secret is not valid base32") from err
    return secret


def generate_totp(
    secret: str,
    at: float,
    *,
    digits: int = DEFAULT_DIGITS,
    period: int = DEFAULT_PERIOD,
) -> str:
    """Return the one-time password for a base32 `secret` at Unix time `at`.

    Uses HMAC-SHA1, the default of common authenticator apps.
    """
    key = base64.b32decode(_pad(normalize_secret(secret)))
    counter = struct.pack(">Q", int(at // period))
    digest = hmac.new(key, counter, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(code % 10**digits).zfill(digits)


def _pad(secret: str) -> str:
    return secret + "=" * (-len(secret) % 8)
