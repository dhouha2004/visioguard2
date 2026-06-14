import asyncio
import json
import logging
import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Literal

from app.core.config import get_settings

try:
    from google import genai
    from google.genai import types as gemini_types
except Exception:  # pragma: no cover - optional dependency in some environments
    genai = None
    gemini_types = None

logger = logging.getLogger(__name__)

OCRFilterMode = Literal["realtime", "balanced"]

OCR_TEXT_FILTER_CONFIG: dict[OCRFilterMode, dict[str, float | int]] = {
    "realtime": {
        "max_chars": 900,
        "min_ai_chars": 260,
        "timeout_seconds": 1.0,
    },
    "balanced": {
        "max_chars": 1400,
        "min_ai_chars": 180,
        "timeout_seconds": 1.6,
    },
}

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PRICE_PATTERN = re.compile(
    r"^(?:[$£€₦]\s?\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2})?\s?(?:usd|eur|ngn|fcfa|dzd|mad|egp|aed|sar|€|\$|£|₦))$",
    re.IGNORECASE,
)
SIMPLE_DATE_PATTERN = re.compile(
    r"^(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})$"
)
TIME_PATTERN = re.compile(r"^\d{1,2}:\d{2}(?:\s?[APMapm]{2})?$")
URL_PATTERN = re.compile(r"^(?:https?://|www\.)\S+$", re.IGNORECASE)

REFERENCE_PREFIXES = (
    "barcode",
    "batch",
    "ean",
    "gtin",
    "lot",
    "pn",
    "qr",
    "ref",
    "reference",
    "serial",
    "sku",
    "sn",
    "upc",
)

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


@dataclass(slots=True)
class OCRTextFilterResult:
    raw_text: str
    filtered_text: str
    provider: str = "heuristic"

    @property
    def has_useful_text(self) -> bool:
        return bool(self.filtered_text.strip())


def _normalize_document_text(value: str) -> str:
    normalized = (value or "").replace("\r\n", "\n").replace("\r", "\n")
    normalized = normalized.replace("\u00a0", " ").replace("\u200b", " ")
    normalized = re.sub(r"[ \t\f\v]+", " ", normalized)
    normalized = re.sub(r"\n{3,}", "\n\n", normalized)
    return normalized.strip()


def _normalize_line(value: str) -> str:
    normalized = _normalize_document_text(value).replace("\n", " ").strip()
    if not normalized:
        return ""

    normalized = normalized.strip(" |¦•*#_=~`^")
    normalized = re.sub(r"\s+([,.;:!?%])", r"\1", normalized)
    normalized = re.sub(r"([(\[])\s+", r"\1", normalized)
    normalized = re.sub(r"\s+([)\]])", r"\1", normalized)
    normalized = re.sub(r"\s{2,}", " ", normalized)
    return normalized.strip(" -|/_")


def _fold_for_matching(value: str) -> str:
    folded = unicodedata.normalize("NFKD", (value or "").casefold())
    return "".join(character for character in folded if not unicodedata.combining(character))


def _line_key(value: str) -> str:
    flattened = "".join(
        character if character.isalnum() or character.isspace() else " "
        for character in _fold_for_matching(value)
    )
    return re.sub(r"\s+", " ", flattened).strip()


def _character_counts(value: str) -> tuple[int, int, int]:
    letters = 0
    digits = 0
    symbols = 0

    for character in value:
        if character.isspace():
            continue
        category = unicodedata.category(character)
        if category.startswith(("L", "M")):
            letters += 1
        elif category.startswith("N"):
            digits += 1
        else:
            symbols += 1

    return letters, digits, symbols


def _looks_like_repeated_noise(value: str) -> bool:
    compact = re.sub(r"\s+", "", value)
    if len(compact) < 5:
        return False
    return len(set(compact.casefold())) <= 2


def _looks_like_reference_line(value: str, *, letters: int, digits: int, words: list[str]) -> bool:
    folded = _fold_for_matching(value)
    compact_ascii = re.sub(r"[^a-z0-9]+", "", folded)
    if not compact_ascii:
        return False

    for prefix in REFERENCE_PREFIXES:
        if compact_ascii.startswith(prefix) and digits >= 3 and len(words) <= 4:
            return True
        if re.match(rf"^{re.escape(prefix)}[\s:#./_-]*[a-z0-9-]{{3,}}$", folded) and digits >= 2:
            return True

    return False


def _looks_like_random_code(
    value: str,
    *,
    letters: int,
    digits: int,
    symbols: int,
    words: list[str],
) -> bool:
    compact = re.sub(r"\s+", "", value)
    if not compact:
        return True

    if URL_PATTERN.match(value) or EMAIL_PATTERN.match(value):
        return True

    if digits >= 8 and letters == 0:
        return True

    if digits >= 5 and digits >= max(letters * 2, 5) and len(words) <= 3 and not any(
        punctuation in value for punctuation in ".!?"
    ):
        return True

    if (
        len(words) <= 2
        and len(compact) >= 6
        and digits >= 3
        and letters <= 4
        and any(separator in compact for separator in "-_/#:")
    ):
        return True

    if digits >= 4 and letters == 0 and symbols >= 1:
        return True

    return False


