import asyncio
import logging

from PIL import Image

logger = logging.getLogger(__name__)

_yolo_model = None


def _get_yolo():
    global _yolo_model
    if _yolo_model is None:
        from ultralytics import YOLO

        _yolo_model = YOLO("yolov8n.pt")
    return _yolo_model


COLOR_NAMES = {
    "fr": {
        "black": "noir",
        "blue": "bleu",
        "brown": "marron",
        "cyan": "cyan",
        "gray": "gris",
        "green": "vert",
        "orange": "orange",
        "pink": "rose",
        "purple": "violet",
        "red": "rouge",
        "white": "blanc",
        "yellow": "jaune",
    },
    "ar": {
        "black": "black",
        "blue": "blue",
        "brown": "brown",
        "cyan": "cyan",
        "gray": "gray",
        "green": "green",
        "orange": "orange",
        "pink": "pink",
        "purple": "purple",
        "red": "red",
        "white": "white",
        "yellow": "yellow",
    },
    "en": {
        "black": "black",
        "blue": "blue",
        "brown": "brown",
        "cyan": "cyan",
        "gray": "gray",
        "green": "green",
        "orange": "orange",
        "pink": "pink",
        "purple": "purple",
        "red": "red",
        "white": "white",
        "yellow": "yellow",
    },
}

OBJECT_NAMES = {
    "fr": {
        "backpack": "sac a dos",
        "bed": "lit",
        "bicycle": "velo",
        "bird": "oiseau",
        "book": "livre",
        "bottle": "bouteille",
        "bus": "bus",
        "car": "voiture",
        "cat": "chat",
        "cell phone": "telephone portable",
        "chair": "chaise",
        "couch": "canape",
        "cup": "tasse",
        "dining table": "table a manger",
        "dog": "chien",
        "door": "porte",
        "handbag": "sac a main",
        "horse": "cheval",
        "keyboard": "clavier",
        "laptop": "ordinateur portable",
        "motorcycle": "moto",
        "mouse": "souris",
        "person": "personne",
        "phone": "telephone",
        "potted plant": "plante",
        "table": "table",
        "train": "train",
        "truck": "camion",
        "tv": "television",
        "umbrella": "parapluie",
    },
    "ar": {
        "backpack": "backpack",
        "bed": "bed",
        "bicycle": "bicycle",
        "bird": "bird",
        "book": "book",
        "bottle": "bottle",
        "bus": "bus",
        "car": "car",
        "cat": "cat",
        "cell phone": "cell phone",
        "chair": "chair",
        "couch": "couch",
        "cup": "cup",
        "dog": "dog",
        "door": "door",
        "laptop": "laptop",
        "person": "person",
        "table": "table",
        "tv": "tv",
    },
}

CAPTION_TEMPLATES = {
    "fr": "Environnement detecte : {objects}.",
    "en": "Environment detected: {objects}.",
    "ar": "Environment detected: {objects}.",
}

NO_OBJECTS_TEXT = {
    "fr": "aucun objet clair identifie",
    "en": "no clear objects identified",
    "ar": "no clear objects identified",
}

FALLBACK_VISIBLE_TEXT = {
    "fr": "L'environnement est visible, mais aucun repere clair n'a ete identifie.",
    "en": "The environment is visible, but no clear landmarks were identified.",
    "ar": "The environment is visible, but no clear landmarks were identified.",
}


def _classify_color(rgb: tuple[int, int, int]) -> str:
    red, green, blue = rgb
    if red > 200 and green < 80 and blue < 80:
        return "red"
    if red < 80 and green > 150 and blue < 80:
        return "green"
    if red < 80 and green < 80 and blue > 200:
        return "blue"
    if red > 200 and green > 200 and blue < 80:
        return "yellow"
    if red > 200 and green > 100 and blue < 80:
        return "orange"
    if red > 100 and green < 80 and blue > 150:
        return "purple"
    if red > 200 and green > 100 and blue > 150:
        return "pink"
    if red > 100 and green > 60 and blue < 60:
        return "brown"
    if red < 50 and green < 50 and blue < 50:
        return "black"
    if red > 200 and green > 200 and blue > 200:
        return "white"
    if abs(red - green) < 30 and abs(green - blue) < 30:
        return "gray"
    if green > 150 and blue > 150 and red < 100:
        return "cyan"
    return "gray"


def _get_dominant_colors(image, k: int = 3) -> list[dict]:
    import cv2
    import numpy as np

    pixels = image.reshape(-1, 3).astype(np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0)
    _, labels, centers = cv2.kmeans(pixels, k, None, criteria, 5, cv2.KMEANS_RANDOM_CENTERS)

    counts = np.bincount(labels.flatten())
    total = sum(counts)

    colors = []
    for index, center in enumerate(centers):
        rgb = tuple(int(channel) for channel in center)
        colors.append(
            {
                "name": _classify_color(rgb),
                "percentage": round(counts[index] / total * 100, 1),
                "rgb": rgb,
            }
        )

    return sorted(colors, key=lambda item: item["percentage"], reverse=True)


def _translate_object(name: str, language: str) -> str:
    return OBJECT_NAMES.get(language, {}).get(name, name)


def _translate_color(name: str, language: str) -> str:
    return COLOR_NAMES.get(language, COLOR_NAMES["en"]).get(name, name)


class SceneService:
    async def analyze_scene(self, image: Image.Image, language: str = "fr") -> dict:
        try:
            import numpy as np

            loop = asyncio.get_event_loop()
            img_array = np.array(image)

            objects = []
            warnings = []

            try:
                model = _get_yolo()
                results = await loop.run_in_executor(None, lambda: model(img_array, verbose=False))

                for result in results:
                    for box in result.boxes:
                        cls_id = int(box.cls[0])
                        confidence = float(box.conf[0])
                        if confidence <= 0.3:
                            continue

                        name = model.names[cls_id]
                        translated = _translate_object(name, language)
                        coords = box.xyxy[0].tolist()
                        objects.append(
                            {
                                "bbox": [int(coord) for coord in coords],
                                "confidence": round(confidence, 3),
                                "name": translated,
                                "name_en": name,
                            }
                        )
            except Exception as detection_error:
                logger.warning("Scene object detection unavailable: %s", detection_error)
                warnings.append(f"object_detection_unavailable: {detection_error}")

            colors_raw = await loop.run_in_executor(None, lambda: _get_dominant_colors(img_array))
            colors = [{**color, "name": _translate_color(color["name"], language)} for color in colors_raw]

            if objects:
                object_names = list(dict.fromkeys(object["name"] for object in objects))
                objects_text = ", ".join(object_names[:5])
            else:
                objects_text = NO_OBJECTS_TEXT.get(language, NO_OBJECTS_TEXT["en"])

            template = CAPTION_TEMPLATES.get(language, CAPTION_TEMPLATES["en"])
            caption = template.format(objects=objects_text)

            return {
                "caption": caption,
                "colors": colors,
                "language": language,
                "objects": objects,
                "warnings": warnings,
            }

        except Exception as error:
            logger.error("Scene analysis failed: %s", error)
            return {
                "caption": FALLBACK_VISIBLE_TEXT.get(language, FALLBACK_VISIBLE_TEXT["en"]),
                "colors": [],
                "language": language,
                "objects": [],
                "warnings": [str(error)],
            }


scene_service = SceneService()
