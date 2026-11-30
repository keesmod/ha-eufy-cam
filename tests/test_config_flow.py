"""UI setup and reauthentication must not wake devices or retain passwords."""

from unittest.mock import patch

import pytest
from homeassistant.config_entries import SOURCE_USER
from homeassistant.data_entry_flow import FlowResultType, InvalidData
from pytest_homeassistant.common import MockConfigEntry

from custom_components.eufy_viewer.api import (
    BridgeAuthError,
    BridgeError,
    BridgeLoginError,
    BridgeState,
)
from custom_components.eufy_viewer.const import DOMAIN

from .conftest import STATE

DATA = {"url": "http://bridge:8080", "token": "x" * 32}


async def test_ui_success_and_duplicate(hass, bridge):
    with patch("custom_components.eufy_viewer.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}
        )
        assert result["type"] is FlowResultType.FORM
        result = await hass.config_entries.flow.async_configure(result["flow_id"], DATA)
        assert result["type"] is FlowResultType.CREATE_ENTRY
        assert result["data"] == DATA
        assert result["result"].unique_id == "bridge-123"
        duplicate = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}, data=DATA
        )
        assert duplicate["reason"] == "already_configured"


@pytest.mark.parametrize(
    ("error", "expected"),
    [(BridgeError(), "cannot_connect"), (BridgeAuthError(), "invalid_auth")],
)
async def test_bridge_errors(hass, bridge, error, expected):
    bridge[0].side_effect = error
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}, data=DATA
    )
    assert result["errors"] == {"base": expected}


async def test_account_verify_captcha(hass, bridge):
    bridge[0].return_value = BridgeState.parse({**STATE, "auth": "unconfigured"})
    bridge[1].side_effect = [
        {"state": "verify"},
        {
            "state": "captcha",
            "captchaId": "challenge",
            "captcha": "data:image/png;base64,AA==",
        },
        {"state": "connected"},
    ]
    with patch("custom_components.eufy_viewer.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}, data=DATA
        )
        assert result["step_id"] == "account"
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"],
            {"username": "test@example.com", "password": "secret", "country": "NL"},
        )
        assert result["step_id"] == "verify"
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {"code": "123456"}
        )
        assert result["step_id"] == "captcha"
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], {"captcha": "abc"}
        )
        assert result["type"] is FlowResultType.CREATE_ENTRY
        assert result["data"] == DATA
        bridge[1].assert_called_with({"captchaId": "challenge", "captcha": "abc"})


# Issue #327: Eufy accepted the account, but no camera was supported. The form
# names that instead of the bridge connection, and a retry can still succeed.
@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (BridgeLoginError("camera_inventory_empty", 409), "no_supported_cameras"),
        (BridgeError(), "cannot_connect"),
    ],
)
async def test_account_login_refusals(hass, bridge, error, expected):
    bridge[0].return_value = BridgeState.parse({**STATE, "auth": "unconfigured"})
    bridge[1].side_effect = [error, {"state": "connected"}]
    account = {"username": "test@example.com", "password": "secret", "country": "NL"}
    with patch("custom_components.eufy_viewer.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}, data=DATA
        )
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], account
        )
        assert result["type"] is FlowResultType.FORM
        assert result["step_id"] == "account"
        assert result["errors"] == {"base": expected}
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], account
        )
        assert result["type"] is FlowResultType.CREATE_ENTRY


# Issue #327: after this refusal the bridge keeps no session, so a code or captcha
# cannot follow. The flow returns to the account step, where a retry succeeds.
@pytest.mark.parametrize(
    ("challenge", "answer"),
    [
        ({"state": "verify"}, {"code": "123456"}),
        (
            {
                "state": "captcha",
                "captchaId": "challenge",
                "captcha": "data:image/png;base64,AA==",
            },
            {"captcha": "abc"},
        ),
    ],
)
async def test_challenge_refusal_returns_to_account(hass, bridge, challenge, answer):
    bridge[0].return_value = BridgeState.parse({**STATE, "auth": "unconfigured"})
    bridge[1].side_effect = [
        challenge,
        BridgeLoginError("camera_inventory_empty", 409),
        {"state": "connected"},
    ]
    account = {"username": "test@example.com", "password": "secret", "country": "NL"}
    with patch("custom_components.eufy_viewer.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}, data=DATA
        )
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], account
        )
        assert result["step_id"] == challenge["state"]
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], answer
        )
        assert result["type"] is FlowResultType.FORM
        assert result["step_id"] == "account"
        assert result["errors"] == {"base": "no_supported_cameras"}
        # The account form after a refusal keeps the two-letter country check.
        with pytest.raises(InvalidData):
            await hass.config_entries.flow.async_configure(
                result["flow_id"], {**account, "country": "NLD"}
            )
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], account
        )
        assert result["type"] is FlowResultType.CREATE_ENTRY
        bridge[1].assert_called_with(account)


# Any other bridge failure keeps the challenge step, whose answer can still succeed.
@pytest.mark.parametrize("state", ["verify", "captcha"])
async def test_challenge_bridge_error_keeps_step(hass, bridge, state):
    bridge[0].return_value = BridgeState.parse({**STATE, "auth": "unconfigured"})
    challenge = {
        "state": state,
        "captchaId": "c",
        "captcha": "data:image/png;base64,AA==",
    }
    answer = {"code": "123456"} if state == "verify" else {"captcha": "abc"}
    bridge[1].side_effect = [challenge, BridgeError(), {"state": "connected"}]
    account = {"username": "test@example.com", "password": "secret", "country": "NL"}
    with patch("custom_components.eufy_viewer.async_setup_entry", return_value=True):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}, data=DATA
        )
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], account
        )
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], answer
        )
        assert result["step_id"] == state
        assert result["errors"] == {"base": "cannot_connect"}
        if state == "captcha":
            # The retry keeps the stored challenge and its image.
            placeholders = result["description_placeholders"]
            assert placeholders["captcha_image"] == challenge["captcha"]
        result = await hass.config_entries.flow.async_configure(
            result["flow_id"], answer
        )
        assert result["type"] is FlowResultType.CREATE_ENTRY
        bridge[1].assert_called_with(
            {"verifyCode": "123456"}
            if state == "verify"
            else {"captchaId": "c", "captcha": "abc"}
        )


async def test_reconfigure_identity(hass, bridge):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="other-bridge", data=DATA)
    entry.add_to_hass(hass)
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": "reconfigure", "entry_id": entry.entry_id}
    )
    result = await hass.config_entries.flow.async_configure(result["flow_id"], DATA)
    assert result["reason"] == "wrong_bridge"


async def test_reauth_success(hass, bridge):
    entry = MockConfigEntry(domain=DOMAIN, unique_id="bridge-123", data=DATA)
    entry.add_to_hass(hass)
    with patch(
        "homeassistant.config_entries.ConfigEntries.async_reload", return_value=True
    ):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": "reauth", "entry_id": entry.entry_id}, data=DATA
        )
        result = await hass.config_entries.flow.async_configure(result["flow_id"], DATA)
        assert result["reason"] == "reauth_successful"
