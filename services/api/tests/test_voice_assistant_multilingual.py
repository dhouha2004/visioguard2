import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import get_db
from app.main import app
from app.models.base import Base
from app.services.ai_voice_assistant import (
    VoiceAssistantResult,
    VoiceAssistantService,
    VoiceSemanticRoute,
    get_voice_assistant_config_status,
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


def _register_voice_user_payload(email: str) -> dict:
    return {
        "email": email,
        "password": "Test123456",
        "full_name": "Voice User",
        "language": "en",
        "mode": "blind",
    }


@pytest.mark.asyncio
async def test_voice_assistant_process_audio_uses_transcribed_language_for_reply_and_tts(
    monkeypatch,
):
    service = VoiceAssistantService()
    captured: dict[str, object] = {}

    monkeypatch.setattr(service, "assert_configured", lambda: None)

    async def fake_transcribe_audio(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type
        captured["requested_language"] = language
        return {
            "text": "Where is the exit?",
            "confidence": 0.91,
            "language": "en",
        }

    async def fake_interpret_transcript(transcript_text, *, history=None, language):
        assert transcript_text == "Where is the exit?"
        captured["interpret_language"] = language
        captured["history"] = history or []
        return VoiceSemanticRoute(
            intent="general",
            corrected_transcript="Where is the exit?",
            user_goal="The user wants the location of the exit.",
            response_language="en",
        )

    async def fake_generate_reply(transcript_text, *, history=None, language, semantic_plan=None):
        assert transcript_text == "Where is the exit?"
        assert semantic_plan is not None
        captured["generate_language"] = language
        captured["generate_history"] = history or []
        return "The exit is on your left."

    async def fake_synthesize_speech(text, *, language=None):
        assert text == "The exit is on your left."
        captured["tts_language"] = language
        return b"", ""

    monkeypatch.setattr(service, "transcribe_audio", fake_transcribe_audio)
    monkeypatch.setattr(service, "interpret_transcript", fake_interpret_transcript)
    monkeypatch.setattr(service, "generate_reply", fake_generate_reply)
    monkeypatch.setattr(service, "synthesize_speech", fake_synthesize_speech)

    result = await service.process_audio(
        b"valid-audio-bytes" * 10,
        filename="question.wav",
        content_type="audio/wav",
        language="fr",
        history=[],
    )

    assert captured["requested_language"] == "fr"
    assert captured["interpret_language"] == "en"
    assert captured["generate_language"] == "en"
    assert captured["tts_language"] == "en"
    assert result.language == "en"
    assert result.detected_language == "en"
    assert result.reply_language == "en"


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_includes_history_and_style_in_prompt(monkeypatch):
    service = VoiceAssistantService()
    captured_config: list[dict] = []
    captured_contents: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model
            captured_contents.append(contents)
            captured_config.append(config)
            return SimpleNamespace(text="C'est a gauche.")

    class FakeClient:
        models = FakeModels()

    history = [
        SimpleNamespace(role="user", text="On parle en francais."),
        SimpleNamespace(role="assistant", text="D'accord."),
    ]
    semantic_plan = VoiceSemanticRoute(
        intent="general",
        corrected_transcript="Where is the exit now?",
        user_goal="The user wants the exit location.",
        response_language="en",
    )

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.gemini_types",
        SimpleNamespace(GenerateContentConfig=lambda **kwargs: kwargs),
    )

    reply = await service.generate_reply(
        "Where is the exit now?",
        history=history,
        language=None,
        semantic_plan=semantic_plan,
    )

    assert reply == "C'est a gauche."
    payload = json.loads(captured_contents[0])
    assert payload["conversation_context"][0]["text"] == "On parle en francais."
    assert payload["primary_tts_language"] == "en"
    assert payload["detected_speech_style"] == "English"
    assert payload["reply_style_instruction"]
    assert "Detected user speech style:" in captured_config[0]["system_instruction"]
    assert "Reply style instruction:" in captured_config[0]["system_instruction"]


def test_voice_assistant_config_uses_edge_tts_without_elevenlabs(monkeypatch):
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.edge_tts",
        SimpleNamespace(Communicate=object),
    )
    monkeypatch.setattr("app.services.ai_voice_assistant.genai", object())
    monkeypatch.setattr("app.services.ai_voice_assistant.gemini_types", object())
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._voice_settings",
        lambda: SimpleNamespace(
            GEMINI_API_KEY="gemini-key",
            ELEVENLABS_API_KEY="",
            ELEVENLABS_VOICE_ID="",
            TRANSCRIPTION_PROVIDER_MODE="provider_resilient",
            GEMINI_CHAT_MODEL="gemini-2.5-flash-lite",
        ),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.get_transcription_config_status",
        lambda settings=None: {
            "local_available": True,
            "temp_dir": "C:/fake/temp",
        },
    )

    status = get_voice_assistant_config_status()

    assert status["configured"] is True
    assert status["enabled"] is True
    assert status["missing"] == []
    assert status["tts"]["preferred_provider"] == "edge_tts"