def _is_structured_numeric_value(value: str) -> bool:
    stripped = value.strip()
    return bool(
        SIMPLE_DATE_PATTERN.match(stripped)
        or TIME_PATTERN.match(stripped)
        or PRICE_PATTERN.match(stripped)
    )


def _looks_like_heading(value: str) -> bool:
    letters, digits, _ = _character_counts(value)
    words = [word for word in value.split() if word]
    if not words or digits > 0:
        return False
    if value.endswith(":"):
        return True
    return len(words) <= 4 and letters >= 3 and value == value.upper()


def _is_meaningful_line(value: str) -> bool:
    normalized = _normalize_line(value)
    if not normalized:
        return False

    words = [word for word in normalized.split() if word]
    letters, digits, symbols = _character_counts(normalized)

    if letters == 0 and _is_structured_numeric_value(normalized):
        return True

    if _looks_like_repeated_noise(normalized):
        return False

    if _looks_like_reference_line(normalized, letters=letters, digits=digits, words=words):
        return False

    if _looks_like_random_code(
        normalized,
        letters=letters,
        digits=digits,
        symbols=symbols,
        words=words,
    ):
        return False

    if letters == 0:
        return False

    if letters <= 2 and digits >= 3:
        return False

    if symbols >= max(letters + digits, 4):
        return False

    if len(words) == 1:
        token = words[0]
        if digits > 0:
            return symbols == 0 and letters >= 2 and digits <= max(2, letters)
        return len(token) >= 3

    return letters >= 3 and (len(words) >= 2 or any(punctuation in normalized for punctuation in ".!?,:;"))


def _remove_overlapping_lines(lines: list[str]) -> list[str]:
    if len(lines) < 2:
        return lines

    keys = [_line_key(line) for line in lines]
    kept: list[str] = []

    for index, line in enumerate(lines):
        key = keys[index]
        if not key:
            continue

        if any(
            other_index != index
            and len(key) >= 12
            and len(key) < len(keys[other_index])
            and key in keys[other_index]
            for other_index in range(len(keys))
        ):
            continue

        kept.append(line)

    return kept


def _join_lines(previous: str, current: str) -> str:
    separator = " "
    if previous.endswith(("/", "-", "(")):
        separator = ""
    return f"{previous.rstrip()}{separator}{current.lstrip()}".strip()


def _should_join_lines(previous: str, current: str) -> bool:
    if not previous or not current:
        return False

    if previous.endswith((".", "!", "?", ";")):
        return False

    if _looks_like_heading(current):
        return False

    if previous.endswith((",", ":", "-", "/", "(")):
        return True

    if current[:1].islower():
        return True

    previous_words = len(previous.split())
    current_words = len(current.split())
    if previous_words <= 4 and current_words <= 10 and len(previous) + len(current) <= 120:
        return True

    return False


def _merge_readable_lines(lines: list[str]) -> list[str]:
    merged: list[str] = []
    for line in lines:
        if not merged:
            merged.append(line)
            continue

        previous = merged[-1]
        if _should_join_lines(previous, line):
            merged[-1] = _join_lines(previous, line)
            continue

        merged.append(line)

    return merged


def _trim_output(text: str, *, mode: OCRFilterMode) -> str:
    normalized = _normalize_document_text(text)
    if not normalized:
        return ""

    limit = int(OCR_TEXT_FILTER_CONFIG[mode]["max_chars"])
    if len(normalized) <= limit:
        return normalized

    cut_at = max(
        normalized.rfind(". ", 0, limit),
        normalized.rfind("! ", 0, limit),
        normalized.rfind("? ", 0, limit),
        normalized.rfind("\n", 0, limit),
    )
    if cut_at >= int(limit * 0.6):
        return normalized[: cut_at + 1].strip()

    space_cut = normalized.rfind(" ", 0, limit)
    if space_cut > 0:
        return f"{normalized[:space_cut].strip()}..."

    return f"{normalized[:limit].strip()}..."


def extract_useful_ocr_text(raw_text: str, *, mode: OCRFilterMode = "realtime") -> str:
    normalized_raw_text = _normalize_document_text(raw_text)
    if not normalized_raw_text:
        return ""

    seen_keys: set[str] = set()
    meaningful_lines: list[str] = []

    for raw_line in normalized_raw_text.split("\n"):
        normalized_line = _normalize_line(raw_line)
        if not normalized_line or not _is_meaningful_line(normalized_line):
            continue

        line_key = _line_key(normalized_line)
        if not line_key or line_key in seen_keys:
            continue

        seen_keys.add(line_key)
        meaningful_lines.append(normalized_line)

    filtered_lines = _merge_readable_lines(_remove_overlapping_lines(meaningful_lines))
    filtered_text = "\n".join(line for line in filtered_lines if line.strip()).strip()
    return _trim_output(filtered_text, mode=mode)


def _extract_gemini_response_text(response: Any) -> str:
    text_value = getattr(response, "text", None)
    if isinstance(text_value, str) and text_value.strip():
        return text_value.strip()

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
            return " ".join(text_parts).strip()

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


