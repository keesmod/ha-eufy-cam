"""Constants for Eufy Security Viewer."""

DOMAIN = "eufy_viewer"
CONF_URL = "url"
CONF_TOKEN = "token"
CARD_URL = "/eufy_viewer/eufy-viewer-card.js"
MAX_FRAME_BYTES = 256_000
# The bridge closes a refused viewer with this code when the camera's HomeBase
# already carries its configured number of live cameras. Other codes stay generic.
STATION_LIMIT_CLOSE_CODE = 4013
# The bridge ends every live session at its own cap: the camera's own value
# from live_max_seconds_cameras when that option lists it, battery or not
# (#381), else its configured live_max_seconds_mains for a camera without a
# battery value, else 120 seconds. From bridge 0.8.55 each camera row of the
# state carries that cap as live_max_seconds. HA's relay follows that cap for
# the camera plus a short slack, so a stalled bridge socket still ends here and
# HA never ends a session the bridge still permits.
LIVE_BOUND_DEFAULT_SECONDS = 120
LIVE_BOUND_MAX_SECONDS = 3600
LIVE_RELAY_SLACK_SECONDS = 5
