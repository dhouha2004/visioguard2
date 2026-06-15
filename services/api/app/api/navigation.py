import asyncio
import html
import logging
import math
import re
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import get_current_user_id
from app.models.models import (
    ALERT_STATUS_RESOLVED,
    AssistantPairing,
    BLIND_ROLES,
    EmergencyAlert,
    Location,
    User,
)
from app.schemas.schemas import (
    LocationUpdateRequest,
    LocationUpdateResponse,
    NavigationDangerAlertRequest,
    NavigationDangerAlertResponse,
    RouteCoordinate,
    RouteRequest,
    RouteResponse,
    RouteStep,
)
from app.services.assistant_alerts import dispatch_assistant_alert

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/navigation", tags=["navigation"])

DEFAULT_OSRM_BASE = "https://router.project-osrm.org"
NOMINATIM_BASE = "https://nominatim.openstreetmap.org"
MAPBOX_DIRECTIONS_BASE = "https://api.mapbox.com/directions/v5/mapbox"
MAPBOX_GEOCODING_BASE = "https://api.mapbox.com/search/geocode/v6/forward"
ROUTE_PROVIDER_RETRY_ATTEMPTS = 2
ROUTE_PROVIDER_RETRYABLE_STATUS_CODES = {408, 425, 429, 500, 502, 503, 504}
ROUTE_PROVIDER_RETRY_DELAY_SECONDS = 0.35


class RouteProviderError(RuntimeError):
    def __init__(self, provider: str, detail: str, *, not_found: bool = False) -> None:
        super().__init__(detail)
        self.provider = provider
        self.detail = detail
        self.not_found = not_found


def _safe_float(value: object) -> float | None:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def _is_configured_secret(value: str | None) -> bool:
    normalized = (value or "").strip()
    return bool(normalized) and not normalized.upper().startswith("PLACEHOLDER")


def _normalize_language(value: str | None) -> str:
    normalized = (value or "en").strip().lower()
    return normalized if normalized in {"fr", "en", "ar"} else "en"


def _normalize_travel_mode(value: str | None) -> str:
    return "walking" if (value or "").strip().lower() == "walking" else "driving"


def _route_provider_chain() -> list[str]:
    settings = get_settings()
    configured = settings.NAVIGATION_PROVIDER

    if configured == "mapbox":
        return ["mapbox", "osrm"] if _is_configured_secret(settings.MAPBOX_ACCESS_TOKEN) else ["osrm"]
    if configured == "osrm":
        return ["osrm"]

    providers: list[str] = []
    if _is_configured_secret(settings.MAPBOX_ACCESS_TOKEN):
        providers.append("mapbox")
    providers.append("osrm")
    return providers


async def _load_navigation_alert_user(db: AsyncSession, user_id: UUID) -> User:
    result = await db.execute(
        select(User)
        .options(selectinload(User.settings))
        .where(User.id == user_id)
    )
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.role not in BLIND_ROLES:
        raise HTTPException(
            status_code=403,
            detail="Only blind or low-vision users can send navigation danger alerts",
        )
    return user


async def _update_open_navigation_alert_locations(
    db: AsyncSession,
    *,
    blind_user_id: UUID,
    latitude: float,
    longitude: float,
    accuracy: float | None,
) -> None:
    result = await db.execute(
        select(EmergencyAlert).where(
            EmergencyAlert.blind_user_id == blind_user_id,
            EmergencyAlert.alert_type.like("navigation_%"),
            EmergencyAlert.session_id.is_(None),
            EmergencyAlert.dismissed_at.is_(None),
            EmergencyAlert.status != ALERT_STATUS_RESOLVED,
        )
    )

    updated = False
    for alert in result.scalars().all():
        alert.latitude = latitude
        alert.longitude = longitude
        alert.accuracy = accuracy
        updated = True

    if updated:
        await db.flush()


def _normalize_hazard_type(value: str | None) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "_", (value or "").strip().lower()).strip("_")
    return normalized or "danger"


