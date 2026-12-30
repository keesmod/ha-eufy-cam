"""Read-only, on-demand timestamps for dashboards. No event replay or polling."""

from __future__ import annotations

import asyncio

import probatio as vol
from aiohttp import web
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import (
    HomeAssistantError,
    ServiceValidationError,
    Unauthorized,
)
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from .api import BridgeError
from .const import DOMAIN
from .recordings import RecordingReader

SCHEMA = vol.Schema(
    {
        vol.Required("entity_id"): vol.All(
            cv.entities_domain("camera"), vol.Length(min=1, max=100)
        ),
        vol.Optional("date"): cv.date,
    }
)


@callback
def async_register_history(hass: HomeAssistant) -> None:
    """Register once for all entries, including calls from HA automations."""

    async def get_history(call: ServiceCall) -> ServiceResponse:
        user = None
        if call.context.user_id is not None:
            user = await hass.auth.async_get_user(call.context.user_id)
            if user is None or not user.is_active:
                raise Unauthorized(context=call.context)
        day = call.data.get("date", dt_util.now().date())
        entities = list(dict.fromkeys(call.data["entity_id"]))
        try:
            async with asyncio.timeout(60):
                return await RecordingReader(hass, user).prepare(
                    entities, date=day.isoformat(), summary="history"
                )
        except web.HTTPForbidden as err:
            raise Unauthorized(context=call.context) from err
        except web.HTTPTooManyRequests as err:
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key="history_rate_limit"
            ) from err
        except (web.HTTPException, BridgeError, TimeoutError) as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="history_unavailable"
            ) from err

    hass.services.async_register(
        DOMAIN,
        "get_detection_history",
        get_history,
        schema=SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
