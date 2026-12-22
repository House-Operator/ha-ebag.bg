"""Constants for the eBag integration."""

from __future__ import annotations

from homeassistant.const import Platform

DOMAIN = "ebag"

CONF_OTP_SECRET = "otp_secret"
CONF_SESSION_ID = "session_id"
CONF_SCAN_INTERVAL = "scan_interval"

DEFAULT_SCAN_INTERVAL = 300
MIN_SCAN_INTERVAL = 60
MAX_SCAN_INTERVAL = 3600

# Shown on the device page. This is a community integration, not an eBag product.
MANUFACTURER = "ogizhelev"
MODEL = "Unofficial integration, not affiliated with eBag"

# Where users are told how to find the 2FA secret key.
DOCS_URL = "https://github.com/House-Operator/ha-ebag.bg#two-factor-authentication"

# Fired by `ebag.scan_barcode` for a barcode that is not mapped to a product.
EVENT_UNKNOWN_BARCODE = "ebag_unknown_barcode"

PLATFORMS: list[Platform] = [Platform.BINARY_SENSOR, Platform.IMAGE, Platform.SENSOR]
