from __future__ import annotations

import asyncio
import calendar
import json
import logging
import re
from dataclasses import dataclass
from datetime import date
from io import BytesIO
from typing import Optional

from PIL import Image, ImageOps, ImageStat

from app.core.config import get_settings

try:
    from google import genai
    from google.genai import types as gemini_types
except Exception:  # pragma: no cover - optional dependency in some environments
    genai = None
    gemini_types = None

logger = logging.getLogger(__name__)

try:
    _LANCZOS_RESAMPLE = Image.Resampling.LANCZOS
except AttributeError:  # pragma: no cover - Pillow < 9
    _LANCZOS_RESAMPLE = Image.LANCZOS

# Arabic / Persian digit mapping
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

# EasyOCR reader cache
_readers: dict[str, object] = {}
_gemini_client = None
_gemini_client_api_key: str | None = None
_tesseract_available_cache: bool | None = None

EARLIEST_EXPIRY_YEAR = 2020
LATEST_EXPIRY_YEAR = 2035
EXPIRY_WARNING_THRESHOLD_DAYS = 9
GEMINI_EXPIRY_MODEL = "gemini-2.5-flash"
EXPIRY_GEMINI_TIMEOUT_SECONDS = 2.5
EXPIRY_FAST_ACCEPT_PRIORITY = 9
EXPIRY_REALTIME_SINGLE_DATE_ACCEPT_PRIORITY = 5
EXPIRY_REALTIME_QUICK_TARGET_DIMENSION = 448
EXPIRY_REALTIME_IMAGE_TARGET_DIMENSION = 640
EXPIRY_IMAGE_TARGET_DIMENSION = 960
EXPIRY_INVERTED_PASS_BRIGHTNESS_THRESHOLD = 145.0
EXPIRY_ZOOM_CROP_RATIO = 0.68
EXPIRY_ZOOM_CROP_POSITIONS: tuple[tuple[float, float], ...] = (
    (0.0, 0.0),
    (1.0, 0.0),
    (0.0, 1.0),
    (1.0, 1.0),
    (0.5, 0.5),
)
DATE_CONTEXT_WINDOW_CHARS = 32
DATE_LABEL_LOOKBACK_CHARS = 20
EXPIRY_CONTEXT_PRIORITY_BONUS = 3
MANUFACTURING_CONTEXT_PRIORITY_PENALTY = 6

# Expiry keyword patterns (FR / EN / AR)
_EXPIRY_KEYWORDS = (
    r"(?:dlc|ddm|d\.?l\.?c|d\.?d\.?m|dluo|d\.?l\.?u\.?o|dl(?=$|[\s:/\-.])|d\.?\s*l\.?(?=$|[\s:/\-.])"
    r"|exp(?:iry|iration|\.?\s*date)?"
    r"|bb|b\.?b"
    r"|best\s*before|best\s*by|use\s*by|use\s*before|sell\s*by"
    r"|consume\s*by|consume\s*before"
    r"|à\s*consommer\s*(?:avant|de\s*préfér?ence\s*avant|jusqu)"
    r"|date\s*(?:de\s*)?(?:p[eé]remption|expiration|limite)"
    r"|صالح\s*حتى|تاريخ\s*(?:الإنتهاء|الصلاحية|انتهاء\s*الصلاحية)"
    r"|ينتهي\s*في"
    r"|صلاحیت|مصرف\s*قبل\s*از"
    r")"
)

# Date patterns ordered by specificity: keyword-anchored first, then standalone
DATE_PATTERNS: list[tuple[str, str, int]] = [
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{2,4})", "kw_dmy", 10),
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(\d{4})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})", "kw_ymd", 10),
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(\d{1,2})\s*[/\-.]\s*(\d{4})", "kw_my", 9),
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(\d{1,2})\s*[/\-.]\s*(\d{2})(?!\d)", "kw_my2", 9),
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(\d{1,2})\s+(jan|fev|feb|mar|avr|apr|mai|may|jun|jui|jul|aou|aug|sep|sept|oct|nov|dec)\w*\s+(\d{2,4})", "kw_month_name", 10),
    (_EXPIRY_KEYWORDS + r"\s*[:\s./-]*(jan|fev|feb|mar|avr|apr|mai|may|jun|jui|jul|aou|aug|sep|sept|oct|nov|dec)\w*\s+(\d{2,4})", "kw_month_year", 9),
    (r"(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4})", "dmy", 5),
    (r"(\d{4})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})", "ymd", 5),
    (r"(\d{1,2})\s*[/\-.]\s*(\d{4})", "my", 4),
    (r"(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{2})(?!\d)", "dmy2", 3),
    (r"(\d{1,2})\s*[/\-.]\s*(\d{2})(?!\d)", "my2", 2),
    (r"(\d{1,2})\s+(jan|fev|feb|mar|avr|apr|mai|may|jun|jui|jul|aou|aug|sep|sept|oct|nov|dec)\w*\s+(\d{2,4})", "month_name", 4),
    (r"(jan|fev|feb|mar|avr|apr|mai|may|jun|jui|jul|aou|aug|sep|sept|oct|nov|dec)\w*\s+(\d{4})", "month_year", 3),
    (r"(?<!\d)(\d{2})(\d{2})(\d{4})(?!\d)", "dmy_nosep", 2),
    (r"(?<!\d)(\d{2})(\d{4})(?!\d)", "my_nosep", 1),
]

MONTH_MAP = {
    "jan": 1,
    "fev": 2,
    "feb": 2,
    "mar": 3,
    "avr": 4,
    "apr": 4,
    "mai": 5,
    "may": 5,
    "jun": 6,
    "jui": 7,
    "jul": 7,
    "aou": 8,
    "aug": 8,
    "sep": 9,
    "sept": 9,
    "oct": 10,
    "nov": 11,
    "dec": 12,
}