@pytest.mark.asyncio
async def test_voice_assistant_synthesize_speech_uses_tunisian_arabic_edge_voice(
    monkeypatch,
    tmp_path,
):
    service = VoiceAssistantService()
    captured: dict[str, object] = {}

    class FakeCommunicate:
        def __init__(self, text, *, voice, rate, connect_timeout, receive_timeout):
            captured["text"] = text
            captured["voice"] = voice
            captured["rate"] = rate
            captured["connect_timeout"] = connect_timeout
            captured["receive_timeout"] = receive_timeout

        async def save(self, path):
            Path(path).write_bytes(b"edge-tts-audio")

    monkeypatch.setattr(
        "app.services.ai_voice_assistant.edge_tts",
        SimpleNamespace(Communicate=FakeCommunicate),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._voice_settings",
        lambda: SimpleNamespace(
            EDGE_TTS_RATE="+0%",
            EDGE_TTS_VOICE_AR="ar-TN-ReemNeural",
            EDGE_TTS_VOICE_FR="fr-FR-VivienneMultilingualNeural",
            EDGE_TTS_VOICE_EN="en-US-EmmaMultilingualNeural",
            ELEVENLABS_API_KEY="",
            ELEVENLABS_VOICE_ID="",
        ),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._allocate_tts_temp_path",
        lambda: str(tmp_path / "reply.mp3"),
    )

    audio_bytes, mime_type = await service.synthesize_speech(
        "شنوّة الجو اليوم",
        language="ar",
    )

    assert captured["voice"] == "ar-TN-ReemNeural"
    assert captured["text"] == "شنوّة الجو اليوم"
    assert mime_type == "audio/mpeg"
    assert audio_bytes == b"edge-tts-audio"


def test_voice_assistant_semantic_route_defaults_to_detected_speech_language():
    service = VoiceAssistantService()

    route = VoiceSemanticRoute(
        intent="general",
        corrected_transcript="Where is the exit?",
        user_goal="The user wants the exit location.",
    )

    normalized_route = service._normalize_semantic_route(
        route,
        transcript_text="Where is the exit?",
        language="en",
    )

    assert normalized_route.response_language == "en"