def _build_generation_config() -> Any:
    if gemini_types is None:
        return None

    config_kwargs: dict[str, Any] = {
        "temperature": 0,
        "max_output_tokens": 384,
        "response_mime_type": "application/json",
    }

    thinking_config = getattr(gemini_types, "ThinkingConfig", None)
    if thinking_config is not None:
        config_kwargs["thinking_config"] = thinking_config(thinking_budget=0)

    return gemini_types.GenerateContentConfig(**config_kwargs)


def _build_gemini_prompt(*, max_chars: int) -> str:
    return " ".join(
        [
            "You clean OCR text for an accessibility read-aloud feature.",
            "Keep only useful user-facing content in the original language.",
            "Do not translate, invent, or add explanations.",
            "Remove random numbers without context, decorative text, repeated text, barcodes, QR values, serial numbers, product references, URLs, emails, unnecessary symbols, and OCR artifacts.",
            "Keep meaningful content such as product names, instructions, ingredients, warnings, important notices, labels, signs, menu items, and readable document sentences.",
            "If the OCR text is long, keep the important readable content and organize it into short natural paragraphs or sentences.",
            f"Keep the useful_text under {max_chars} characters when possible.",
            'Return JSON only with keys useful_text and has_useful_text.',
        ]
    )


def _should_attempt_ai_refinement(raw_text: str, heuristic_text: str, *, mode: OCRFilterMode) -> bool:
    if not _is_gemini_available():
        return False

    # Realtime OCR should stay deterministic and low-latency. The slower balanced path
    # can still use generative cleanup when the local heuristic result needs help.
    if mode == "realtime":
        return False

    config = OCR_TEXT_FILTER_CONFIG[mode]
    raw_lines = [line for line in _normalize_document_text(raw_text).split("\n") if line.strip()]
    if len(raw_text) < int(config["min_ai_chars"]):
        return False

    if len(heuristic_text) >= int(config["max_chars"] * 0.75):
        return True

    filtered_gap = max(0, len(raw_text) - len(heuristic_text))
    return filtered_gap >= 60 or len(raw_lines) >= 6 or len(heuristic_text) >= 220


async def _refine_with_gemini(
    raw_text: str,
    heuristic_text: str,
    *,
    language: str,
    mode: OCRFilterMode,
) -> str:
    if gemini_types is None:
        return ""

    client = _get_gemini_client()
    generation_config = _build_generation_config()
    if client is None or generation_config is None:
        return ""

    settings = get_settings()
    config = OCR_TEXT_FILTER_CONFIG[mode]
    payload = json.dumps(
        {
            "language_hint": (language or "fr").strip().lower(),
            "raw_ocr_text": raw_text[:4000],
            "heuristic_text": heuristic_text[:2500],
        },
        ensure_ascii=False,
    )

    def _work() -> str:
        response = client.models.generate_content(
            model=(settings.GEMINI_CHAT_MODEL or "").strip() or "gemini-1.5-flash",
            contents=[
                gemini_types.Part.from_text(
                    text=_build_gemini_prompt(max_chars=int(config["max_chars"]))
                ),
                gemini_types.Part.from_text(text=payload),
            ],
            config=generation_config,
        )
        return _extract_gemini_response_text(response)

    try:
        raw_output = await asyncio.wait_for(
            asyncio.to_thread(_work),
            timeout=float(config["timeout_seconds"]),
        )
    except asyncio.TimeoutError:
        logger.warning(
            "OCR text refinement timed out after %.1f seconds.",
            float(config["timeout_seconds"]),
        )
        return ""
    except Exception:
        logger.exception("OCR text refinement failed.")
        return ""

    json_text = _extract_json_object(raw_output)
    if not json_text:
        return ""

    try:
        payload_data = json.loads(json_text)
    except json.JSONDecodeError:
        return ""

    if not isinstance(payload_data, dict):
        return ""

    candidate_text = _normalize_document_text(str(payload_data.get("useful_text") or ""))
    if not candidate_text:
        return ""

    return _trim_output(candidate_text, mode=mode)


async def finalize_ocr_text(
    raw_text: str,
    *,
    language: str = "fr",
    mode: OCRFilterMode = "realtime",
) -> OCRTextFilterResult:
    normalized_raw_text = _normalize_document_text(raw_text)
    heuristic_text = extract_useful_ocr_text(normalized_raw_text, mode=mode)
    result = OCRTextFilterResult(
        raw_text=normalized_raw_text,
        filtered_text=heuristic_text,
        provider="heuristic",
    )
    if not heuristic_text or not _should_attempt_ai_refinement(
        normalized_raw_text,
        heuristic_text,
        mode=mode,
    ):
        return result

    refined_text = await _refine_with_gemini(
        normalized_raw_text,
        heuristic_text,
        language=language,
        mode=mode,
    )
    if not refined_text:
        return result

    return OCRTextFilterResult(
        raw_text=normalized_raw_text,
        filtered_text=refined_text,
        provider="gemini",
    )


__all__ = [
    "OCRTextFilterResult",
    "extract_useful_ocr_text",
    "finalize_ocr_text",
]
