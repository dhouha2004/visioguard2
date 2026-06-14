import logging
from pathlib import Path

import httpx
import pytest
from openai import AuthenticationError, RateLimitError

from app.core.config import Settings
from app.services.media_service import MediaProcessingError
from app.services.transcription_service import (
    ProviderResilientTranscriptionService,
    TranscriptionResult,
    TranscriptionServiceError,
)
import app.services.transcription_service as transcription_service


class FakeOpenAIProvider:
    provider_name = "openai"

    def __init__(self, *, result: TranscriptionResult | None = None, exc: Exception | None = None) -> None:
        self.result = result
        self.exc = exc
        self.calls = 0
        self.last_source_path: str | None = None
        self.last_language: str | None = None
        self.last_prompt: str | None = None

    def transcribe(
        self,
        source_path: str,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        assert source_path
        self.calls += 1
        self.last_source_path = source_path
        self.last_language = language
        self.last_prompt = prompt
        if self.exc is not None:
            raise self.exc
        assert self.result is not None
        return self.result


class FakeLocalProvider:
    provider_name = "local_whisper"

    def __init__(self, *, result: TranscriptionResult) -> None:
        self.result = result
        self.calls = 0
        self.preload_calls = 0
        self.last_source_path: str | None = None
        self.last_language: str | None = None
        self.last_prompt: str | None = None

    def preload(self) -> None:
        self.preload_calls += 1

    def transcribe(
        self,
        source_path: str,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        assert source_path
        self.calls += 1
        self.last_source_path = source_path
        self.last_language = language
        self.last_prompt = prompt
        return self.result


def _transcription_settings(tmp_path, *, mode: str = "provider_resilient") -> Settings:
    return Settings(
        TRANSCRIPTION_PROVIDER_MODE=mode,
        OPENAI_API_KEY="test-openai-key",
        VOICE_ASSISTANT_TEMP_DIR=str(tmp_path / "temp"),
        LOCAL_WHISPER_CACHE_DIR=str(tmp_path / "models"),
    )


def _rate_limit_error() -> RateLimitError:
    request = httpx.Request("POST", "https://api.openai.com/v1/audio/transcriptions")
    response = httpx.Response(status_code=429, request=request)
    return RateLimitError("Too many requests", response=response, body=None)


def _authentication_error() -> AuthenticationError:
    request = httpx.Request("POST", "https://api.openai.com/v1/audio/transcriptions")
    response = httpx.Response(status_code=401, request=request)
    return AuthenticationError("Invalid OpenAI API key", response=response, body=None)


@pytest.fixture(autouse=True)
def _stub_media_pipeline(monkeypatch):
    def fake_normalize(input_path: str, output_path: str) -> str:
        Path(output_path).write_bytes(Path(input_path).read_bytes())
        return output_path

    def fake_cleanup(path: str | None) -> bool:
        if not path:
            return False

        target_path = Path(path)
        if not target_path.exists():
            return False

        target_path.unlink()
        return True

    monkeypatch.setattr(transcription_service.media_pipeline_service, "normalize_audio", fake_normalize)
    monkeypatch.setattr(transcription_service.media_pipeline_service, "cleanup_temp_file", fake_cleanup)


def test_normalize_language_maps_darija_aliases_to_ar():
    assert transcription_service._normalize_language("ar") == "ar"
    assert transcription_service._normalize_language("ar-TN") == "ar"
    assert transcription_service._normalize_language("darija") == "ar"
    assert transcription_service._normalize_language("unknown") == "unknown"
    assert transcription_service._normalize_language(None) is None


@pytest.mark.asyncio
async def test_provider_resilient_transcription_prefers_openai_when_available(tmp_path, caplog):
    openai_provider = FakeOpenAIProvider(
        result=TranscriptionResult(
            text="OpenAI transcript",
            confidence=0.0,
            language="en",
            provider="openai",
        )
    )
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.9,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    with caplog.at_level(logging.INFO, logger="app.services.transcription_service"):
        result = await service.transcribe_audio(
            b"valid-audio-bytes" * 10,
            filename="sample.wav",
            content_type="audio/wav",
            language="en",
        )

    assert result.provider == "openai"
    assert result.text == "OpenAI transcript"
    assert openai_provider.calls == 1
    assert local_provider.calls == 0
    assert any("OpenAI Success" in message for message in caplog.messages)


@pytest.mark.asyncio
async def test_provider_resilient_transcription_forwards_prompt_to_provider(tmp_path):
    openai_provider = FakeOpenAIProvider(
        result=TranscriptionResult(
            text="OpenAI transcript",
            confidence=0.0,
            language="ar",
            provider="openai",
        )
    )
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.9,
            language="ar",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    await service.transcribe_audio(
        b"valid-audio-bytes" * 10,
        filename="sample.wav",
        content_type="audio/wav",
        language=None,
        prompt="Hey, ça va? الأخبار اليوم في تونس، weather update, عاوني please, active el vision assistant.",
    )

    assert openai_provider.last_language is None
    assert local_provider.last_prompt is None
    assert openai_provider.last_prompt == (
        "Hey, ça va? الأخبار اليوم في تونس، weather update, عاوني please, active el vision assistant."
    )


@pytest.mark.asyncio
async def test_provider_resilient_transcription_falls_back_to_local_on_rate_limit(tmp_path, caplog):
    openai_provider = FakeOpenAIProvider(exc=_rate_limit_error())
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.91,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    with caplog.at_level(logging.INFO, logger="app.services.transcription_service"):
        result = await service.transcribe_audio(
            b"valid-audio-bytes" * 10,
            filename="sample.wav",
            content_type="audio/wav",
            language="en",
        )

    assert result.provider == "local_whisper"
    assert result.text == "Local transcript"
    assert openai_provider.calls == 1
    assert local_provider.calls == 1
    assert local_provider.last_prompt is None
    assert any("OpenAI Failed - Switching to Local" in message for message in caplog.messages)
    assert any("Local Success" in message for message in caplog.messages)


@pytest.mark.asyncio
async def test_provider_resilient_transcription_falls_back_to_local_on_auth_error(tmp_path, caplog):
    openai_provider = FakeOpenAIProvider(exc=_authentication_error())
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.88,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    with caplog.at_level(logging.INFO, logger="app.services.transcription_service"):
        result = await service.transcribe_audio(
            b"valid-audio-bytes" * 10,
            filename="sample.wav",
            content_type="audio/wav",
            language="en",
        )

    assert result.provider == "local_whisper"
    assert result.text == "Local transcript"
    assert openai_provider.calls == 1
    assert local_provider.calls == 1
    assert local_provider.last_prompt is None
    assert any("OpenAI Failed - Switching to Local" in message for message in caplog.messages)
    assert any("Local Success" in message for message in caplog.messages)


@pytest.mark.asyncio
async def test_local_only_transcription_does_not_forward_prompt_to_local_provider(tmp_path):
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.88,
            language="ar",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path, mode="local_only"),
        local_provider=local_provider,
    )

    result = await service.transcribe_audio(
        b"valid-audio-bytes" * 10,
        filename="sample.wav",
        content_type="audio/wav",
        language="ar",
        prompt="mixed multilingual hint that should stay out of local whisper",
    )

    assert result.provider == "local_whisper"
    assert local_provider.calls == 1
    assert local_provider.last_language == "ar"
    assert local_provider.last_prompt is None


