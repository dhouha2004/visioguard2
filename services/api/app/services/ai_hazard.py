import asyncio
import logging

from PIL import Image

logger = logging.getLogger(__name__)

# YOLOv8 reuse from scene service (shared model)
_fire_model = None

HAZARD_TRANSLATIONS = {
    "smoke": {"fr": "fumee", "en": "smoke", "ar": "dukhan"},
    "fire": {"fr": "feu", "en": "fire", "ar": "nar"},
    "flame": {"fr": "flamme", "en": "flame", "ar": "lahab"},
}

FIRE_MIN_VISIBLE_RATIO = 0.04
FIRE_MIN_PRIMARY_CLUSTER_RATIO = 0.012
FIRE_MIN_CONFIDENCE = 0.72
SMOKE_MIN_VISIBLE_RATIO = 0.24
SMOKE_MIN_CONFIDENCE = 0.68

ADVICE_TEXT = {
    "none": {
        "fr": "Aucun danger detecte.",
        "en": "No hazards detected.",
        "ar": "No hazards detected.",
    },
    "low": {
        "fr": "Risque faible detecte. Restez vigilant.",
        "en": "Low risk detected. Stay alert.",
        "ar": "Low risk detected. Stay alert.",
    },
    "medium": {
        "fr": "Risque moyen detecte. Eloignez-vous de la zone.",
        "en": "Medium risk detected. Move away from the area.",
        "ar": "Medium risk detected. Move away from the area.",
    },
    "high": {
        "fr": "Danger eleve. Quittez la zone immediatement.",
        "en": "High danger! Leave the area immediately.",
        "ar": "High danger! Leave the area immediately.",
    },
    "critical": {
        "fr": "Danger critique. Feu detecte. Evacuez immediatement et appelez les secours.",
        "en": "CRITICAL DANGER! Fire detected! Evacuate immediately and call emergency services!",
        "ar": "CRITICAL DANGER! Fire detected! Evacuate immediately and call emergency services!",
    },
}


def _detect_fire_heuristic(img_bgr) -> list[dict]:
    """Conservative fire and smoke detection tuned to reduce false positives."""
    import cv2
    import numpy as np

    hazards = []

    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    height, width = hsv.shape[:2]
    total_pixels = height * width

    lower_fire1 = np.array([0, 120, 200])
    upper_fire1 = np.array([20, 255, 255])
    lower_fire2 = np.array([160, 120, 200])
    upper_fire2 = np.array([180, 255, 255])

    mask_fire1 = cv2.inRange(hsv, lower_fire1, upper_fire1)
    mask_fire2 = cv2.inRange(hsv, lower_fire2, upper_fire2)
    mask_fire = cv2.bitwise_or(mask_fire1, mask_fire2)
    fire_pixels = cv2.countNonZero(mask_fire)
    fire_ratio = fire_pixels / total_pixels

    if fire_ratio >= FIRE_MIN_VISIBLE_RATIO:
        contours, _ = cv2.findContours(mask_fire, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        largest_fire_cluster_ratio = (
            max((cv2.contourArea(contour) for contour in contours), default=0.0) / total_pixels
        )
        masked_saturation = hsv[:, :, 1][mask_fire > 0]
        masked_value = hsv[:, :, 2][mask_fire > 0]
        mean_saturation = float(np.mean(masked_saturation)) if fire_pixels > 0 else 0.0
        mean_value = float(np.mean(masked_value)) if fire_pixels > 0 else 0.0
        fire_confidence = min(
            0.98,
            (fire_ratio * 5.5)
            + (largest_fire_cluster_ratio * 18.0)
            + (max(mean_saturation - 150.0, 0.0) / 255.0) * 0.14
            + (max(mean_value - 185.0, 0.0) / 255.0) * 0.10,
        )

        if (
            largest_fire_cluster_ratio >= FIRE_MIN_PRIMARY_CLUSTER_RATIO
            and mean_saturation >= 150
            and mean_value >= 180
            and fire_confidence >= FIRE_MIN_CONFIDENCE
        ):
            hazards.append(
                {
                    "type": "fire",
                    "confidence": round(fire_confidence, 3),
                    "area_percentage": round(fire_ratio * 100, 1),
                }
            )

    lower_smoke = np.array([0, 0, 100])
    upper_smoke = np.array([180, 60, 220])
    mask_smoke = cv2.inRange(hsv, lower_smoke, upper_smoke)
    smoke_pixels = cv2.countNonZero(mask_smoke)
    smoke_ratio = smoke_pixels / total_pixels

    if smoke_ratio >= SMOKE_MIN_VISIBLE_RATIO:
        gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
        variance = np.var(gray[mask_smoke > 0]) if smoke_pixels > 0 else 0.0
        edges = cv2.Canny(gray, 50, 150)
        smoke_edge_density = (
            float(np.mean(edges[mask_smoke > 0] > 0)) if smoke_pixels > 0 else 0.0
        )
        smoke_confidence = min(
            0.92,
            (smoke_ratio * 1.9)
            + (max(min(variance, 2600.0) - 120.0, 0.0) / 2600.0) * 0.16
            + (smoke_edge_density * 0.28),
        )

        if (
            120 < variance < 2400
            and 0.015 < smoke_edge_density < 0.24
            and smoke_confidence >= SMOKE_MIN_CONFIDENCE
        ):
            hazards.append(
                {
                    "type": "smoke",
                    "confidence": round(smoke_confidence, 3),
                    "area_percentage": round(smoke_ratio * 100, 1),
                }
            )

    return hazards


class HazardService:
    async def detect_hazards(self, image: Image.Image, language: str = "fr") -> dict:
        try:
            import cv2
            import numpy as np

            loop = asyncio.get_event_loop()
            img_array = np.array(image)
            img_bgr = cv2.cvtColor(img_array, cv2.COLOR_RGB2BGR)

            hazards_raw = await loop.run_in_executor(None, lambda: _detect_fire_heuristic(img_bgr))

            hazards = []
            for hazard in hazards_raw:
                translated_type = HAZARD_TRANSLATIONS.get(hazard["type"], {}).get(
                    language, hazard["type"]
                )
                hazards.append(
                    {
                        "type": translated_type,
                        "type_en": hazard["type"],
                        "confidence": hazard["confidence"],
                        "area_percentage": hazard["area_percentage"],
                    }
                )

            if not hazards:
                severity = "none"
            else:
                max_conf = max(hazard["confidence"] for hazard in hazards)
                has_fire = any(hazard["type_en"] == "fire" for hazard in hazards)
                if has_fire and max_conf >= 0.86:
                    severity = "critical"
                elif has_fire and max_conf >= FIRE_MIN_CONFIDENCE:
                    severity = "high"
                elif max_conf >= 0.78:
                    severity = "medium"
                elif max_conf >= SMOKE_MIN_CONFIDENCE:
                    severity = "low"
                else:
                    severity = "none"

            advice = ADVICE_TEXT.get(severity, ADVICE_TEXT["none"]).get(language, "")

            return {
                "hazards": hazards,
                "severity": severity,
                "advice_text": advice,
                "language": language,
            }

        except Exception as exc:
            logger.error("Hazard detection failed: %s", exc)
            return {
                "hazards": [],
                "severity": "none",
                "advice_text": ADVICE_TEXT["none"].get(language, ""),
                "language": language,
            }


hazard_service = HazardService()
