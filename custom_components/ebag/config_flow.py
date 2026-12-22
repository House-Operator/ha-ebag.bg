"""Config, re-auth and options flow for the eBag integration."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import voluptuous as vol
from aiohttp import CookieJar
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.const import CONF_EMAIL, CONF_NAME, CONF_PASSWORD
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import selector
from homeassistant.helpers.aiohttp_client import async_create_clientsession

from .api import (
    Credentials,
    EbagAuthError,
    EbagClient,
    EbagError,
    InvalidOtpSecretError,
    Profile,
    normalize_secret,
)
from .barcodes import (
    DATA_BARCODES,
    PROBLEM_CHECK_DIGIT,
    BarcodeMapping,
    barcode_problem,
)
from .const import (
    CONF_OTP_SECRET,
    CONF_SCAN_INTERVAL,
    CONF_SESSION_ID,
    DEFAULT_SCAN_INTERVAL,
    DOCS_URL,
    DOMAIN,
    MAX_SCAN_INTERVAL,
    MIN_SCAN_INTERVAL,
)
from .coordinator import EbagConfigEntry
from .services import async_map_barcode, async_unmap_barcode

CONF_BARCODE = "barcode"
CONF_BARCODES = "barcodes"
CONF_PRODUCT = "product"

_EMAIL_SELECTOR = selector.TextSelector(
    selector.TextSelectorConfig(type=selector.TextSelectorType.EMAIL, autocomplete="username")
)
_PASSWORD_SELECTOR = selector.TextSelector(
    selector.TextSelectorConfig(
        type=selector.TextSelectorType.PASSWORD, autocomplete="current-password"
    )
)
_OTP_SECRET_SELECTOR = selector.TextSelector(
    selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
)
_SCAN_INTERVAL_SELECTOR = selector.NumberSelector(
    selector.NumberSelectorConfig(
        min=MIN_SCAN_INTERVAL,
        max=MAX_SCAN_INTERVAL,
        step=1,
        mode=selector.NumberSelectorMode.BOX,
        unit_of_measurement="s",
    )
)


def _optional_secret(raw: str | None) -> str | None:
    """Normalize a pasted 2FA secret; empty input means the account has no 2FA.

    Raises:
        InvalidOtpSecretError: if the text is not a valid secret.
    """
    return normalize_secret(raw) if raw and raw.strip() else None


async def _async_sign_in(hass: HomeAssistant, credentials: Credentials) -> tuple[Profile, str]:
    """Sign in once and return the account and the new session cookie."""
    session = async_create_clientsession(hass, cookie_jar=CookieJar(), auto_cleanup=False)
    try:
        client = EbagClient(session, credentials)
        session_id = await client.async_login()
        return await client.async_get_profile(), session_id
    finally:
        session.detach()  # required for sessions created with auto_cleanup=False


def _error_code(err: EbagError) -> str:
    """Map a library error to a form error key."""
    return "invalid_auth" if isinstance(err, EbagAuthError) else "cannot_connect"


def _default_title(profile: Profile) -> str:
    """Name the entry after the account email's local part, e.g. `eBag (jane.doe)`."""
    if profile.email:
        return f"eBag ({profile.email.partition('@')[0]})"
    return "eBag"


def _credential_schema(*, with_email: bool) -> dict[Any, Any]:
    schema: dict[Any, Any] = {}
    if with_email:
        schema[vol.Required(CONF_EMAIL)] = _EMAIL_SELECTOR
    schema[vol.Required(CONF_PASSWORD)] = _PASSWORD_SELECTOR
    schema[vol.Optional(CONF_OTP_SECRET)] = _OTP_SECRET_SELECTOR
    return schema


class EbagConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the eBag config flow."""

    VERSION = 2

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: EbagConfigEntry) -> EbagOptionsFlow:
        """Return the options flow handler."""
        return EbagOptionsFlow()

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask for the account credentials; one entry per eBag account."""
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                credentials = Credentials(
                    email=user_input[CONF_EMAIL].strip(),
                    password=user_input[CONF_PASSWORD],
                    otp_secret=_optional_secret(user_input.get(CONF_OTP_SECRET)),
                )
                profile, session_id = await _async_sign_in(self.hass, credentials)
            except InvalidOtpSecretError:
                errors[CONF_OTP_SECRET] = "invalid_otp_secret"
            except EbagError as err:
                errors["base"] = _error_code(err)
            else:
                await self.async_set_unique_id(str(profile.user_id))
                self._abort_if_unique_id_configured()
                name = (user_input.get(CONF_NAME) or "").strip()
                data = {
                    CONF_EMAIL: credentials.email,
                    CONF_PASSWORD: credentials.password,
                    CONF_SESSION_ID: session_id,
                }
                if credentials.otp_secret:
                    data[CONF_OTP_SECRET] = credentials.otp_secret
                return self.async_create_entry(
                    title=name or _default_title(profile),
                    data=data,
                    options={CONF_SCAN_INTERVAL: int(user_input[CONF_SCAN_INTERVAL])},
                )

        schema = {
            vol.Optional(CONF_NAME): str,
            **_credential_schema(with_email=True),
            vol.Required(CONF_SCAN_INTERVAL, default=DEFAULT_SCAN_INTERVAL): (
                _SCAN_INTERVAL_SELECTOR
            ),
        }
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(schema),
            description_placeholders={"docs_url": DOCS_URL},
            errors=errors,
        )

    async def async_step_reauth(self, entry_data: Mapping[str, Any]) -> ConfigFlowResult:
        """Start re-authentication after eBag rejected the stored credentials."""
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Ask for the current password and 2FA secret of the same account."""
        errors: dict[str, str] = {}
        entry = self._get_reauth_entry()
        if user_input is not None:
            try:
                credentials = Credentials(
                    email=entry.data[CONF_EMAIL],
                    password=user_input[CONF_PASSWORD],
                    otp_secret=_optional_secret(user_input.get(CONF_OTP_SECRET)),
                )
                profile, session_id = await _async_sign_in(self.hass, credentials)
            except InvalidOtpSecretError:
                errors[CONF_OTP_SECRET] = "invalid_otp_secret"
            except EbagError as err:
                errors["base"] = _error_code(err)
            else:
                await self.async_set_unique_id(str(profile.user_id))
                self._abort_if_unique_id_mismatch(reason="wrong_account")
                return self.async_update_reload_and_abort(
                    entry,
                    data={
                        CONF_EMAIL: credentials.email,
                        CONF_PASSWORD: credentials.password,
                        CONF_SESSION_ID: session_id,
                        **(
                            {CONF_OTP_SECRET: credentials.otp_secret}
                            if credentials.otp_secret
                            else {}
                        ),
                    },
                )

        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=vol.Schema(_credential_schema(with_email=False)),
            description_placeholders={"docs_url": DOCS_URL, "email": entry.data[CONF_EMAIL]},
            errors=errors,
        )


class EbagOptionsFlow(OptionsFlow):
    """Handle eBag options: polling interval and replacing the credentials."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Choose between the account settings and the barcode mappings."""
        barcodes = self.hass.data[DATA_BARCODES].all()
        return self.async_show_menu(
            step_id="init",
            menu_options=["settings", "add_barcode", *(["remove_barcode"] if barcodes else [])],
            description_placeholders={"barcodes": _describe_mappings(barcodes)},
        )

    async def async_step_add_barcode(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Map a barcode to a product; pick it from the cart or type its ID."""
        errors: dict[str, str] = {}
        if user_input is not None and (problem := barcode_problem(user_input[CONF_BARCODE])):
            errors[CONF_BARCODE] = (
                "bad_check_digit" if problem == PROBLEM_CHECK_DIGIT else "invalid_barcode"
            )
        elif user_input is not None:
            try:
                await async_map_barcode(
                    self.hass, user_input[CONF_BARCODE], int(user_input[CONF_PRODUCT])
                )
            except ValueError:
                errors[CONF_PRODUCT] = "invalid_product"
            except ServiceValidationError:
                errors["base"] = "invalid_mapping"
            except HomeAssistantError:
                errors["base"] = "cannot_connect"
            else:
                return self.async_create_entry(data=dict(self.config_entry.options))

        cart_items = (
            self.config_entry.runtime_data.data.cart.items
            if hasattr(self.config_entry, "runtime_data")
            else ()
        )
        return self.async_show_form(
            step_id="add_barcode",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_BARCODE): selector.TextSelector(),
                    vol.Required(CONF_PRODUCT): selector.SelectSelector(
                        selector.SelectSelectorConfig(
                            options=[
                                selector.SelectOptionDict(
                                    value=str(item.product_id),
                                    label=f"{item.product_id} · {item.name}",
                                )
                                for item in cart_items
                            ],
                            custom_value=True,
                            mode=selector.SelectSelectorMode.DROPDOWN,
                        )
                    ),
                }
            ),
            errors=errors,
        )

    async def async_step_remove_barcode(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Forget barcodes."""
        barcodes = self.hass.data[DATA_BARCODES].all()
        if user_input is not None:
            for barcode in user_input[CONF_BARCODES]:
                await async_unmap_barcode(self.hass, barcode)
            return self.async_create_entry(data=dict(self.config_entry.options))

        return self.async_show_form(
            step_id="remove_barcode",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_BARCODES): selector.SelectSelector(
                        selector.SelectSelectorConfig(
                            options=[
                                selector.SelectOptionDict(
                                    value=m.barcode, label=f"{m.barcode} · {m.name}"
                                )
                                for m in barcodes
                            ],
                            multiple=True,
                        )
                    )
                }
            ),
        )

    async def async_step_settings(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Change the polling interval, and optionally the password or 2FA secret."""
        errors: dict[str, str] = {}
        entry = self.config_entry
        if user_input is not None:
            options = {CONF_SCAN_INTERVAL: int(user_input[CONF_SCAN_INTERVAL])}
            errors = await self._async_replace_credentials(
                user_input, reload=options == entry.options
            )
            if not errors:
                return self.async_create_entry(data=options)

        current = entry.options.get(CONF_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL)
        return self.async_show_form(
            step_id="settings",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_SCAN_INTERVAL, default=current): _SCAN_INTERVAL_SELECTOR,
                    vol.Optional(CONF_PASSWORD): _PASSWORD_SELECTOR,
                    vol.Optional(CONF_OTP_SECRET): _OTP_SECRET_SELECTOR,
                }
            ),
            description_placeholders={"docs_url": DOCS_URL},
            errors=errors,
        )

    async def _async_replace_credentials(
        self, user_input: dict[str, Any], *, reload: bool
    ) -> dict[str, str]:
        """Store a new password and/or 2FA secret; return form errors, if any.

        Changed options reload the entry through the update listener. Only when
        they did not change must the reload be requested here.
        """
        entry = self.config_entry
        new_password = user_input.get(CONF_PASSWORD) or None
        new_secret = (user_input.get(CONF_OTP_SECRET) or "").strip()
        if new_password is None and not new_secret:
            return {}

        try:
            credentials = Credentials(
                email=entry.data[CONF_EMAIL],
                password=new_password or entry.data[CONF_PASSWORD],
                otp_secret=normalize_secret(new_secret)
                if new_secret
                else entry.data.get(CONF_OTP_SECRET),
            )
            profile, session_id = await _async_sign_in(self.hass, credentials)
        except InvalidOtpSecretError:
            return {CONF_OTP_SECRET: "invalid_otp_secret"}
        except EbagError as err:
            return {"base": _error_code(err)}
        if str(profile.user_id) != entry.unique_id:
            return {"base": "wrong_account"}

        data = {**entry.data, CONF_PASSWORD: credentials.password, CONF_SESSION_ID: session_id}
        if credentials.otp_secret:
            data[CONF_OTP_SECRET] = credentials.otp_secret
        self.hass.config_entries.async_update_entry(entry, data=data)
        if reload:
            self.hass.config_entries.async_schedule_reload(entry.entry_id)
        return {}


def _describe_mappings(mappings: list[BarcodeMapping]) -> str:
    if not mappings:
        return "No barcodes are mapped yet."
    return "\n".join(f"- `{m.barcode}` → {m.product_id} · {m.name}" for m in mappings)
