import base64

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import get_db
from app.core.storage import (
    LocalStorageStrategy,
    MediaAccessDetails,
    ResilientStorageService,
    StorageBackendStatus,
    StorageService,
    StorageWriteResult,
    StrategyHealth,
    get_storage_service_dependency,
)
from app.main import app
from app.models.base import Base
from app.models.models import MEDIA_PROCESSING_STATUS_PENDING_AI, MediaAsset
from app.services.ai_voice_assistant import (
    MIN_TRANSCRIBABLE_AUDIO_BYTES,
    VOICE_ASSISTANT_MAX_REPLY_CHARS,
    VOICE_ASSISTANT_MAX_REPLY_SENTENCES,
    VOICE_ASSISTANT_TRANSCRIPTION_HINT_PROMPT,
    VOICE_ASSISTANT_TRANSCRIPTION_LANGUAGE,
    ToolOutcome,
    VoiceAssistantConfigurationError,
    VoiceAssistantResult,
    VoiceAssistantService,
    VoiceAssistantServiceError,
    VoiceSemanticRoute,
    build_emergency_reply,
    sanitize_voice_assistant_reply,
)

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


@pytest_asyncio.fixture
async def db_session():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with session_factory() as session:
        yield session

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def client(db_session):
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


def test_sanitize_voice_assistant_reply_enforces_voice_constraints():
    text = (
        "**Hello** there.\n- #Markdown should go away! 😊 "
        "The door is at your 2 o'clock, two steps ahead. "
        "Keep moving slowly and keep your cane slightly to the left. "
        "You can stop when you feel the wall near your hand. "
        "This fifth sentence should be removed. "
        "[INTENT: general]"
    )

    sanitized = sanitize_voice_assistant_reply(text)

    assert "*" not in sanitized
    assert "#" not in sanitized
    assert "-" not in sanitized
    assert "😊" not in sanitized
    assert "[INTENT:" not in sanitized
    assert (
        sanitized.count(".") + sanitized.count("!") + sanitized.count("?")
        <= VOICE_ASSISTANT_MAX_REPLY_SENTENCES
    )
    assert len(sanitized) <= VOICE_ASSISTANT_MAX_REPLY_CHARS + 1
    assert "fifth sentence" not in sanitized.lower()
    assert "keep moving slowly" in sanitized.lower()


@pytest.mark.asyncio
async def test_voice_assistant_transcribe_audio_uses_multilingual_auto_detect_prompt(monkeypatch):
    service = VoiceAssistantService()
    captured: dict[str, object] = {}

    class FakeTranscriptionService:
        async def transcribe_audio(
            self,
            audio_source,
            *,
            filename=None,
            content_type=None,
            language=None,
            prompt=None,
        ):
            captured["audio_source"] = audio_source
            captured["filename"] = filename
            captured["content_type"] = content_type
            captured["language"] = language
            captured["prompt"] = prompt

            class FakeResult:
                def as_dict(self):
                    return {
                        "text": "شنو الأخبار",
                        "confidence": 0.82,
                        "language": "ar",
                        "provider": "openai",
                    }

            return FakeResult()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant.get_transcription_service",
        lambda: FakeTranscriptionService(),
    )

    payload = await service.transcribe_audio(
        b"valid-audio-bytes" * 10,
        filename="question.wav",
        content_type="audio/wav",
        language="en",
    )

    assert captured["language"] == VOICE_ASSISTANT_TRANSCRIPTION_LANGUAGE
    assert captured["prompt"] == VOICE_ASSISTANT_TRANSCRIPTION_HINT_PROMPT
    assert payload["text"] == "شنو الأخبار"


@pytest.mark.asyncio
async def test_voice_assistant_transcribe_audio_rejects_tiny_local_files(tmp_path):
    service = VoiceAssistantService()
    tiny_audio_path = tmp_path / "tiny-question.wav"
    tiny_audio_path.write_bytes(b"a" * (MIN_TRANSCRIBABLE_AUDIO_BYTES - 1))

    with pytest.raises(VoiceAssistantServiceError) as exc_info:
        await service.transcribe_audio(
            tiny_audio_path,
            filename=tiny_audio_path.name,
            content_type="audio/wav",
            language="en",
        )

    error = exc_info.value
    assert error.stage == "validation"
    assert error.public_message == "Uploaded audio is empty or too short to process."
    assert error.status_code == 400
    assert error.details["validation_reason"] == "file_too_small"
    assert error.details["source_type"] == "path"
    assert error.details["bytes_received"] == MIN_TRANSCRIBABLE_AUDIO_BYTES - 1
    assert error.details["minimum_bytes"] == MIN_TRANSCRIBABLE_AUDIO_BYTES