def _build_navigation_alert_title(user_name: str, hazard_type: str) -> str:
    if hazard_type == "fire":
        return f"Fire danger for {user_name}"
    if hazard_type == "vehicle":
        return f"Vehicle danger for {user_name}"
    return f"Navigation danger for {user_name}"


def _build_navigation_alert_body(message: str) -> str:
    compact = " ".join((message or "").split()).strip()
    if not compact:
        return "Immediate navigation danger detected in VisioGuard."
    if len(compact) <= 180:
        return compact
    return f"{compact[:177].rstrip()}..."


def _normalize_base_url(value: str | None, fallback: str) -> str:
    normalized = (value or "").strip().rstrip("/")
    return normalized or fallback


async def _get_with_retry(
    client: httpx.AsyncClient,
    url: str,
    *,
    provider: str,
    action: str,
    params: dict[str, object] | None = None,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    last_error: Exception | None = None

    for attempt in range(ROUTE_PROVIDER_RETRY_ATTEMPTS):
        try:
            response = await client.get(url, params=params, headers=headers)
            response.raise_for_status()
            return response
        except httpx.TimeoutException as error:
            last_error = error
            logger.warning(
                "Navigation provider request timed out. provider=%s action=%s attempt=%s",
                provider,
                action,
                attempt + 1,
            )
        except httpx.HTTPStatusError as error:
            last_error = error
            status_code = error.response.status_code
            logger.warning(
                "Navigation provider HTTP status. provider=%s action=%s attempt=%s status=%s",
                provider,
                action,
                attempt + 1,
                status_code,
            )
            if status_code not in ROUTE_PROVIDER_RETRYABLE_STATUS_CODES:
                raise
        except httpx.HTTPError as error:
            last_error = error
            logger.warning(
                "Navigation provider request failed. provider=%s action=%s attempt=%s detail=%s",
                provider,
                action,
                attempt + 1,
                error,
            )

        if attempt < ROUTE_PROVIDER_RETRY_ATTEMPTS - 1:
            await asyncio.sleep(ROUTE_PROVIDER_RETRY_DELAY_SECONDS * (attempt + 1))

    if last_error is not None:
        raise last_error

    raise RouteProviderError(provider, f"{action} failed")


def _bearing(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate bearing from point1 to point2 in degrees (0=N, 90=E, 180=S, 270=W)."""
    lat1_r, lat2_r = math.radians(lat1), math.radians(lat2)
    d_lng = math.radians(lng2 - lng1)
    x = math.sin(d_lng) * math.cos(lat2_r)
    y = math.cos(lat1_r) * math.sin(lat2_r) - math.sin(lat1_r) * math.cos(lat2_r) * math.cos(d_lng)
    bearing = math.degrees(math.atan2(x, y))
    return (bearing + 360) % 360


def _turn_direction(user_heading: float, target_bearing: float, language: str) -> str:
    """Compute human-readable turn direction based on heading vs target bearing."""
    diff = (target_bearing - user_heading + 360) % 360

    labels = {
        "fr": {
            "straight": "Continuez tout droit",
            "slight_right": "Legerement a droite",
            "right": "Tournez a droite maintenant",
            "sharp_right": "Virage serre a droite",
            "uturn": "Faites demi-tour",
            "sharp_left": "Virage serre a gauche",
            "left": "Tournez a gauche maintenant",
            "slight_left": "Legerement a gauche",
        },
        "en": {
            "straight": "Continue straight",
            "slight_right": "Slight right",
            "right": "Turn right now",
            "sharp_right": "Sharp right turn",
            "uturn": "Make a U-turn",
            "sharp_left": "Sharp left turn",
            "left": "Turn left now",
            "slight_left": "Slight left",
        },
        "ar": {
            "straight": "استمر إلى الأمام",
            "slight_right": "انحرف يميناً قليلاً",
            "right": "انعطف يميناً الآن",
            "sharp_right": "انعطاف حاد يميناً",
            "uturn": "استدر للخلف",
            "sharp_left": "انعطاف حاد يساراً",
            "left": "انعطف يساراً الآن",
            "slight_left": "انحرف يساراً قليلاً",
        },
    }

    localized = labels.get(language, labels["en"])

    if diff < 20 or diff > 340:
        return localized["straight"]
    if diff < 60:
        return localized["slight_right"]
    if diff < 150:
        return localized["right"]
    if diff < 170:
        return localized["sharp_right"]
    if diff < 190:
        return localized["uturn"]
    if diff < 210:
        return localized["sharp_left"]
    if diff < 300:
        return localized["left"]
    return localized["slight_left"]


def _strip_html_instruction(value: str | None) -> str:
    stripped = re.sub(r"<[^>]+>", " ", value or "")
    normalized = html.unescape(stripped)
    return re.sub(r"\s+", " ", normalized).strip()


def _coordinates_from_geojson(raw_coordinates: object) -> list[RouteCoordinate]:
    coordinates: list[RouteCoordinate] = []
    if not isinstance(raw_coordinates, list):
        return coordinates

    for item in raw_coordinates:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        lng = _safe_float(item[0])
        lat = _safe_float(item[1])
        if lat is None or lng is None:
            continue
        coordinates.append(RouteCoordinate(lat=lat, lng=lng))

    return coordinates


def _dedupe_coordinates(points: list[RouteCoordinate]) -> list[RouteCoordinate]:
    deduped: list[RouteCoordinate] = []
    for point in points:
        if deduped and math.isclose(deduped[-1].lat, point.lat) and math.isclose(deduped[-1].lng, point.lng):
            continue
        deduped.append(point)
    return deduped


def _same_coordinate(left: RouteCoordinate, right: RouteCoordinate, *, tolerance: float = 1e-6) -> bool:
    return math.isclose(left.lat, right.lat, abs_tol=tolerance) and math.isclose(
        left.lng, right.lng, abs_tol=tolerance
    )


def _ensure_geometry(
    geometry: list[RouteCoordinate],
    *,
    steps: list[RouteStep],
    origin_lat: float,
    origin_lng: float,
    dest_lat: float,
    dest_lng: float,
) -> list[RouteCoordinate]:
    fallback_geometry = [RouteCoordinate(lat=origin_lat, lng=origin_lng)]
    fallback_geometry.extend(RouteCoordinate(lat=step.lat, lng=step.lng) for step in steps)
    fallback_geometry.append(RouteCoordinate(lat=dest_lat, lng=dest_lng))
    if not geometry:
        return _dedupe_coordinates(fallback_geometry)

    normalized_geometry = _dedupe_coordinates(geometry)
    origin = RouteCoordinate(lat=origin_lat, lng=origin_lng)
    destination = RouteCoordinate(lat=dest_lat, lng=dest_lng)

    if not normalized_geometry or not _same_coordinate(normalized_geometry[0], origin):
        normalized_geometry.insert(0, origin)
    if not normalized_geometry or not _same_coordinate(normalized_geometry[-1], destination):
        normalized_geometry.append(destination)

    return _dedupe_coordinates(normalized_geometry)


def _finalize_steps(steps: list[RouteStep], *, dest_lat: float, dest_lng: float) -> list[RouteStep]:
    filtered_steps = [step for step in steps if step.maneuver_type != "arrive"]
    filtered_steps.append(
        RouteStep(
            instruction="",
            lat=dest_lat,
            lng=dest_lng,
            distance=0.0,
            duration=0.0,
            maneuver_type="arrive",
            modifier="straight",
            bearing_after=0.0,
        )
    )
    return filtered_steps


def _normalize_route_modifier(modifier: str | None, instruction: str) -> str:
    normalized = " ".join(part for part in [(modifier or ""), instruction] if part).lower()
    normalized = normalized.replace("-", " ").replace("_", " ")

    if "u turn" in normalized or "uturn" in normalized:
        return "uturn"
    if "sharp right" in normalized or "hard right" in normalized:
        return "sharp right"
    if "sharp left" in normalized or "hard left" in normalized:
        return "sharp left"
    if "slight right" in normalized or "bear right" in normalized:
        return "slight right"
    if "slight left" in normalized or "bear left" in normalized:
        return "slight left"
    if "right" in normalized:
        return "right"
    if "left" in normalized:
        return "left"
    if "straight" in normalized or "continue" in normalized or "head" in normalized:
        return "straight"
    return "straight"


def _normalize_route_maneuver_type(maneuver: str | None, instruction: str, index: int) -> str:
    normalized = (maneuver or "").strip().lower().replace("-", " ").replace("_", " ")
    instruction_lower = instruction.lower()

    if index == 0 and not normalized:
        return "depart"
    if "arrive" in normalized or "destination" in instruction_lower:
        return "arrive"
    if "roundabout" in normalized:
        return "roundabout"
    if "rotary" in normalized:
        return "roundabout"
    if "ramp" in normalized:
        return "ramp"
    if "fork" in normalized:
        return "fork"
    if "merge" in normalized:
        return "merge"
    if "notification" in normalized:
        return "notification"
    if "new name" in normalized:
        return "new name"
    if "uturn" in normalized or "u turn" in normalized:
        return "uturn"
    if "turn" in normalized or "end of road" in normalized:
        return "turn"
    if "continue" in instruction_lower or "head" in instruction_lower or "straight" in instruction_lower:
        return "continue" if index > 0 else "depart"
    return normalized or ("depart" if index == 0 else "continue")


def _build_guidance_steps(
    raw_steps: object,
    *,
    instruction_resolver: Callable[[dict[str, object], dict[str, object]], str],
) -> list[RouteStep]:
    steps: list[RouteStep] = []
    if not isinstance(raw_steps, list):
        return steps

    for index, raw_step in enumerate(raw_steps):
        if not isinstance(raw_step, dict):
            continue

        maneuver = raw_step.get("maneuver") or {}
        if not isinstance(maneuver, dict):
            continue

        location = maneuver.get("location") or []
        if not isinstance(location, list) or len(location) < 2:
            continue

        lat = _safe_float(location[1])
        lng = _safe_float(location[0])
        if lat is None or lng is None:
            continue

        instruction = _strip_html_instruction(instruction_resolver(raw_step, maneuver))
        raw_maneuver_type = str(maneuver.get("type") or "")
        raw_modifier = str(maneuver.get("modifier") or "")

        steps.append(
            RouteStep(
                instruction=instruction,
                lat=lat,
                lng=lng,
                distance=round(_safe_float(raw_step.get("distance")) or 0.0, 1),
                duration=round(_safe_float(raw_step.get("duration")) or 0.0, 1),
                maneuver_type=_normalize_route_maneuver_type(raw_maneuver_type, instruction, index),
                modifier=_normalize_route_modifier(raw_modifier, instruction),
                bearing_after=round(_safe_float(maneuver.get("bearing_after")) or 0.0, 2),
            )
        )

    return steps


async def _geocode_with_nominatim(
    client: httpx.AsyncClient, destination: str
) -> tuple[float, float, str]:
    response = await _get_with_retry(
        client,
        f"{NOMINATIM_BASE}/search",
        provider="osrm",
        action="geocode",
        params={"format": "json", "q": destination, "limit": 1},
        headers={"User-Agent": "VisioGuard/1.0"},
    )
    results = response.json()
    if not results:
        raise RouteProviderError("osrm", "Destination not found", not_found=True)

    latitude = _safe_float(results[0].get("lat"))
    longitude = _safe_float(results[0].get("lon"))
    if latitude is None or longitude is None:
        raise RouteProviderError("osrm", "Destination coordinates were invalid", not_found=True)

    destination_label = str(results[0].get("display_name") or destination)
    return latitude, longitude, destination_label


async def _geocode_with_mapbox(
    client: httpx.AsyncClient, destination: str, language: str
) -> tuple[float, float, str]:
    settings = get_settings()
    response = await _get_with_retry(
        client,
        MAPBOX_GEOCODING_BASE,
        provider="mapbox",
        action="geocode",
        params={
            "q": destination,
            "language": language,
            "limit": 1,
            "access_token": settings.MAPBOX_ACCESS_TOKEN,
        },
    )
    data = response.json()
    features = data.get("features") or []
    if not features:
        raise RouteProviderError("mapbox", "Destination not found", not_found=True)

    feature = features[0]
    coordinates = feature.get("geometry", {}).get("coordinates") or []
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        raise RouteProviderError("mapbox", "Destination coordinates were invalid", not_found=True)

    latitude = _safe_float(coordinates[1])
    longitude = _safe_float(coordinates[0])
    if latitude is None or longitude is None:
        raise RouteProviderError("mapbox", "Destination coordinates were invalid", not_found=True)

    properties = feature.get("properties") or {}
    destination_label = (
        properties.get("full_address")
        or feature.get("place_formatted")
        or feature.get("name")
        or destination
    )
    return latitude, longitude, str(destination_label)


async def _resolve_destination_coordinates(
    client: httpx.AsyncClient,
    body: RouteRequest,
    *,
    provider: str,
    language: str,
) -> tuple[float, float, str | None]:
    if (body.dest_lat is None) != (body.dest_lng is None):
        raise RouteProviderError(provider, "Destination coordinates required", not_found=True)

    if body.dest_lat is not None and body.dest_lng is not None:
        return float(body.dest_lat), float(body.dest_lng), body.destination

    if not body.destination:
        raise RouteProviderError(provider, "Destination coordinates required", not_found=True)

    if provider == "mapbox" and _is_configured_secret(get_settings().MAPBOX_ACCESS_TOKEN):
        return await _geocode_with_mapbox(client, body.destination, language)

    latitude, longitude, destination_label = await _geocode_with_nominatim(client, body.destination)
    return latitude, longitude, destination_label


async def _fetch_mapbox_route(client: httpx.AsyncClient, body: RouteRequest) -> RouteResponse:
    settings = get_settings()
    if not _is_configured_secret(settings.MAPBOX_ACCESS_TOKEN):
        raise RouteProviderError("mapbox", "Mapbox access token is not configured")

    language = _normalize_language(body.language)
    travel_mode = _normalize_travel_mode(body.travel_mode)
    dest_lat, dest_lng, destination_label = await _resolve_destination_coordinates(
        client,
        body,
        provider="mapbox",
        language=language,
    )
    profile = "walking" if travel_mode == "walking" else "driving"

    response = await _get_with_retry(
        client,
        f"{MAPBOX_DIRECTIONS_BASE}/{profile}/{body.origin_lng},{body.origin_lat};{dest_lng},{dest_lat}",
        provider="mapbox",
        action="route",
        params={
            "steps": "true",
            "overview": "full",
            "geometries": "geojson",
            "language": language,
            "access_token": settings.MAPBOX_ACCESS_TOKEN,
        },
    )
    data = response.json()
    routes = data.get("routes") or []
    if not routes:
        raise RouteProviderError("mapbox", "No route found", not_found=True)

    route = routes[0]
    legs = route.get("legs") or []
    if not legs:
        raise RouteProviderError("mapbox", "No route legs returned", not_found=True)

    leg = legs[0]
    steps = _build_guidance_steps(
        leg.get("steps"),
        instruction_resolver=lambda raw_step, maneuver: str(
            maneuver.get("instruction") or raw_step.get("name") or ""
        ),
    )
    geometry = _coordinates_from_geojson((route.get("geometry") or {}).get("coordinates"))
    finalized_steps = _finalize_steps(steps, dest_lat=dest_lat, dest_lng=dest_lng)

    return RouteResponse(
        steps=finalized_steps,
        total_distance=round(_safe_float(route.get("distance")) or 0.0, 1),
        total_duration=round(_safe_float(route.get("duration")) or 0.0, 1),
        dest_lat=dest_lat,
        dest_lng=dest_lng,
        provider="mapbox",
        geometry=_ensure_geometry(
            geometry,
            steps=finalized_steps,
            origin_lat=body.origin_lat,
            origin_lng=body.origin_lng,
            dest_lat=dest_lat,
            dest_lng=dest_lng,
        ),
        destination_label=destination_label,
    )


async def _fetch_osrm_route(client: httpx.AsyncClient, body: RouteRequest) -> RouteResponse:
    travel_mode = _normalize_travel_mode(body.travel_mode)
    dest_lat, dest_lng, destination_label = await _resolve_destination_coordinates(
        client,
        body,
        provider="osrm",
        language="en",
    )
    profile = "foot" if travel_mode == "walking" else "driving"
    osrm_base_url = _normalize_base_url(get_settings().NAVIGATION_OSRM_BASE_URL, DEFAULT_OSRM_BASE)

    response = await _get_with_retry(
        client,
        f"{osrm_base_url}/route/v1/{profile}/{body.origin_lng},{body.origin_lat};{dest_lng},{dest_lat}",
        provider="osrm",
        action="route",
        params={
            "steps": "true",
            "overview": "full",
            "annotations": "false",
            "geometries": "geojson",
        },
    )
    data = response.json()
    if data.get("code") not in {None, "Ok"}:
        raise RouteProviderError("osrm", str(data.get("message") or "OSRM routing failed"))

    routes = data.get("routes") or []
    if not routes:
        raise RouteProviderError("osrm", "No route found", not_found=True)

    route = routes[0]
    legs = route.get("legs") or []
    if not legs:
        raise RouteProviderError("osrm", "No route legs returned", not_found=True)

    leg = legs[0]
    steps = _build_guidance_steps(
        leg.get("steps"),
        instruction_resolver=lambda raw_step, maneuver: str(
            maneuver.get("instruction") or raw_step.get("name") or ""
        ),
    )
    geometry = _coordinates_from_geojson((route.get("geometry") or {}).get("coordinates"))
    finalized_steps = _finalize_steps(steps, dest_lat=dest_lat, dest_lng=dest_lng)

    return RouteResponse(
        steps=finalized_steps,
        total_distance=round(_safe_float(route.get("distance")) or 0.0, 1),
        total_duration=round(_safe_float(route.get("duration")) or 0.0, 1),
        dest_lat=dest_lat,
        dest_lng=dest_lng,
        provider="osrm",
        geometry=_ensure_geometry(
            geometry,
            steps=finalized_steps,
            origin_lat=body.origin_lat,
            origin_lng=body.origin_lng,
            dest_lat=dest_lat,
            dest_lng=dest_lng,
        ),
        destination_label=destination_label,
    )


@router.post("/route", response_model=RouteResponse)
async def calculate_route(
    body: RouteRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Calculate a navigation route with provider fallback and normalized guidance steps."""
    del user_id

    provider_chain = _route_provider_chain()
    last_error: RouteProviderError | None = None

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=5.0)) as client:
            for provider in provider_chain:
                try:
                    if provider == "mapbox":
                        return await _fetch_mapbox_route(client, body)
                    return await _fetch_osrm_route(client, body)
                except RouteProviderError as error:
                    last_error = error
                    logger.warning(
                        "Navigation provider failed. provider=%s reason=%s",
                        error.provider,
                        error.detail,
                    )
                except httpx.TimeoutException:
                    last_error = RouteProviderError(provider, "Navigation request timed out")
                    logger.warning("Navigation provider timed out. provider=%s", provider)
                except httpx.HTTPStatusError as error:
                    detail = f"{provider} routing request failed with status {error.response.status_code}"
                    last_error = RouteProviderError(provider, detail)
                    logger.warning("Navigation HTTP status error. provider=%s detail=%s", provider, detail)
                except httpx.HTTPError as error:
                    last_error = RouteProviderError(provider, str(error))
                    logger.warning("Navigation network error. provider=%s detail=%s", provider, error)

        if last_error is not None:
            status_code = 404 if last_error.not_found else 503
            raise HTTPException(status_code=status_code, detail=last_error.detail)

        raise HTTPException(status_code=500, detail="Route calculation failed")
    except HTTPException:
        raise
    except Exception as error:
        logger.error("Route calculation failed: %s", error)
        raise HTTPException(status_code=500, detail="Route calculation failed")