NON_EXPIRY_CONTEXT_PATTERN = (
    r"(?:df|d\.?f\.?|mfg|mfd|mf|manufact(?:uring|ured)?|prod(?:uced|uction)?|packed|pack(?:ed|ing)?"
    r"|pkg|lot|batch|lote|bn|fab(?:riqu[ée]?|rication)?|date\s+de\s+fabrication"
    r"|date\s+de\s+production|date\s+prod(?:uction)?|production(?:\s+date)?)"
)


@dataclass(slots=True)
class GeminiExpiryCandidate:
    confidence: float
    parsed_date: date
    raw_text: str


@dataclass(frozen=True, slots=True)
class ExpiryDetectionProfile:
    name: str
    target_dimension: int
    fast_accept_priority: int
    include_original_pass: bool
    include_inverted_pass: bool
    include_gemini_fallback: bool
    include_zoom_crop_pass: bool


REALTIME_EXPIRY_PROFILE = ExpiryDetectionProfile(
    name="realtime",
    target_dimension=EXPIRY_REALTIME_IMAGE_TARGET_DIMENSION,
    fast_accept_priority=EXPIRY_FAST_ACCEPT_PRIORITY,
    include_original_pass=False,
    include_inverted_pass=False,
    include_gemini_fallback=False,
    include_zoom_crop_pass=False,
)

BALANCED_EXPIRY_PROFILE = ExpiryDetectionProfile(
    name="balanced",
    target_dimension=EXPIRY_IMAGE_TARGET_DIMENSION,
    fast_accept_priority=EXPIRY_FAST_ACCEPT_PRIORITY,
    include_original_pass=True,
    include_inverted_pass=True,
    include_gemini_fallback=True,
    include_zoom_crop_pass=True,
)


def _normalize_language(language: str) -> str:
    if language in {"fr", "en", "ar"}:
        return language
    return "en"


def _normalize_detection_profile(mode: str | None) -> ExpiryDetectionProfile:
    normalized_mode = (mode or "").strip().lower()
    if normalized_mode == REALTIME_EXPIRY_PROFILE.name:
        return REALTIME_EXPIRY_PROFILE
    return BALANCED_EXPIRY_PROFILE


