"""Exceptions raised by the eBag API client."""

from __future__ import annotations


class EbagError(Exception):
    """Base class for all errors raised by this library."""


class EbagConnectionError(EbagError):
    """The server could not be reached or the request timed out."""


class EbagAuthError(EbagError):
    """The credentials were rejected or the session is no longer valid."""


class EbagApiError(EbagError):
    """The server answered with an unexpected HTTP status."""

    def __init__(self, status: int) -> None:
        super().__init__(f"HTTP {status}")
        self.status = status


class EbagNotFoundError(EbagError):
    """The requested item does not exist on the site."""


class EbagParseError(EbagError):
    """A response did not have the expected shape."""


class InvalidOtpSecretError(ValueError):
    """The text is not a valid base32 one-time-password secret."""
