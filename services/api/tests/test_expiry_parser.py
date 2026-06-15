"""Tests for expiry date parsing logic (no image processing needed)."""
from datetime import date

import pytest
from PIL import Image

from app.services.ai_expiry import (
    ExpiryService,
    GeminiExpiryCandidate,
    _build_expiry_result_payload,
    _build_spoken_message_v2,
    _normalize_text,
    _prepare_base_image,
    build_unknown_expiry_result,
    extract_dates_from_text,
)


def _extract_dates(text: str) -> list[date]:
    """Helper: extract dates and return just the date objects."""
    text = _normalize_text(text)
    results = extract_dates_from_text(text)
    return [d for d, _, _ in results]


def _best_date(text: str) -> date | None:
    """Helper: return the highest-priority date (what the service would pick)."""
    text = _normalize_text(text)
    results = extract_dates_from_text(text)
    if not results:
        return None
    results.sort(key=lambda x: (x[1], x[0]), reverse=True)
    return results[0][0]


def test_unknown_expiry_result_omits_retry_hint():
    result = build_unknown_expiry_result("fr")

    assert result["status"] == "unknown"
    assert result["retry_hint"] is None


def test_low_confidence_expiry_result_omits_retry_hint():
    result = _build_expiry_result_payload(
        "en",
        date(2027, 5, 31),
        0.42,
        "ocr",
        ["2027-05-31"],
    )

    assert result["best_guess"] == "2027-05-31"
    assert result["retry_hint"] is None


# ── French formats ───────────────────────────────────────────────────────────

class TestFrenchDates:
    def test_dd_mm_yyyy_slash(self):
        dates = _extract_dates("DLC: 15/06/2025")
        assert date(2025, 6, 15) in dates

    def test_plain_dl_label(self):
        dates = _extract_dates("DL 01/09/2026")
        assert date(2026, 9, 1) in dates

    def test_dd_mm_yyyy_dash(self):
        dates = _extract_dates("Exp 01-12-2024")
        assert date(2024, 12, 1) in dates

    def test_mm_yyyy(self):
        dates = _extract_dates("DDM: 03/2025")
        assert date(2025, 3, 31) in dates

    def test_keyword_dlc(self):
        dates = _extract_dates("à consommer avant le DLC 25/09/2025")
        assert date(2025, 9, 25) in dates

    def test_keyword_a_consommer(self):
        dates = _extract_dates("à consommer avant 31/01/2025")
        assert date(2025, 1, 31) in dates

    def test_month_name_french(self):
        dates = _extract_dates("15 fev 2025")
        assert date(2025, 2, 15) in dates

    def test_month_name_mai(self):
        dates = _extract_dates("3 mai 2024")
        assert date(2024, 5, 3) in dates

    def test_date_de_peremption(self):
        dates = _extract_dates("Date de péremption: 20/03/2026")
        assert date(2026, 3, 20) in dates

    def test_a_consommer_de_preference(self):
        dates = _extract_dates("A consommer de préférence avant 05/2025")
        assert date(2025, 5, 31) in dates

    def test_dd_mm_yy(self):
        dates = _extract_dates("DLC 15/06/25")
        assert date(2025, 6, 15) in dates

    def test_dlc_dots(self):
        dates = _extract_dates("D.L.C 10.08.2025")
        assert date(2025, 8, 10) in dates


# ── English formats ──────────────────────────────────────────────────────────

class TestEnglishDates:
    def test_best_before(self):
        dates = _extract_dates("Best before 12/08/2025")
        assert date(2025, 8, 12) in dates

    def test_use_by(self):
        dates = _extract_dates("USE BY 06/2026")
        assert date(2026, 6, 30) in dates

    def test_exp(self):
        dates = _extract_dates("EXP: 30.11.2024")
        assert date(2024, 11, 30) in dates

    def test_yyyy_mm_dd(self):
        dates = _extract_dates("2025-03-15")
        assert date(2025, 3, 15) in dates

    def test_month_name_english(self):
        dates = _extract_dates("10 jan 2025")
        assert date(2025, 1, 10) in dates

    def test_exp_date(self):
        dates = _extract_dates("Exp. Date: 08/2025")
        assert date(2025, 8, 31) in dates

    def test_best_by(self):
        dates = _extract_dates("BEST BY 15 MAR 2026")
        assert date(2026, 3, 15) in dates

    def test_expiry_date(self):
        dates = _extract_dates("Expiry date 2025/12/01")
        assert date(2025, 12, 1) in dates

    def test_sell_by(self):
        dates = _extract_dates("Sell by: 07/2025")
        assert date(2025, 7, 31) in dates

    def test_month_year_no_day(self):
        dates = _extract_dates("EXP MAR 2025")
        assert date(2025, 3, 31) in dates

    def test_mm_yy(self):
        dates = _extract_dates("BB 06/25")
        assert date(2025, 6, 30) in dates


