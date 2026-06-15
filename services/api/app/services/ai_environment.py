import asyncio
import contextlib
import json
import logging
import re
import unicodedata
from io import BytesIO
from typing import Any, Literal

from PIL import Image

from app.core.config import get_settings
from app.services.ai_hazard import hazard_service
from app.services.ai_scene import scene_service

try:
    from google import genai
    from google.genai import types as gemini_types
except Exception:  # pragma: no cover - optional dependency in some environments
    genai = None
    gemini_types = None

logger = logging.getLogger(__name__)

EnvironmentLanguage = Literal["fr", "en", "ar"]
EnvironmentProfile = Literal["blind", "low_vision"]
EnvironmentAnalysisMode = Literal["standard", "realtime"]

ENVIRONMENT_ANALYSIS_CONFIG: dict[EnvironmentAnalysisMode, dict[str, Any]] = {
    "standard": {
        "gemini_max_side": 960,
        "gemini_quality": 68,
        "local_max_side": 960,
        "models": (
            "gemini-2.5-flash-lite",
            "gemini-2.5-flash",
        ),
        "timeout_seconds": 2.8,
    },
    "realtime": {
        "gemini_max_side": 640,
        "gemini_quality": 52,
        "local_max_side": 640,
        "models": ("gemini-2.5-flash-lite",),
        "timeout_seconds": 1.8,
        "safe_local_hold_seconds": 0.65,
    },
}

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


def _normalize_language(value: str | None) -> EnvironmentLanguage:
    normalized = (value or "fr").strip().lower()
    if normalized == "en":
        return "en"
    if normalized == "ar":
        return "ar"
    return "fr"


def _normalize_profile(value: str | None) -> EnvironmentProfile:
    normalized = (value or "blind").strip().lower()
    if normalized == "low_vision":
        return "low_vision"
    return "blind"


def _normalize_analysis_mode(value: str | None) -> EnvironmentAnalysisMode:
    normalized = (value or "standard").strip().lower()
    if normalized in {"fast", "navigation", "realtime"}:
        return "realtime"
    return "standard"


def _extract_gemini_response_text(response: Any) -> str:
    text_value = getattr(response, "text", None)
    if isinstance(text_value, str) and text_value.strip():
        return text_value

    for candidate in getattr(response, "candidates", []) or []:
        content = getattr(candidate, "content", None)
        if content is None:
            continue

        text_parts: list[str] = []
        for part in getattr(content, "parts", []) or []:
            part_text = getattr(part, "text", None)
            if isinstance(part_text, str) and part_text.strip():
                text_parts.append(part_text.strip())

        if text_parts:
            return " ".join(text_parts)

    return ""


def _extract_json_object(value: str) -> str | None:
    normalized = (value or "").strip()
    if not normalized:
        return None

    if normalized.startswith("{") and normalized.endswith("}"):
        return normalized

    start_index = normalized.find("{")
    if start_index < 0:
        return None

    depth = 0
    for index in range(start_index, len(normalized)):
        character = normalized[index]
        if character == "{":
            depth += 1
        elif character == "}":
            depth -= 1
            if depth == 0:
                return normalized[start_index : index + 1]

    return None


def _clean_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.replace("\r", "\n").split()).strip()


def _first_non_empty(*values: str) -> str:
    for value in values:
        normalized = _clean_text(value)
        if normalized:
            return normalized
    return ""


def _normalize_risk_level(value: Any) -> str:
    normalized = _clean_text(str(value or "")).lower()
    if normalized in {"critical", "high", "medium", "low"}:
        return normalized
    return "none"


def _risk_rank(value: str) -> int:
    return {
        "none": 0,
        "low": 1,
        "medium": 2,
        "high": 3,
        "critical": 4,
    }.get(value, 0)


