import pytest

from app.core.config import Settings
from app.services.startup_diagnostics import collect_startup_diagnostics


class FakeStorageService:
    def __init__(self, payload: dict):
        self.payload = payload

    def check_backend(self) -> dict:
        return self.payload


async def _ffmpeg_ready_probe() -> dict:
    return {
        "found": True,
        "path": "C:/ffmpeg/bin/ffmpeg.exe",
        "ffprobe_path": "C:/ffmpeg/bin/ffprobe.exe",
        "version": "ffmpeg version test",
    }


def test_settings_fall_back_to_expo_public_vision_key(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("EXPO_PUBLIC_VISION_API_KEY", "test-gemini-key")

    settings = Settings()

    assert settings.GEMINI_API_KEY == "test-gemini-key"


@pytest.mark.asyncio
async def test_collect_startup_diagnostics_marks_degraded_for_fallback_storage(monkeypatch):
    monkeypatch.setattr(
        "app.services.startup_diagnostics._probe_ffmpeg_binary",
        _ffmpeg_ready_probe,
    )
    monkeypatch.setattr(
        "app.services.startup_diagnostics.get_voice_assistant_config_status",
        lambda: {
            "configured": False,
            "enabled": False,
            "status": "disabled",
            "missing": ["OPENAI_API_KEY", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"],
            "disabled_reason": "missing_configuration",
            "env_files": ["C:/fake/.env"],
            "temp_dir": "C:/fake/temp",
            "instructions": "Add missing keys.",
        },
    )
    diagnostics = await collect_startup_diagnostics(
        settings=Settings(STARTUP_VALIDATE_EXTERNAL_AI=False),
        storage_service=FakeStorageService(
            {
                "mode": "hybrid",
                "local_dir": "C:/temp/media",
                "s3_configured": True,
                "s3_available": False,
                "endpoint": "http://localhost:9000",
                "bucket": "visioguard-media",
                "cooldown_active": False,
                "last_primary_failure_reason": "Connect timeout",
            }
        ),
    )

    assert diagnostics.status == "degraded"
    assert diagnostics.storage.status == "degraded"
    assert diagnostics.voice_assistant.status == "disabled"


@pytest.mark.asyncio
async def test_collect_startup_diagnostics_marks_ok_when_storage_and_voice_are_ready(monkeypatch):
    monkeypatch.setattr(
        "app.services.startup_diagnostics._probe_ffmpeg_binary",
        _ffmpeg_ready_probe,
    )
    monkeypatch.setattr(
        "app.services.startup_diagnostics.get_voice_assistant_config_status",
        lambda: {
            "configured": True,
            "enabled": True,
            "status": "loaded",
            "missing": [],
            "disabled_reason": None,
            "env_files": ["C:/fake/.env"],
            "temp_dir": "C:/fake/temp",
            "instructions": "Ready",
        },
    )
    diagnostics = await collect_startup_diagnostics(
        settings=Settings(
            STARTUP_VALIDATE_EXTERNAL_AI=False,
            OPENAI_API_KEY="test-openai-key",
            ELEVENLABS_API_KEY="test-elevenlabs-key",
            ELEVENLABS_VOICE_ID="voice-id",
        ),
        storage_service=FakeStorageService(
            {
                "mode": "hybrid",
                "local_dir": "C:/temp/media",
                "s3_configured": True,
                "s3_available": True,
                "endpoint": "http://localhost:9000",
                "bucket": "visioguard-media",
                "cooldown_active": False,
                "last_primary_failure_reason": None,
            }
        ),
    )

    assert diagnostics.status == "ok"
    assert diagnostics.storage.status == "ok"
    assert diagnostics.voice_assistant.status == "ok"