@pytest.mark.asyncio
async def test_voice_assistant_generate_reply_retries_with_fallback_gemini_model(
    monkeypatch,
):
    service = VoiceAssistantService()
    attempts: list[str] = []

    class FakeGeminiClientError(Exception):
        def __init__(self, message: str, *, code: int = 404, status: str = "NOT_FOUND"):
            super().__init__(message)
            self.code = code
            self.status = status
            self.message = message

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del contents, config
            attempts.append(model)
            if model == "gemini-2.5-flash-lite":
                raise FakeGeminiClientError("configured model not found")
            return SimpleNamespace(text="La sortie est a gauche.")

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.gemini_errors",
        SimpleNamespace(
            APIError=FakeGeminiClientError,
            ClientError=FakeGeminiClientError,
            ServerError=FakeGeminiClientError,
        ),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.gemini_types",
        SimpleNamespace(GenerateContentConfig=lambda **kwargs: kwargs),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._voice_settings",
        lambda: SimpleNamespace(GEMINI_CHAT_MODEL="gemini-2.5-flash-lite"),
    )

    reply = await service.generate_reply(
        "Bonjour, ou est la sortie ?",
        history=[],
        language="fr",
        semantic_plan=VoiceSemanticRoute(
            intent="general",
            corrected_transcript="Bonjour, ou est la sortie ?",
            user_goal="The user wants the exit location.",
            response_language="fr",
        ),
    )

    assert reply == "La sortie est a gauche."
    assert attempts[:2] == ["gemini-2.5-flash-lite", "gemini-flash-latest"]


@pytest.mark.asyncio
async def test_voice_assistant_interpret_transcript_retries_with_fallback_gemini_model(
    monkeypatch,
):
    service = VoiceAssistantService()
    attempts: list[str] = []

    class FakeGeminiClientError(Exception):
        def __init__(self, message: str, *, code: int = 404, status: str = "NOT_FOUND"):
            super().__init__(message)
            self.code = code
            self.status = status
            self.message = message

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del contents, config
            attempts.append(model)
            if model == "gemini-2.5-flash-lite":
                raise FakeGeminiClientError("configured model not found")
            return SimpleNamespace(
                parsed=VoiceSemanticRoute(
                    intent="general",
                    corrected_transcript="Bonjour, ou est la sortie ?",
                    user_goal="The user wants the exit location.",
                    response_language="fr",
                )
            )

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.ai_voice_assistant._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.gemini_errors",
        SimpleNamespace(
            APIError=FakeGeminiClientError,
            ClientError=FakeGeminiClientError,
            ServerError=FakeGeminiClientError,
        ),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant.gemini_types",
        SimpleNamespace(GenerateContentConfig=lambda **kwargs: kwargs),
    )
    monkeypatch.setattr(
        "app.services.ai_voice_assistant._voice_settings",
        lambda: SimpleNamespace(GEMINI_CHAT_MODEL="gemini-2.5-flash-lite"),
    )

    route = await service.interpret_transcript(
        "Bonjour, ou est la sortie ?",
        language="fr",
    )

    assert route.intent == "general"
    assert route.corrected_transcript == "Bonjour, ou est la sortie ?"
    assert route.response_language == "fr"
    assert attempts[:2] == ["gemini-2.5-flash-lite", "gemini-flash-latest"]


@pytest.mark.asyncio
async def test_voice_assistant_endpoint_accepts_auto_language_and_returns_reply_language(
    client: AsyncClient,
    monkeypatch,
):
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

    async def fake_process_audio(audio_source, *, filename, content_type, language, history):
        assert audio_source == fake_audio
        assert filename == "question.wav"
        assert content_type == "audio/wav"
        assert language is None
        assert len(history) == 2
        return VoiceAssistantResult(
            transcript_text="Bonjour, ou est la sortie ?",
            reply_text="La sortie est a gauche.",
            audio_bytes=b"",
            audio_content_type="",
            confidence=0.98,
            language="fr",
            detected_language="fr",
            reply_language="fr",
        )

    monkeypatch.setattr(
        "app.api.ai.voice_assistant_service.process_audio",
        fake_process_audio,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-multilingual-user@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant",
        headers={"Authorization": f"Bearer {token}"},
        data={
            "language": "auto",
            "history": json.dumps(
                [
                    {"role": "user", "text": "Bonjour"},
                    {"role": "assistant", "text": "Bonjour, je vous ecoute."},
                ]
            ),
        },
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["language"] == "fr"
    assert payload["result"]["detected_language"] == "fr"
    assert payload["result"]["reply_language"] == "fr"
    assert payload["result"]["reply_text"] == "La sortie est a gauche."