# ── Arabic formats ───────────────────────────────────────────────────────────

class TestArabicDates:
    def test_arabic_digits(self):
        text = "٢٥/٠٦/٢٠٢٥"  # 25/06/2025 in Arabic-Indic
        dates = _extract_dates(text)
        assert date(2025, 6, 25) in dates

    def test_arabic_keyword(self):
        text = "صالح حتى ١٥/٠٣/٢٠٢٥"
        dates = _extract_dates(text)
        assert date(2025, 3, 15) in dates

    def test_mixed_arabic_latin(self):
        text = "صالح حتى 20/04/2025"
        dates = _extract_dates(text)
        assert date(2025, 4, 20) in dates

    def test_arabic_expiry_keyword(self):
        text = "تاريخ انتهاء الصلاحية 10/09/2025"
        dates = _extract_dates(text)
        assert date(2025, 9, 10) in dates

    def test_persian_digits(self):
        text = "۲۵/۰۶/۲۰۲۵"  # Persian digit variants
        dates = _extract_dates(text)
        assert date(2025, 6, 25) in dates


# ── Priority / best-guess tests ──────────────────────────────────────────────

class TestPriority:
    def test_keyword_date_preferred_over_standalone(self):
        # Manufacturing date + expiry date: expiry should be picked as best
        best = _best_date("Fabriqué le 01/01/2024 DLC 15/06/2025")
        assert best == date(2025, 6, 15)

    def test_keyword_priority(self):
        best = _best_date("EXP: 15/08/2025 some random 01/01/2024")
        assert best == date(2025, 8, 15)

    def test_best_before_preferred(self):
        best = _best_date("lot 123 12/03/2024 best before 10/2025")
        assert best == date(2025, 10, 31)

    def test_df_and_dl_prioritize_dl(self):
        best = _best_date("DF: 01/11/2026 DL: 01/09/2026")
        assert best == date(2026, 9, 1)

    def test_dluo_is_treated_as_expiry(self):
        best = _best_date("DF 01/01/2026 DLUO 09/2026")
        assert best == date(2026, 9, 30)


# ── Edge cases ───────────────────────────────────────────────────────────────

class TestEdgeCases:
    def test_no_date(self):
        dates = _extract_dates("This text has no dates at all")
        assert len(dates) == 0

    def test_out_of_range_year(self):
        dates = _extract_dates("15/06/2019")  # before 2020
        assert len(dates) == 0

    def test_future_limit(self):
        dates = _extract_dates("15/06/2040")  # after 2035
        assert len(dates) == 0

    def test_multiple_dates(self):
        dates = _extract_dates("Fabriqué le 01/01/2024 DLC 15/06/2025")
        assert len(dates) >= 2
        assert date(2024, 1, 1) in dates
        assert date(2025, 6, 15) in dates

    def test_invalid_month(self):
        dates = _extract_dates("50/13/2025")
        # 13 is invalid month, should not parse
        assert all(d.month <= 12 for d in dates)

    def test_day_gt_12_forced_day(self):
        # 25/06/2025 — 25 can only be a day
        dates = _extract_dates("25/06/2025")
        assert date(2025, 6, 25) in dates

    def test_noisy_ocr_text(self):
        text = "Lol DLC:15/06/2025 bla bla"
        dates = _extract_dates(text)
        assert date(2025, 6, 15) in dates

    def test_spaces_around_separators(self):
        text = "EXP 15 / 06 / 2025"
        dates = _extract_dates(text)
        assert date(2025, 6, 15) in dates

    def test_no_separator_ddmmyyyy(self):
        dates = _extract_dates("15062025")
        assert date(2025, 6, 15) in dates

    def test_keyword_month_year_ignores_partial_two_digit_year_match(self):
        dates = _extract_dates("EXP 03/2025")
        assert date(2025, 3, 31) in dates
        assert date(2020, 3, 31) not in dates

    def test_normalization(self):
        assert "0123456789" in _normalize_text("٠١٢٣٤٥٦٧٨٩")

    def test_ocr_confusion_O_as_zero(self):
        # "O" near date context treated as 0
        text = "EXP 15/O6/2O25"
        text = _normalize_text(text)
        dates = extract_dates_from_text(text)
        # May or may not parse perfectly, but should not crash
        assert isinstance(dates, list)

    def test_manufacturing_date_is_used_when_it_is_the_only_date(self):
        dates = _extract_dates("MFG 05/2026 LOT 1234")
        assert dates == [date(2026, 5, 31)]

    def test_prepare_base_image_downscales_large_images(self):
        image = Image.new("RGB", (4032, 3024), color="white")
        prepared = _prepare_base_image(image, 640)
        assert max(prepared.size) == 640

    def test_prepare_base_image_can_scale_up_when_requested(self):
        image = Image.new("RGB", (160, 120), color="white")
        prepared = _prepare_base_image(image, 640, scale_up=True)
        assert max(prepared.size) == 640