def _last_day_of_month(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def _month_year_date(year: int, month: int) -> date:
    return date(year, month, _last_day_of_month(year, month))


def _nearest_leading_keyword_distance(context: str, pattern: str) -> int | None:
    nearest_distance: int | None = None
    for context_match in re.finditer(pattern, context, re.IGNORECASE):
        distance = len(context) - context_match.end()
        if nearest_distance is None or distance < nearest_distance:
            nearest_distance = distance
    return nearest_distance


def _classify_date_context(text: str, match: re.Match, fmt: str) -> str:
    if fmt.startswith("kw_"):
        return "expiry"

    leading_context = text[max(0, match.start() - DATE_LABEL_LOOKBACK_CHARS) : match.start()]
    leading_expiry_distance = _nearest_leading_keyword_distance(
        leading_context,
        _EXPIRY_KEYWORDS,
    )
    leading_manufacturing_distance = _nearest_leading_keyword_distance(
        leading_context,
        NON_EXPIRY_CONTEXT_PATTERN,
    )
    if leading_expiry_distance is not None or leading_manufacturing_distance is not None:
        if leading_expiry_distance is None:
            return "manufacturing"
        if leading_manufacturing_distance is None:
            return "expiry"
        return (
            "expiry"
            if leading_expiry_distance <= leading_manufacturing_distance
            else "manufacturing"
        )

    context = text[
        max(0, match.start() - DATE_CONTEXT_WINDOW_CHARS) : min(
            len(text),
            match.end() + DATE_CONTEXT_WINDOW_CHARS,
        )
    ]
    has_positive_expiry_context = bool(
        re.search(_EXPIRY_KEYWORDS, context, re.IGNORECASE)
    )
    has_negative_expiry_context = bool(
        re.search(NON_EXPIRY_CONTEXT_PATTERN, context, re.IGNORECASE)
    )
    if has_positive_expiry_context and not has_negative_expiry_context:
        return "expiry"
    if has_negative_expiry_context and not has_positive_expiry_context:
        return "manufacturing"
    return "neutral"


def _best_date_candidate(
    candidates: list[tuple[date, int, str]],
) -> tuple[date, int, str] | None:
    if not candidates:
        return None
    return sorted(candidates, key=lambda item: (item[1], item[0]), reverse=True)[0]


def _should_fast_accept_ocr_candidates(
    candidates: list[tuple[date, int, str]],
    detection_profile: ExpiryDetectionProfile,
) -> bool:
    best_candidate = _best_date_candidate(candidates)
    if best_candidate is None:
        return False

    if best_candidate[1] >= detection_profile.fast_accept_priority:
        return True

    if detection_profile.name != REALTIME_EXPIRY_PROFILE.name:
        return False

    if best_candidate[1] < EXPIRY_REALTIME_SINGLE_DATE_ACCEPT_PRIORITY:
        return False

    best_date = best_candidate[0]
    best_priority = best_candidate[1]
    for candidate_date, priority, _ in candidates:
        if candidate_date == best_date:
            continue
        if priority >= best_priority:
            return False
        if candidate_date.year != best_date.year or candidate_date.month != best_date.month:
            return False
    return True


def _should_try_inverted_pass(image: Image.Image) -> bool:
    grayscale = ImageOps.grayscale(image)
    return float(ImageStat.Stat(grayscale).mean[0]) <= EXPIRY_INVERTED_PASS_BRIGHTNESS_THRESHOLD


def build_unknown_expiry_result(
    language: str,
    *,
    dates: list[str] | None = None,
    source: str = "none",
) -> dict:
    normalized_language = _normalize_language(language)
    current_date = date.today()
    return {
        "dates": dates or [],
        "best_guess": None,
        "current_date_iso": current_date.isoformat(),
        "is_expired": None,
        "days_remaining": None,
        "remaining_time_text": None,
        "confidence": 0.0,
        "retry_hint": None,
        "language": normalized_language,
        "source": source,
        "risk_level": "UNKNOWN",
        "spoken_message": get_unreadable_message(normalized_language),
        "status": "unknown",
        "vibration_mode": "none",
        "assistant_alert_required": False,
    }


def _normalize_text(text: str) -> str:
    """Normalize OCR output for date extraction."""
    text = text.translate(_ARABIC_DIGITS)
    lines = text.split("\n")
    normalized_lines: list[str] = []
    for line in lines:
        normalized_line = line
        if re.search(r"(?:exp|dlc|ddm|bb|best|use|date|peremption|peremption|expire|sell)", line, re.IGNORECASE):
            normalized_line = re.sub(r"(?<=[/\-.\d])O(?=[/\-.\d])", "0", normalized_line)
            normalized_line = re.sub(r"(?<=[/\-.\d])[Il](?=[/\-.\d])", "1", normalized_line)
            normalized_line = re.sub(r"(?<=[/\-.\d])S(?=[/\-.\d])", "5", normalized_line)
        normalized_lines.append(normalized_line)
    return "\n".join(normalized_lines)


def _expand_year(year_value: int) -> int:
    if year_value < 100:
        return 2000 + year_value if year_value < 80 else 1900 + year_value
    return year_value


def _parse_date(match: re.Match, fmt: str) -> Optional[date]:
    try:
        groups = match.groups()

        if fmt in {"dmy", "kw_dmy", "dmy2"}:
            first, second, third = int(groups[0]), int(groups[1]), _expand_year(int(groups[2]))
            if first > 12:
                day, month = first, second
            elif second > 12:
                day, month = second, first
            else:
                day, month = first, second
            if not (1 <= month <= 12 and 1 <= day <= 31):
                return None
            return date(third, month, day)

        if fmt in {"ymd", "kw_ymd"}:
            year_value, month, day = int(groups[0]), int(groups[1]), int(groups[2])
            if not (1 <= month <= 12 and 1 <= day <= 31):
                return None
            return date(year_value, month, day)

        if fmt in {"my", "kw_my"}:
            month, year_value = int(groups[0]), int(groups[1])
            if not (1 <= month <= 12):
                return None
            return _month_year_date(year_value, month)

        if fmt in {"my2", "kw_my2"}:
            month, year_value = int(groups[0]), _expand_year(int(groups[1]))
            if not (1 <= month <= 12):
                return None
            return _month_year_date(year_value, month)

        if fmt in {"month_name", "kw_month_name"}:
            day = int(groups[0])
            month = MONTH_MAP.get(groups[1].lower()[:3], 0)
            year_value = _expand_year(int(groups[2]))
            if not (month and 1 <= day <= 31):
                return None
            return date(year_value, month, day)

        if fmt in {"month_year", "kw_month_year"}:
            month = MONTH_MAP.get(groups[0].lower()[:3], 0)
            year_value = _expand_year(int(groups[1]))
            if not month:
                return None
            return _month_year_date(year_value, month)

        if fmt == "dmy_nosep":
            day, month, year_value = int(groups[0]), int(groups[1]), int(groups[2])
            if not (1 <= month <= 12 and 1 <= day <= 31):
                return None
            return date(year_value, month, day)

        if fmt == "my_nosep":
            month, year_value = int(groups[0]), int(groups[1])
            if not (1 <= month <= 12):
                return None
            return _month_year_date(year_value, month)
    except (ValueError, IndexError):
        return None

    return None


def _preprocess_image(
    image: Image.Image,
    target_dimension: int = EXPIRY_IMAGE_TARGET_DIMENSION,
) -> Image.Image:
    """OpenCV preprocessing pipeline optimized for date text on product labels."""
    try:
        import cv2
        import numpy as np
    except ImportError:  # pragma: no cover - optional dependency
        return image

    prepared = _prepare_base_image(image, target_dimension, scale_up=True)
    img_array = np.array(prepared)

    gray = cv2.cvtColor(img_array, cv2.COLOR_RGB2GRAY) if len(img_array.shape) == 3 else img_array
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    enhanced = clahe.apply(gray)
    denoised = cv2.fastNlMeansDenoising(enhanced, h=10)
    thresholded = cv2.adaptiveThreshold(
        denoised,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        15,
        8,
    )
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    closed = cv2.morphologyEx(thresholded, cv2.MORPH_CLOSE, kernel)

    coords = np.column_stack(np.where(closed > 0))
    if len(coords) > 50:
        angle = cv2.minAreaRect(coords)[-1]
        if angle < -45:
            angle = 90 + angle
        if abs(angle) > 0.5:
            height2, width2 = closed.shape
            center = (width2 // 2, height2 // 2)
            matrix = cv2.getRotationMatrix2D(center, angle, 1.0)
            closed = cv2.warpAffine(
                closed,
                matrix,
                (width2, height2),
                flags=cv2.INTER_CUBIC,
                borderMode=cv2.BORDER_REPLICATE,
            )

    return Image.fromarray(closed)


def _preprocess_inverted(
    image: Image.Image,
    target_dimension: int = EXPIRY_IMAGE_TARGET_DIMENSION,
) -> Image.Image:
    """Inverted preprocessing for white-on-dark labels."""
    try:
        import cv2
        import numpy as np
    except ImportError:  # pragma: no cover - optional dependency
        return image

    prepared = _prepare_base_image(image, target_dimension, scale_up=True)
    img_array = np.array(prepared)

    gray = cv2.cvtColor(img_array, cv2.COLOR_RGB2GRAY) if len(img_array.shape) == 3 else img_array
    inverted = cv2.bitwise_not(gray)
    denoised = cv2.fastNlMeansDenoising(inverted, h=10)
    thresholded = cv2.adaptiveThreshold(
        denoised,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY,
        15,
        8,
    )
    return Image.fromarray(thresholded)


def _prepare_base_image(
    image: Image.Image,
    target_dimension: int,
    *,
    scale_up: bool = False,
) -> Image.Image:
    prepared = image.convert("RGB") if image.mode != "RGB" else image.copy()
    width, height = prepared.size
    max_dimension = max(width, height)
    if max_dimension == target_dimension or (max_dimension < target_dimension and not scale_up):
        return prepared

    scale = target_dimension / max_dimension
    resized_width = max(1, int(width * scale))
    resized_height = max(1, int(height * scale))
    return prepared.resize((resized_width, resized_height), _LANCZOS_RESAMPLE)


def _build_zoom_crop_variants(
    image: Image.Image,
    target_dimension: int = EXPIRY_IMAGE_TARGET_DIMENSION,
) -> list[Image.Image]:
    prepared = image.convert("RGB") if image.mode != "RGB" else image.copy()
    width, height = prepared.size
    crop_width = max(1, int(width * EXPIRY_ZOOM_CROP_RATIO))
    crop_height = max(1, int(height * EXPIRY_ZOOM_CROP_RATIO))
    if crop_width >= width and crop_height >= height:
        return []

    variants: list[Image.Image] = []
    seen_boxes: set[tuple[int, int, int, int]] = set()
    max_left = max(width - crop_width, 0)
    max_top = max(height - crop_height, 0)

    for anchor_x, anchor_y in EXPIRY_ZOOM_CROP_POSITIONS:
        left = int(round(max_left * anchor_x))
        top = int(round(max_top * anchor_y))
        box = (left, top, left + crop_width, top + crop_height)
        if box in seen_boxes:
            continue
        seen_boxes.add(box)
        crop = prepared.crop(box)
        variants.append(_preprocess_image(crop, target_dimension))

    return variants


def _tesseract_available() -> bool:
    global _tesseract_available_cache
    if _tesseract_available_cache is not None:
        return _tesseract_available_cache
    try:
        import pytesseract

        pytesseract.get_tesseract_version()
        _tesseract_available_cache = True
    except Exception:
        _tesseract_available_cache = False
    return _tesseract_available_cache


def _get_easyocr_reader(language: str = "fr"):
    import easyocr

    lang_map = {"fr": ["fr", "en"], "en": ["en"], "ar": ["ar", "en"]}
    langs = lang_map.get(language, ["fr", "en"])
    key = ",".join(langs)
    if key not in _readers:
        logger.info("Loading EasyOCR reader for expiry detection (%s)...", langs)
        _readers[key] = easyocr.Reader(langs, gpu=False, verbose=False)
    return _readers[key]


async def _ocr_extract_text(image: Image.Image, language: str = "fr") -> str:
    """Extract text with EasyOCR first, then Tesseract as a slower fallback."""
    easyocr_text = await _easyocr_extract_text(image, language)
    if easyocr_text.strip():
        return easyocr_text

    if _tesseract_available():
        tesseract_text = await _tesseract_extract_text(image, language)
        if tesseract_text.strip():
            return tesseract_text

    return easyocr_text


async def _ocr_extract_text_realtime(image: Image.Image, language: str = "fr") -> str:
    """Realtime expiry scans stay on the fastest OCR path only."""
    return await _easyocr_extract_text(image, language)


async def _easyocr_extract_text(image: Image.Image, language: str = "fr") -> str:
    loop = asyncio.get_running_loop()

    try:
        import numpy as np

        reader = _get_easyocr_reader(language)
        img_array = np.array(image)
        results = await loop.run_in_executor(None, lambda: reader.readtext(img_array, detail=0))
        return " ".join(results)
    except Exception as exc:
        logger.warning("EasyOCR expiry extraction failed for language %s: %s", language, exc)
        return ""


async def _tesseract_extract_text(image: Image.Image, language: str = "fr") -> str:
    loop = asyncio.get_running_loop()

    try:
        import pytesseract

        lang_map = {"fr": "fra+eng", "en": "eng", "ar": "ara+eng"}
        lang_code = lang_map.get(language, "eng+fra")
        config = "--oem 1 --psm 6"
        return await loop.run_in_executor(
            None,
            lambda: pytesseract.image_to_string(image, lang=lang_code, config=config),
        )
    except Exception as exc:
        logger.warning("Tesseract expiry extraction failed for language %s: %s", language, exc)
        return ""


def extract_dates_from_text(text: str) -> list[tuple[date, int, str]]:
    """
    Extract dates from text. Returns list of (date, priority, raw_match).
    Exported for unit testing.
    """
    found: dict[str, tuple[date, int, str]] = {}

    for pattern, fmt, priority in DATE_PATTERNS:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            parsed = _parse_date(match, fmt)
            if parsed is None:
                continue
            if not (EARLIEST_EXPIRY_YEAR <= parsed.year <= LATEST_EXPIRY_YEAR):
                continue
            context_classification = _classify_date_context(text, match, fmt)
            adjusted_priority = priority
            if context_classification == "expiry" and not fmt.startswith("kw_"):
                adjusted_priority += EXPIRY_CONTEXT_PRIORITY_BONUS
            elif context_classification == "manufacturing":
                adjusted_priority -= MANUFACTURING_CONTEXT_PRIORITY_PENALTY
            key = parsed.isoformat()
            previous = found.get(key)
            if previous is not None and previous[1] >= adjusted_priority:
                continue
            found[key] = (parsed, adjusted_priority, match.group(0).strip())
    return list(found.values())


def _parse_date_value(value: str | None) -> date | None:
    if not value:
        return None
    normalized = _normalize_text(value.strip())
    candidates = extract_dates_from_text(normalized)
    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[1], item[0]), reverse=True)
    return candidates[0][0]


