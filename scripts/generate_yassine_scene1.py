from __future__ import annotations

import math
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter


SCRIPT_TEXT = (
    "Bonjour, je m'appelle Yassine. "
    "Je suis malvoyant depuis plusieurs annees. "
    "Au quotidien, je fais face a beaucoup de defis, "
    "me deplacer seul, lire un document, reconnaitre ce qui m'entoure. "
    "J'espere que cette application va vraiment changer ma vie."
)

FPS = 24
DURATION_SECONDS = 30
VIDEO_SIZE = (1280, 720)
WORK_DIR = Path(__file__).resolve().parents[1]
OUTPUT_DIR = WORK_DIR / "assets" / "generated"
POSTER_PATH = OUTPUT_DIR / "yassine-scene1-poster.png"
VOICE_PATH = OUTPUT_DIR / "yassine-scene1-voice.wav"
VIDEO_BASENAME = OUTPUT_DIR / "yassine-scene1"


def radial_glow(size: tuple[int, int], center: tuple[float, float], radius: float,
                color: tuple[int, int, int], strength: float) -> Image.Image:
    width, height = size
    y, x = np.ogrid[:height, :width]
    cx, cy = center
    distance = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    falloff = np.clip(1.0 - (distance / radius), 0.0, 1.0)
    alpha = (falloff ** 2 * 255 * strength).astype(np.uint8)
    rgb = np.zeros((height, width, 3), dtype=np.uint8)
    rgb[:, :] = color
    rgba = np.dstack((rgb, alpha))
    return Image.fromarray(rgba, "RGBA")


def build_background(size: tuple[int, int]) -> Image.Image:
    width, height = size
    img = Image.new("RGBA", size, (217, 190, 165, 255))
    draw = ImageDraw.Draw(img)

    for y in range(height):
        blend = y / max(height - 1, 1)
        r = int(223 * (1 - blend) + 164 * blend)
        g = int(201 * (1 - blend) + 147 * blend)
        b = int(180 * (1 - blend) + 133 * blend)
        draw.line((0, y, width, y), fill=(r, g, b, 255))

    draw.rounded_rectangle(
        (-120, 80, width * 0.34, height * 0.92),
        radius=34,
        fill=(240, 230, 217, 255),
    )
    draw.rounded_rectangle(
        (48, 132, width * 0.28, height * 0.78),
        radius=18,
        outline=(228, 213, 197, 255),
        width=10,
    )

    glow = radial_glow(size, (width * 0.16, height * 0.28), width * 0.72, (255, 244, 220), 0.85)
    img.alpha_composite(glow)
    amber = radial_glow(size, (width * 0.24, height * 0.52), width * 0.48, (255, 198, 132), 0.18)
    img.alpha_composite(amber)

    sofa = Image.new("RGBA", size, (0, 0, 0, 0))
    sofa_draw = ImageDraw.Draw(sofa)
    sofa_draw.rounded_rectangle(
        (width * 0.23, height * 0.63, width * 0.88, height * 0.9),
        radius=48,
        fill=(123, 97, 79, 255),
    )
    sofa_draw.rounded_rectangle(
        (width * 0.17, height * 0.69, width * 0.34, height * 0.92),
        radius=34,
        fill=(108, 84, 69, 255),
    )
    sofa_draw.rounded_rectangle(
        (width * 0.74, height * 0.69, width * 0.92, height * 0.92),
        radius=34,
        fill=(108, 84, 69, 255),
    )
    sofa_draw.ellipse((width * 0.48, height * 0.63, width * 0.63, height * 0.78), fill=(168, 140, 116, 255))
    img.alpha_composite(sofa.filter(ImageFilter.GaussianBlur(6)))

    shelf = Image.new("RGBA", size, (0, 0, 0, 0))
    shelf_draw = ImageDraw.Draw(shelf)
    shelf_draw.rounded_rectangle(
        (width * 0.8, height * 0.14, width * 0.97, height * 0.62),
        radius=14,
        fill=(135, 108, 88, 255),
    )
    for idx in range(6):
        left = width * 0.82 + idx * width * 0.022
        shelf_draw.rectangle(
            (left, height * 0.2, left + width * 0.016, height * 0.56),
            fill=(156 - idx * 8, 122 - idx * 7, 93 - idx * 6, 230),
        )
    img.alpha_composite(shelf.filter(ImageFilter.GaussianBlur(4)))

    plant = Image.new("RGBA", size, (0, 0, 0, 0))
    plant_draw = ImageDraw.Draw(plant)
    plant_draw.rounded_rectangle((width * 0.06, height * 0.67, width * 0.14, height * 0.88),
                                 radius=16, fill=(160, 126, 94, 255))
    for leaf in range(9):
        angle = -0.9 + leaf * 0.22
        cx = width * 0.1
        cy = height * 0.67
        lx = cx + math.cos(angle) * width * 0.12
        ly = cy - abs(math.sin(angle)) * height * 0.16 - leaf * 2
        plant_draw.ellipse((min(cx, lx) - 18, ly - 24, max(cx, lx) + 18, cy + 24), fill=(94, 123, 78, 220))
    img.alpha_composite(plant.filter(ImageFilter.GaussianBlur(7)))

    vignette = radial_glow(size, (width * 0.5, height * 0.52), width * 0.82, (40, 26, 18), 0.24)
    inverted = Image.new("RGBA", size, (0, 0, 0, 0))
    inverted.putalpha(ImageChops.invert(vignette.getchannel("A")))
    img = Image.alpha_composite(img, Image.new("RGBA", size, (0, 0, 0, 32)))
    img = Image.composite(img, Image.new("RGBA", size, (52, 37, 28, 255)), inverted.getchannel("A"))

    return img.filter(ImageFilter.GaussianBlur(1.6))


