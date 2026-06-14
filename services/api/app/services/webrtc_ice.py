import asyncio
import logging
from typing import Any

from app.core.config import Settings, get_settings

try:
    from twilio.rest import Client
except ImportError:  # pragma: no cover - exercised only when dependency is missing.
    Client = None

logger = logging.getLogger(__name__)

DEFAULT_ICE_TRANSPORT_POLICY = "all"
FALLBACK_ICE_SERVERS = [{"urls": ["stun:stun.l.google.com:19302"]}]


def _normalize_ice_server(value: object) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None

    urls_value = value.get("urls") or value.get("url") or value.get("uri")
    normalized_urls = (
        urls_value
        if isinstance(urls_value, list)
        else [urls_value]
        if isinstance(urls_value, str)
        else []
    )
    urls = [url.strip() for url in normalized_urls if isinstance(url, str) and url.strip()]

    if not urls:
        return None

    normalized: dict[str, Any] = {
        "urls": urls,
    }

    username = value.get("username") or value.get("userName") or value.get("user_name")
    credential = value.get("credential") or value.get("password") or value.get("passwd")
    credential_type = value.get("credentialType") or value.get("credential_type")

    if isinstance(username, str) and username.strip():
        normalized["username"] = username

    if isinstance(credential, str) and credential.strip():
        normalized["credential"] = credential

    if isinstance(credential_type, str) and credential_type.strip():
        normalized["credentialType"] = credential_type

    return normalized


def _normalize_ice_servers(value: object) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []

    normalized = [_normalize_ice_server(server) for server in value]
    return [server for server in normalized if server is not None]


def has_turn_server(ice_servers: list[dict[str, Any]]) -> bool:
    for server in ice_servers:
        urls = server.get("urls")
        normalized = urls if isinstance(urls, list) else [urls] if isinstance(urls, str) else []
        if any(isinstance(url, str) and url.lower().startswith(("turn:", "turns:")) for url in normalized):
            return True
    return False


def build_fallback_ice_servers(settings: Settings | None = None) -> list[dict[str, Any]]:
    active_settings = settings or get_settings()
    configured = _normalize_ice_servers(active_settings.webrtc_ice_servers)
    if configured:
        return configured

    return [dict(server) for server in FALLBACK_ICE_SERVERS]


def _build_twilio_client(settings: Settings):
    if Client is None:
        raise RuntimeError("The Twilio Python helper library is not installed.")

    if not settings.TWILIO_ACCOUNT_SID or not settings.TWILIO_AUTH_TOKEN:
        raise RuntimeError("Twilio Network Traversal credentials are not configured.")

    return Client(settings.TWILIO_ACCOUNT_SID, settings.TWILIO_AUTH_TOKEN)


def _fetch_twilio_ice_servers(settings: Settings) -> list[dict[str, Any]]:
    client = _build_twilio_client(settings)
    token = client.tokens.create(ttl=settings.TWILIO_NTS_TTL_SECONDS)
    ice_servers = _normalize_ice_servers(getattr(token, "ice_servers", None))

    if not ice_servers:
        raise RuntimeError("Twilio did not return any ICE servers.")

    return ice_servers


async def get_webrtc_call_config(settings: Settings | None = None) -> dict[str, Any]:
    active_settings = settings or get_settings()

    try:
        ice_servers = _normalize_ice_servers(
            await asyncio.to_thread(_fetch_twilio_ice_servers, active_settings)
        )
        logger.info(
            "Loaded Twilio ICE configuration: server_count=%s has_turn=%s ttl=%s",
            len(ice_servers),
            has_turn_server(ice_servers),
            active_settings.TWILIO_NTS_TTL_SECONDS,
        )
    except Exception as exc:
        ice_servers = build_fallback_ice_servers(active_settings)
        logger.warning(
            "Falling back to static ICE configuration: error_type=%s error=%s server_count=%s has_turn=%s",
            type(exc).__name__,
            str(exc),
            len(ice_servers),
            has_turn_server(ice_servers),
        )

    return {
        "ice_servers": ice_servers,
        "ice_transport_policy": DEFAULT_ICE_TRANSPORT_POLICY,
    }