def _ocr_confidence_for_priority(priority: int) -> float:
    if priority >= 10:
        return 0.96
    if priority >= 9:
        return 0.9
    if priority >= 5:
        return 0.74
    if priority >= 4:
        return 0.62
    if priority >= 3:
        return 0.52
    if priority >= 2:
        return 0.42
    return 0.34


def _extract_json_object(value: str) -> str | None:
    normalized = (value or "").strip()
    if not normalized:
        return None
    if normalized.startswith("{") and normalized.endswith("}"):
        return normalized
    start = normalized.find("{")
    end = normalized.rfind("}")
    if start >= 0 and end > start:
        return normalized[start : end + 1]
    return None


def _extract_gemini_response_text(response) -> str:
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


def _gemini_prompt() -> str:
    return (
        "Find the product expiry date in this packaging image. "
        "When both DF (manufacturing date) and DL (expiration date) are present, choose DL. "
        "Ignore production, manufacturing, DF, packaging, lot, and batch dates unless they are the only visible date candidates. "
        "Prefer dates next to labels such as DL, DLC, DLUO, EXP, expiry, expiration, best before, use by, sell by, DDM, date de peremption, date limite, "
        "صالح حتى, or تاريخ الانتهاء. "
        "If the package shows only a month and a year, normalize it to the last day of that month. "
        "Return JSON only with keys expiry_date_text, expiry_date_iso, and confidence. "
        "Use expiry_date_iso in YYYY-MM-DD format or null when no clear expiry date is visible. "
        "Use confidence as a number between 0 and 1."
    )