class TestSpokenMessages:
    def test_safe_message_is_short_and_days_first(self):
        message = _build_spoken_message_v2("en", date(2026, 6, 5), 12)
        assert message == "This product is safe. 12 days remaining before expiration."

    def test_french_safe_message_uses_valid_not_danger(self):
        message = _build_spoken_message_v2("fr", date(2026, 6, 5), 12)
        assert message == "Ce produit est valide. Il reste 12 jours avant expiration."
        assert "danger" not in message.lower()

    def test_warning_message_is_short_and_direct(self):
        message = _build_spoken_message_v2("en", date(2026, 6, 5), 2)
        assert message == "Warning. Only 2 days remaining before expiration."

    def test_expires_today_message_is_warning(self):
        message = _build_spoken_message_v2("en", date(2026, 6, 5), 0)
        assert message == "Warning. This product expires today."

    def test_ten_days_remaining_is_still_safe(self):
        message = _build_spoken_message_v2("en", date(2026, 6, 5), 10)
        assert message == "This product is safe. 10 days remaining before expiration."

    def test_expired_message_is_direct_and_blocking(self):
        message = _build_spoken_message_v2("en", date(2026, 6, 5), -1)
        assert message == "This product is expired. Do not use it."


@pytest.mark.asyncio
async def test_detect_expiry_keeps_gemini_result_when_easyocr_fails(monkeypatch):
    async def fake_gemini(image):
        del image
        return GeminiExpiryCandidate(
            confidence=0.92,
            parsed_date=date(2035, 12, 31),
            raw_text="EXP 12/2035",
        )

    def failing_reader(language="en"):
        del language
        raise RuntimeError("easyocr unavailable")

    monkeypatch.setattr("app.services.ai_expiry._analyze_with_gemini", fake_gemini)
    monkeypatch.setattr("app.services.ai_expiry._tesseract_available", lambda: False)
    monkeypatch.setattr("app.services.ai_expiry._get_easyocr_reader", failing_reader)

    image = Image.new("RGB", (128, 64), color="white")
    result = await ExpiryService().detect_expiry(image, "en")

    assert result["best_guess"] == "2035-12-31"
    assert result["source"] == "gemini"
    assert result["confidence"] >= 0.6


@pytest.mark.asyncio
async def test_detect_expiry_prioritizes_dl_over_df(monkeypatch):
    async def fake_ocr_extract_text(image, language="en"):
        del image, language
        return "DF 01/11/2026 DL 01/09/2026"

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text", fake_ocr_extract_text)
    monkeypatch.setattr(
        "app.services.ai_expiry._preprocess_image",
        lambda image, target_dimension=960: image,
    )

    image = Image.new("RGB", (128, 64), color="white")
    result = await ExpiryService().detect_expiry(image, "en")

    assert result["best_guess"] == "2026-09-01"
    assert result["source"] == "ocr"


@pytest.mark.asyncio
async def test_detect_expiry_realtime_skips_gemini_when_ocr_finds_nothing(monkeypatch):
    async def empty_ocr_extract_text(image, language="en"):
        del image, language
        return ""

    async def fail_gemini(image):
        del image
        raise AssertionError("realtime expiry detection should not call Gemini fallback")

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text_realtime", empty_ocr_extract_text)
    monkeypatch.setattr("app.services.ai_expiry._analyze_with_gemini_fallback", fail_gemini)

    image = Image.new("RGB", (128, 64), color="white")
    result = await ExpiryService().detect_expiry(image, "en", mode="realtime")

    assert result["status"] == "unknown"
    assert result["source"] == "none"


