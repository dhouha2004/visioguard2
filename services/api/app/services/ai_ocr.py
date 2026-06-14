import asyncio
import contextlib
import io
import logging
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageEnhance, ImageFilter, ImageOps, ImageStat

from app.services.ocr_text_filter import extract_useful_ocr_text

logger = logging.getLogger(__name__)

# EasyOCR reader cache (singleton per language combo)
_readers: dict[str, object] = {}

LATIN_EASYOCR_LANGS = (
    "af",
    "az",
    "bs",
    "cs",
    "cy",
    "da",
    "de",
    "en",
    "es",
    "et",
    "fr",
    "ga",
    "hr",
    "hu",
    "id",
    "is",
    "it",
    "ku",
    "la",
    "lt",
    "lv",
    "mi",
    "ms",
    "mt",
    "nl",
    "no",
    "oc",
    "pi",
    "pl",
    "pt",
    "ro",
    "rs_latin",
    "sk",
    "sl",
    "sq",
    "sv",
    "sw",
    "tl",
    "tr",
    "uz",
    "vi",
)
ARABIC_EASYOCR_LANGS = ("ar", "fa", "ur", "ug", "en")
LATIN_EASYOCR_LANG_SET = set(LATIN_EASYOCR_LANGS)
ARABIC_EASYOCR_LANG_SET = {"ar", "fa", "ur", "ug"}
AUTO_OCR_LANGUAGE_ALIASES = {"", "all", "any", "auto", "detect", "multi", "multilingual"}

TESSERACT_LANGS = {
    "fr": "fra",
    "en": "eng",
    "ar": "ara",
}

MIN_CONFIDENCE_FOR_SHORT_TEXT = 0.18
MIN_MEANINGFUL_TEXT_LENGTH = 3
FAST_ACCEPT_CONFIDENCE = 0.72
FAST_ACCEPT_TEXT_LENGTH = 10
LOW_LIGHT_MEAN_THRESHOLD = 110
REALTIME_MAX_IMAGE_DIMENSION = 1280
BALANCED_MAX_IMAGE_DIMENSION = 1600
OCRMode = Literal["realtime", "balanced"]


@dataclass(slots=True)
class OCRCandidate:
    provider: str
    variant: str
    text: str
    confidence: float
    blocks: list[dict]
    profile: str = ""
    raw_text: str = ""

    @property
    def score(self) -> float:
        text_bonus = min(len(self.text), 200) / 100
        block_bonus = min(len(self.blocks), 12) * 0.03
        return (self.confidence * 2.5) + text_bonus + block_bonus


def _normalize_text(text: str) -> str:
    return " ".join((text or "").split()).strip()


def _looks_meaningful(text: str, confidence: float) -> bool:
    normalized = _normalize_text(text)
    if not normalized:
        return False

    if len(normalized) >= MIN_MEANINGFUL_TEXT_LENGTH:
        return True

    return confidence >= MIN_CONFIDENCE_FOR_SHORT_TEXT


def _preprocess_for_ocr(image: Image.Image) -> Image.Image:
    """OpenCV preprocessing: resize -> grayscale -> denoise -> adaptive threshold."""
    try:
        import cv2
        import numpy as np
    except ImportError:
        return image

    img = np.array(image)

    h, w = img.shape[:2]
    if max(h, w) < 1200:
        scale = 1200 / max(h, w)
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    if len(img.shape) == 3:
        gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    else:
        gray = img

    denoised = cv2.bilateralFilter(gray, 9, 75, 75)
    thresh = cv2.adaptiveThreshold(
        denoised, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 9
    )

    return Image.fromarray(thresh)


def _enhance_for_low_light(image: Image.Image) -> Image.Image:
    grayscale = ImageOps.grayscale(image)
    contrasted = ImageOps.autocontrast(grayscale)
    brightened = ImageEnhance.Contrast(contrasted).enhance(1.6)
    return brightened.filter(ImageFilter.SHARPEN)


