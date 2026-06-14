import asyncio
import logging
from dataclasses import dataclass
from io import BytesIO
from typing import Any

from PIL import Image

from app.core.config import get_settings

try:
    from google import genai
    from google.genai import types as gemini_types
except Exception:  # pragma: no cover - optional dependency in some environments
    genai = None
    gemini_types = None

logger = logging.getLogger(__name__)

NO_TEXT_SENTINEL = "NO_TEXT_DETECTED"
GEMINI_OCR_TIMEOUT_SECONDS = 4.5
DEFAULT_GEMINI_OCR_MODELS = (
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.0-flash-lite",
)
GEMINI_OCR_MAX_IMAGE_SIDE = 2048

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


@dataclass(slots=True)
class GeminiOCRResult:
    model: str
    text: str
    provider: str = "gemini"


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


def _candidate_gemini_ocr_models() -> tuple[str, ...]:
    settings = get_settings()
    configured_model = (settings.GEMINI_CHAT_MODEL or "").strip()
    ordered: list[str] = []
    seen: set[str] = set()

    for candidate in (configured_model, *DEFAULT_GEMINI_OCR_MODELS):
        normalized = candidate.strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        ordered.append(normalized)

    return tuple(ordered)


def _build_ocr_prompt() -> str:
    return " ".join(
        [
            "Extract all visible text from this image and return plain text only.",
            "Preserve the original language, script, accents, punctuation, numbers, and line breaks.",
            "Keep the natural reading order.",
            "Do not translate, summarize, explain, transliterate, or add Markdown.",
            "If part of the text is unreadable, skip that part instead of guessing.",
            f"If no readable text is visible, respond exactly with {NO_TEXT_SENTINEL}.",
        ]
    )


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
            return "\n".join(text_parts).strip()

    return ""


def _is_no_text_response(value: str) -> bool:
    normalized = (value or "").strip().upper()
    return not normalized or normalized == NO_TEXT_SENTINEL or NO_TEXT_SENTINEL in normalized


def _prepare_image_bytes(image: Image.Image) -> bytes:
    prepared = image.convert("RGB").copy()
    prepared.thumbnail((GEMINI_OCR_MAX_IMAGE_SIDE, GEMINI_OCR_MAX_IMAGE_SIDE), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    prepared.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


async def extract_text_with_gemini(image: Image.Image) -> GeminiOCRResult | None:
    if not _is_gemini_available() or gemini_types is None:
        return None

    client = _get_gemini_client()
    if client is None:
        return None

    image_bytes = _prepare_image_bytes(image)

    for model_name in _candidate_gemini_ocr_models():
        def _work() -> Any:
            return client.models.generate_content(
                model=model_name,
                contents=[
                    gemini_types.Part.from_text(text=_build_ocr_prompt()),
                    gemini_types.Part.from_bytes(data=image_bytes, mime_type="image/png"),
                ],
                config=gemini_types.GenerateContentConfig(
                    temperature=0,
                    max_output_tokens=2048,
                ),
            )

        try:
            response = await asyncio.wait_for(
                asyncio.to_thread(_work),
                timeout=GEMINI_OCR_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError:
            logger.warning(
                "Gemini OCR fallback timed out after %.1f seconds. model=%s",
                GEMINI_OCR_TIMEOUT_SECONDS,
                model_name,
            )
            return None
        except Exception as exc:
            logger.warning("Gemini OCR fallback failed. model=%s error=%s", model_name, exc)
            continue

        response_text = _extract_gemini_response_text(response).strip()
        if _is_no_text_response(response_text):
            return GeminiOCRResult(model=model_name, text="")

        if response_text:
            return GeminiOCRResult(model=model_name, text=response_text)

    return None


__all__ = [
    "GeminiOCRResult",
    "NO_TEXT_SENTINEL",
    "extract_text_with_gemini",
]
