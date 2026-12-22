"""Tests for the config, re-auth and options flows."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
from homeassistant import config_entries
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ebag.api import Credentials, EbagAuthError, EbagConnectionError
from custom_components.ebag.const import DOMAIN

from .conftest import EMAIL, OTP_SECRET, PASSWORD, make_profile

# Spaced and lower-case, as an authenticator app shows it.
PASTED_SECRET = "jbsw y3dp ehpk 3pxp"

USER_INPUT = {
    "email": f" {EMAIL} ",
    "password": PASSWORD,
    "otp_secret": PASTED_SECRET,
    "scan_interval": 120,
}


@pytest.fixture(autouse=True)
def _no_setup():
    """Skip real entry setup; these tests only exercise the flows."""
    with patch("custom_components.ebag.async_setup_entry", return_value=True):
        yield


async def _start(hass: HomeAssistant) -> str:
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    return result["flow_id"]


async def test_user_flow_creates_an_entry(hass: HomeAssistant, client: MagicMock) -> None:
    result = await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "eBag (jane.doe)"
    assert result["data"] == {
        "email": EMAIL,
        "password": PASSWORD,
        "otp_secret": OTP_SECRET,
        "session_id": "session-new",
    }
    assert result["options"] == {"scan_interval": 120}
    assert result["result"].unique_id == "4242"
    client.constructor.assert_not_called()  # only the flow's own client is used


async def test_credentials_are_normalized_before_use(
    hass: HomeAssistant, client: MagicMock
) -> None:
    with patch("custom_components.ebag.config_flow.Credentials", wraps=Credentials) as creds:
        await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)

    creds.assert_called_once_with(email=EMAIL, password=PASSWORD, otp_secret=OTP_SECRET)


async def test_account_without_two_factor(hass: HomeAssistant, client: MagicMock) -> None:
    user_input = {k: v for k, v in USER_INPUT.items() if k != "otp_secret"}

    result = await hass.config_entries.flow.async_configure(await _start(hass), user_input)

    assert "otp_secret" not in result["data"]


async def test_custom_name(hass: HomeAssistant, client: MagicMock) -> None:
    result = await hass.config_entries.flow.async_configure(
        await _start(hass), {**USER_INPUT, "name": "  Home  "}
    )

    assert result["title"] == "Home"


async def test_two_accounts_can_be_added(hass: HomeAssistant, client: MagicMock) -> None:
    await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)
    client.async_get_profile.return_value = make_profile(user_id=99, email="other@example.com")

    result = await hass.config_entries.flow.async_configure(
        await _start(hass), {**USER_INPUT, "email": "other@example.com"}
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "eBag (other)"
    assert len(hass.config_entries.async_entries(DOMAIN)) == 2


async def test_same_account_cannot_be_added_twice(hass: HomeAssistant, client: MagicMock) -> None:
    await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)

    result = await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"


@pytest.mark.parametrize(
    ("error", "key"),
    [(EbagAuthError("x"), "invalid_auth"), (EbagConnectionError("x"), "cannot_connect")],
)
async def test_sign_in_errors(
    hass: HomeAssistant, client: MagicMock, error: Exception, key: str
) -> None:
    client.async_login.side_effect = error

    result = await hass.config_entries.flow.async_configure(await _start(hass), USER_INPUT)

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": key}


async def test_invalid_secret_is_reported_without_contacting_the_site(
    hass: HomeAssistant, client: MagicMock
) -> None:
    result = await hass.config_entries.flow.async_configure(
        await _start(hass), {**USER_INPUT, "otp_secret": "not base32!"}
    )

    assert result["errors"] == {"otp_secret": "invalid_otp_secret"}
    client.async_login.assert_not_called()


async def test_reauth_updates_the_credentials(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)
    result = await mock_entry.start_reauth_flow(hass)
    assert result["step_id"] == "reauth_confirm"

    result = await hass.config_entries.flow.async_configure(
        result["flow_id"], {"password": "new password", "otp_secret": PASTED_SECRET}
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reauth_successful"
    assert mock_entry.data["password"] == "new password"
    assert mock_entry.data["email"] == EMAIL
    assert mock_entry.data["session_id"] == "session-new"


async def test_reauth_rejects_another_account(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)
    client.async_get_profile.return_value = make_profile(user_id=99)
    result = await mock_entry.start_reauth_flow(hass)

    result = await hass.config_entries.flow.async_configure(result["flow_id"], {"password": "x"})

    assert result["reason"] == "wrong_account"
    assert mock_entry.data["password"] == PASSWORD


async def _submit_options(hass: HomeAssistant, entry: MockConfigEntry, user_input: dict) -> dict:
    result = await hass.config_entries.options.async_init(entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"], {"next_step_id": "settings"}
    )
    return await hass.config_entries.options.async_configure(result["flow_id"], user_input)


async def test_options_change_interval_only(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        result = await _submit_options(hass, mock_entry, {"scan_interval": 600})

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert mock_entry.options == {"scan_interval": 600}
    assert mock_entry.data["password"] == PASSWORD
    client.async_login.assert_not_called()
    reload.assert_not_called()


async def test_options_replace_password_and_secret(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        await _submit_options(
            hass,
            mock_entry,
            {"scan_interval": 300, "password": "new", "otp_secret": "gezdgnbvgy3tqojq"},
        )

    assert mock_entry.data["password"] == "new"
    assert mock_entry.data["otp_secret"] == "GEZDGNBVGY3TQOJQ"
    assert mock_entry.data["session_id"] == "session-new"
    reload.assert_called_once_with(mock_entry.entry_id)


async def test_options_keep_the_secret_when_only_the_password_changes(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)

    with patch("custom_components.ebag.config_flow.Credentials", wraps=Credentials) as creds:
        await _submit_options(hass, mock_entry, {"scan_interval": 300, "password": "new"})

    assert creds.call_args.kwargs["otp_secret"] == OTP_SECRET
    assert mock_entry.data["otp_secret"] == OTP_SECRET


async def test_options_leave_reload_to_the_listener_when_options_change(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)

    with patch.object(hass.config_entries, "async_schedule_reload") as reload:
        await _submit_options(hass, mock_entry, {"scan_interval": 900, "password": "new"})

    assert mock_entry.data["password"] == "new"
    reload.assert_not_called()


@pytest.mark.parametrize(
    ("error", "key"),
    [(EbagAuthError("x"), "invalid_auth"), (EbagConnectionError("x"), "cannot_connect")],
)
async def test_options_sign_in_errors_keep_the_old_credentials(
    hass: HomeAssistant,
    client: MagicMock,
    mock_entry: MockConfigEntry,
    error: Exception,
    key: str,
) -> None:
    mock_entry.add_to_hass(hass)
    client.async_login.side_effect = error

    result = await _submit_options(hass, mock_entry, {"scan_interval": 300, "password": "new"})

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": key}
    assert mock_entry.data["password"] == PASSWORD


async def test_options_invalid_secret(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)

    result = await _submit_options(hass, mock_entry, {"scan_interval": 300, "otp_secret": "!!"})

    assert result["errors"] == {"otp_secret": "invalid_otp_secret"}


async def test_options_reject_another_account(
    hass: HomeAssistant, client: MagicMock, mock_entry: MockConfigEntry
) -> None:
    mock_entry.add_to_hass(hass)
    client.async_get_profile.return_value = make_profile(user_id=99)

    result = await _submit_options(hass, mock_entry, {"scan_interval": 300, "password": "x"})

    assert result["errors"] == {"base": "wrong_account"}
    assert mock_entry.data["password"] == PASSWORD