FIRE_KEYWORDS = {
    "burning",
    "fire",
    "feu",
    "flame",
    "flames",
    "flamme",
    "fumee",
    "incendie",
    "smoke",
    "dukhan",
    "lahab",
    "nar",
    "حريق",
    "دخان",
    "لهب",
    "نار",
}
CONFIRMED_FIRE_KEYWORDS = FIRE_KEYWORDS | {"brule", "bruler", "en feu", "يحترق"}
MOVING_KEYWORDS = {
    "approaching",
    "arrive",
    "arriving",
    "coming",
    "fast",
    "moving",
    "rapid",
    "approche",
    "arrivee",
    "avance",
    "en mouvement",
    "rapide",
    "approchant",
    "قادم",
    "سريع",
    "متحرك",
    "يتحرك",
    "يقترب",
}
VEHICLE_KEYWORDS = {
    "bicycle",
    "bike",
    "bus",
    "car",
    "motorcycle",
    "scooter",
    "truck",
    "van",
    "vehicle",
    "vehicule",
    "velo",
    "voiture",
    "camion",
    "moto",
    "سيارة",
    "شاحنة",
    "حافلة",
    "دراجة",
    "دراجة نارية",
    "سكوتر",
    "مركبة",
}
DROP_OFF_KEYWORDS = {
    "cliff",
    "ditch",
    "drop",
    "drop off",
    "dropoff",
    "fall",
    "gap",
    "hole",
    "ledge",
    "pit",
    "trench",
    "trou",
    "fosse",
    "vide",
    "chute",
    "ravin",
    "bord",
    "حفرة",
    "حافة",
    "سقوط",
    "فجوة",
    "هاوية",
    "منحدر",
}
STAIRS_KEYWORDS = {
    "escalator",
    "stair",
    "stairs",
    "step",
    "steps",
    "escalier",
    "marches",
    "marche",
    "درج",
    "سلالم",
    "سلم",
}
DANGEROUS_OBJECT_KEYWORDS = {
    "blade",
    "broken glass",
    "electric",
    "electrical",
    "exposed wire",
    "glass",
    "knife",
    "sharp",
    "wire",
    "couteau",
    "fil",
    "fil expose",
    "lame",
    "tranchant",
    "verre",
    "verre brise",
    "verre casse",
    "electrique",
    "حاد",
    "زجاج",
    "زجاج مكسور",
    "سكين",
    "شفرة",
    "سلك",
    "سلك مكشوف",
    "كهرباء",
}
OBSTACLE_KEYWORDS = {
    "barrier",
    "blocked",
    "blocked path",
    "blocking",
    "cable",
    "collision",
    "cone",
    "curb",
    "doorway",
    "fence",
    "in the path",
    "in the way",
    "obstacle",
    "path blocked",
    "pole",
    "sidewalk",
    "wall",
    "barriere",
    "bloque",
    "bloque le passage",
    "bloquant",
    "bordure",
    "cable",
    "collision",
    "dans le chemin",
    "dans le passage",
    "dans la trajectoire",
    "mur",
    "obstacle",
    "poteau",
    "sur le chemin",
    "trottoir",
    "عائق",
    "حاجز",
    "جدار",
    "رصيف",
    "في الطريق",
    "في المسار",
    "في الممر",
    "يصطدم",
    "يسد الطريق",
    "عمود",
    "سلك",
}
SEVERE_OBSTACLE_KEYWORDS = {
    "big",
    "completely",
    "full",
    "huge",
    "large",
    "massive",
    "serious",
    "gros",
    "grand",
    "important",
    "massif",
    "entierement",
    "كبير",
    "ضخم",
    "تماما",
    "كامل",
}
IMMEDIATE_PATH_KEYWORDS = {
    "a few steps",
    "ahead",
    "center",
    "centre",
    "close",
    "directly ahead",
    "few steps",
    "front",
    "immediate",
    "in front",
    "near",
    "walking path",
    "au centre",
    "a quelques pas",
    "centre",
    "devant",
    "en face",
    "immediat",
    "proche",
    "sur le chemin",
    "dans le passage",
    "dans la trajectoire",
    "امام",
    "الأمام",
    "الامام",
    "في الامام",
    "في الطريق",
    "في المسار",
    "قريب",
    "مباشرة",
    "بضع خطوات",
    "وسط",
}
FORWARD_POSITION_KEYWORDS = {
    "ahead",
    "center",
    "centre",
    "directly ahead",
    "front",
    "in front",
    "au centre",
    "centre",
    "devant",
    "en face",
    "face a vous",
    "امام",
    "الأمام",
    "الامام",
    "في الامام",
    "مباشرة امام",
    "وسط",
}
SIDE_POSITION_KEYWORDS = {
    "beside",
    "left",
    "near left",
    "near right",
    "right",
    "side",
    "a cote",
    "a droite",
    "a gauche",
    "a proximite",
    "sur la droite",
    "sur la gauche",
    "بجانب",
    "بالقرب",
    "على اليمين",
    "على اليسار",
    "يمين",
    "يسار",
}
BLOCKING_PATH_KEYWORDS = {
    "blocked",
    "blocked path",
    "blocking",
    "blocking path",
    "collision",
    "in the path",
    "in the way",
    "no clear path",
    "path blocked",
    "stop",
    "bloque",
    "bloque le passage",
    "bloquant",
    "collision",
    "dans le chemin",
    "dans le passage",
    "pas de chemin degage",
    "stop",
    "sur le chemin",
    "في الطريق",
    "في المسار",
    "توقف",
    "لا يوجد مسار واضح",
    "يسد الطريق",
    "يعترض الطريق",
}
CLEAR_PATH_KEYWORDS = {
    "clear path",
    "left is clear",
    "open path",
    "path ahead is clear",
    "path on the left is clear",
    "path on the right is clear",
    "right is clear",
    "walkway clear",
    "chemin degage",
    "droite degagee",
    "gauche degagee",
    "passage degage",
    "voie libre",
    "le chemin a gauche est degage",
    "le chemin a droite est degage",
    "المسار خال",
    "المسار واضح",
    "الطريق خال",
    "الطريق واضح",
    "الجهة اليسرى واضحة",
    "الجهة اليمنى واضحة",
}
ORDINARY_OBJECT_KEYWORDS = {
    "bag",
    "bed",
    "book",
    "bottle",
    "chair",
    "child",
    "computer",
    "cup",
    "desk",
    "door",
    "human",
    "laptop",
    "man",
    "monitor",
    "person",
    "people",
    "phone",
    "plant",
    "seat",
    "sofa",
    "table",
    "television",
    "tv",
    "woman",
    "bouteille",
    "bureau",
    "canape",
    "chaise",
    "enfant",
    "femme",
    "gens",
    "homme",
    "ordinateur",
    "ordinateur portable",
    "personne",
    "plante",
    "portable",
    "sac",
    "table",
    "telephone",
    "كرسي",
    "حاسوب",
    "حقيبة",
    "رجل",
    "زجاجة",
    "شخص",
    "طاولة",
    "طفل",
    "كمبيوتر",
    "لابتوب",
    "مكتب",
    "نبات",
    "نبتة",
    "هاتف",
    "امرأة",
    "اريكة",
}