@router.post("/danger-alert", response_model=NavigationDangerAlertResponse)
async def create_navigation_danger_alert(
    body: NavigationDangerAlertRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    user = await _load_navigation_alert_user(db, uid)

    hazard_type = _normalize_hazard_type(body.hazard_type)
    alert_type = f"navigation_{hazard_type}"
    dispatch = await dispatch_assistant_alert(
        db,
        blind_user_id=user.id,
        alert_type=alert_type,
        risk_level=body.risk_level,
        message=body.message.strip(),
        trigger_source=body.trigger_source,
        accuracy=body.accuracy,
        dedupe_window=timedelta(seconds=90),
        latitude=body.latitude,
        longitude=body.longitude,
        notification_type="navigation_alert",
        push_body=_build_navigation_alert_body(body.message),
        push_title=_build_navigation_alert_title(user.full_name, hazard_type),
    )

    return NavigationDangerAlertResponse(
        alert_id=dispatch.alert.id if dispatch.alert else None,
        assistant_alert_sent=dispatch.assistant_alert_sent,
        assistant_delivery_state=dispatch.assistant_delivery_state,
        created=dispatch.created,
        paired_assistant_count=dispatch.paired_assistant_count,
        push_notified=dispatch.push_notified,
        suppressed=dispatch.suppressed,
        websocket_notified=dispatch.websocket_notified,
    )


@router.post("/location", response_model=LocationUpdateResponse)
async def update_location(
    body: LocationUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Update user location and broadcast to paired assistant via WebSocket.
    Returns turn guidance if route step info is provided.
    """
    uid = UUID(user_id)

    # Save location (TTL 1 hour for navigation)
    location_record = Location(
        user_id=uid,
        latitude=body.latitude,
        longitude=body.longitude,
        accuracy=body.accuracy,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    db.add(location_record)
    await db.flush()

    await _update_open_navigation_alert_locations(
        db,
        blind_user_id=uid,
        latitude=body.latitude,
        longitude=body.longitude,
        accuracy=body.accuracy,
    )

    guidance = None
    if body.heading is not None and body.step_lat is not None and body.step_lng is not None:
        target_bearing = _bearing(body.latitude, body.longitude, body.step_lat, body.step_lng)
        guidance = _turn_direction(body.heading, target_bearing, body.language or "en")

    result = await db.execute(
        select(AssistantPairing).where(
            AssistantPairing.blind_user_id == uid,
            AssistantPairing.status == "active",
        )
        .order_by(AssistantPairing.accepted_at.desc(), AssistantPairing.created_at.desc())
        .limit(1)
    )
    pairing = result.scalar_one_or_none()

    if pairing and pairing.assistant_user_id:
        try:
            from app.api.websocket import broadcast_to_user

            await broadcast_to_user(
                str(pairing.assistant_user_id),
                {
                    "type": "location.update",
                    "user_id": user_id,
                    "latitude": body.latitude,
                    "longitude": body.longitude,
                    "heading": body.heading,
                    "accuracy": body.accuracy,
                    "guidance": guidance,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                },
            )
        except Exception as error:
            logger.warning("Failed to broadcast location: %s", error)

    return LocationUpdateResponse(
        guidance=guidance,
        latitude=body.latitude,
        longitude=body.longitude,
    )
