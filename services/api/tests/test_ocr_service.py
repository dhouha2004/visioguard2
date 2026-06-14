import pytest
from PIL import Image

from app.core.config import reload_settings
from app.services.ai_ocr_gemini import (
    NO_TEXT_SENTINEL,
    _candidate_gemini_ocr_models,
    _is_no_text_response,
)
from app.services.ai_ocr import OCRCandidate, OCRService, _build_easyocr_profiles
from app.services.ocr_text_filter import extract_useful_ocr_text, finalize_ocr_text


def test_build_easyocr_profiles_auto_uses_latin_and_arabic_families():
    profiles = _build_easyocr_profiles("auto")

    assert profiles[0][0] == "latin:auto"
    assert "fr" in profiles[0][1]
    assert "es" in profiles[0][1]
    assert profiles[1][0] == "arabic:auto"
    assert profiles[1][1] == ("ar", "fa", "ur", "ug", "en")


def test_build_easyocr_profiles_specific_latin_language_keeps_target_first():
    profiles = _build_easyocr_profiles("es")

    assert profiles[0][0] == "latin:es"
    assert profiles[0][1][:3] == ("es", "en", "fr")
    assert profiles[1][0] == "latin:auto"


def test_candidate_gemini_ocr_models_prefers_configured_model(monkeypatch):
    monkeypatch.setenv("GEMINI_CHAT_MODEL", "gemini-custom-vision")
    reload_settings()

    try:
        models = _candidate_gemini_ocr_models()
    finally:
        monkeypatch.delenv("GEMINI_CHAT_MODEL", raising=False)
        reload_settings()

    assert models[0] == "gemini-custom-vision"
    assert "gemini-2.5-flash" in models


def test_is_no_text_response_detects_sentinel():
    assert _is_no_text_response(f"  {NO_TEXT_SENTINEL}  ")
    assert _is_no_text_response(f"Result: {NO_TEXT_SENTINEL}")
    assert not _is_no_text_response("Bonjour tout le monde")


@pytest.mark.asyncio
async def test_ocr_balanced_uses_tesseract_fallback_variants(monkeypatch):
    service = OCRService()
    service._use_tesseract = True
    seen_variants: list[str] = []

    async def fake_run_easyocr_candidates(variants, language, mode):
        del variants, language, mode
        return []

    async def fake_run_tesseract_candidates(variants, language):
        del language
        seen_variants.extend(variant_name for variant_name, _ in variants)
        return [
            OCRCandidate(
                provider="tesseract",
                variant="original",
                text="HELLO",
                confidence=0.94,
                blocks=[
                    {
                        "text": "HELLO",
                        "confidence": 0.94,
                        "x": 0,
                        "y": 0,
                        "width": 12,
                        "height": 12,
                    }
                ],
            )
        ]

    monkeypatch.setattr(
        "app.services.ai_ocr._build_variants",
        lambda image, mode="balanced": [("original", image)],
    )
    monkeypatch.setattr(service, "_run_easyocr_candidates", fake_run_easyocr_candidates)
    monkeypatch.setattr(service, "_run_tesseract_candidates", fake_run_tesseract_candidates)

    image = Image.new("RGB", (64, 64), color="white")
    result = await service.read_text(image, "en", mode="balanced")

    assert result["text"] == "HELLO"
    assert result["provider"] == "tesseract"
    assert seen_variants == ["original"]


@pytest.mark.asyncio
async def test_ocr_realtime_fast_pass_uses_primary_profile_and_returns_early(monkeypatch):
    service = OCRService()
    captured_call: dict[str, object] = {}

    async def fake_easyocr_read(image, reader_languages, variant_name, mode, profile_name):
        del image
        captured_call.update(
            {
                "reader_languages": reader_languages,
                "variant_name": variant_name,
                "mode": mode,
                "profile_name": profile_name,
            }
        )
        return OCRCandidate(
            provider="easyocr",
            variant=variant_name,
            text="Emergency exit.",
            confidence=0.89,
            blocks=[
                {
                    "text": "Emergency exit.",
                    "confidence": 0.89,
                    "x": 0,
                    "y": 0,
                    "width": 48,
                    "height": 12,
                }
            ],
            profile=profile_name,
            raw_text="Emergency exit.",
        )

    async def fail_run_easyocr_candidates(*args, **kwargs):
        del args, kwargs
        pytest.fail("Realtime OCR should return before the slower candidate sweep when the quick pass succeeds.")

    monkeypatch.setattr("app.services.ai_ocr._prepare_base_image", lambda image, target_dimension: image)
    monkeypatch.setattr(service, "_easyocr_read", fake_easyocr_read)
    monkeypatch.setattr(service, "_run_easyocr_candidates", fail_run_easyocr_candidates)

    image = Image.new("RGB", (64, 64), color="white")
    result = await service.read_text(image, "en", mode="realtime")

    assert captured_call == {
        "reader_languages": ("en", "fr"),
        "variant_name": "original",
        "mode": "realtime",
        "profile_name": "latin:en",
    }
    assert result["text"] == "Emergency exit."
    assert result["confidence"] == 0.89
    assert result["ocr_profile"] == "latin:en"
    assert result["provider"] == "easyocr"