def _safe_confidence(value: Any, fallback: float = 0.72) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        parsed = fallback
    return max(0.0, min(parsed, 1.0))


def _normalize_keyword_text(*values: Any) -> str:
    combined = " ".join(_clean_text(str(value or "")) for value in values if value)
    if not combined:
        return ""

    normalized = unicodedata.normalize("NFKD", combined)
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    normalized = re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE).lower()
    return " ".join(normalized.split()).strip()


def _contains_any_keyword(value: str, keywords: set[str]) -> bool:
    normalized_value = f" {value.strip()} "
    return any(f" {keyword.strip()} " in normalized_value for keyword in keywords if keyword.strip())


def _is_ordinary_object_text(value: str) -> bool:
    return _contains_any_keyword(value, ORDINARY_OBJECT_KEYWORDS) and not _contains_any_keyword(
        value,
        FIRE_KEYWORDS | MOVING_KEYWORDS | VEHICLE_KEYWORDS | DROP_OFF_KEYWORDS | DANGEROUS_OBJECT_KEYWORDS,
    )


def _has_immediate_path_evidence(*values: Any) -> bool:
    combined = _normalize_keyword_text(*values)
    return bool(combined) and _contains_any_keyword(combined, IMMEDIATE_PATH_KEYWORDS)


def _has_forward_position_evidence(*values: Any) -> bool:
    combined = _normalize_keyword_text(*values)
    return bool(combined) and _contains_any_keyword(combined, FORWARD_POSITION_KEYWORDS)


def _has_side_position_evidence(*values: Any) -> bool:
    combined = _normalize_keyword_text(*values)
    if not combined:
        return False
    return _contains_any_keyword(combined, SIDE_POSITION_KEYWORDS) and not _has_forward_position_evidence(
        combined
    )


def _has_blocking_path_evidence(*values: Any) -> bool:
    combined = _normalize_keyword_text(*values)
    return bool(combined) and _contains_any_keyword(combined, BLOCKING_PATH_KEYWORDS)


def _has_clear_path_evidence(*values: Any) -> bool:
    combined = _normalize_keyword_text(*values)
    return bool(combined) and _contains_any_keyword(combined, CLEAR_PATH_KEYWORDS)


def _is_in_walking_path(position: str, distance: str, detail: str) -> bool:
    combined = _normalize_keyword_text(position, distance, detail)
    if not combined:
        return False
    return _has_immediate_path_evidence(combined) and not _has_side_position_evidence(combined)