def build_subject(size: tuple[int, int]) -> Image.Image:
    width, height = size
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    draw.rounded_rectangle(
        (width * 0.32, height * 0.42, width * 0.79, height * 0.98),
        radius=70,
        fill=(74, 82, 97, 255),
    )
    draw.rounded_rectangle(
        (width * 0.44, height * 0.3, width * 0.68, height * 0.56),
        radius=50,
        fill=(202, 164, 132, 255),
    )
    draw.ellipse((width * 0.37, height * 0.08, width * 0.73, height * 0.52), fill=(214, 176, 142, 255))
    draw.pieslice((width * 0.35, height * 0.03, width * 0.75, height * 0.38), 180, 360, fill=(58, 44, 36, 255))
    draw.rounded_rectangle((width * 0.41, height * 0.24, width * 0.69, height * 0.31),
                           radius=18, fill=(14, 14, 14, 255))
    draw.rectangle((width * 0.54, height * 0.26, width * 0.56, height * 0.29), fill=(32, 32, 32, 255))
    draw.line((width * 0.53, height * 0.31, width * 0.53, height * 0.37), fill=(168, 128, 100, 255), width=5)
    draw.arc((width * 0.47, height * 0.36, width * 0.61, height * 0.46), 18, 164, fill=(112, 71, 59, 255), width=5)
    draw.rounded_rectangle((width * 0.47, height * 0.46, width * 0.61, height * 0.63),
                           radius=26, fill=(196, 159, 127, 255))
    draw.rounded_rectangle((width * 0.23, height * 0.56, width * 0.43, height * 0.75),
                           radius=42, fill=(74, 82, 97, 255))
    draw.rounded_rectangle((width * 0.63, height * 0.57, width * 0.88, height * 0.76),
                           radius=42, fill=(74, 82, 97, 255))
    draw.ellipse((width * 0.2, height * 0.68, width * 0.32, height * 0.82), fill=(212, 173, 140, 255))
    draw.ellipse((width * 0.76, height * 0.68, width * 0.89, height * 0.82), fill=(212, 173, 140, 255))

    shadow = Image.new("RGBA", size, (0, 0, 0, 0))
    shadow_draw = ImageDraw.Draw(shadow)
    shadow_draw.ellipse((width * 0.29, height * 0.16, width * 0.76, height * 0.96), fill=(0, 0, 0, 80))
    shadow = shadow.filter(ImageFilter.GaussianBlur(24))

    cane = Image.new("RGBA", size, (0, 0, 0, 0))
    cane_draw = ImageDraw.Draw(cane)
    cane_draw.line((width * 0.83, height * 0.24, width * 0.66, height * 1.06), fill=(246, 246, 243, 255), width=11)
    cane_draw.rounded_rectangle((width * 0.79, height * 0.2, width * 0.89, height * 0.25),
                                radius=16, fill=(238, 238, 236, 255))
    cane_draw.line((width * 0.66, height * 1.02, width * 0.61, height * 1.08), fill=(191, 76, 62, 255), width=14)

    subject = Image.alpha_composite(shadow, layer)
    subject.alpha_composite(cane)

    key = radial_glow(size, (width * 0.48, height * 0.28), width * 0.34, (255, 224, 188), 0.18)
    subject.alpha_composite(key)
    return subject