@pytest.mark.asyncio
async def test_openai_only_mode_does_not_fall_back_to_local(tmp_path):
    openai_provider = FakeOpenAIProvider(exc=_rate_limit_error())
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.88,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path, mode="openai_only"),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    with pytest.raises(TranscriptionServiceError) as exc_info:
        await service.transcribe_audio(
            b"valid-audio-bytes" * 10,
            filename="sample.wav",
            content_type="audio/wav",
            language="en",
        )

    assert exc_info.value.details["provider"] == "openai"
    assert openai_provider.calls == 1
    assert local_provider.calls == 0


@pytest.mark.asyncio
async def test_transcription_normalizes_audio_before_provider_call(tmp_path, monkeypatch):
    openai_provider = FakeOpenAIProvider(
        result=TranscriptionResult(
            text="OpenAI transcript",
            confidence=0.0,
            language="en",
            provider="openai",
        )
    )
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.9,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    normalize_calls: list[tuple[str, str]] = []
    cleanup_calls: list[str | None] = []

    def fake_normalize(input_path: str, output_path: str) -> str:
        normalize_calls.append((input_path, output_path))
        return output_path

    def fake_cleanup(path: str | None) -> bool:
        cleanup_calls.append(path)
        return True

    monkeypatch.setattr(transcription_service.media_pipeline_service, "normalize_audio", fake_normalize)
    monkeypatch.setattr(transcription_service.media_pipeline_service, "cleanup_temp_file", fake_cleanup)

    result = await service.transcribe_audio(
        b"valid-audio-bytes" * 10,
        filename="sample.m4a",
        content_type="audio/m4a",
        language="en",
    )

    assert result.provider == "openai"
    assert len(normalize_calls) == 1
    raw_source_path, normalized_path = normalize_calls[0]
    assert raw_source_path != normalized_path
    assert normalized_path.endswith(".wav")
    assert openai_provider.last_source_path == normalized_path
    assert cleanup_calls == [normalized_path]


@pytest.mark.asyncio
async def test_transcription_wraps_media_processing_error_and_cleans_up(tmp_path, monkeypatch, caplog):
    openai_provider = FakeOpenAIProvider(
        result=TranscriptionResult(
            text="OpenAI transcript",
            confidence=0.0,
            language="en",
            provider="openai",
        )
    )
    local_provider = FakeLocalProvider(
        result=TranscriptionResult(
            text="Local transcript",
            confidence=0.9,
            language="en",
            provider="local_whisper",
        )
    )
    service = ProviderResilientTranscriptionService(
        settings=_transcription_settings(tmp_path),
        openai_provider=openai_provider,
        local_provider=local_provider,
    )

    cleanup_calls: list[str | None] = []

    def fake_normalize(input_path: str, output_path: str) -> str:
        raise MediaProcessingError(
            public_message="Audio normalization failed.",
            details={
                "stage": "normalize_audio",
                "stderr": "Invalid data found when processing input",
                "input_path": input_path,
                "output_path": output_path,
            },
        )

    def fake_cleanup(path: str | None) -> bool:
        cleanup_calls.append(path)
        return True

    monkeypatch.setattr(transcription_service.media_pipeline_service, "normalize_audio", fake_normalize)
    monkeypatch.setattr(transcription_service.media_pipeline_service, "cleanup_temp_file", fake_cleanup)

    with caplog.at_level(logging.ERROR, logger="app.services.transcription_service"):
        with pytest.raises(TranscriptionServiceError) as exc_info:
            await service.transcribe_audio(
                b"valid-audio-bytes" * 10,
                filename="sample.ogg",
                content_type="audio/ogg",
                language="en",
            )

    assert exc_info.value.public_message == "Audio normalization failed."
    assert exc_info.value.details["stage"] == "normalization"
    assert exc_info.value.details["media_details"]["stderr"] == "Invalid data found when processing input"
    assert openai_provider.calls == 0
    assert local_provider.calls == 0
    assert len(cleanup_calls) == 1
    assert cleanup_calls[0] is not None
    assert str(cleanup_calls[0]).endswith(".wav")
    assert any("Audio normalization failed before transcription" in message for message in caplog.messages)
