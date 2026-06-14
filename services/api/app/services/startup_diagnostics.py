from __future__ import annotations

import asyncio
import logging
import subprocess
import shutil
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

import httpx

from app.core.config import Settings, get_loaded_env_files, get_settings
from app.core.storage import StorageService, get_storage_service
from app.services.ai_voice_assistant import get_voice_assistant_config_status
from app.services.media_service import ensure_ffmpeg_available

try:
    from google import genai
    from google.genai import types as gemini_types
except ImportError:  # pragma: no cover - optional dependency in some environments.
    genai = None  # type: ignore[assignment]
    gemini_types = None  # type: ignore[assignment]

DiagnosticStatus = Literal["ok", "degraded", "disabled"]

@dataclass(slots=True, frozen=True)
class DiagnosticCheck:
    status: DiagnosticStatus
    summary: str
    details: dict[str, Any] = field(default_factory=dict)
    instructions: str | None = None

@dataclass(slots=True, frozen=True)
class StartupDiagnostics:
    status: Literal["ok", "degraded"]
    env_files: tuple[str, ...]
    storage: DiagnosticCheck
    voice_assistant: DiagnosticCheck
    ffmpeg: DiagnosticCheck

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

# --- External Probes ---

async def _probe_gemini(settings: Settings) -> dict[str, Any]:
    if genai is None or gemini_types is None or not settings.GEMINI_API_KEY:
        raise RuntimeError("Gemini SDK or GEMINI_API_KEY is unavailable for startup validation.")

    def _work() -> dict[str, Any]:
        client = genai.Client(api_key=settings.GEMINI_API_KEY)
        response = client.models.generate_content(
            model=settings.GEMINI_CHAT_MODEL,
            contents="Ping.",
            config=gemini_types.GenerateContentConfig(
                temperature=0.0,
                max_output_tokens=8,
                response_mime_type="text/plain",
            ),
        )
        text = (getattr(response, "text", "") or "").strip()
        if not text:
            raise RuntimeError("Gemini validation returned an empty response.")

        return {
            "provider": "gemini",
            "status": "ok",
            "model": settings.GEMINI_CHAT_MODEL,
        }

    return await asyncio.wait_for(
        asyncio.to_thread(_work),
        timeout=settings.STARTUP_VALIDATION_TIMEOUT_SECONDS,
    )

async def _probe_elevenlabs(settings: Settings) -> dict[str, Any]:
    headers = {"xi-api-key": settings.ELEVENLABS_API_KEY}
    timeout = settings.STARTUP_VALIDATION_TIMEOUT_SECONDS

    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.get(
            f"https://api.elevenlabs.io/v1/voices/{settings.ELEVENLABS_VOICE_ID}",
            headers=headers,
        )
        response.raise_for_status()

    return {
        "provider": "elevenlabs",
        "status": "ok",
        "voice_id": settings.ELEVENLABS_VOICE_ID,
    }

async def _probe_ffmpeg_binary() -> dict[str, Any]:
    """Check if FFmpeg is executable for audio processing."""
    ffmpeg_path = ensure_ffmpeg_available() or shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")

    if not ffmpeg_path:
        return {"found": False, "error": "ffmpeg command not found"}

    def _run_version() -> dict[str, Any]:
        completed = subprocess.run(
            [ffmpeg_path, "-version"],
            check=True,
            capture_output=True,
            text=True,
        )
        first_line = (completed.stdout or "").splitlines()
        return {
            "found": True,
            "path": ffmpeg_path,
            "ffprobe_path": ffprobe_path,
            "version": first_line[0] if first_line else "unknown",
        }

    try:
        return await asyncio.to_thread(_run_version)
    except Exception as exc:
        return {
            "found": False,
            "error": str(exc),
            "path": ffmpeg_path,
            "ffprobe_path": ffprobe_path,
        }

# --- Builders ---

def _build_storage_check(storage_status: dict[str, Any]) -> DiagnosticCheck:
    if not storage_status.get("s3_configured"):
        return DiagnosticCheck(
            status="ok",
            summary="Local file storage is active.",
            details=storage_status,
            instructions="Set S3_ENDPOINT_URL and credentials if you want MinIO-backed media.",
        )
    if storage_status.get("s3_available"):
        return DiagnosticCheck(
            status="ok",
            summary="MinIO storage is reachable.",
            details=storage_status,
        )
    return DiagnosticCheck(
        status="degraded",
        summary="MinIO is unavailable; local storage fallback is active.",
        details=storage_status,
        instructions="Verify MinIO endpoint and bucket existence.",
    )