def crop_with_motion(image: Image.Image, target_size: tuple[int, int], progress: float,
                     start_zoom: float, end_zoom: float, x_bias: float, y_bias: float) -> Image.Image:
    src_w, src_h = image.size
    dst_w, dst_h = target_size
    zoom = start_zoom + (end_zoom - start_zoom) * progress
    crop_w = int(dst_w / zoom)
    crop_h = int(dst_h / zoom)
    center_x = src_w * (0.5 + x_bias * (progress - 0.5))
    center_y = src_h * (0.5 + y_bias * math.sin(progress * math.pi))
    left = int(np.clip(center_x - crop_w / 2, 0, src_w - crop_w))
    top = int(np.clip(center_y - crop_h / 2, 0, src_h - crop_h))
    frame = image.crop((left, top, left + crop_w, top + crop_h))
    return frame.resize(target_size, Image.Resampling.LANCZOS)


def render_frame(background: Image.Image, subject: Image.Image, total_frames: int, index: int) -> np.ndarray:
    progress = index / max(total_frames - 1, 1)
    bg = crop_with_motion(background, VIDEO_SIZE, progress, 1.0, 1.08, 0.08, 0.03)
    person = crop_with_motion(subject, VIDEO_SIZE, progress, 1.01, 1.11, -0.03, 0.01)
    frame = Image.alpha_composite(bg.convert("RGBA"), person.convert("RGBA"))

    pulse_strength = 0.06 + 0.02 * math.sin(progress * math.pi * 4)
    pulse = radial_glow(VIDEO_SIZE, (VIDEO_SIZE[0] * 0.2, VIDEO_SIZE[1] * 0.28),
                        VIDEO_SIZE[0] * 0.58, (255, 240, 210), pulse_strength)
    frame.alpha_composite(pulse)

    arr = np.array(frame.convert("RGB"), dtype=np.int16)
    rng = np.random.default_rng(7 + index)
    grain = rng.integers(-8, 10, (VIDEO_SIZE[1], VIDEO_SIZE[0], 1), dtype=np.int16)
    arr = np.clip(arr + grain, 0, 255).astype(np.uint8)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


def write_video(background: Image.Image, subject: Image.Image, total_frames: int, fps: int) -> Path:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for suffix, codec in ((".mp4", "mp4v"), (".avi", "XVID"), (".avi", "MJPG")):
        output_path = VIDEO_BASENAME.with_suffix(suffix)
        writer = cv2.VideoWriter(str(output_path), cv2.VideoWriter_fourcc(*codec), fps, VIDEO_SIZE)
        if not writer.isOpened():
            continue
        for index in range(total_frames):
            writer.write(render_frame(background, subject, total_frames, index))
        writer.release()
        return output_path
    raise RuntimeError("No supported video codec was available through OpenCV.")


def generate_voiceover(target: Path, text: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    safe_target = str(target).replace("'", "''")
    safe_text = text.replace("'", "''")
    command = rf"""
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $speaker.GetInstalledVoices() |
  Where-Object {{ $_.VoiceInfo.Culture.Name -eq 'fr-FR' }} |
  Select-Object -First 1
if ($voice) {{ $speaker.SelectVoice($voice.VoiceInfo.Name) }}
$speaker.Rate = -1
$speaker.Volume = 100
$speaker.SetOutputToWaveFile('{safe_target}')
$speaker.Speak('{safe_text}')
$speaker.Dispose()
"""
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", command],
        check=True,
        capture_output=True,
        text=True,
    )


def main() -> None:
    bg = build_background((1680, 960))
    subject = build_subject((1680, 960))
    poster = Image.alpha_composite(bg, subject)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    poster.save(POSTER_PATH)

    total_frames = FPS * DURATION_SECONDS
    video_path = write_video(bg, subject, total_frames, FPS)

    try:
        generate_voiceover(VOICE_PATH, SCRIPT_TEXT)
        voice_status = str(VOICE_PATH)
    except Exception as exc:  # pragma: no cover - best effort local integration
        voice_status = f"voiceover generation failed: {exc}"

    print(f"poster={POSTER_PATH}")
    print(f"video={video_path}")
    print(f"voice={voice_status}")


if __name__ == "__main__":
    main()