def _invert_image(image: Image.Image) -> Image.Image:
    return ImageOps.invert(ImageOps.grayscale(image))


def _prepare_base_image(image: Image.Image, *, target_dimension: int) -> Image.Image:
    rgb = image.convert("RGB")
    largest_dimension = max(rgb.size)
    if largest_dimension <= target_dimension:
        return rgb

    scale = target_dimension / largest_dimension
    resized_width = max(1, int(rgb.width * scale))
    resized_height = max(1, int(rgb.height * scale))
    return rgb.resize((resized_width, resized_height), Image.Resampling.LANCZOS)


def _is_low_light(image: Image.Image) -> bool:
    grayscale = ImageOps.grayscale(image)
    return float(ImageStat.Stat(grayscale).mean[0]) < LOW_LIGHT_MEAN_THRESHOLD


def _build_variants(image: Image.Image, mode: OCRMode = "balanced") -> list[tuple[str, Image.Image]]:
    target_dimension = REALTIME_MAX_IMAGE_DIMENSION if mode == "realtime" else BALANCED_MAX_IMAGE_DIMENSION
    rgb = _prepare_base_image(image, target_dimension=target_dimension)
    preprocessed = _preprocess_for_ocr(rgb)
    variants = [
        ("preprocessed", preprocessed),
        ("original", rgb),
    ]
    if mode == "balanced" or _is_low_light(rgb):
        variants.append(("low_light", _enhance_for_low_light(rgb)))
    return variants


def _normalize_ocr_language(language: str | None) -> str:
    normalized = (language or "").strip().lower().replace("_", "-")
    if not normalized:
        return "auto"

    if normalized in AUTO_OCR_LANGUAGE_ALIASES:
        return "auto"

    if normalized == "rs":
        return "rs_latin"

    if "-" in normalized:
        base_language = normalized.split("-", 1)[0]
        if base_language == "rs":
            return "rs_latin"
        return base_language

    return normalized


def _dedupe_languages(*languages: str) -> tuple[str, ...]:
    return tuple(dict.fromkeys(language for language in languages if language))


def _build_easyocr_profiles(language: str | None) -> list[tuple[str, tuple[str, ...]]]:
    normalized_language = _normalize_ocr_language(language)

    if normalized_language == "auto":
        return [
            ("latin:auto", LATIN_EASYOCR_LANGS),
            ("arabic:auto", ARABIC_EASYOCR_LANGS),
        ]

    if normalized_language in ARABIC_EASYOCR_LANG_SET:
        return [
            (f"arabic:{normalized_language}", ARABIC_EASYOCR_LANGS),
            ("latin:auto", LATIN_EASYOCR_LANGS),
        ]

    if normalized_language in LATIN_EASYOCR_LANG_SET:
        specific_profile_languages = _dedupe_languages(
            normalized_language,
            "en",
            "fr" if normalized_language != "fr" else "",
        )
        profiles = [(f"latin:{normalized_language}", specific_profile_languages)]
        if specific_profile_languages != LATIN_EASYOCR_LANGS:
            profiles.append(("latin:auto", LATIN_EASYOCR_LANGS))
        return profiles

    return [
        ("latin:auto", LATIN_EASYOCR_LANGS),
        ("arabic:auto", ARABIC_EASYOCR_LANGS),
    ]


def _select_easyocr_profiles(language: str | None, mode: OCRMode) -> list[tuple[str, tuple[str, ...]]]:
    profiles = _build_easyocr_profiles(language)
    normalized_language = _normalize_ocr_language(language)

    if mode != "realtime":
        return profiles

    # Realtime OCR stays on the user's primary script profile to reduce cross-language
    # confusion and keep the local fast path predictable. Slower balanced mode can
    # still widen the search when needed.
    if normalized_language in LATIN_EASYOCR_LANG_SET or normalized_language in ARABIC_EASYOCR_LANG_SET:
        return profiles[:1]

    return profiles


