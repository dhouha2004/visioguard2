import logging
import re
import unicodedata

logger = logging.getLogger(__name__)


def _normalize_intent_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value or "")
    without_marks = "".join(char for char in normalized if not unicodedata.combining(char))
    return re.sub(r"\s+", " ", without_marks.lower()).strip()

# Intent patterns per language.
INTENT_PATTERNS = {
    "ocr": {
        "fr": [
            r"li[rs]",
            r"texte",
            r"lire",
            r"lis ce texte",
            r"document",
            r"menu",
            r"panneau",
        ],
        "en": [
            r"read",
            r"text",
            r"read text",
            r"document",
            r"menu",
            r"sign",
        ],
        "ar": [r"اقرأ", r"نص", r"مكتوب", r"وثيقة", r"قائمة"],
    },
    "scene": {
        "fr": [
            r"devant",
            r"autour",
            r"voir",
            r"environnement",
            r"decri",
            r"description",
            r"analyse",
            r"objet",
            r"scene",
            r"identif",
        ],
        "en": [
            r"front",
            r"around",
            r"see",
            r"environment",
            r"describ",
            r"analy",
            r"object",
            r"identif",
        ],
        "ar": [r"أمام", r"حول", r"أرى", r"بيئة", r"وصف", r"شيء", r"ما هذا"],
    },
    "expiry": {
        "fr": [r"expir", r"date", r"perim", r"dlc", r"dlu", r"fraich", r"consomm", r"verif"],
        "en": [r"expir", r"date", r"fresh", r"best before", r"use by", r"shelf"],
        "ar": [r"صلاحية", r"تاريخ", r"انتهاء", r"طازج"],
    },
    "hazard": {
        "fr": [r"danger", r"feu", r"fumee", r"flamme", r"risque", r"urgence"],
        "en": [r"danger", r"fire", r"smoke", r"flame", r"risk", r"hazard", r"emergency"],
        "ar": [r"خطر", r"نار", r"دخان", r"لهب", r"طوارئ"],
    },
    "help": {
        "fr": [r"aide", r"help", r"assist", r"assistant", r"appel", r"sos"],
        "en": [r"help", r"assist", r"assistant", r"call", r"sos"],
        "ar": [r"مساعدة", r"نجدة", r"اتصل"],
    },
    "navigate": {
        "fr": [r"navig", r"gps", r"aller", r"chemin", r"direction", r"itineraire", r"route", r"ou est"],
        "en": [r"navig", r"gps", r"go to", r"direct", r"route", r"where", r"way to", r"take me"],
        "ar": [r"توجه", r"أذهب", r"طريق", r"اتجاه", r"أين"],
    },
    "voice_assistant": {
        "fr": [r"vision ?assist", r"vision assistant", r"visioguard", r"visio guard", r"assistant vocal", r"parler a vision", r"parler avec vision", r"ouvre vision", r"ouvrir vision", r"lance?r vision"],
        "en": [r"vision ?assist", r"vision assistant", r"visioguard", r"visio guard", r"voice assistant", r"talk to vision", r"speak to vision", r"open vision", r"start vision"],
        "ar": [r"مساعد صوتي", r"vision ?assist"],
    },
}


class IntentService:
    async def classify_intent(self, text: str, language: str = "fr") -> dict:
        text_lower = _normalize_intent_text(text)

        if not text_lower:
            return {
                "intent": "unknown",
                "confidence": 0.0,
                "extracted_params": {},
                "language": language,
            }

        if re.search(r"\b(?:vision ?assist|vision assistant|visioguard|visio guard)\b", text_lower):
            return {
                "intent": "voice_assistant",
                "confidence": 0.95,
                "extracted_params": {},
                "language": language,
            }

        best_intent = "unknown"
        best_score = 0.0
        extracted_params = {}

        for intent_name, lang_patterns in INTENT_PATTERNS.items():
            patterns = lang_patterns.get(language, lang_patterns.get("en", []))
            matches = 0
            total = len(patterns)

            for pattern in patterns:
                if re.search(pattern, text_lower):
                    matches += 1

            if total > 0:
                score = matches / total
                if score > best_score:
                    best_score = score
                    best_intent = intent_name

        if best_intent == "navigate":
            nav_patterns = {
                "fr": r"(?:aller\s+(?:a|au|aux)|vers|direction)\s+(.+)",
                "en": r"(?:go\s+to|take\s+me\s+to|navigate\s+to|direction\s+to)\s+(.+)",
                "ar": r"(?:أذهب\s+إلى|توجه\s+إلى)\s+(.+)",
            }
            pattern = nav_patterns.get(language, nav_patterns["en"])
            match = re.search(pattern, text_lower)
            if match:
                extracted_params["destination"] = match.group(1).strip()

        if best_score < 0.1:
            best_intent = "unknown"
            best_score = 0.0

        return {
            "intent": best_intent,
            "confidence": round(min(best_score * 2, 1.0), 3),
            "extracted_params": extracted_params,
            "language": language,
        }


intent_service = IntentService()
