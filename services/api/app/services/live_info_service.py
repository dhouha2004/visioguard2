from __future__ import annotations

import logging
import os
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

logger = logging.getLogger(__name__)

LIVE_INFO_TIMEOUT_SECONDS = 8.0
OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
TIMEAPI_TIMEZONE_URL = "https://timeapi.io/api/TimeZone/zone"
SUPPORTED_LIVE_INFO_LANGUAGES = {"ar", "fr", "en"}
WEATHER_CODE_DESCRIPTIONS = {
    0: "clear sky",
    1: "mainly clear",
    2: "partly cloudy",
    3: "overcast",
    45: "fog",
    48: "depositing rime fog",
    51: "light drizzle",
    53: "moderate drizzle",
    55: "dense drizzle",
    61: "slight rain",
    63: "moderate rain",
    65: "heavy rain",
    66: "light freezing rain",
    67: "heavy freezing rain",
    71: "slight snow",
    73: "moderate snow",
    75: "heavy snow",
    77: "snow grains",
    80: "slight rain showers",
    81: "moderate rain showers",
    82: "violent rain showers",
    85: "slight snow showers",
    86: "heavy snow showers",
    95: "thunderstorm",
    96: "thunderstorm with slight hail",
    99: "thunderstorm with heavy hail",
}


def normalize_live_info_language(language: str | None) -> str:
    normalized = (language or "").strip().lower().replace("_", "-")
    if not normalized:
        return "en"

    aliases = {
        "ar": "ar",
        "ar-sa": "ar",
        "ar-tn": "ar",
        "arabic": "ar",
        "fr": "fr",
        "fr-fr": "fr",
        "french": "fr",
        "en": "en",
        "en-us": "en",
        "en-gb": "en",
        "english": "en",
    }
    candidate = aliases.get(normalized, normalized.split("-", 1)[0])
    return candidate if candidate in SUPPORTED_LIVE_INFO_LANGUAGES else "en"


def _parse_numeric_value(value: object) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _format_place_name(location: dict[str, object] | None) -> str:
    if not location:
        return "your current area"

    parts: list[str] = []
    for key in ("name", "admin1", "country"):
        value = str(location.get(key) or "").strip()
        if value and value not in parts:
            parts.append(value)

    return ", ".join(parts[:2]) or "your current area"


def _extract_daily_entry(payload: dict[str, Any], index: int) -> dict[str, Any]:
    daily = payload.get("daily") or {}
    time_values = daily.get("time") or []
    if not isinstance(time_values, list) or index >= len(time_values):
        return {}

    def _value(key: str) -> object | None:
        values = daily.get(key) or []
        if not isinstance(values, list) or index >= len(values):
            return None
        return values[index]

    weather_code = _value("weather_code")
    code_number = int(weather_code) if isinstance(weather_code, (int, float)) else None

    return {
        "date": _value("time"),
        "temperature_max_c": _parse_numeric_value(_value("temperature_2m_max")),
        "temperature_min_c": _parse_numeric_value(_value("temperature_2m_min")),
        "apparent_temperature_max_c": _parse_numeric_value(_value("apparent_temperature_max")),
        "apparent_temperature_min_c": _parse_numeric_value(_value("apparent_temperature_min")),
        "precipitation_probability_max": _parse_numeric_value(_value("precipitation_probability_max")),
        "weather_code": code_number,
        "condition": WEATHER_CODE_DESCRIPTIONS.get(code_number),
    }


async def resolve_location(query: str, *, language: str) -> dict[str, Any] | None:
    normalized_query = " ".join((query or "").split()).strip()
    if not normalized_query:
        return None

    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {
        "name": normalized_query,
        "count": 1,
        "language": normalize_live_info_language(language),
        "format": "json",
    }

    async with httpx.AsyncClient(timeout=LIVE_INFO_TIMEOUT_SECONDS, follow_redirects=True) as client:
        response = await client.get(OPEN_METEO_GEOCODING_URL, params=params, headers=headers)
        response.raise_for_status()

    payload = response.json()
    results = payload.get("results") or []
    if not results:
        return None

    location = dict(results[0])
    location["spoken_name"] = _format_place_name(location)
    location["latitude"] = _parse_numeric_value(location.get("latitude"))
    location["longitude"] = _parse_numeric_value(location.get("longitude"))
    return location


