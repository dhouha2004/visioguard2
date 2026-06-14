import json

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from types import SimpleNamespace

from app.core.config import Settings
from app.core.database import get_db
from app.main import app
from app.models.base import Base
from app.services.openai_voice_chat import (
    VoiceChatServiceError,
    _sanitize_voice_reply,
    generate_voice_assistant_reply,
    process_voice_assistant_audio,
    process_voice_assistant_chat,
    transcribe_voice_assistant_audio,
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
async def test_process_voice_assistant_chat_persists_local_mp3_and_returns_expo_payload(
    tmp_path,
    monkeypatch,
):
    async def fake_generate_reply(user_transcript, *, history=None, language=None, user_location=None):
        assert user_transcript == "Ou est la sortie"
        assert history is None
        assert language == "fr"
        assert user_location is None
        return "La sortie est a droite.", "fr"

    async def fake_synthesize_speech(text, *, language):
        assert text == "La sortie est a droite."
        assert language == "fr"
        return b"mp3-reply-bytes", "audio/mpeg"

    monkeypatch.setattr("app.services.openai_voice_chat.LOCAL_MEDIA_DIR", str(tmp_path))
    monkeypatch.setattr(
        "app.services.openai_voice_chat.generate_voice_assistant_reply",
        fake_generate_reply,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.synthesize_voice_assistant_speech",
        fake_synthesize_speech,
    )

    payload = await process_voice_assistant_chat("  Ou est la sortie  ", language="fr")

    assert payload["status"] == "success"
    assert payload["transcript"] == "Ou est la sortie"
    assert payload["reply"] == "La sortie est a droite."
    assert payload["inline_audio"] is True
    assert payload["detected_language"] == "fr"
    assert payload["reply_language"] == "fr"
    assert payload["audio_url"].startswith("/media_uploads/ai/audio/")

    filename = payload["audio_url"].rsplit("/", 1)[-1]
    assert filename.endswith(".mp3")
    assert len(filename.removesuffix(".mp3")) == 32
    assert (tmp_path / "ai" / "audio" / filename).read_bytes() == b"mp3-reply-bytes"


@pytest.mark.asyncio
async def test_voice_chat_endpoint_returns_expo_ready_audio_payload(client: AsyncClient, monkeypatch):
    fake_audio = b"fake-audio" * 16
    expected_payload = {
        "status": "success",
        "transcript": "Where is the exit",
        "reply": "The exit is three steps ahead.",
        "audio_url": "/media_uploads/ai/audio/test-reply.mp3",
        "inline_audio": True,
    }

    async def fake_process_audio(audio_source, *, filename, content_type, language, history, user_location):
        assert audio_source == fake_audio
        assert filename == "question.wav"
        assert content_type == "audio/wav"
        assert language == "auto"
        assert history == []
        assert user_location is None
        return expected_payload

    async def should_not_save_media(*args, **kwargs):
        del args, kwargs
        raise AssertionError("voice_chat_endpoint should not save audio outside openai_voice_chat.py")

    monkeypatch.setattr(
        "app.api.ai.process_voice_assistant_audio",
        fake_process_audio,
    )
    monkeypatch.setattr(
        "app.api.ai._save_media",
        should_not_save_media,
    )

    register_response = await client.post(
        "/auth/register",
        json=_register_voice_user_payload("voice-chat-route@example.com"),
    )
    token = register_response.json()["access_token"]

    response = await client.post(
        "/ai/voice-assistant/chat",
        headers={"Authorization": f"Bearer {token}"},
        data={"history": "[]"},
        files={"file": ("question.wav", fake_audio, "audio/wav")},
    )

    assert response.status_code == 200
    assert response.json() == expected_payload


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_retries_generic_intro(monkeypatch):
    responses = iter(
        [
            SimpleNamespace(text="Je suis VisioGuard. Comment puis-je vous aider aujourd'hui ?"),
            SimpleNamespace(text="La sortie est a droite."),
        ]
    )
    captured_prompts: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, contents
            captured_prompts.append(config["system_instruction"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(tool="none", status="not_used", payload={})

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, detected_language = await generate_voice_assistant_reply(
        "Ou est la sortie",
        language="fr",
    )

    assert reply_text == "La sortie est a droite."
    assert detected_language == "fr"
    assert len(captured_prompts) == 2
    assert "Critical retry rule" in captured_prompts[1]


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_retries_generic_refusal(monkeypatch):
    responses = iter(
        [
            SimpleNamespace(text="Je ne peux pas aider avec ca."),
            SimpleNamespace(text="Je ne peux pas ouvrir WhatsApp moi meme, mais vous pouvez l ouvrir depuis l ecran d accueil."),
        ]
    )
    captured_prompts: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, contents
            captured_prompts.append(config["system_instruction"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(tool="none", status="not_used", payload={})

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, detected_language = await generate_voice_assistant_reply(
        "Ouvre WhatsApp",
        language="fr",
    )

    assert detected_language == "fr"
    assert reply_text == "Je ne peux pas ouvrir WhatsApp moi meme, mais vous pouvez l ouvrir depuis l ecran d accueil."
    assert len(captured_prompts) == 2
    assert "Only refuse when the request is unsafe." in captured_prompts[1]


def test_sanitize_voice_reply_keeps_terminal_number():
    assert _sanitize_voice_reply("24 fois 17 est egal a 408.") == "24 fois 17 est egal a 408."


def test_settings_normalize_edge_tts_rate():
    assert Settings(EDGE_TTS_RATE="0%").EDGE_TTS_RATE == "+0%"
    assert Settings(EDGE_TTS_RATE="8").EDGE_TTS_RATE == "+8%"
    assert Settings(EDGE_TTS_RATE="-2%").EDGE_TTS_RATE == "-2%"
    assert Settings(EDGE_TTS_RATE="fast").EDGE_TTS_RATE == "+8%"


@pytest.mark.asyncio
async def test_process_voice_assistant_audio_prefers_transcribed_language_over_requested_language(monkeypatch):
    async def fake_transcribe(audio_source, *, filename, content_type, language):
        del audio_source, filename, content_type
        assert language == "fr"
        return {"text": "what time is it", "language": "en"}

    async def fake_process_chat(user_transcript, *, history=None, language=None, user_location=None):
        assert user_transcript == "what time is it"
        assert history == []
        assert language == "en"
        assert user_location is None
        return {
            "status": "success",
            "transcript": "what time is it",
            "reply": "It is noon.",
            "audio_url": "/media_uploads/ai/audio/test.mp3",
            "inline_audio": True,
            "detected_language": "en",
            "reply_language": "en",
        }

    monkeypatch.setattr(
        "app.services.openai_voice_chat.transcribe_voice_assistant_audio",
        fake_transcribe,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.process_voice_assistant_chat",
        fake_process_chat,
    )

    payload = await process_voice_assistant_audio(
        b"fake-audio",
        filename="question.m4a",
        content_type="audio/mp4",
        language="fr",
        history=[],
    )

    assert payload["reply"] == "It is noon."


@pytest.mark.asyncio
async def test_process_voice_assistant_chat_returns_text_only_when_tts_fails(monkeypatch):
    async def fake_generate_reply(user_transcript, *, history=None, language=None, user_location=None):
        assert user_transcript == "Quelle heure est il"
        assert history is None
        assert language == "fr"
        assert user_location is None
        return "Il est midi.", "fr"

    async def fake_synthesize_speech(text, *, language):
        assert text == "Il est midi."
        assert language == "fr"
        raise VoiceChatServiceError(
            stage="tts",
            public_message="Text-to-speech synthesis failed.",
            status_code=503,
            details={"reason": "invalid_rate"},
        )

    async def should_not_persist(*args, **kwargs):
        del args, kwargs
        raise AssertionError("persist_voice_assistant_audio should not run when TTS fails")

    monkeypatch.setattr(
        "app.services.openai_voice_chat.generate_voice_assistant_reply",
        fake_generate_reply,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.synthesize_voice_assistant_speech",
        fake_synthesize_speech,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.persist_voice_assistant_audio",
        should_not_persist,
    )

    payload = await process_voice_assistant_chat("Quelle heure est il", language="fr")

    assert payload["status"] == "success"
    assert payload["transcript"] == "Quelle heure est il"
    assert payload["reply"] == "Il est midi."
    assert payload["audio_url"] == ""
    assert payload["inline_audio"] is False
    assert payload["detected_language"] == "fr"
    assert payload["reply_language"] == "fr"


@pytest.mark.asyncio
async def test_transcribe_voice_assistant_audio_uses_auto_detect_for_transcription(monkeypatch):
    captured_language_hints: list[str | None] = []

    class FakeTranscriptionService:
        async def transcribe_audio(self, audio_source, *, filename, content_type, language):
            del audio_source, filename, content_type
            captured_language_hints.append(language)
            return {"text": "open whatsapp", "language": "en"}

    monkeypatch.setattr(
        "app.services.openai_voice_chat.get_transcription_service",
        lambda: FakeTranscriptionService(),
    )

    payload = await transcribe_voice_assistant_audio(
        b"fake-audio",
        filename="question.m4a",
        content_type="audio/mp4",
        language="fr",
    )

    assert captured_language_hints == [None]
    assert payload["text"] == "open whatsapp"


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_uses_detected_language_instead_of_requested_language(monkeypatch):
    responses = iter([SimpleNamespace(text="The exit is on your left.")])
    captured_prompts: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, contents
            captured_prompts.append(config["system_instruction"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )
    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(tool="none", status="not_used", payload={})

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, reply_language = await generate_voice_assistant_reply(
        "Where is the exit",
        language="fr",
    )

    assert reply_text == "The exit is on your left."
    assert reply_language == "en"
    assert "Detected user speech style" in captured_prompts[0]
    assert "Client selected reply language" not in captured_prompts[0]


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_uses_current_utterance_for_style_detection(monkeypatch):
    responses = iter([SimpleNamespace(text="The exit is on your left.")])
    captured_generation_inputs: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, config
            captured_generation_inputs.append(contents[0]["text"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, user_location
        assert speech_profile.primary_language == "en"
        return SimpleNamespace(tool="none", status="not_used", payload={})

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, reply_language = await generate_voice_assistant_reply(
        "Where is the exit now",
        history=[SimpleNamespace(role="user", text="On parle en francais.")],
        language=None,
    )

    payload = json.loads(captured_generation_inputs[0])
    assert reply_text == "The exit is on your left."
    assert reply_language == "en"
    assert payload["primary_tts_language"] == "en"
    assert payload["detected_speech_style"] == "English"


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_passes_time_tool_context_to_model(monkeypatch):
    responses = iter([SimpleNamespace(text="Il est 14 heures 30 a Paris.")])
    captured_generation_inputs: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, config
            captured_generation_inputs.append(contents[0]["text"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(
            tool="time",
            status="ok",
            payload={
                "resolved_location": {
                    "spoken_name": "Paris, France",
                    "timezone": "Europe/Paris",
                },
                "current_time": {
                    "formatted_time_24h": "14:30",
                    "formatted_date": "2026-05-24",
                    "source": "TimeAPI",
                },
            },
        )

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, reply_language = await generate_voice_assistant_reply(
        "Quelle heure est il a Paris",
        language="fr",
    )

    generation_input = json.loads(captured_generation_inputs[0])
    assert reply_text == "Il est 14 heures 30 a Paris."
    assert reply_language == "fr"
    assert generation_input["tool_name"] == "time"
    assert generation_input["tool_status"] == "ok"
    assert generation_input["tool_payload"]["current_time"]["formatted_time_24h"] == "14:30"


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_retries_when_model_uses_wrong_language(monkeypatch):
    responses = iter(
        [
            SimpleNamespace(text="The exit is on your left."),
            SimpleNamespace(text="La sortie est sur votre gauche."),
        ]
    )
    captured_prompts: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, contents
            captured_prompts.append(config["system_instruction"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(tool="none", status="not_used", payload={})

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, reply_language = await generate_voice_assistant_reply(
        "Ou est la sortie",
        language="fr",
    )

    assert reply_text == "La sortie est sur votre gauche."
    assert reply_language == "fr"
    assert len(captured_prompts) == 2
    assert "Critical language rule" in captured_prompts[1]


@pytest.mark.asyncio
async def test_generate_voice_assistant_reply_passes_weather_tool_context_to_model(monkeypatch):
    responses = iter([SimpleNamespace(text="Aujourd hui a Tunis, il fait 24 degres avec un ciel partiellement nuageux.")])
    captured_generation_inputs: list[str] = []

    class FakeModels:
        def generate_content(self, *, model, contents, config):
            del model, config
            captured_generation_inputs.append(contents[0]["text"])
            return next(responses)

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(
        "app.services.openai_voice_chat._get_gemini_client",
        lambda: FakeClient(),
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._candidate_gemini_chat_models",
        lambda preferred_model: ["gemini-test-model"],
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat._build_history_contents",
        lambda history, transcript_text: [{"role": "user", "text": transcript_text}],
    )

    async def fake_tool_context(transcript_text, *, speech_profile, user_location):
        del transcript_text, speech_profile, user_location
        return SimpleNamespace(
            tool="weather",
            status="ok",
            payload={
                "requested_day": "today",
                "resolved_location": {
                    "spoken_name": "Tunis, Tunisia",
                    "timezone": "Africa/Tunis",
                },
                "current_weather": {
                    "temperature_c": 24.0,
                    "condition": "partly cloudy",
                },
                "selected_weather": {
                    "date": "2026-05-24",
                    "temperature_max_c": 24.0,
                    "temperature_min_c": 18.0,
                    "condition": "partly cloudy",
                },
                "source": "Open-Meteo",
            },
        )

    monkeypatch.setattr(
        "app.services.openai_voice_chat._resolve_voice_tool_context",
        fake_tool_context,
    )
    monkeypatch.setattr(
        "app.services.openai_voice_chat.gemini_types",
        SimpleNamespace(
            GenerateContentConfig=lambda **kwargs: kwargs,
            AutomaticFunctionCallingConfig=lambda **kwargs: kwargs,
            ThinkingConfig=lambda **kwargs: kwargs,
        ),
    )

    reply_text, reply_language = await generate_voice_assistant_reply(
        "Quel temps fait il aujourd hui a Tunis",
        language="fr",
    )

    generation_input = json.loads(captured_generation_inputs[0])
    assert reply_text == "Aujourd hui a Tunis, il fait 24 degres avec un ciel partiellement nuageux."
    assert reply_language == "fr"
    assert generation_input["tool_name"] == "weather"
    assert generation_input["tool_status"] == "ok"
    assert generation_input["tool_payload"]["selected_weather"]["temperature_max_c"] == 24.0