def _get_easyocr_reader(reader_languages: tuple[str, ...]):
    """Get or create a cached EasyOCR reader."""
    import easyocr

    langs = list(reader_languages or ("en",))
    key = ",".join(langs)
    if key not in _readers:
        logger.info("Loading EasyOCR reader for %s...", langs)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            _readers[key] = easyocr.Reader(langs, gpu=False, verbose=False)
    return _readers[key]


def _tesseract_available() -> bool:
    """Check if Tesseract binary is installed."""
    try:
        import pytesseract

        pytesseract.get_tesseract_version()
        return True
    except Exception:
        return False


def _compose_text_from_blocks(blocks: list[dict]) -> str:
    if not blocks:
        return ""

    ordered_blocks = sorted(
        blocks,
        key=lambda block: (
            int(block.get("y", 0)),
            int(block.get("x", 0)),
        ),
    )

    average_height = sum(max(int(block.get("height", 0)), 1) for block in ordered_blocks) / len(
        ordered_blocks
    )
    same_line_tolerance = max(14, int(average_height * 0.75))

    lines: list[list[dict]] = []
    current_line: list[dict] = []
    current_y: int | None = None

    for block in ordered_blocks:
        block_y = int(block.get("y", 0))
        if current_y is None or abs(block_y - current_y) <= same_line_tolerance:
            current_line.append(block)
            current_y = block_y if current_y is None else int((current_y + block_y) / 2)
            continue

        lines.append(sorted(current_line, key=lambda item: int(item.get("x", 0))))
        current_line = [block]
        current_y = block_y

    if current_line:
        lines.append(sorted(current_line, key=lambda item: int(item.get("x", 0))))

    rendered_lines = []
    for line in lines:
        line_text = " ".join(_normalize_text(str(block.get("text", ""))) for block in line).strip()
        if line_text:
            rendered_lines.append(line_text)

    return "\n".join(rendered_lines).strip()


def _is_fast_accept_candidate(candidate: OCRCandidate) -> bool:
    return candidate.confidence >= FAST_ACCEPT_CONFIDENCE and len(candidate.text) >= FAST_ACCEPT_TEXT_LENGTH