async def fetch_weather(latitude: float, longitude: float) -> dict[str, Any]:
    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
        "daily": (
            "weather_code,temperature_2m_max,temperature_2m_min,"
            "apparent_temperature_max,apparent_temperature_min,precipitation_probability_max"
        ),
        "forecast_days": 2,
        "timezone": "auto",
    }

    async with httpx.AsyncClient(timeout=LIVE_INFO_TIMEOUT_SECONDS, follow_redirects=True) as client:
        response = await client.get(OPEN_METEO_FORECAST_URL, params=params, headers=headers)
        response.raise_for_status()

    payload = response.json()
    current = payload.get("current") or payload.get("current_weather") or {}
    weather_code = current.get("weather_code", current.get("weathercode"))
    code_number = int(weather_code) if isinstance(weather_code, (int, float)) else None

    return {
        "timezone": str(payload.get("timezone") or ""),
        "current_weather": {
            "temperature_c": _parse_numeric_value(current.get("temperature_2m", current.get("temperature"))),
            "apparent_temperature_c": _parse_numeric_value(
                current.get("apparent_temperature", current.get("temperature"))
            ),
            "wind_speed_kmh": _parse_numeric_value(
                current.get("wind_speed_10m", current.get("windspeed"))
            ),
            "weather_code": code_number,
            "condition": WEATHER_CODE_DESCRIPTIONS.get(code_number),
        },
        "today_weather": _extract_daily_entry(payload, 0),
        "tomorrow_weather": _extract_daily_entry(payload, 1),
        "source": "Open-Meteo",
    }


async def resolve_timezone_for_coordinates(latitude: float, longitude: float) -> str | None:
    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "current": "temperature_2m",
        "timezone": "auto",
        "forecast_days": 1,
    }

    async with httpx.AsyncClient(timeout=LIVE_INFO_TIMEOUT_SECONDS, follow_redirects=True) as client:
        response = await client.get(OPEN_METEO_FORECAST_URL, params=params, headers=headers)
        response.raise_for_status()

    payload = response.json()
    timezone_name = str(payload.get("timezone") or "").strip()
    return timezone_name or None


def _build_local_time_fallback(timezone_name: str) -> dict[str, Any]:
    current_time = datetime.now(ZoneInfo(timezone_name))
    return {
        "timezone": timezone_name,
        "current_local_time": current_time.isoformat(),
        "formatted_time_24h": current_time.strftime("%H:%M"),
        "formatted_date": current_time.strftime("%Y-%m-%d"),
        "source": "local-zoneinfo",
    }


def _discover_local_timezone_name() -> str | None:
    tzinfo = datetime.now().astimezone().tzinfo
    key = getattr(tzinfo, "key", None)
    if isinstance(key, str) and key.strip():
        return key.strip()

    env_timezone = (os.environ.get("TZ") or "").strip()
    if env_timezone:
        return env_timezone

    return None


async def fetch_time_for_timezone(timezone_name: str) -> dict[str, Any]:
    normalized_timezone = " ".join((timezone_name or "").split()).strip()
    if not normalized_timezone:
        raise ValueError("A valid timezone is required.")

    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {"timeZone": normalized_timezone}

    try:
        async with httpx.AsyncClient(timeout=LIVE_INFO_TIMEOUT_SECONDS, follow_redirects=True) as client:
            response = await client.get(TIMEAPI_TIMEZONE_URL, params=params, headers=headers)
            response.raise_for_status()
    except Exception:
        logger.warning("Time API lookup failed, falling back to local zoneinfo. timezone=%s", normalized_timezone)
        return _build_local_time_fallback(normalized_timezone)

    payload = response.json()
    current_local_time = str(payload.get("currentLocalTime") or "").strip()
    if not current_local_time:
        return _build_local_time_fallback(normalized_timezone)

    current_time = datetime.fromisoformat(current_local_time)
    return {
        "timezone": str(payload.get("timeZone") or normalized_timezone),
        "current_local_time": current_time.isoformat(),
        "formatted_time_24h": current_time.strftime("%H:%M"),
        "formatted_date": current_time.strftime("%Y-%m-%d"),
        "source": "TimeAPI",
    }


async def fetch_local_time_context() -> dict[str, Any]:
    timezone_name = _discover_local_timezone_name()
    if timezone_name:
        try:
            return await fetch_time_for_timezone(timezone_name)
        except ZoneInfoNotFoundError:
            logger.warning("Local timezone could not be resolved via ZoneInfo. timezone=%s", timezone_name)

    current_time = datetime.now().astimezone()
    return {
        "timezone": str(getattr(current_time.tzinfo, "key", "") or current_time.tzname() or "local"),
        "current_local_time": current_time.isoformat(),
        "formatted_time_24h": current_time.strftime("%H:%M"),
        "formatted_date": current_time.strftime("%Y-%m-%d"),
        "source": "local-system-time",
    }