def _infer_detected_risk_level(
    detail: str,
    *,
    position: str = "",
    distance: str = "",
    severity_hint: str = "none",
) -> str:
    combined = _normalize_keyword_text(detail, position, distance)
    if not combined:
        return "none"

    normalized_hint = _normalize_risk_level(severity_hint)
    in_path = _is_in_walking_path(position, distance, detail)
    blocked_path = _has_blocking_path_evidence(detail, position, distance)
    clear_path = _has_clear_path_evidence(detail)
    ordinary_object = _is_ordinary_object_text(combined)
    severe_obstacle = _contains_any_keyword(combined, SEVERE_OBSTACLE_KEYWORDS)
    moving_vehicle = _contains_any_keyword(combined, VEHICLE_KEYWORDS) and _contains_any_keyword(
        combined, MOVING_KEYWORDS
    )

    if _contains_any_keyword(combined, FIRE_KEYWORDS):
        if not _contains_any_keyword(combined, CONFIRMED_FIRE_KEYWORDS) or normalized_hint == "none":
            return "none"
        return "critical" if normalized_hint == "critical" else "high"

    if moving_vehicle:
        return "high"

    if _contains_any_keyword(combined, VEHICLE_KEYWORDS):
        if in_path and normalized_hint in {"high", "critical"}:
            return "high"
        return "medium" if (in_path or blocked_path) else "none"

    if _contains_any_keyword(combined, DROP_OFF_KEYWORDS):
        if in_path or normalized_hint in {"high", "critical"}:
            return "high"
        return "medium" if blocked_path else "none"

    if _contains_any_keyword(combined, DANGEROUS_OBJECT_KEYWORDS):
        if in_path:
            return "high"
        return "medium" if blocked_path else "none"

    if _contains_any_keyword(combined, STAIRS_KEYWORDS):
        return "medium" if (in_path or blocked_path) else "none"

    if ordinary_object:
        if clear_path and not blocked_path:
            return "none"
        return "medium" if in_path and blocked_path else "none"

    if _contains_any_keyword(combined, OBSTACLE_KEYWORDS):
        if clear_path and not blocked_path:
            return "none"
        if in_path and blocked_path and (normalized_hint in {"high", "critical"} or severe_obstacle):
            return "high"
        return "medium" if blocked_path else "none"

    if normalized_hint in {"high", "critical"} and blocked_path and not clear_path:
        return "high"

    if normalized_hint == "medium" and blocked_path and not clear_path:
        return "medium"

    return "none"


def _is_validated_environment_hazard(
    hazard_type: str,
    severity: str,
    position: str,
    reason: str,
) -> bool:
    combined = _normalize_keyword_text(hazard_type, position, reason)
    if not combined:
        return False

    inferred_severity = _infer_detected_risk_level(
        " ".join(part for part in (hazard_type, reason) if part),
        position=position,
        severity_hint=severity,
    )
    return inferred_severity != "none"


def _should_keep_local_hazard(item: dict[str, Any]) -> bool:
    hazard_type = _clean_text(item.get("type_en") or item.get("type")).lower()
    confidence = _safe_confidence(item.get("confidence"), fallback=0.0)
    try:
        area_percentage = float(item.get("area_percentage") or 0.0)
    except (TypeError, ValueError):
        area_percentage = 0.0

    if hazard_type == "fire":
        return confidence >= 0.72 and area_percentage >= 4.5
    if hazard_type == "smoke":
        return confidence >= 0.68 and area_percentage >= 24.0
    return confidence >= 0.72


def _is_scene_failure_caption(value: str) -> bool:
    normalized = _normalize_keyword_text(value)
    return normalized in {
        "analysis unavailable",
        "analyse impossible",
        "l analyse a echoue veuillez reessayer",
    }


def _default_environment_summary(language: EnvironmentLanguage) -> str:
    return {
        "fr": "La zone a ete analysee.",
        "en": "The area was analyzed.",
        "ar": "The area was analyzed.",
    }.get(language, "The area was analyzed.")


def _sanitize_entities(value: Any, limit: int) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []

    entities: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue

        name = _clean_text(item.get("name"))
        position = _clean_text(item.get("position"))
        distance = _clean_text(item.get("distance"))

        if not name and not position and not distance:
            continue

        entities.append(
            {
                "name": name,
                "position": position,
                "distance": distance,
            }
        )
        if len(entities) >= limit:
            break

    return entities


def _sanitize_hazards(value: Any, limit: int) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []

    hazards: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue

        hazard_type = _clean_text(item.get("type"))
        severity = _normalize_risk_level(item.get("severity"))
        position = _clean_text(item.get("position"))
        reason = _clean_text(item.get("reason"))

        if not hazard_type and not reason:
            continue

        if not _is_validated_environment_hazard(hazard_type, severity, position, reason):
            continue

        inferred_severity = _infer_detected_risk_level(
            " ".join(part for part in (hazard_type, reason) if part),
            position=position,
            severity_hint=severity,
        )
        if inferred_severity == "none":
            continue

        hazards.append(
            {
                "type": hazard_type,
                "severity": inferred_severity,
                "position": position,
                "reason": reason,
            }
        )
        if len(hazards) >= limit:
            break

    return hazards


def _entity_text(entity: dict[str, str]) -> str:
    return " ".join(
        part for part in (entity.get("name", ""), entity.get("position", ""), entity.get("distance", "")) if part
    ).strip()


def _entity_identity_key(entity: dict[str, str]) -> str:
    return _normalize_keyword_text(entity.get("name", ""), entity.get("position", ""), entity.get("distance", ""))


