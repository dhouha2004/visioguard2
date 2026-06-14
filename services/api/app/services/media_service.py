from __future__ import annotations

import logging
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

try:
    import imageio_ffmpeg
except ImportError:  # pragma: no cover - optional dependency in some environments.
    imageio_ffmpeg = None  # type: ignore[assignment]


logger = logging.getLogger(__name__)
PCM_WAV_CODEC = "pcm_s16le"
WHISPER_SAMPLE_RATE_HZ = 16000
WHISPER_CHANNELS = 1


class MediaProcessingError(RuntimeError):
    def __init__(
        self,
        *,
        public_message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.details = details or {}


def ensure_ffmpeg_available() -> str | None:
    ffmpeg_path = shutil.which("ffmpeg")
    if ffmpeg_path:
        return ffmpeg_path

    if imageio_ffmpeg is None:
        return None

    try:
        bundled_ffmpeg = Path(imageio_ffmpeg.get_ffmpeg_exe()).expanduser().resolve()
    except Exception as exc:  # pragma: no cover - depends on optional package runtime.
        logger.warning(
            "Bundled FFmpeg discovery failed. exception_type=%s reason=%s",
            exc.__class__.__name__,
            exc,
        )
        return None

    if not bundled_ffmpeg.exists():
        return None

    runtime_bin_dir = Path(tempfile.gettempdir()) / "visioguard-ffmpeg-bin"
    runtime_bin_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_alias = runtime_bin_dir / "ffmpeg.exe"

    try:
        if not ffmpeg_alias.exists() or ffmpeg_alias.stat().st_size != bundled_ffmpeg.stat().st_size:
            shutil.copy2(bundled_ffmpeg, ffmpeg_alias)
    except OSError as exc:
        logger.warning(
            "FFmpeg alias provisioning failed. exception_type=%s reason=%s source=%s target=%s",
            exc.__class__.__name__,
            exc,
            bundled_ffmpeg,
            ffmpeg_alias,
        )
        if not ffmpeg_alias.exists():
            ffmpeg_alias = bundled_ffmpeg

    bundled_dir = str(ffmpeg_alias.parent)
    current_path = os.environ.get("PATH", "")
    path_entries = current_path.split(os.pathsep) if current_path else []
    if bundled_dir not in path_entries:
        os.environ["PATH"] = (
            f"{bundled_dir}{os.pathsep}{current_path}" if current_path else bundled_dir
        )

    return shutil.which("ffmpeg") or str(ffmpeg_alias)


class MediaPipelineService:
    def __init__(self, *, ffmpeg_binary: str | None = None) -> None:
        self._configured_ffmpeg_binary = ffmpeg_binary

    def get_runtime_status(self) -> dict[str, Any]:
        ffmpeg_path = self._configured_ffmpeg_binary or ensure_ffmpeg_available()
        ffprobe_path = shutil.which("ffprobe")

        return {
            "found": bool(ffmpeg_path),
            "ffmpeg_path": ffmpeg_path,
            "ffprobe_path": ffprobe_path,
        }

    def _resolve_ffmpeg_binary(self) -> str:
        ffmpeg_binary = self._configured_ffmpeg_binary or ensure_ffmpeg_available()
        if ffmpeg_binary:
            return ffmpeg_binary

        raise MediaProcessingError(
            public_message="FFmpeg is unavailable for audio normalization.",
            details={
                "stage": "binary_resolution",
                "reason": "ffmpeg command not found",
                "ffmpeg_path": None,
            },
        )

    def normalize_audio(self, input_path: str, output_path: str) -> str:
        source_path = Path(input_path).expanduser().resolve()
        target_path = Path(output_path).expanduser().resolve()

        if not source_path.exists():
            raise MediaProcessingError(
                public_message="Input audio file was not found.",
                details={
                    "stage": "input_validation",
                    "input_path": str(source_path),
                },
            )

        if source_path == target_path:
            raise MediaProcessingError(
                public_message="Input and output audio paths must be different.",
                details={
                    "stage": "input_validation",
                    "input_path": str(source_path),
                    "output_path": str(target_path),
                },
            )

        target_path.parent.mkdir(parents=True, exist_ok=True)
        ffmpeg_binary = self._resolve_ffmpeg_binary()

        command = [
            ffmpeg_binary,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(source_path),
            "-vn",
            "-acodec",
            PCM_WAV_CODEC,
            "-ar",
            str(WHISPER_SAMPLE_RATE_HZ),
            "-ac",
            str(WHISPER_CHANNELS),
            str(target_path),
        ]

        try:
            subprocess.run(
                command,
                check=True,
                capture_output=True,
                text=True,
            )
        except subprocess.CalledProcessError as exc:
            stderr_output = (exc.stderr or exc.stdout or "").strip()
            logger.error(
                "FFmpeg audio normalization failed. input=%s output=%s stderr=%s",
                source_path,
                target_path,
                stderr_output or "<empty>",
            )
            raise MediaProcessingError(
                public_message="Audio normalization failed.",
                details={
                    "stage": "normalize_audio",
                    "input_path": str(source_path),
                    "output_path": str(target_path),
                    "returncode": exc.returncode,
                    "stderr": stderr_output,
                    "command": command,
                },
            ) from exc
        except OSError as exc:
            logger.error(
                "FFmpeg audio normalization could not start. input=%s output=%s error=%s",
                source_path,
                target_path,
                exc,
            )
            raise MediaProcessingError(
                public_message="Audio normalization failed.",
                details={
                    "stage": "normalize_audio",
                    "input_path": str(source_path),
                    "output_path": str(target_path),
                    "reason": str(exc),
                    "command": command,
                },
            ) from exc

        if not target_path.exists() or target_path.stat().st_size <= 0:
            raise MediaProcessingError(
                public_message="Audio normalization failed.",
                details={
                    "stage": "normalize_audio",
                    "input_path": str(source_path),
                    "output_path": str(target_path),
                    "reason": "ffmpeg completed without producing a valid output file",
                    "command": command,
                },
            )

        logger.info(
            "Audio normalized for transcription. input=%s output=%s sample_rate=%s channels=%s",
            source_path,
            target_path,
            WHISPER_SAMPLE_RATE_HZ,
            WHISPER_CHANNELS,
        )
        return str(target_path)

    def cleanup_temp_file(self, path: str | os.PathLike[str] | None) -> bool:
        if not path:
            return False

        target_path = Path(path)
        if not target_path.exists():
            return False

        try:
            target_path.unlink()
        except OSError:
            logger.warning("Failed to remove temporary media file: %s", target_path, exc_info=True)
            return False

        logger.debug("Removed temporary media file: %s", target_path)
        return True


media_pipeline_service = MediaPipelineService()