@pytest.mark.asyncio
async def test_voice_assistant_interpret_transcript_falls_back_locally_on_rate_limit(monkeypatch):
    service = VoiceAssistantService()

    class RateLimitError(Exception):
        status_code = 429

    class FakeCompletions:
        def parse(self, **kwargs):
            del kwargs
            raise RateLimitError("insufficient_quota")

    class FakeChat:
        completions = FakeCompletions()

    class FakeClient:
        chat = FakeChat()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_openai_client",
        lambda: FakeClient(),
    )

    route = await service.interpret_transcript("What's the weather in Tunis", language="en")

    assert route.intent == "weather"
    assert route.weather_location == "Tunis"
    assert route.response_language == "ar"
    assert route.needs_clarification is False


@pytest.mark.asyncio
async def test_voice_assistant_interpret_transcript_local_fallback_recovers_arabic_weather_misspelling(
    monkeypatch,
):
    service = VoiceAssistantService()

    class RateLimitError(Exception):
        status_code = 429

    class FakeCompletions:
        def parse(self, **kwargs):
            del kwargs
            raise RateLimitError("insufficient_quota")

    class FakeChat:
        completions = FakeCompletions()

    class FakeClient:
        chat = FakeChat()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_openai_client",
        lambda: FakeClient(),
    )

    route = await service.interpret_transcript("اتكس اليوم في تونس", language="ar")

    assert route.intent == "weather"
    assert route.weather_location == "تونس"
    assert route.response_language == "ar"


@pytest.mark.asyncio
async def test_voice_assistant_interpret_transcript_semantically_routes_noisy_news_request(monkeypatch):
    service = VoiceAssistantService()

    class FakeMessage:
        refusal = None
        parsed = VoiceSemanticRoute(
            intent="news",
            corrected_transcript="شنو الأخبار في تونس اليوم",
            user_goal="The user wants the latest Tunisia headlines.",
            response_language="ar",
            news_topic="تونس",
            needs_clarification=False,
        )

    class FakeChoice:
        message = FakeMessage()

    class FakeCompletion:
        choices = [FakeChoice()]

    class FakeCompletions:
        def parse(self, **kwargs):
            assert kwargs["model"]
            assert kwargs["response_format"] is VoiceSemanticRoute
            user_message = kwargs["messages"][1]["content"]
            assert "الأتار في تونس" in user_message
            return FakeCompletion()

    class FakeChat:
        completions = FakeCompletions()

    class FakeClient:
        chat = FakeChat()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_openai_client",
        lambda: FakeClient(),
    )

    route = await service.interpret_transcript("الأتار في تونس", language="ar")

    assert route.intent == "news"
    assert route.news_topic == "تونس"
    assert route.corrected_transcript == "شنو الأخبار في تونس اليوم"
    assert route.response_language == "ar"


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_uses_semantic_news_route(monkeypatch):
    service = VoiceAssistantService()
    semantic_plan = VoiceSemanticRoute(
        intent="news",
        corrected_transcript="شنو الأخبار في تونس اليوم",
        user_goal="The user wants the latest Tunisia headlines.",
        response_language="ar",
        news_topic="تونس",
    )

    async def fake_interpret_transcript(transcript_text, *, language):
        assert transcript_text == "الأتار في تونس"
        assert language == "ar"
        return semantic_plan

    async def fake_fetch_news_context(plan):
        assert plan is semantic_plan
        return ToolOutcome(
            tool="news",
            status="ok",
            payload={
                "query": "تونس",
                "headlines": ["عنوان أول", "عنوان ثاني"],
                "source": "Google News RSS",
            },
        )

    async def fake_generate_model_reply(
        transcript_text,
        *,
        language,
        plan,
        tool_context,
        stage,
        system_prompt=None,
        max_output_tokens=180,
        temperature=0.7,
    ):
        del system_prompt, max_output_tokens, temperature
        assert transcript_text == "الأتار في تونس"
        assert language == "ar"
        assert plan is semantic_plan
        assert tool_context.tool == "news"
        assert tool_context.status == "ok"
        assert stage == "generation"
        return "هاو ملخص سريع لآخر الأخبار في تونس: العنوان الأول على الاقتصاد والعنوان الثاني على الطقس."

    monkeypatch.setattr(service, "interpret_transcript", fake_interpret_transcript)
    monkeypatch.setattr(service, "_fetch_news_context", fake_fetch_news_context)
    monkeypatch.setattr(service, "_generate_model_reply", fake_generate_model_reply)

    reply = await service.generate_reply("الأتار في تونس", language="ar")

    assert reply.startswith("هاو ملخص سريع")
    assert "service unavailable" not in reply.lower()


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_uses_dynamic_tool_error_reply(monkeypatch):
    service = VoiceAssistantService()
    semantic_plan = VoiceSemanticRoute(
        intent="weather",
        corrected_transcript="شنو الطقس في بنزرت",
        user_goal="The user wants the current weather in Bizerte.",
        response_language="ar",
        weather_location="بنزرت",
    )

    async def fake_interpret_transcript(transcript_text, *, language):
        assert transcript_text == "شنو الطقس في بنزرت"
        assert language == "ar"
        return semantic_plan

    async def fake_fetch_weather_context(plan):
        assert plan is semantic_plan
        return ToolOutcome(
            tool="weather",
            status="error",
            payload={
                "location_query": "بنزرت",
                "error": "geocoder timeout",
            },
        )

    async def fake_generate_model_reply(
        transcript_text,
        *,
        language,
        plan,
        tool_context,
        stage,
        system_prompt=None,
        max_output_tokens=180,
        temperature=0.7,
    ):
        del transcript_text, language, stage, system_prompt, max_output_tokens, temperature
        assert plan is semantic_plan
        assert tool_context.status == "error"
        return "ما نجمتش نثبت الطقس توا على بنزرت، أما إذا تحب قُلّي المدينة مرة أخرى ونعاود نحاول."

    monkeypatch.setattr(service, "interpret_transcript", fake_interpret_transcript)
    monkeypatch.setattr(service, "_fetch_weather_context", fake_fetch_weather_context)
    monkeypatch.setattr(service, "_generate_model_reply", fake_generate_model_reply)

    reply = await service.generate_reply("شنو الطقس في بنزرت", language="ar")

    assert "بنزرت" in reply
    assert "service unavailable" not in reply.lower()