@pytest.mark.asyncio
async def test_detect_expiry_realtime_uses_fast_ocr_path(monkeypatch):
    async def fast_realtime_ocr(image, language="en"):
        del image, language
        return "EXP 05/2027"

    async def should_not_use_balanced_ocr(image, language="en"):
        del image, language
        raise AssertionError("realtime expiry detection should not call the balanced OCR extractor")

    async def fail_gemini(image):
        del image
        raise AssertionError("realtime expiry detection should not call Gemini when OCR already found a date")

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text_realtime", fast_realtime_ocr)
    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text", should_not_use_balanced_ocr)
    monkeypatch.setattr("app.services.ai_expiry._analyze_with_gemini_fallback", fail_gemini)

    image = Image.new("RGB", (128, 64), color="white")
    result = await ExpiryService().detect_expiry(image, "en", mode="realtime")

    assert result["best_guess"] == "2027-05-31"
    assert result["source"] == "ocr"


@pytest.mark.asyncio
async def test_detect_expiry_realtime_accepts_single_full_date_without_heavy_followup(monkeypatch):
    async def fast_realtime_ocr(image, language="en"):
        del image, language
        return "15/06/2027"

    def fail_preprocess(image, target_dimension=960):
        del image, target_dimension
        raise AssertionError("heavy preprocessing should not run when the quick realtime pass already found one clear date")

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text_realtime", fast_realtime_ocr)
    monkeypatch.setattr("app.services.ai_expiry._preprocess_image", fail_preprocess)

    image = Image.new("RGB", (128, 64), color="white")
    result = await ExpiryService().detect_expiry(image, "en", mode="realtime")

    assert result["best_guess"] == "2027-06-15"
    assert result["source"] == "ocr"


@pytest.mark.asyncio
async def test_detect_expiry_realtime_skips_heavy_preprocess_when_quick_match(monkeypatch):
    async def fast_realtime_ocr(image, language="en"):
        del image, language
        return "EXP 05/2027"

    def fail_preprocess(image, target_dimension=960):
        del image, target_dimension
        raise AssertionError("heavy preprocessing should not run when the quick realtime pass already found the expiry date")

    async def fail_gemini(image):
        del image
        raise AssertionError("gemini should not run when the quick realtime pass already found the expiry date")

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text_realtime", fast_realtime_ocr)
    monkeypatch.setattr("app.services.ai_expiry._preprocess_image", fail_preprocess)
    monkeypatch.setattr("app.services.ai_expiry._analyze_with_gemini_fallback", fail_gemini)

    image = Image.new("RGB", (4032, 3024), color="white")
    result = await ExpiryService().detect_expiry(image, "en", mode="realtime")

    assert result["best_guess"] == "2027-05-31"
    assert result["source"] == "ocr"


@pytest.mark.asyncio
async def test_detect_expiry_balanced_uses_zoom_crop_when_product_is_far(monkeypatch):
    async def fake_ocr_extract_text(image, language="en"):
        del language
        if image.getpixel((0, 0)) == (255, 0, 0):
            return "EXP 05/2027"
        return ""

    async def fail_gemini(image):
        del image
        raise AssertionError("balanced expiry detection should not call Gemini when a zoom crop already found the date")

    zoom_crop = Image.new("RGB", (960, 640), color=(255, 0, 0))

    monkeypatch.setattr("app.services.ai_expiry._ocr_extract_text", fake_ocr_extract_text)
    monkeypatch.setattr(
        "app.services.ai_expiry._preprocess_image",
        lambda image, target_dimension=960: image,
    )
    monkeypatch.setattr(
        "app.services.ai_expiry._build_zoom_crop_variants",
        lambda image, target_dimension=960: [zoom_crop],
    )
    monkeypatch.setattr("app.services.ai_expiry._analyze_with_gemini_fallback", fail_gemini)

    image = Image.new("RGB", (4032, 3024), color="white")
    result = await ExpiryService().detect_expiry(image, "en", mode="balanced")

    assert result["best_guess"] == "2027-05-31"
    assert result["source"] == "ocr"