def _is_validated_environment_obstacle(entity: dict[str, str]) -> bool:
    detail = _entity_text(entity)
    position = entity.get("position", "")
    distance = entity.get("distance", "")
    combined = _normalize_keyword_text(detail, position, distance)
    if not combined:
        return False

    if _has_clear_path_evidence(combined) and not _has_blocking_path_evidence(combined):
        return False

    return _infer_detected_risk_level(
        detail,
        position=position,
        distance=distance,
    ) != "none"


def _reclassify_environment_entities(
    *,
    objects: list[dict[str, str]],
    obstacles: list[dict[str, str]],
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    normalized_objects: list[dict[str, str]] = []
    normalized_obstacles: list[dict[str, str]] = []
    seen_entities: set[str] = set()

    def append_unique(target: list[dict[str, str]], entity: dict[str, str], *, limit: int) -> None:
        if len(target) >= limit:
            return

        identity_key = _entity_identity_key(entity)
        if not identity_key or identity_key in seen_entities:
            return

        seen_entities.add(identity_key)
        target.append(entity)

    for obstacle in obstacles:
        if _is_validated_environment_obstacle(obstacle):
            append_unique(normalized_obstacles, obstacle, limit=4)
        else:
            append_unique(normalized_objects, obstacle, limit=6)

    for entity in objects:
        append_unique(normalized_objects, entity, limit=6)

    return normalized_objects, normalized_obstacles


def _build_summary_from_lists(
    *,
    hazards: list[dict[str, str]],
    obstacles: list[dict[str, str]],
    objects: list[dict[str, str]],
) -> str:
    if hazards:
        first_hazard = hazards[0]
        return _first_non_empty(
            " ".join(
                part
                for part in (
                    first_hazard.get("type", ""),
                    first_hazard.get("position", ""),
                    first_hazard.get("reason", ""),
                )
                if part
            ),
            first_hazard.get("type", ""),
        )

    visible_items = [
        entity.get("name", "")
        for entity in [*obstacles, *objects]
        if entity.get("name", "")
    ]
    if visible_items:
        return ", ".join(visible_items[:4])

    return ""


def _default_recommended_action(risk_level: str, summary: str) -> str:
    if risk_level in {"high", "critical"}:
        return summary or "Stop and reassess the path immediately."
    if risk_level == "medium":
        return summary or "Slow down and avoid the obstacle."
    return ""


def _normalize_environment_payload(payload: Any) -> dict[str, Any] | None:
    if not isinstance(payload, dict):
        return None

    objects, obstacles = _reclassify_environment_entities(
        objects=_sanitize_entities(payload.get("objects"), limit=6),
        obstacles=_sanitize_entities(payload.get("obstacles"), limit=4),
    )
    hazards = _sanitize_hazards(payload.get("hazards"), limit=4)
    explicit_risk_level = _normalize_risk_level(payload.get("risk_level"))
    highest_hazard_risk = "none"
    for hazard in hazards:
        severity = _normalize_risk_level(hazard.get("severity"))
        if _risk_rank(severity) > _risk_rank(highest_hazard_risk):
            highest_hazard_risk = severity
    summary = _first_non_empty(
        payload.get("summary", ""),
        _build_summary_from_lists(hazards=hazards, obstacles=obstacles, objects=objects),
    )
    spoken_alert = _first_non_empty(
        payload.get("spoken_alert", ""),
        summary,
    )

    scene_risk = _infer_detected_risk_level(
        " ".join(part for part in (summary, spoken_alert, payload.get("recommended_action", "")) if part),
        severity_hint=explicit_risk_level,
    )
    highest_entity_risk = scene_risk
    for entity in obstacles:
        inferred_entity_risk = _infer_detected_risk_level(
            _entity_text(entity),
            position=entity.get("position", ""),
            distance=entity.get("distance", ""),
            severity_hint=explicit_risk_level,
        )
        if _risk_rank(inferred_entity_risk) > _risk_rank(highest_entity_risk):
            highest_entity_risk = inferred_entity_risk

    risk_level = highest_hazard_risk
    if _risk_rank(highest_entity_risk) > _risk_rank(risk_level):
        risk_level = highest_entity_risk

    if not (summary or spoken_alert or hazards or obstacles or objects):
        return None

    if risk_level in {"none", "low"}:
        recommended_action = ""
    else:
        recommended_action = _first_non_empty(
            payload.get("recommended_action", ""),
            _default_recommended_action(risk_level, spoken_alert or summary),
        )

    return {
        "confidence": _safe_confidence(payload.get("confidence"), fallback=0.74),
        "hazards": hazards,
        "objects": objects,
        "obstacles": obstacles,
        "recommended_action": recommended_action,
        "risk_level": risk_level,
        "spoken_alert": spoken_alert,
        "summary": summary,
    }


def _is_gemini_available() -> bool:
    settings = get_settings()
    api_key = (settings.GEMINI_API_KEY or "").strip()
    return genai is not None and gemini_types is not None and bool(api_key)


def _get_gemini_client():
    global _gemini_client, _gemini_client_api_key

    settings = get_settings()
    api_key = (settings.GEMINI_API_KEY or "").strip()
    if not api_key or genai is None or gemini_types is None:
        return None

    if _gemini_client is None or _gemini_client_api_key != api_key:
        _gemini_client = genai.Client(api_key=api_key)
        _gemini_client_api_key = api_key

    return _gemini_client


def _prepare_image_copy(
    image: Image.Image,
    *,
    max_side: int,
    resampling: Image.Resampling = Image.Resampling.BILINEAR,
) -> Image.Image:
    prepared = image.convert("RGB").copy()
    prepared.thumbnail((max_side, max_side), resampling)
    return prepared


def _prepare_image_for_gemini(
    image: Image.Image,
    *,
    max_side: int,
    quality: int,
    resampling: Image.Resampling = Image.Resampling.BILINEAR,
) -> bytes:
    prepared = _prepare_image_copy(image, max_side=max_side, resampling=resampling)
    buffer = BytesIO()
    prepared.save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


def _build_environment_prompt(
    language: EnvironmentLanguage,
    user_profile: EnvironmentProfile,
    attempt: int,
) -> str:
    language_name = {
        "fr": "French",
        "en": "English",
        "ar": "Arabic",
    }[language]
    profile_focus = (
        "Prioritize navigation, free path, immediate obstacles, and dangerous elevation changes."
        if user_profile == "blind"
        else "Prioritize nearby objects, visibility, contrast, and obstacles that affect safe movement."
    )
    retry_rule = (
        "The previous answer was invalid or incomplete. Fill every required field with concise useful content when something is visible."
        if attempt > 0
        else "Return concise content suitable for immediate speech output."
    )

    return " ".join(
        [
            f"Respond with valid JSON only. Every natural-language value must be in {language_name}.",
            profile_focus,
            retry_rule,
            "Analyze the image as an environment around the user, not as a photo caption.",
            "First describe the visible environment, then mention nearby obstacles, then decide whether there is a real danger.",
            "Mention only details that are clearly visible. Never invent hidden objects or hazards.",
            "Use objects for visible items that do not block movement.",
            "Use obstacles only for items that actually block, narrow, or interfere with the walking path.",
            "Do not label fire, smoke, or emergency unless flames or smoke are clearly visible with strong confidence.",
            "Do not classify ordinary furniture, electronics, or household objects as hazards unless they clearly block the path or create an immediate navigation risk.",
            "A chair, table, wall, person, laptop, or normal room object beside the user is usually not a danger.",
            "If the path is clear, or if an item is only visible beside the user, keep risk_level as none and keep hazards empty.",
            "Use danger only for real risks such as fire, moving vehicles, stairs directly ahead, drop-offs, blocked paths, dangerous sharp or electric objects, or serious collision risks.",
            "If the scene is safe, keep risk_level as none and leave hazards empty.",
            "Detect hazards such as stairs, drop-offs, curbs, vehicles, bicycles, people blocking the path, construction zones, scaffolding, work barriers, debris, poles, cables, smoke, fire, glass, blocked paths, and low obstacles when visible.",
            'Return a JSON object with keys summary, spoken_alert, risk_level, recommended_action, objects, obstacles, hazards.',
            'Use risk_level as one of: "none", "low", "medium", "high", "critical".',
            'Use summary as one short sentence. Use spoken_alert as one short sentence optimized for speech.',
            'Use recommended_action as a short practical instruction when a risk exists, otherwise an empty string.',
            'Each object and obstacle must use keys name, position, distance.',
            'Each hazard must use keys type, severity, position, reason.',
            'Use simple positions such as left, center, right, ahead, near left, near right.',
            'Use simple distance words such as immediate, near, a few steps, mid, far.',
            'Limit objects to 6, obstacles to 4, and hazards to 4.',
        ]
    )


def _build_generation_config():
    if gemini_types is None:
        return None

    config_kwargs: dict[str, Any] = {
        "temperature": 0,
        "max_output_tokens": 320,
        "response_mime_type": "application/json",
    }

    thinking_config = getattr(gemini_types, "ThinkingConfig", None)
    if thinking_config is not None:
        config_kwargs["thinking_config"] = thinking_config(thinking_budget=0)

    return gemini_types.GenerateContentConfig(**config_kwargs)


async def _generate_environment_payload(
    image_bytes: bytes,
    *,
    language: EnvironmentLanguage,
    user_profile: EnvironmentProfile,
    attempt: int,
    model_name: str,
) -> dict[str, Any] | None:
    if gemini_types is None:
        return None

    client = _get_gemini_client()
    if client is None:
        return None

    generation_config = _build_generation_config()
    if generation_config is None:
        return None

    loop = asyncio.get_running_loop()

    try:
        response = await loop.run_in_executor(
            None,
            lambda: client.models.generate_content(
                model=model_name,
                contents=[
                    gemini_types.Part.from_text(
                        text=_build_environment_prompt(language, user_profile, attempt)
                    ),
                    gemini_types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                ],
                config=generation_config,
            ),
        )
    except Exception:
        logger.exception(
            "Gemini environment analysis failed. model=%s attempt=%s",
            model_name,
            attempt + 1,
        )
        return None

    raw_text = _extract_gemini_response_text(response).strip()
    json_text = _extract_json_object(raw_text)
    if not json_text:
        logger.warning(
            "Gemini environment analysis returned non-JSON output. model=%s sample=%r",
            model_name,
            raw_text[:240],
        )
        return None

    try:
        payload = json.loads(json_text)
    except json.JSONDecodeError:
        logger.warning(
            "Gemini environment analysis returned invalid JSON. model=%s sample=%r",
            model_name,
            raw_text[:240],
        )
        return None

    return payload if isinstance(payload, dict) else None


def _normalize_local_hazard_severity(hazard_type_en: str, confidence: Any) -> str:
    normalized_type = _clean_text(hazard_type_en).lower()
    confidence_value = _safe_confidence(confidence, fallback=0.0)
    if normalized_type == "fire" and confidence_value >= 0.86:
        return "critical"
    if normalized_type == "fire" and confidence_value >= 0.72:
        return "high"
    if confidence_value >= 0.78:
        return "high"
    if confidence_value >= 0.68:
        return "medium"
    if confidence_value >= 0.6:
        return "low"
    return "none"


async def _build_local_fallback(
    image: Image.Image,
    *,
    language: EnvironmentLanguage,
) -> dict[str, Any]:
    scene_result, hazard_result = await asyncio.gather(
        scene_service.analyze_scene(image, language),
        hazard_service.detect_hazards(image, language),
        return_exceptions=True,
    )

    scene_payload = scene_result if isinstance(scene_result, dict) else {}
    hazard_payload = hazard_result if isinstance(hazard_result, dict) else {}
    scene_caption = _clean_text(scene_payload.get("caption"))
    if _is_scene_failure_caption(scene_caption):
        scene_caption = ""

    objects = []
    for item in scene_payload.get("objects", []) or []:
        if not isinstance(item, dict):
            continue
        name = _clean_text(item.get("name"))
        if not name:
            continue
        objects.append(
            {
                "name": name,
                "position": "",
                "distance": "",
            }
        )
        if len(objects) >= 6:
            break

    hazards = []
    for item in hazard_payload.get("hazards", []) or []:
        if not isinstance(item, dict):
            continue
        if not _should_keep_local_hazard(item):
            continue
        hazard_type = _clean_text(item.get("type"))
        if not hazard_type:
            continue
        hazards.append(
            {
                "type": hazard_type,
                "severity": _normalize_local_hazard_severity(
                    str(item.get("type_en") or hazard_type),
                    item.get("confidence"),
                ),
                "position": "",
                "reason": "",
            }
        )
        if len(hazards) >= 4:
            break

    validated_hazard_advice = hazard_payload.get("advice_text", "") if hazards else ""
    summary = _first_non_empty(
        scene_caption,
        validated_hazard_advice,
        _build_summary_from_lists(hazards=hazards, obstacles=[], objects=objects),
        _default_environment_summary(language),
    )
    spoken_alert = _first_non_empty(
        validated_hazard_advice,
        summary,
    )
    explicit_risk = _normalize_risk_level(hazard_payload.get("severity")) if hazards else "none"
    highest_hazard_risk = "none"
    for hazard in hazards:
        severity = _normalize_risk_level(hazard.get("severity"))
        if _risk_rank(severity) > _risk_rank(highest_hazard_risk):
            highest_hazard_risk = severity

    risk_level = explicit_risk if explicit_risk != "none" else highest_hazard_risk

    return {
        "confidence": 0.58 if (objects or hazards) else 0.22,
        "hazards": hazards,
        "objects": objects,
        "obstacles": [],
        "recommended_action": _default_recommended_action(risk_level, spoken_alert),
        "risk_level": risk_level,
        "spoken_alert": spoken_alert,
        "summary": summary,
    }


async def _try_gemini_environment_analysis(
    image_bytes: bytes,
    *,
    language: EnvironmentLanguage,
    user_profile: EnvironmentProfile,
    analysis_mode: EnvironmentAnalysisMode,
    mode_config: dict[str, Any],
) -> dict[str, Any] | None:
    for attempt, model_name in enumerate(mode_config["models"]):
        try:
            payload = await asyncio.wait_for(
                _generate_environment_payload(
                    image_bytes,
                    language=language,
                    user_profile=user_profile,
                    attempt=attempt,
                    model_name=model_name,
                ),
                timeout=mode_config["timeout_seconds"],
            )
        except asyncio.TimeoutError:
            logger.warning(
                "Gemini environment analysis timed out. model=%s timeout=%.1fs mode=%s",
                model_name,
                mode_config["timeout_seconds"],
                analysis_mode,
            )
            payload = None

        normalized_payload = _normalize_environment_payload(payload)
        if normalized_payload is not None:
            return normalized_payload

    return None


async def _cancel_background_task(task: asyncio.Task[Any] | None) -> None:
    if task is None or task.done():
        return

    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task


def _should_wait_for_gemini_after_local_result(result: dict[str, Any] | None) -> bool:
    if not isinstance(result, dict):
        return False

    local_risk = _normalize_risk_level(result.get("risk_level"))
    return _risk_rank(local_risk) <= _risk_rank("low")


class EnvironmentAnalysisService:
    async def analyze_environment(
        self,
        image: Image.Image,
        language: str = "fr",
        user_profile: str = "blind",
        analysis_mode: str = "standard",
    ) -> dict[str, Any]:
        normalized_language = _normalize_language(language)
        normalized_profile = _normalize_profile(user_profile)
        normalized_mode = _normalize_analysis_mode(analysis_mode)
        mode_config = ENVIRONMENT_ANALYSIS_CONFIG[normalized_mode]
        gemini_available = _is_gemini_available()
        prepared_image_bytes: bytes | None = None
        local_fallback_image: Image.Image | None = None

        if gemini_available:
            prepared_image_bytes = _prepare_image_for_gemini(
                image,
                max_side=mode_config["gemini_max_side"],
                quality=mode_config["gemini_quality"],
            )

        if normalized_mode == "realtime":
            local_fallback_image = _prepare_image_copy(
                image,
                max_side=mode_config["local_max_side"],
            )

        if gemini_available and prepared_image_bytes is not None:
            if normalized_mode == "realtime" and local_fallback_image is not None:
                # In realtime mode, let the local detectors win instead of waiting for a remote timeout.
                gemini_task = asyncio.create_task(
                    _try_gemini_environment_analysis(
                        prepared_image_bytes,
                        language=normalized_language,
                        user_profile=normalized_profile,
                        analysis_mode=normalized_mode,
                        mode_config=mode_config,
                    )
                )
                local_task = asyncio.create_task(
                    _build_local_fallback(local_fallback_image, language=normalized_language)
                )

                try:
                    done, _ = await asyncio.wait(
                        {gemini_task, local_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if gemini_task in done:
                        gemini_result = gemini_task.result()
                        if gemini_result is not None:
                            logger.info(
                                "Realtime environment analysis returned Gemini result before local fallback."
                            )
                            return gemini_result

                        logger.info(
                            "Realtime Gemini analysis finished without a usable payload; returning local fallback."
                        )
                        return await local_task

                    if local_task in done:
                        local_result = local_task.result()
                        if _should_wait_for_gemini_after_local_result(local_result):
                            try:
                                gemini_result = await asyncio.wait_for(
                                    gemini_task,
                                    timeout=mode_config["safe_local_hold_seconds"],
                                )
                            except asyncio.TimeoutError:
                                gemini_result = None

                            if gemini_result is not None:
                                logger.info(
                                    "Realtime environment analysis preferred Gemini after a short hold over a low-risk local fallback."
                                )
                                return gemini_result

                        logger.info(
                            "Realtime environment analysis returned local fallback before Gemini completed."
                        )
                        return local_result

                    if gemini_task.done():
                        gemini_result = gemini_task.result()
                        if gemini_result is not None:
                            return gemini_result

                    return await local_task
                finally:
                    await _cancel_background_task(gemini_task)
                    await _cancel_background_task(local_task)

            gemini_result = await _try_gemini_environment_analysis(
                prepared_image_bytes,
                language=normalized_language,
                user_profile=normalized_profile,
                analysis_mode=normalized_mode,
                mode_config=mode_config,
            )
            if gemini_result is not None:
                return gemini_result

        logger.info("Falling back to local environment analysis. mode=%s", normalized_mode)
        if local_fallback_image is None:
            local_fallback_image = _prepare_image_copy(
                image,
                max_side=mode_config["local_max_side"],
            )
        return await _build_local_fallback(local_fallback_image, language=normalized_language)


environment_service = EnvironmentAnalysisService()