@pytest.mark.asyncio
async def test_voice_assistant_interpret_transcript_accepts_auto_language_hint(monkeypatch):
    service = VoiceAssistantService()

    class FakeMessage:
        refusal = None
        parsed = VoiceSemanticRoute(
            intent="news",
            corrected_transcript="Les actualites en Tunisie aujourd'hui.",
            user_goal="The user wants the latest Tunisia headlines.",
            response_language="fr",
            news_topic="Tunisie",
            needs_clarification=False,
        )

    class FakeChoice:
        message = FakeMessage()

    class FakeCompletion:
        choices = [FakeChoice()]

    class FakeCompletions:
        def parse(self, **kwargs):
            assert kwargs["model"]
            assert kwargs["response_format"] is VoiceSemanticRoute
            user_message = kwargs["messages"][1]["content"]
            assert "\"language_hint\": \"auto\"" in user_message
            assert "les etar fi tunis today" in user_message
            return FakeCompletion()

    class FakeChat:
        completions = FakeCompletions()

    class FakeClient:
        chat = FakeChat()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_openai_client",
        lambda: FakeClient(),
    )

    route = await service.interpret_transcript("les etar fi tunis today", language=None)

    assert route.intent == "news"
    assert route.news_topic == "Tunisie"
    assert route.response_language == "ar"


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_forces_darija_primary_language(monkeypatch):
    service = VoiceAssistantService()
    semantic_plan = VoiceSemanticRoute(
        intent="news",
        corrected_transcript="Les actualites en Tunisie aujourd'hui.",
        user_goal="The user wants the latest Tunisia headlines.",
        response_language="fr",
        news_topic="Tunisie",
    )

    async def fake_fetch_news_context(plan):
        assert plan is semantic_plan
        return ToolOutcome(
            tool="news",
            status="ok",
            payload={
                "query": "Tunisie",
                "headlines": ["Premier titre", "Deuxieme titre"],
                "source": "Google News RSS",
            },
        )

    async def fake_generate_model_reply(
        transcript_text,
        *,
        language,
        plan,
        tool_context,
        stage,
        system_prompt=None,
        max_output_tokens=180,
        temperature=0.7,
    ):
        del system_prompt, max_output_tokens, temperature
        assert transcript_text == "les etar fi tunis today"
        assert language == "ar"
        assert plan is semantic_plan
        assert tool_context.tool == "news"
        assert tool_context.status == "ok"
        assert stage == "generation"
        return "هاو ملخص صغير على آخر الأخبار في تونس. أول عنوان ومن بعدو الثاني."

    monkeypatch.setattr(service, "_fetch_news_context", fake_fetch_news_context)
    monkeypatch.setattr(service, "_generate_model_reply", fake_generate_model_reply)

    reply = await service.generate_reply(
        "les etar fi tunis today",
        language=None,
        semantic_plan=semantic_plan,
    )

    assert reply.startswith("هاو")
    assert "service unavailable" not in reply.lower()


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_falls_back_locally_on_rate_limit(monkeypatch):
    service = VoiceAssistantService()
    semantic_plan = VoiceSemanticRoute(
        intent="weather",
        corrected_transcript="What's the weather in Tunis",
        user_goal="The user wants the current weather in Tunis.",
        response_language="en",
        weather_location="Tunis",
    )

    async def fake_fetch_weather_context(plan):
        assert plan is semantic_plan
        return ToolOutcome(
            tool="weather",
            status="ok",
            payload={
                "location_query": "Tunis",
                "resolved_location": {"spoken_name": "Tunis"},
                "current_weather": {
                    "temperature_c": 24.0,
                    "apparent_temperature_c": 26.0,
                    "wind_speed_kmh": 13.0,
                },
                "source": "Open-Meteo",
            },
        )

    class RateLimitError(Exception):
        status_code = 429

    class FakeResponses:
        def create(self, **kwargs):
            del kwargs
            raise RateLimitError("insufficient_quota")

    class FakeClient:
        responses = FakeResponses()

    monkeypatch.setattr(service, "_fetch_weather_context", fake_fetch_weather_context)
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_openai_client",
        lambda: FakeClient(),
    )

    reply = await service.generate_reply(
        "What's the weather in Tunis",
        language="en",
        semantic_plan=semantic_plan,
    )

    assert "Tunis" in reply
    assert "24" in reply
    assert "13" in reply
    assert "smart reply service" not in reply.lower()