async def _analyze_with_gemini(image: Image.Image) -> GeminiExpiryCandidate | None:
    if not _is_gemini_available():
        return None

    client = _get_gemini_client()
    if client is None:
        return None

    buffer = BytesIO()
    image.save(buffer, format="PNG")
    image_bytes = buffer.getvalue()

    loop = asyncio.get_running_loop()

    try:
        response = await loop.run_in_executor(
            None,
            lambda: client.models.generate_content(
                model=GEMINI_EXPIRY_MODEL,
                contents=[
                    gemini_types.Part.from_text(text=_gemini_prompt()),
                    gemini_types.Part.from_bytes(data=image_bytes, mime_type="image/png"),
                ],
                config=gemini_types.GenerateContentConfig(
                    responseMimeType="application/json",
                    temperature=0,
                    maxOutputTokens=192,
                ),
            ),
        )
    except Exception:
        logger.exception("Gemini expiry extraction failed.")
        return None

    raw_text = _extract_gemini_response_text(response).strip()
    json_text = _extract_json_object(raw_text)
    if not json_text:
        logger.warning("Gemini expiry extraction returned invalid JSON: %s", raw_text[:200])
        return None

    try:
        payload = json.loads(json_text)
    except json.JSONDecodeError:
        logger.warning("Gemini expiry extraction returned unparsable JSON: %s", raw_text[:200])
        return None

    if not isinstance(payload, dict):
        return None

    raw_value = str(payload.get("expiry_date_iso") or payload.get("expiry_date_text") or "").strip()
    parsed_date = _parse_date_value(raw_value)
    if not parsed_date:
        return None

    try:
        confidence = float(payload.get("confidence", 0.0))
    except (TypeError, ValueError):
        confidence = 0.0

    return GeminiExpiryCandidate(
        confidence=max(0.0, min(confidence, 1.0)),
        parsed_date=parsed_date,
        raw_text=raw_value,
    )


async def _analyze_with_gemini_fallback(image: Image.Image) -> GeminiExpiryCandidate | None:
    if not _is_gemini_available():
        return None

    try:
        return await asyncio.wait_for(
            _analyze_with_gemini(image),
            timeout=EXPIRY_GEMINI_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "Gemini expiry extraction timed out after %.1f seconds.",
            EXPIRY_GEMINI_TIMEOUT_SECONDS,
        )
        return None


def _merge_candidate_dates(
    ocr_candidates: list[tuple[date, int, str]],
    gemini_candidate: GeminiExpiryCandidate | None,
    best_date: date | None,
) -> list[str]:
    ordered: list[str] = []
    seen: set[str] = set()

    def append_value(candidate_date: date | None) -> None:
        if candidate_date is None:
            return
        iso_value = candidate_date.isoformat()
        if iso_value in seen:
            return
        seen.add(iso_value)
        ordered.append(iso_value)

    append_value(best_date)
    for candidate_date, _, _ in sorted(ocr_candidates, key=lambda item: (item[1], item[0]), reverse=True):
        append_value(candidate_date)
    append_value(gemini_candidate.parsed_date if gemini_candidate else None)
    return ordered