def _build_ffmpeg_check(ffmpeg_status: dict[str, Any]) -> DiagnosticCheck:
    if ffmpeg_status.get("found"):
        return DiagnosticCheck(
            status="ok",
            summary="FFmpeg binaries are resolved and functional.",
            details=ffmpeg_status
        )
    return DiagnosticCheck(
        status="degraded",
        summary="FFmpeg is missing. Audio processing will fail.",
        details=ffmpeg_status,
        instructions="Add 'C:\\ffmpeg-master-latest-win64-gpl-shared\\bin' to your System PATH."
    )

async def _build_voice_check(settings: Settings) -> DiagnosticCheck:
    voice_status = get_voice_assistant_config_status()
    if not voice_status.get("enabled"):
        return DiagnosticCheck(
            status="disabled",
            summary="Voice assistant configuration is missing.",
            details=voice_status,
            instructions=str(voice_status.get("instructions") or ""),
        )

    if not settings.STARTUP_VALIDATE_EXTERNAL_AI:
        return DiagnosticCheck(
            status="ok",
            summary="Voice assistant keys loaded. External probes skipped.",
            details=voice_status,
        )

    probe_results = await asyncio.gather(
        _probe_gemini(settings),
        _probe_elevenlabs(settings),
        return_exceptions=True,
    )

    provider_statuses: dict[str, Any] = {"configured": True}
    failures = [str(r) for r in probe_results if isinstance(r, Exception)]

    for result in probe_results:
        if not isinstance(result, Exception):
            provider_statuses[result["provider"]] = result

    if failures:
        return DiagnosticCheck(
            status="degraded",
            summary="Voice assistant keys loaded, but probes failed.",
            details={**voice_status, "providers": provider_statuses, "errors": failures},
            instructions="Check network and API key validity.",
        )

    return DiagnosticCheck(
        status="ok",
        summary="Voice assistant providers are reachable.",
        details={**voice_status, "providers": provider_statuses},
    )

# --- Orchestrator ---

async def collect_startup_diagnostics(
    *,
    settings: Settings | None = None,
    storage_service: StorageService | None = None,
) -> StartupDiagnostics:
    resolved_settings = settings or get_settings()
    resolved_storage_service = storage_service or get_storage_service()

    # Parallelize checks where possible
    storage_status_task = asyncio.to_thread(resolved_storage_service.check_backend)
    ffmpeg_status_task = _probe_ffmpeg_binary()
    voice_check_task = _build_voice_check(resolved_settings)

    storage_status, ffmpeg_status, voice_check = await asyncio.gather(
        storage_status_task, ffmpeg_status_task, voice_check_task
    )

    storage_check = _build_storage_check(storage_status)
    ffmpeg_check = _build_ffmpeg_check(ffmpeg_status)

    overall_status: Literal["ok", "degraded"] = "ok"
    if any(c.status != "ok" for c in [storage_check, voice_check, ffmpeg_check]):
        overall_status = "degraded"

    return StartupDiagnostics(
        status=overall_status,
        env_files=tuple(get_loaded_env_files()),
        storage=storage_check,
        voice_assistant=voice_check,
        ffmpeg=ffmpeg_check
    )

def log_startup_diagnostics(logger_: logging.Logger, diagnostics: StartupDiagnostics) -> None:
    logger_.info("[DEBUG] Backend env files: %s", ", ".join(diagnostics.env_files))
    logger_.info("[DEBUG] Storage: %s (%s)", diagnostics.storage.status, diagnostics.storage.summary)
    logger_.info("[DEBUG] Voice: %s (%s)", diagnostics.voice_assistant.status, diagnostics.voice_assistant.summary)
    logger_.info("[DEBUG] FFmpeg: %s (%s)", diagnostics.ffmpeg.status, diagnostics.ffmpeg.summary)

    if diagnostics.status != "ok":
        logger_.warning("[DEBUG] System is running in DEGRADED mode.")