class OCRService:
    def __init__(self):
        self._use_tesseract = _tesseract_available()
        if self._use_tesseract:
            logger.info("EasyOCR AI pipeline enabled with Tesseract fallback")
        else:
            logger.info("EasyOCR AI pipeline enabled without Tesseract fallback")

    async def read_text(self, image: Image.Image, language: str = "fr", mode: OCRMode = "balanced") -> dict:
        loop = asyncio.get_event_loop()
        candidates: list[OCRCandidate] = []
        variants_to_process: list[tuple[str, Image.Image]] | None = None

        if mode == "realtime":
            quick_profile_name, quick_reader_languages = _select_easyocr_profiles(language, mode)[0]
            quick_image = await loop.run_in_executor(
                None,
                lambda: _prepare_base_image(image, target_dimension=REALTIME_MAX_IMAGE_DIMENSION),
            )
            try:
                quick_candidate = await self._easyocr_read(
                    quick_image,
                    quick_reader_languages,
                    "original",
                    mode,
                    quick_profile_name,
                )
            except Exception as exc:
                logger.warning("EasyOCR realtime first pass failed: %s", exc)
            else:
                if quick_candidate:
                    if _is_fast_accept_candidate(quick_candidate):
                        logger.info(
                            "OCR realtime accepted first-pass candidate. confidence=%.3f",
                            quick_candidate.confidence,
                        )
                        return {
                            "text": quick_candidate.text,
                            "raw_text": quick_candidate.raw_text or quick_candidate.text,
                            "confidence": round(quick_candidate.confidence, 3),
                            "blocks": quick_candidate.blocks,
                            "language": language,
                            "provider": quick_candidate.provider,
                            "ocr_profile": quick_candidate.profile,
                        }

                    candidates.append(quick_candidate)
                    logger.info(
                        "OCR realtime kept first-pass candidate for comparison. confidence=%.3f",
                        quick_candidate.confidence,
                    )

            variants_to_process = await loop.run_in_executor(None, lambda: _build_variants(image, mode))
            variants_to_process = [variant for variant in variants_to_process if variant[0] != "original"]
        else:
            variants_to_process = await loop.run_in_executor(None, lambda: _build_variants(image, mode))

        candidates.extend(await self._run_easyocr_candidates(variants_to_process, language, mode))

        best_candidate = self._pick_best_candidate(candidates)

        if best_candidate is None and self._use_tesseract and mode == "balanced":
            candidates.extend(await self._run_tesseract_candidates(variants_to_process, language))
            best_candidate = self._pick_best_candidate(candidates)

        if best_candidate is None:
            logger.info("OCR found no reliable text. language=%s", language)
            return {
                "text": "",
                "raw_text": "",
                "confidence": 0.0,
                "blocks": [],
                "language": language,
                "provider": "",
                "ocr_profile": "",
            }

        logger.info(
            "OCR selected candidate. provider=%s variant=%s confidence=%.3f text_preview=%r",
            best_candidate.provider,
            best_candidate.variant,
            best_candidate.confidence,
            best_candidate.text[:120],
        )
        return {
            "text": best_candidate.text,
            "raw_text": best_candidate.raw_text or best_candidate.text,
            "confidence": round(best_candidate.confidence, 3),
            "blocks": best_candidate.blocks,
            "language": language,
            "provider": best_candidate.provider,
            "ocr_profile": best_candidate.profile,
        }

    async def _run_easyocr_candidates(
        self,
        variants: list[tuple[str, Image.Image]],
        language: str,
        mode: OCRMode,
    ) -> list[OCRCandidate]:
        candidates: list[OCRCandidate] = []
        for profile_name, reader_languages in _select_easyocr_profiles(language, mode):
            for variant_name, variant_image in variants:
                try:
                    candidate = await self._easyocr_read(
                        variant_image,
                        reader_languages,
                        variant_name,
                        mode,
                        profile_name,
                    )
                except Exception as exc:
                    logger.warning(
                        "EasyOCR failed on profile %s variant %s: %s",
                        profile_name,
                        variant_name,
                        exc,
                    )
                    continue

                if candidate:
                    candidates.append(candidate)
                    if _is_fast_accept_candidate(candidate):
                        logger.info(
                            "OCR fast accepted candidate. provider=%s profile=%s variant=%s confidence=%.3f",
                            candidate.provider,
                            candidate.profile,
                            candidate.variant,
                            candidate.confidence,
                        )
                        return candidates
        return candidates

    async def _run_tesseract_candidates(
        self,
        variants: list[tuple[str, Image.Image]],
        language: str,
    ) -> list[OCRCandidate]:
        candidates: list[OCRCandidate] = []
        fallback_variants = [*variants[:2], ("inverted", _invert_image(variants[0][1]))]
        for variant_name, variant_image in fallback_variants:
            try:
                candidate = await self._tesseract_ocr(variant_image, language, variant_name)
            except Exception as exc:
                logger.warning("Tesseract failed on variant %s: %s", variant_name, exc)
                continue

            if candidate:
                candidates.append(candidate)
        return candidates

    def _pick_best_candidate(self, candidates: list[OCRCandidate]) -> OCRCandidate | None:
        meaningful_candidates = [candidate for candidate in candidates if _looks_meaningful(candidate.text, candidate.confidence)]
        if not meaningful_candidates:
            return None

        meaningful_candidates.sort(key=lambda candidate: candidate.score, reverse=True)
        return meaningful_candidates[0]

    async def _tesseract_ocr(
        self,
        image: Image.Image,
        language: str,
        variant_name: str,
    ) -> OCRCandidate | None:
        import pytesseract

        loop = asyncio.get_event_loop()
        lang_code = TESSERACT_LANGS.get(language, "eng")

        data = await loop.run_in_executor(
            None,
            lambda: pytesseract.image_to_data(
                image,
                lang=lang_code,
                config="--oem 1 --psm 6",
                output_type=pytesseract.Output.DICT,
            ),
        )

        blocks: list[dict] = []
        confidences: list[float] = []
        for index in range(len(data["text"])):
            text = _normalize_text(data["text"][index])
            try:
                raw_conf = float(data["conf"][index])
            except Exception:
                raw_conf = -1

            if not text or raw_conf <= 0:
                continue

            confidence = raw_conf / 100.0
            confidences.append(confidence)
            blocks.append(
                {
                    "text": text,
                    "confidence": round(confidence, 3),
                    "x": int(data["left"][index]),
                    "y": int(data["top"][index]),
                    "width": int(data["width"][index]),
                    "height": int(data["height"][index]),
                }
            )

        raw_text = _compose_text_from_blocks(blocks)
        text = extract_useful_ocr_text(raw_text, mode="balanced")
        if not _looks_meaningful(text, max(confidences, default=0.0)):
            return None

        average_confidence = sum(confidences) / len(confidences) if confidences else 0.0
        return OCRCandidate(
            provider="tesseract",
            variant=variant_name,
            text=text,
            confidence=average_confidence,
            blocks=blocks,
            raw_text=raw_text,
        )

    async def _easyocr_read(
        self,
        image: Image.Image,
        reader_languages: tuple[str, ...],
        variant_name: str,
        mode: OCRMode,
        profile_name: str,
    ) -> OCRCandidate | None:
        import numpy as np

        loop = asyncio.get_event_loop()
        reader = _get_easyocr_reader(reader_languages)
        img_array = np.array(image)

        read_options = {
            "detail": 1,
            "paragraph": False,
            "decoder": "greedy",
            "beamWidth": 1 if mode == "realtime" else 3,
            "canvas_size": REALTIME_MAX_IMAGE_DIMENSION if mode == "realtime" else BALANCED_MAX_IMAGE_DIMENSION,
            "batch_size": 1,
        }
        results = await loop.run_in_executor(None, lambda: reader.readtext(img_array, **read_options))

        blocks: list[dict] = []
        confidences: list[float] = []
        for bbox, text, conf in results:
            normalized_text = _normalize_text(text)
            if not normalized_text:
                continue

            confidence = float(conf)
            confidences.append(confidence)
            x_coords = [point[0] for point in bbox]
            y_coords = [point[1] for point in bbox]
            blocks.append(
                {
                    "text": normalized_text,
                    "confidence": round(confidence, 3),
                    "x": int(min(x_coords)),
                    "y": int(min(y_coords)),
                    "width": int(max(x_coords) - min(x_coords)),
                    "height": int(max(y_coords) - min(y_coords)),
                }
            )

        raw_text = _compose_text_from_blocks(blocks)
        text = extract_useful_ocr_text(raw_text, mode=mode)
        if not _looks_meaningful(text, max(confidences, default=0.0)):
            return None

        average_confidence = sum(confidences) / len(confidences) if confidences else 0.0
        return OCRCandidate(
            provider="easyocr",
            variant=variant_name,
            text=text,
            confidence=average_confidence,
            blocks=blocks,
            profile=profile_name,
            raw_text=raw_text,
        )

    async def warmup(self, languages: tuple[str, ...] = ("fr", "en")) -> None:
        loop = asyncio.get_event_loop()
        for language in languages:
            try:
                await loop.run_in_executor(None, lambda lang=language: self._warmup_language(lang))
            except Exception as exc:
                logger.warning("OCR warmup skipped for language %s: %s", language, exc)

    def _warmup_language(self, language: str) -> None:
        import numpy as np

        blank_image = np.full((48, 160, 3), 255, dtype=np.uint8)
        for _, reader_languages in _build_easyocr_profiles(language):
            reader = _get_easyocr_reader(reader_languages)
            reader.readtext(
                blank_image,
                detail=0,
                decoder="greedy",
                beamWidth=1,
                canvas_size=512,
                batch_size=1,
            )


ocr_service = OCRService()