def _choose_best_candidate(
    ocr_candidates: list[tuple[date, int, str]],
    gemini_candidate: GeminiExpiryCandidate | None,
) -> tuple[date | None, float, str]:
    sorted_ocr_candidates = sorted(ocr_candidates, key=lambda item: (item[1], item[0]), reverse=True)
    best_ocr = sorted_ocr_candidates[0] if sorted_ocr_candidates else None

    if best_ocr and gemini_candidate:
        ocr_date, priority, _ = best_ocr
        ocr_confidence = _ocr_confidence_for_priority(priority)
        if ocr_date == gemini_candidate.parsed_date:
            return ocr_date, min(0.99, max(ocr_confidence, gemini_candidate.confidence) + 0.04), "hybrid"
        if gemini_candidate.confidence >= ocr_confidence + 0.12:
            return gemini_candidate.parsed_date, gemini_candidate.confidence, "gemini"
        return ocr_date, ocr_confidence, "ocr"

    if gemini_candidate:
        return gemini_candidate.parsed_date, max(0.6, gemini_candidate.confidence), "gemini"

    if best_ocr:
        ocr_date, priority, _ = best_ocr
        return ocr_date, _ocr_confidence_for_priority(priority), "ocr"

    return None, 0.0, "none"


def _status_from_days_remaining(days_remaining: int | None) -> str:
    if days_remaining is None:
        return "unknown"
    if days_remaining < 0:
        return "expired"
    if days_remaining <= EXPIRY_WARNING_THRESHOLD_DAYS:
        return "warning"
    return "safe"


def _risk_level_from_status(status: str) -> str:
    return {
        "safe": "SAFE",
        "warning": "WARNING",
        "expired": "EXPIRED",
    }.get(status, "UNKNOWN")


def _vibration_mode_from_status(status: str) -> str:
    if status == "expired":
        return "continuous"
    if status == "warning":
        return "warning_pulse"
    return "none"


def _assistant_alert_required(status: str, best_date: date | None) -> bool:
    return best_date is not None and status in {"warning", "expired"}


def _build_remaining_time_text(language: str, days_remaining: int | None) -> str | None:
    normalized_language = _normalize_language(language)
    if days_remaining is None:
        return None

    if normalized_language == "fr":
        if days_remaining < 0:
            return f"Expire depuis {_french_day_count(abs(days_remaining))}"
        if days_remaining == 0:
            return "Expire aujourd'hui"
        return f"{_french_day_count(days_remaining)} restants"

    if normalized_language == "ar":
        if days_remaining < 0:
            return f"منتهي الصلاحية منذ {_arabic_day_count(abs(days_remaining))}"
        if days_remaining == 0:
            return "ينتهي اليوم"
        return f"متبقي {_arabic_day_count(days_remaining)}"

    if days_remaining < 0:
        return f"Expired {_english_day_count(abs(days_remaining))} ago"
    if days_remaining == 0:
        return "Expires today"
    return f"{_english_day_count(days_remaining)} remaining"


def _build_expiry_result_payload(
    language: str,
    best_date: date | None,
    confidence: float,
    source: str,
    detected_dates: list[str],
) -> dict:
    normalized_language = _normalize_language(language)
    if best_date is None:
        return build_unknown_expiry_result(
            normalized_language,
            dates=detected_dates,
            source=source,
        )

    current_date = date.today()
    days_remaining = (best_date - current_date).days
    status = _status_from_days_remaining(days_remaining)

    return {
        "dates": detected_dates,
        "best_guess": best_date.isoformat(),
        "current_date_iso": current_date.isoformat(),
        "is_expired": days_remaining < 0,
        "days_remaining": days_remaining,
        "remaining_time_text": _build_remaining_time_text_v2(
            normalized_language, days_remaining
        ),
        "confidence": round(confidence, 3),
        "retry_hint": None,
        "language": normalized_language,
        "source": source,
        "risk_level": _risk_level_from_status(status),
        "spoken_message": _build_spoken_message_v2(
            normalized_language, best_date, days_remaining
        ),
        "status": status,
        "vibration_mode": _vibration_mode_from_status(status),
        "assistant_alert_required": _assistant_alert_required(status, best_date),
    }


def _english_day_count(days: int) -> str:
    return "1 day" if days == 1 else f"{days} days"


def _french_day_count(days: int) -> str:
    return "1 jour" if days == 1 else f"{days} jours"


def _arabic_day_count(days: int) -> str:
    return f"{days} يوم"