@pytest.mark.asyncio
async def test_voice_assistant_process_audio_short_circuits_on_semantic_emergency(monkeypatch):
    service = VoiceAssistantService()

    monkeypatch.setattr(service, "assert_configured", lambda: None)

    async def fake_transcribe_audio(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type, language
        return {
            "text": "عاوني، فما نار ودخان",
            "confidence": 0.95,
            "language": "ar",
        }

    async def fake_interpret_transcript(transcript_text, *, language):
        assert transcript_text == "عاوني، فما نار ودخان"
        assert language == "ar"
        return VoiceSemanticRoute(
            intent="emergency",
            corrected_transcript="عاوني، فما نار ودخان",
            user_goal="The user is in immediate danger and needs emergency help.",
            response_language="ar",
        )

    async def should_not_generate_reply(*args, **kwargs):
        raise AssertionError("Reply generation should be skipped for semantic emergency routes")

    async def should_not_synthesize(*args, **kwargs):
        raise AssertionError("TTS should be skipped until the emergency protocol is triggered")

    monkeypatch.setattr(service, "transcribe_audio", fake_transcribe_audio)
    monkeypatch.setattr(service, "interpret_transcript", fake_interpret_transcript)
    monkeypatch.setattr(service, "generate_reply", should_not_generate_reply)
    monkeypatch.setattr(service, "synthesize_speech", should_not_synthesize)

    result = await service.process_audio(
        b"valid-audio-bytes" * 10,
        filename="question.wav",
        content_type="audio/wav",
        language="ar",
    )

    assert result.transcript_text == "عاوني، فما نار ودخان"
    assert result.reply_text == ""
    assert result.audio_bytes == b""
    assert result.audio_content_type == ""
    assert result.language == "ar"
    assert result.intent == "emergency"
    assert result.emergency_detected is True


@pytest.mark.asyncio
async def test_voice_assistant_process_audio_returns_text_only_when_tts_fails(monkeypatch):
    service = VoiceAssistantService()

    monkeypatch.setattr(service, "assert_configured", lambda: None)

    async def fake_transcribe_audio(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type, language
        return {
            "text": "Where is the exit?",
            "confidence": 0.91,
            "language": "en",
        }

    async def fake_interpret_transcript(transcript_text, *, language):
        assert transcript_text == "Where is the exit?"
        assert language == "en"
        return VoiceSemanticRoute(
            intent="general",
            corrected_transcript="Where is the exit?",
            user_goal="The user wants to know where the exit is.",
            response_language="en",
        )

    async def fake_generate_reply(transcript_text, *, language, semantic_plan=None):
        assert transcript_text == "Where is the exit?"
        assert language == "ar"
        assert semantic_plan is not None
        assert semantic_plan.intent == "general"
        return "الباب متاع الخروج على ساعتين قدامك. تقدم ثلاثة خطوات."

    async def failing_synthesize_speech(text):
        assert text == "الباب متاع الخروج على ساعتين قدامك. تقدم ثلاثة خطوات."
        raise VoiceAssistantServiceError(
            stage="tts",
            public_message="Text-to-speech synthesis failed.",
            status_code=502,
            details={"stage": "tts", "reason": "voice_not_found"},
        )

    monkeypatch.setattr(service, "transcribe_audio", fake_transcribe_audio)
    monkeypatch.setattr(service, "interpret_transcript", fake_interpret_transcript)
    monkeypatch.setattr(service, "generate_reply", fake_generate_reply)
    monkeypatch.setattr(service, "synthesize_speech", failing_synthesize_speech)

    result = await service.process_audio(
        b"valid-audio-bytes" * 10,
        filename="question.wav",
        content_type="audio/wav",
        language="en",
    )

    assert result.transcript_text == "Where is the exit?"
    assert result.reply_text == "الباب متاع الخروج على ساعتين قدامك. تقدم ثلاثة خطوات."
    assert result.audio_bytes == b""
    assert result.audio_content_type == ""
    assert result.language == "ar"
    assert result.confidence == 0.91


@pytest.mark.asyncio
async def test_voice_assistant_process_audio_rejects_empty_transcripts_before_generation(monkeypatch):
    service = VoiceAssistantService()

    monkeypatch.setattr(service, "assert_configured", lambda: None)

    async def fake_transcribe_audio(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type, language
        return {
            "text": "   ",
            "confidence": 0.0,
            "language": "en",
        }

    async def should_not_interpret(*args, **kwargs):
        raise AssertionError("Semantic routing should not run for empty transcriptions")

    async def should_not_generate(*args, **kwargs):
        raise AssertionError("Reply generation should not run for empty transcriptions")

    async def should_not_synthesize(*args, **kwargs):
        raise AssertionError("TTS should not run for empty transcriptions")

    monkeypatch.setattr(service, "transcribe_audio", fake_transcribe_audio)
    monkeypatch.setattr(service, "interpret_transcript", should_not_interpret)
    monkeypatch.setattr(service, "generate_reply", should_not_generate)
    monkeypatch.setattr(service, "synthesize_speech", should_not_synthesize)

    with pytest.raises(VoiceAssistantServiceError) as exc_info:
        await service.process_audio(
            b"valid-audio-bytes" * 10,
            filename="question.wav",
            content_type="audio/wav",
            language="en",
        )

    error = exc_info.value
    assert error.stage == "validation"
    assert error.public_message == "Uploaded audio did not contain usable speech."
    assert error.status_code == 400
    assert error.details["validation_reason"] == "empty_transcript"


def _register_voice_user_payload(email: str) -> dict:
    return {
        "email": email,
        "password": "Test123456",
        "full_name": "Voice User",
        "language": "en",
        "mode": "blind",
    }


class UploadOnlyStorageService(StorageService):
    def __init__(self) -> None:
        self._stored: dict[str, bytes] = {}

    def check_backend(self) -> StorageBackendStatus:
        return {
            "mode": "hybrid",
            "local_dir": "C:/fake-media",
            "s3_configured": True,
            "s3_available": False,
            "bucket": "visioguard-media",
            "endpoint": "http://localhost:9000",
        }

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del content_type
        self._stored[key] = file_bytes
        return {
            "key": key,
            "storage": "local",
            "local_path": f"C:/fake-media/{key}",
        }

    def get_media_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        del expires_in
        return {
            "key": key,
            "storage": "local",
            "url": f"/media/{key}",
            "local_path": f"C:/fake-media/{key}",
            "exists": key in self._stored,
        }

    def get_presigned_url(self, key: str, *, expires_in: int = 3600) -> str:
        return self.get_media_access_details(key, expires_in=expires_in)["url"]

    def delete_file(self, key: str) -> None:
        self._stored.pop(key, None)

    def resolve_local_media_path(self, key: str, *, require_exists: bool = False) -> str | None:
        if require_exists and key not in self._stored:
            return None
        return f"C:/fake-media/{key}"


class FailingS3Strategy:
    name = "s3"

    def health_check(self) -> StrategyHealth:
        return StrategyHealth(
            configured=True,
            available=False,
            reason="[WinError 10061] No connection could be made",
        )

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del file_bytes, key, content_type
        raise ConnectionRefusedError("[WinError 10061] No connection could be made")

    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        del key, expires_in
        raise AssertionError("S3 URL generation should not run when local fallback exists")

    def delete_file(self, key: str) -> None:
        del key


class BrokenLocalStorageStrategy(LocalStorageStrategy):
    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del file_bytes, key, content_type
        raise OSError("Local media directory is not writable")


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_returns_audio_url(client: AsyncClient, monkeypatch):
    fake_audio = b"fake-audio" * 16

    monkeypatch.setattr(
        "app.api.ai.upload_file",
        lambda file_bytes, key, content_type="application/octet-stream": key,
    )
    monkeypatch.setattr(
        "app.api.ai.get_media_access_details",
        lambda key, expires_in=3600: {
            "key": key,
            "storage": "s3",
            "url": f"/media/{key}",
            "local_path": None,
            "exists": True,
        },
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    async def fake_process_audio(audio_source, *, filename, content_type, language):
        assert audio_source == fake_audio
        assert filename == "question.wav"
        assert content_type == "audio/wav"
        assert language == "en"
        return VoiceAssistantResult(
            transcript_text="Where is the exit?",
            reply_text="The exit is at your 2 o'clock, three steps ahead.",
            audio_bytes=b"mp3-bytes",
            audio_content_type="audio/mpeg",
            confidence=0.0,
            language="en",
        )

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-user@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["language"] == "en"
    assert data["result"]["transcript_text"] == "Where is the exit?"
    assert data["result"]["reply_text"] == "The exit is at your 2 o'clock, three steps ahead."
    assert data["result"]["mime_type"] == "audio/mpeg"
    assert data["result"]["audio_base64"] == base64.b64encode(b"mp3-bytes").decode("ascii")
    assert data["result"]["audio_url"].startswith("/media/ai/audio/")


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_triggers_emergency_alert_on_crisis_transcript(
    client: AsyncClient,
    monkeypatch,
):
    fake_audio = b"fake-audio" * 16
    trigger_calls: list[dict] = []

    monkeypatch.setattr(
        "app.api.ai.upload_file",
        lambda file_bytes, key, content_type="application/octet-stream": key,
    )
    monkeypatch.setattr(
        "app.api.ai.get_media_access_details",
        lambda key, expires_in=3600: {
            "key": key,
            "storage": "s3",
            "url": f"/media/{key}",
            "local_path": None,
            "exists": True,
        },
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    async def fake_process_audio(audio_source, *, filename, content_type, language):
        assert audio_source == fake_audio
        assert filename == "question.wav"
        assert content_type == "audio/wav"
        assert language == "en"
        return VoiceAssistantResult(
            transcript_text="help me, there is fire",
            reply_text="",
            audio_bytes=b"",
            audio_content_type="",
            confidence=0.0,
            language="en",
            emergency_detected=True,
            intent="emergency",
        )

    async def fake_generate_emergency_reply(transcript_text, *, language, already_open=False, trigger_failed=False):
        assert transcript_text == "help me, there is fire"
        assert language == "en"
        assert already_open is False
        assert trigger_failed is False
        return "Emergency help is being contacted now. Stay in the safest nearby place you can reach."

    async def fake_synthesize_speech(text):
        assert text == "Emergency help is being contacted now. Stay in the safest nearby place you can reach."
        return b"", ""

    async def fake_get_emergency_user(db, user_id):
        del db
        return {"id": str(user_id)}

    async def fake_trigger_emergency(db, *, user, body):
        del db, user
        trigger_calls.append(
            {
                "alert_type": body.alert_type,
                "risk_level": body.risk_level,
                "message": body.message,
                "trigger_source": body.trigger_source,
            }
        )
        return object(), object(), object(), False

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.generate_emergency_reply",
        fake_generate_emergency_reply,
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.synthesize_speech",
        fake_synthesize_speech,
    )
    monkeypatch.setattr("app.api.ai.get_emergency_user", fake_get_emergency_user)
    monkeypatch.setattr("app.api.ai.trigger_emergency", fake_trigger_emergency)

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-crisis-user@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["transcript_text"] == "help me, there is fire"
    assert payload["result"]["reply_text"] == "Emergency help is being contacted now. Stay in the safest nearby place you can reach."
    assert payload["result"]["audio_url"] == ""
    assert len(trigger_calls) == 1
    assert trigger_calls[0]["alert_type"] == "emergency"
    assert trigger_calls[0]["risk_level"] == "HIGH"
    assert trigger_calls[0]["trigger_source"] == "voice"
    assert trigger_calls[0]["message"] == "help me, there is fire"


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_commits_input_media_before_processing(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    fake_audio = b"fake-audio" * 16
    events: list[str] = []

    monkeypatch.setattr(
        "app.api.ai.upload_file",
        lambda file_bytes, key, content_type="application/octet-stream": key,
    )
    monkeypatch.setattr(
        "app.api.ai.get_media_access_details",
        lambda key, expires_in=3600: {
            "key": key,
            "storage": "s3",
            "url": f"/media/{key}",
            "local_path": None,
            "exists": True,
        },
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-commit-order@example.com"),
    )
    token = register_response.json()["access_token"]

    original_commit = db_session.commit

    async def recording_commit():
        events.append("commit")
        return await original_commit()

    async def fake_process_audio(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type, language
        events.append("process")
        return VoiceAssistantResult(
            transcript_text="Where is the exit?",
            reply_text="The exit is at your 2 o'clock, three steps ahead.",
            audio_bytes=b"",
            audio_content_type="",
            confidence=0.0,
            language="en",
        )

    monkeypatch.setattr(db_session, "commit", recording_commit)
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    assert "commit" in events
    assert "process" in events
    assert events.index("commit") < events.index("process")


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_returns_text_only_when_tts_audio_is_unavailable(
    client: AsyncClient,
    monkeypatch,
):
    fake_audio = b"fake-audio" * 16
    stored_keys: list[str] = []

    def fake_upload_file(file_bytes, key, content_type="application/octet-stream"):
        del file_bytes, content_type
        stored_keys.append(key)
        return key

    monkeypatch.setattr("app.api.ai.upload_file", fake_upload_file)
    monkeypatch.setattr(
        "app.api.ai.get_media_access_details",
        lambda key, expires_in=3600: {
            "key": key,
            "storage": "s3",
            "url": f"/media/{key}",
            "local_path": None,
            "exists": True,
        },
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    async def fake_process_audio(audio_source, *, filename, content_type, language):
        assert audio_source == fake_audio
        assert filename == "question.wav"
        assert content_type == "audio/wav"
        assert language == "en"
        return VoiceAssistantResult(
            transcript_text="Where is the exit?",
            reply_text="The exit is at your 2 o'clock, three steps ahead.",
            audio_bytes=b"",
            audio_content_type="",
            confidence=0.0,
            language="en",
        )

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-tts-fallback-user@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["transcript_text"] == "Where is the exit?"
    assert payload["result"]["reply_text"] == "The exit is at your 2 o'clock, three steps ahead."
    assert payload["result"]["audio_url"] == ""
    assert payload["result"]["audio_base64"] is None
    assert payload["result"]["mime_type"] == ""
    assert len(stored_keys) == 1


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_rejects_empty_audio(client: AsyncClient, monkeypatch):
    async def should_not_run(*args, **kwargs):
        raise AssertionError("Voice assistant service should not run for empty audio")

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        should_not_run,
    )

    register_response = await client.post(
        "/auth/register",
        json={
            **_register_voice_user_payload("empty-voice-user@example.com"),
            "full_name": "Empty Voice User",
        },
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.m4a", b"", "audio/mp4")},
    )

    assert response.status_code == 400
    payload = response.json()
    assert payload["error_code"] == "EMPTY_AUDIO"
    assert payload["details"]["bytes_received"] == 0


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_returns_descriptive_stage_error(
    client: AsyncClient,
    monkeypatch,
):
    monkeypatch.setattr(
        "app.api.ai.upload_file",
        lambda file_bytes, key, content_type="application/octet-stream": key,
    )
    monkeypatch.setattr(
        "app.api.ai.get_media_access_details",
        lambda key, expires_in=3600: {
            "key": key,
            "storage": "s3",
            "url": f"/media/{key}",
            "local_path": None,
            "exists": True,
        },
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    async def failing_process_audio(*args, **kwargs):
        raise VoiceAssistantServiceError(
            stage="transcription",
            public_message="Audio transcription failed.",
            status_code=502,
            details={
                "stage": "transcription",
                "exception_type": "AuthenticationError",
                "reason": "Invalid OpenAI API key",
            },
        )

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        failing_process_audio,
    )

    register_response = await client.post(
        "/auth/register",
        json={
            **_register_voice_user_payload("voice-error-user@example.com"),
            "full_name": "Voice Error User",
        },
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", b"valid-audio-bytes" * 10, "audio/wav")},
    )

    assert response.status_code == 502
    payload = response.json()
    assert payload["error_code"] == "VOICE_TRANSCRIPTION_FAILED"
    assert payload["message"] == "Audio transcription failed."
    assert payload["details"]["exception_type"] == "AuthenticationError"


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_returns_412_when_config_is_missing(
    client: AsyncClient,
    monkeypatch,
):
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: (_ for _ in ()).throw(
            VoiceAssistantConfigurationError(
                public_message="Voice assistant service is disabled.",
                details={
                    "configured": False,
                    "enabled": False,
                    "status": "disabled",
                    "missing": ["OPENAI_API_KEY", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"],
                    "disabled_reason": "missing_configuration",
                    "env_files": ["C:/fake/.env"],
                    "temp_dir": "C:/fake/temp",
                    "instructions": "Add the missing settings and restart FastAPI.",
                },
            )
        ),
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-precondition-user@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", b"valid-audio-bytes" * 10, "audio/wav")},
    )

    assert response.status_code == 412
    payload = response.json()
    assert payload["error_code"] == "VOICE_ASSISTANT_DISABLED"
    assert payload["message"] == "Voice assistant service is disabled."
    assert payload["details"]["status"] == "disabled"
    assert payload["details"]["missing"] == [
        "OPENAI_API_KEY",
        "ELEVENLABS_API_KEY",
        "ELEVENLABS_VOICE_ID",
    ]


@pytest.mark.asyncio
async def test_voice_assistant_upload_endpoint_saves_audio_for_later_processing(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    fake_audio = b"queued-audio" * 16
    monkeypatch.setattr(
        "app.api.ai.get_voice_assistant_config_status",
        lambda: {
            "configured": False,
            "enabled": False,
            "status": "disabled",
            "missing": ["OPENAI_API_KEY", "ELEVENLABS_API_KEY", "ELEVENLABS_VOICE_ID"],
            "disabled_reason": "missing_configuration",
        },
    )
    fake_storage = UploadOnlyStorageService()
    app.dependency_overrides[get_storage_service_dependency] = lambda: fake_storage

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-upload-only@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant/upload",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "saved_locally"
    assert payload["ai_processed"] is False
    assert payload["message"] == "Audio saved locally for later review."
    assert payload["result"]["processing_status"] == "pending_ai"
    assert payload["result"]["media_url"].startswith("/media/ai/audio/")

    media_assets = (await db_session.execute(select(MediaAsset))).scalars().all()
    assert len(media_assets) == 1
    assert media_assets[0].processing_status == MEDIA_PROCESSING_STATUS_PENDING_AI
    assert media_assets[0].file_size == len(fake_audio)

    app.dependency_overrides.pop(get_storage_service_dependency, None)


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_falls_back_to_local_storage_when_s3_is_down(
    client: AsyncClient,
    monkeypatch,
    tmp_path,
):
    import app.core.storage as storage

    fake_audio = b"fallback-audio" * 16
    storage_service = ResilientStorageService(
        fallback_strategy=LocalStorageStrategy(tmp_path),
        primary_strategy=FailingS3Strategy(),
    )
    monkeypatch.setattr(storage, "get_storage_service", lambda: storage_service)
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )

    async def fake_process_audio(audio_source, *, filename, content_type, language):
        assert isinstance(audio_source, str)
        with open(audio_source, "rb") as recorded_audio:
            assert recorded_audio.read() == fake_audio
        return VoiceAssistantResult(
            transcript_text="Where is the chair?",
            reply_text="The chair is at your 10 o'clock, one step away.",
            audio_bytes=b"reply-audio",
            audio_content_type="audio/mpeg",
            confidence=0.0,
            language=language,
        )

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-local-fallback@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["audio_url"].startswith("/media/ai/audio/")
    assert any(path.is_file() for path in tmp_path.rglob("*"))


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_returns_storage_error_when_local_fallback_fails(
    client: AsyncClient,
    monkeypatch,
    tmp_path,
):
    import app.core.storage as storage

    async def should_not_run(*args, **kwargs):
        raise AssertionError("Voice assistant service should not run when storage is inaccessible")

    storage_service = ResilientStorageService(
        fallback_strategy=BrokenLocalStorageStrategy(tmp_path),
        primary_strategy=FailingS3Strategy(),
    )
    monkeypatch.setattr(storage, "get_storage_service", lambda: storage_service)
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.assert_configured",
        lambda: None,
    )
    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        should_not_run,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-storage-error@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={"language": "en"},
        files={"file": ("question.wav", b"valid-audio-bytes" * 10, "audio/wav")},
    )

    assert response.status_code == 503
    payload = response.json()
    assert payload["error_code"] == "VOICE_STORAGE_FAILED"
    assert payload["message"] == "Failed to store uploaded audio before processing."
    assert payload["details"]["stage"] == "input_storage"
    assert payload["details"]["reason"] == "Local media directory is not writable"
    assert str(tmp_path) in payload["details"]["local_path"]


def test_build_emergency_reply_provides_local_fallback_variants():
    assert "النجدة" in build_emergency_reply("ar")
    assert "خدام" in build_emergency_reply("en", already_open=True)
    assert "مستعجلة" in build_emergency_reply("en", trigger_failed=True)