@pytest.mark.asyncio
async def test_ocr_realtime_low_confidence_first_pass_compares_variants_before_returning(monkeypatch):
    service = OCRService()
    call_sequence: list[tuple[str, str]] = []

    async def fake_easyocr_read(image, reader_languages, variant_name, mode, profile_name):
        del image, reader_languages, profile_name
        call_sequence.append((variant_name, mode))
        if variant_name == "original":
            return OCRCandidate(
                provider="easyocr",
                variant="original",
                text="Exit",
                confidence=0.41,
                blocks=[
                    {
                        "text": "Exit",
                        "confidence": 0.41,
                        "x": 0,
                        "y": 0,
                        "width": 20,
                        "height": 12,
                    }
                ],
                profile="latin:en",
                raw_text="Exit",
            )

        return OCRCandidate(
            provider="easyocr",
            variant=variant_name,
            text="Emergency exit.",
            confidence=0.91,
            blocks=[
                {
                    "text": "Emergency exit.",
                    "confidence": 0.91,
                    "x": 0,
                    "y": 0,
                    "width": 48,
                    "height": 12,
                }
            ],
            profile="latin:en",
            raw_text="Emergency exit.",
        )

    monkeypatch.setattr(
        "app.services.ai_ocr._prepare_base_image",
        lambda image, target_dimension: image,
    )
    monkeypatch.setattr(
        "app.services.ai_ocr._build_variants",
        lambda image, mode="balanced": [("original", image), ("preprocessed", image)],
    )
    monkeypatch.setattr(service, "_easyocr_read", fake_easyocr_read)

    image = Image.new("RGB", (64, 64), color="white")
    result = await service.read_text(image, "en", mode="realtime")

    assert call_sequence == [("original", "realtime"), ("preprocessed", "realtime")]
    assert result["text"] == "Emergency exit."
    assert result["confidence"] == 0.91
    assert result["provider"] == "easyocr"


@pytest.mark.asyncio
async def test_finalize_ocr_text_realtime_skips_ai_refinement(monkeypatch):
    async def fail_refine(*args, **kwargs):
        del args, kwargs
        pytest.fail("Realtime OCR text cleanup should not call Gemini refinement.")

    monkeypatch.setattr("app.services.ocr_text_filter._is_gemini_available", lambda: True)
    monkeypatch.setattr("app.services.ocr_text_filter._refine_with_gemini", fail_refine)

    raw_text = "\n".join(
        [
            "Keep refrigerated after opening.",
            "Milk, sugar, cocoa powder.",
            "Contains allergens: milk.",
            "Store in a cool dry place.",
            "Best served chilled.",
            "Shake well before use.",
        ]
    )

    result = await finalize_ocr_text(raw_text, language="en", mode="realtime")

    assert result.provider == "heuristic"
    assert result.filtered_text


def test_extract_useful_ocr_text_removes_noise_and_duplicates():
    raw_text = "\n".join(
        [
            "REF-45879",
            "000000123456",
            "Keep refrigerated after opening.",
            "Keep refrigerated after opening.",
            "Milk, sugar, cocoa powder.",
        ]
    )

    result = extract_useful_ocr_text(raw_text, mode="realtime")

    assert result == "Keep refrigerated after opening.\nMilk, sugar, cocoa powder."


def test_extract_useful_ocr_text_returns_empty_for_noise_only():
    raw_text = "\n".join(
        [
            "A1254-XZ 5489 ####",
            "REF-45879",
            "000000123456",
        ]
    )

    result = extract_useful_ocr_text(raw_text, mode="realtime")

    assert result == ""


def test_extract_useful_ocr_text_joins_related_lines_naturally():
    raw_text = "\n".join(
        [
            "Keep refrigerated after",
            "opening.",
            "Ingredients:",
            "Milk, sugar, cocoa powder.",
        ]
    )

    result = extract_useful_ocr_text(raw_text, mode="realtime")

    assert result == "Keep refrigerated after opening.\nIngredients: Milk, sugar, cocoa powder."