def _build_spoken_message(language: str, expiry_date: date | None, days_remaining: int | None) -> str:
    normalized_language = _normalize_language(language)
    if expiry_date is None or days_remaining is None:
        return get_unreadable_message(normalized_language)

    status = _status_from_days_remaining(days_remaining)

    if normalized_language == "fr":
        if status == "expired":
            return "Ce produit est expire. Ne l'utilisez pas."
        if status == "warning":
            if days_remaining == 0:
                return "Attention, ce produit expire aujourd'hui. Soyez prudent."
            return f"Attention, plus que {_french_day_count(days_remaining)}. Soyez prudent."
        return f"Il reste {_french_day_count(days_remaining)} avant expiration."

    if normalized_language == "ar":
        if status == "expired":
            return "\u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062c \u0645\u0646\u062a\u0647\u064a \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629\u060c \u0644\u0627 \u062a\u0633\u062a\u062e\u062f\u0645\u0647."
        if status == "warning":
            if days_remaining == 0:
                return "\u062a\u062d\u0630\u064a\u0631\u060c \u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062c \u064a\u0646\u062a\u0647\u064a \u0627\u0644\u064a\u0648\u0645. \u0643\u0646 \u062d\u0630\u0631\u0627."
            return f"\u062a\u062d\u0630\u064a\u0631\u060c \u0628\u0642\u064a {_arabic_day_count(days_remaining)} \u0641\u0642\u0637. \u0643\u0646 \u062d\u0630\u0631\u0627."
        return f"\u0645\u062a\u0628\u0642\u064a {_arabic_day_count(days_remaining)} \u0642\u0628\u0644 \u0627\u0646\u062a\u0647\u0627\u0621 \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629."

    if normalized_language == "ar" and False:
        if status == "expired":
            return (
                f"تم العثور على تاريخ الصلاحية {expiry_date_text}. "
                f"المنتج منتهي الصلاحية منذ {_arabic_day_count(abs(days_remaining))}. "
                "لا تتناوله."
            )
        if status == "warning":
            if days_remaining == 0:
                return (
                    f"تم العثور على تاريخ الصلاحية {expiry_date_text}. "
                    "تنتهي صلاحية المنتج اليوم. توخ الحذر."
                )
            return (
                f"تم العثور على تاريخ الصلاحية {expiry_date_text}. "
                f"بقي {_arabic_day_count(days_remaining)} فقط. توخ الحذر."
            )
        return (
            f"تم العثور على تاريخ الصلاحية {expiry_date_text}. "
            f"بقي {_arabic_day_count(days_remaining)}. يبدو المنتج امنا."
        )

    if status == "expired":
        return "This product is expired. Do not use it."
    if days_remaining == 0:
        return "Warning. This product expires today."
    if status == "warning":
        return f"Warning. Only {_english_day_count(days_remaining)} remaining before expiration."
    return f"This product is safe. {_english_day_count(days_remaining)} remaining before expiration."


def _build_remaining_time_text_v2(language: str, days_remaining: int | None) -> str | None:
    normalized_language = _normalize_language(language)
    if days_remaining is None:
        return None

    if normalized_language == "fr":
        if days_remaining < 0:
            return f"Expire depuis {_french_day_count(abs(days_remaining))}"
        if days_remaining == 0:
            return "Expire aujourd'hui"
        return f"Il reste {_french_day_count(days_remaining)} avant l'expiration"

    if normalized_language == "ar":
        if days_remaining < 0:
            return (
                f"\u0645\u0646\u062a\u0647\u064a \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629 "
                f"\u0645\u0646\u0630 {_arabic_day_count(abs(days_remaining))}"
            )
        if days_remaining == 0:
            return "\u064a\u0646\u062a\u0647\u064a \u0627\u0644\u064a\u0648\u0645"
        return (
            f"\u0645\u062a\u0628\u0642\u064a {_arabic_day_count(days_remaining)} "
            "\u0642\u0628\u0644 \u0627\u0646\u062a\u0647\u0627\u0621 \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629"
        )

    if days_remaining < 0:
        return f"Expired {_english_day_count(abs(days_remaining))} ago"
    if days_remaining == 0:
        return "Expires today"
    return f"{_english_day_count(days_remaining)} remaining before expiration"


def _build_spoken_message_v2(
    language: str, expiry_date: date | None, days_remaining: int | None
) -> str:
    normalized_language = _normalize_language(language)
    if expiry_date is None or days_remaining is None:
        return get_unreadable_message(normalized_language)

    status = _status_from_days_remaining(days_remaining)

    if normalized_language == "fr":
        if status == "expired":
            return "Ce produit est expire. Ne l'utilisez pas."
        if status == "warning":
            return (
                f"Attention. Plus que {_french_day_count(days_remaining)} "
                "avant expiration."
            )
        return (
            f"Ce produit est valide. Il reste {_french_day_count(days_remaining)} "
            "avant expiration."
        )

    if normalized_language == "ar":
        if status == "expired":
            return (
                "\u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062c "
                "\u0645\u0646\u062a\u0647\u064a \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629. "
                "\u0644\u0627 \u062a\u0633\u062a\u062e\u062f\u0645\u0647."
            )
        if status == "warning":
            return (
                f"\u062a\u062d\u0630\u064a\u0631. \u0645\u062a\u0628\u0642\u064a {_arabic_day_count(days_remaining)} "
                "\u0641\u0642\u0637 \u0642\u0628\u0644 \u0627\u0646\u062a\u0647\u0627\u0621 "
                "\u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629."
            )
        return (
            f"\u0647\u0630\u0627 \u0627\u0644\u0645\u0646\u062a\u062c \u0622\u0645\u0646. "
            f"\u0645\u062a\u0628\u0642\u064a {_arabic_day_count(days_remaining)} "
            "\u0642\u0628\u0644 \u0627\u0646\u062a\u0647\u0627\u0621 \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629."
        )

    if status == "expired":
        return "This product is expired. Do not use it."
    if days_remaining == 0:
        return "Warning. This product expires today."
    if status == "warning":
        return f"Warning. Only {_english_day_count(days_remaining)} remaining before expiration."
    return f"This product is safe. {_english_day_count(days_remaining)} remaining before expiration."


def get_unreadable_message(language: str) -> str:
    normalized_language = _normalize_language(language)
    if normalized_language == "fr":
        return "Desole, je ne trouve pas de date de peremption claire sur ce produit."
    if normalized_language == "ar":
        return "عذرا، لا استطيع العثور على تاريخ صلاحية واضح على هذا المنتج."
    return "Sorry, I can't find a clear expiry date on this product."


class ExpiryService:
    async def warmup(self, languages: tuple[str, ...] = ("en", "fr")) -> None:
        loop = asyncio.get_running_loop()
        for language in languages:
            try:
                await loop.run_in_executor(None, lambda lang=language: self._warmup_language(lang))
            except Exception as exc:
                logger.warning("Expiry OCR warmup skipped for language %s: %s", language, exc)

    def _warmup_language(self, language: str) -> None:
        import numpy as np

        normalized_language = _normalize_language(language)
        reader = _get_easyocr_reader(normalized_language)
        blank_image = np.full((48, 160, 3), 255, dtype=np.uint8)
        reader.readtext(blank_image, detail=0)

    async def detect_expiry(
        self,
        image: Image.Image,
        language: str = "fr",
        mode: str = "balanced",
    ) -> dict:
        normalized_language = _normalize_language(language)
        detection_profile = _normalize_detection_profile(mode)

        try:
            loop = asyncio.get_running_loop()
            processed_task = (
                None
                if detection_profile.name == REALTIME_EXPIRY_PROFILE.name
                else loop.run_in_executor(
                    None,
                    lambda: _preprocess_image(image, detection_profile.target_dimension),
                )
            )
            inverted_task = (
                loop.run_in_executor(
                    None,
                    lambda: _preprocess_inverted(image, detection_profile.target_dimension),
                )
                if detection_profile.include_inverted_pass and _should_try_inverted_pass(image)
                else None
            )
            quick_realtime_task = (
                loop.run_in_executor(
                    None,
                    lambda: _prepare_base_image(image, EXPIRY_REALTIME_QUICK_TARGET_DIMENSION),
                )
                if detection_profile.name == REALTIME_EXPIRY_PROFILE.name
                else None
            )

            normalized_texts: list[str] = []
            seen_texts: set[str] = set()
            ocr_candidates: list[tuple[date, int, str]] = []
            ocr_text_extractor = (
                _ocr_extract_text_realtime
                if detection_profile.name == REALTIME_EXPIRY_PROFILE.name
                else _ocr_extract_text
            )

            async def collect_variant_text(variant_image: Image.Image) -> tuple[str, list[tuple[date, int, str]]]:
                raw_text = await ocr_text_extractor(variant_image, normalized_language)
                normalized_text = _normalize_text(raw_text)
                if not normalized_text:
                    return "", []
                variant_candidates = extract_dates_from_text(normalized_text)
                return normalized_text, variant_candidates

            if quick_realtime_task is not None:
                quick_image = await quick_realtime_task
                quick_text, quick_candidates = await collect_variant_text(quick_image)
                if quick_text and quick_text not in seen_texts:
                    seen_texts.add(quick_text)
                    normalized_texts.append(quick_text)
                ocr_candidates.extend(quick_candidates)
                if _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile):
                    ocr_text = "\n".join(normalized_texts)
                    logger.info("Expiry OCR text (%s chars): %s", len(ocr_text), ocr_text[:300])
                    best_date, confidence, source = _choose_best_candidate(ocr_candidates, None)
                    detected_dates = _merge_candidate_dates(ocr_candidates, None, best_date)
                    return _build_expiry_result_payload(
                        normalized_language,
                        best_date,
                        confidence,
                        source,
                        detected_dates,
                    )

            if processed_task is None:
                processed = await loop.run_in_executor(
                    None,
                    lambda: _preprocess_image(image, detection_profile.target_dimension),
                )
            else:
                processed = await processed_task
            variant_images: list[Image.Image] = [processed]
            if detection_profile.include_original_pass:
                variant_images.append(_prepare_base_image(image, detection_profile.target_dimension))

            for variant_image in variant_images:
                variant_text, variant_candidates = await collect_variant_text(variant_image)
                if variant_text and variant_text not in seen_texts:
                    seen_texts.add(variant_text)
                    normalized_texts.append(variant_text)
                ocr_candidates.extend(variant_candidates)
                if _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile):
                    break

            best_ocr = _best_date_candidate(ocr_candidates)
            if (
                detection_profile.include_zoom_crop_pass
                and not _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile)
            ):
                zoom_crop_variants = await loop.run_in_executor(
                    None,
                    lambda: _build_zoom_crop_variants(image, detection_profile.target_dimension),
                )
                for crop_variant in zoom_crop_variants:
                    variant_text, variant_candidates = await collect_variant_text(crop_variant)
                    if variant_text and variant_text not in seen_texts:
                        seen_texts.add(variant_text)
                        normalized_texts.append(variant_text)
                    ocr_candidates.extend(variant_candidates)
                    if _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile):
                        break
                best_ocr = _best_date_candidate(ocr_candidates)
            if (
                not _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile)
                and inverted_task is not None
            ):
                inverted = await inverted_task
                variant_text, variant_candidates = await collect_variant_text(inverted)
                if variant_text and variant_text not in seen_texts:
                    seen_texts.add(variant_text)
                    normalized_texts.append(variant_text)
                ocr_candidates.extend(variant_candidates)
                best_ocr = _best_date_candidate(ocr_candidates)

            gemini_candidate = None
            if (
                detection_profile.include_gemini_fallback
                and not _should_fast_accept_ocr_candidates(ocr_candidates, detection_profile)
            ):
                gemini_candidate = await _analyze_with_gemini_fallback(image)

            ocr_text = "\n".join(normalized_texts)
            logger.info("Expiry OCR text (%s chars): %s", len(ocr_text), ocr_text[:300])
            best_date, confidence, source = _choose_best_candidate(ocr_candidates, gemini_candidate)
            detected_dates = _merge_candidate_dates(ocr_candidates, gemini_candidate, best_date)
            return _build_expiry_result_payload(
                normalized_language,
                best_date,
                confidence,
                source,
                detected_dates,
            )
        except Exception as exc:
            logger.error("Expiry detection failed: %s", exc)
            return build_unknown_expiry_result(normalized_language)


expiry_service = ExpiryService()
