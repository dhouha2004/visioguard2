import asyncio
from io import BytesIO

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import get_db
from app.main import app
from app.models.base import Base
from app.services.ai_environment import (
    EnvironmentAnalysisService,
    _build_local_fallback,
    _normalize_environment_payload,
)

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


def _build_test_png_bytes() -> bytes:
    image = Image.new("RGB", (48, 48), color=(245, 245, 245))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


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

    async with AsyncClient(transport=transport, base_url="http://test") as http_client:
        yield http_client

    app.dependency_overrides.clear()


async def register_and_authenticate(client: AsyncClient, email: str):
    response = await client.post(
        "/auth/register",
        json={
            "email": email,
            "password": "Test123456",
            "full_name": "Environment Tester",
            "mode": "blind",
            "language": "en",
        },
    )
    assert response.status_code == 201
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.asyncio
async def test_environment_service_retries_invalid_response_once(monkeypatch):
    calls: list[tuple[int, str]] = []

    async def fake_generate_environment_payload(
        image_bytes,
        *,
        language,
        user_profile,
        attempt,
        model_name,
    ):
        del image_bytes, language, user_profile
        calls.append((attempt, model_name))
        if len(calls) == 1:
            return {
                "summary": "",
                "spoken_alert": "",
                "risk_level": "none",
                "objects": [],
                "obstacles": [],
                "hazards": [],
            }

        return {
            "summary": "Clear path ahead",
            "spoken_alert": "Clear path ahead",
            "risk_level": "low",
            "recommended_action": "Keep moving forward",
            "objects": [{"name": "door", "position": "ahead", "distance": "near"}],
            "obstacles": [],
            "hazards": [],
        }

    async def fail_local_fallback(image, *, language):
        del image, language
        raise AssertionError("local fallback should not run after a successful retry")

    monkeypatch.setattr("app.services.ai_environment._is_gemini_available", lambda: True)
    monkeypatch.setattr(
        "app.services.ai_environment._generate_environment_payload",
        fake_generate_environment_payload,
    )
    monkeypatch.setattr(
        "app.services.ai_environment._build_local_fallback",
        fail_local_fallback,
    )

    image = Image.new("RGB", (64, 64), color="white")
    result = await EnvironmentAnalysisService().analyze_environment(image, "en", "blind")

    assert result["summary"] == "Clear path ahead"
    assert result["spoken_alert"] == "Clear path ahead"
    assert result["risk_level"] == "none"
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_environment_service_realtime_returns_local_fallback_after_short_gemini_hold(
    monkeypatch,
):
    async def slow_generate_environment_payload(
        image_bytes,
        *,
        language,
        user_profile,
        attempt,
        model_name,
    ):
        del image_bytes, language, user_profile, attempt, model_name
        await asyncio.sleep(10)
        return None

    async def fast_local_fallback(image, *, language):
        del image
        assert language == "en"
        return {
            "confidence": 0.64,
            "summary": "Local path is clear",
            "spoken_alert": "Local path is clear",
            "risk_level": "low",
            "recommended_action": "Keep moving carefully",
            "objects": [{"name": "door", "position": "ahead", "distance": "near"}],
            "obstacles": [],
            "hazards": [],
        }

    monkeypatch.setattr("app.services.ai_environment._is_gemini_available", lambda: True)
    monkeypatch.setattr(
        "app.services.ai_environment._generate_environment_payload",
        slow_generate_environment_payload,
    )
    monkeypatch.setattr(
        "app.services.ai_environment._build_local_fallback",
        fast_local_fallback,
    )

    image = Image.new("RGB", (64, 64), color="white")
    result = await asyncio.wait_for(
        EnvironmentAnalysisService().analyze_environment(image, "en", "blind", "realtime"),
        timeout=1.2,
    )

    assert result["summary"] == "Local path is clear"
    assert result["spoken_alert"] == "Local path is clear"
    assert result["risk_level"] == "low"


@pytest.mark.asyncio
async def test_environment_service_realtime_prefers_fast_gemini_result(monkeypatch):
    async def fast_generate_environment_payload(
        image_bytes,
        *,
        language,
        user_profile,
        attempt,
        model_name,
    ):
        del image_bytes, language, user_profile, attempt, model_name
        return {
            "summary": "Door ahead",
            "spoken_alert": "Door ahead",
            "risk_level": "none",
            "recommended_action": "",
            "objects": [{"name": "door", "position": "ahead", "distance": "near"}],
            "obstacles": [],
            "hazards": [],
        }

    async def slow_local_fallback(image, *, language):
        del image, language
        await asyncio.sleep(10)
        return {
            "confidence": 0.48,
            "summary": "Local fallback should be cancelled",
            "spoken_alert": "Local fallback should be cancelled",
            "risk_level": "low",
            "recommended_action": "Slow down",
            "objects": [],
            "obstacles": [],
            "hazards": [],
        }

    monkeypatch.setattr("app.services.ai_environment._is_gemini_available", lambda: True)
    monkeypatch.setattr(
        "app.services.ai_environment._generate_environment_payload",
        fast_generate_environment_payload,
    )
    monkeypatch.setattr(
        "app.services.ai_environment._build_local_fallback",
        slow_local_fallback,
    )

    image = Image.new("RGB", (64, 64), color="white")
    result = await asyncio.wait_for(
        EnvironmentAnalysisService().analyze_environment(image, "en", "blind", "realtime"),
        timeout=0.75,
    )

    assert result["summary"] == "Door ahead"
    assert result["spoken_alert"] == "Door ahead"
    assert result["risk_level"] == "none"
    assert result["objects"] == [{"name": "door", "position": "ahead", "distance": "near"}]


@pytest.mark.asyncio
async def test_environment_service_realtime_prefers_gemini_danger_over_fast_safe_local_fallback(
    monkeypatch,
):
    async def delayed_generate_environment_payload(
        image_bytes,
        *,
        language,
        user_profile,
        attempt,
        model_name,
    ):
        del image_bytes, language, user_profile, attempt, model_name
        await asyncio.sleep(0.2)
        return {
            "summary": "Scooter blocking the path ahead.",
            "spoken_alert": "Scooter blocking the path ahead.",
            "risk_level": "medium",
            "recommended_action": "Move slightly left.",
            "objects": [],
            "obstacles": [{"name": "scooter", "position": "center ahead", "distance": "near"}],
            "hazards": [
                {
                    "type": "blocked path",
                    "severity": "medium",
                    "position": "center ahead",
                    "reason": "It blocks the walking corridor.",
                }
            ],
        }

    async def fast_safe_local_fallback(image, *, language):
        del image
        assert language == "en"
        return {
            "confidence": 0.61,
            "summary": "Wall on your right. Corridor ahead.",
            "spoken_alert": "Wall on your right. Corridor ahead.",
            "risk_level": "low",
            "recommended_action": "",
            "objects": [{"name": "wall", "position": "right side", "distance": "near"}],
            "obstacles": [],
            "hazards": [],
        }

    monkeypatch.setattr("app.services.ai_environment._is_gemini_available", lambda: True)
    monkeypatch.setattr(
        "app.services.ai_environment._generate_environment_payload",
        delayed_generate_environment_payload,
    )
    monkeypatch.setattr(
        "app.services.ai_environment._build_local_fallback",
        fast_safe_local_fallback,
    )

    image = Image.new("RGB", (64, 64), color="white")
    result = await asyncio.wait_for(
        EnvironmentAnalysisService().analyze_environment(image, "en", "blind", "realtime"),
        timeout=1.2,
    )

    assert result["summary"] == "Scooter blocking the path ahead."
    assert result["spoken_alert"] == "Scooter blocking the path ahead."
    assert result["risk_level"] == "medium"
    assert result["hazards"] == [
        {
            "type": "blocked path",
            "severity": "medium",
            "position": "center ahead",
            "reason": "It blocks the walking corridor.",
        }
    ]


@pytest.mark.asyncio
async def test_environment_payload_discards_ordinary_object_hazard():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a laptop ahead and a door on your left.",
            "spoken_alert": "There is a laptop ahead and a door on your left.",
            "risk_level": "high",
            "recommended_action": "",
            "objects": [
                {"name": "laptop", "position": "ahead", "distance": "near"},
                {"name": "door", "position": "left", "distance": "near"},
            ],
            "obstacles": [],
            "hazards": [
                {
                    "type": "laptop",
                    "severity": "high",
                    "position": "ahead",
                    "reason": "visible on a desk",
                }
            ],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["risk_level"] == "none"
    assert payload["summary"] == "There is a laptop ahead and a door on your left."


@pytest.mark.asyncio
async def test_environment_payload_discards_multilingual_safe_scene_risk():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a chair on your right, a table ahead, and the path on the left is clear.",
            "spoken_alert": "There is a chair on your right, a table ahead, and the path on the left is clear.",
            "risk_level": "medium",
            "recommended_action": "Continue carefully.",
            "objects": [
                {"name": "chair", "position": "right", "distance": "near"},
                {"name": "table", "position": "ahead", "distance": "near"},
            ],
            "obstacles": [],
            "hazards": [],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["risk_level"] == "none"


@pytest.mark.asyncio
async def test_environment_payload_reclassifies_safe_obstacle_as_object():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a laptop ahead on a desk, and the path on the left is clear.",
            "spoken_alert": "There is a laptop ahead on a desk, and the path on the left is clear.",
            "risk_level": "medium",
            "recommended_action": "Be careful.",
            "objects": [],
            "obstacles": [
                {"name": "laptop", "position": "ahead", "distance": "near"},
            ],
            "hazards": [],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["obstacles"] == []
    assert payload["objects"] == [
        {"name": "laptop", "position": "ahead", "distance": "near"}
    ]
    assert payload["risk_level"] == "none"


@pytest.mark.asyncio
async def test_environment_payload_discards_wall_ahead_without_blocking_path():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a wall ahead.",
            "spoken_alert": "There is a wall ahead.",
            "risk_level": "medium",
            "recommended_action": "Be careful.",
            "objects": [],
            "obstacles": [
                {"name": "wall", "position": "ahead", "distance": "near"},
            ],
            "hazards": [],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["obstacles"] == []
    assert payload["objects"] == [
        {"name": "wall", "position": "ahead", "distance": "near"}
    ]
    assert payload["risk_level"] == "none"


@pytest.mark.asyncio
async def test_environment_payload_discards_person_without_blocking_path():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a person on your right and the path ahead is clear.",
            "spoken_alert": "There is a person on your right and the path ahead is clear.",
            "risk_level": "medium",
            "recommended_action": "Keep walking.",
            "objects": [
                {"name": "person", "position": "right", "distance": "near"},
            ],
            "obstacles": [],
            "hazards": [],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["obstacles"] == []
    assert payload["objects"] == [
        {"name": "person", "position": "right", "distance": "near"}
    ]
    assert payload["risk_level"] == "none"


@pytest.mark.asyncio
async def test_environment_payload_discards_french_ordinary_object_hazard():
    payload = _normalize_environment_payload(
        {
            "summary": "Il y a un ordinateur portable devant vous et le passage a gauche est degage.",
            "spoken_alert": "Il y a un ordinateur portable devant vous et le passage a gauche est degage.",
            "risk_level": "high",
            "recommended_action": "",
            "objects": [
                {"name": "ordinateur portable", "position": "devant", "distance": "proche"},
            ],
            "obstacles": [],
            "hazards": [
                {
                    "type": "ordinateur portable",
                    "severity": "high",
                    "position": "devant",
                    "reason": "pose sur un bureau",
                }
            ],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["risk_level"] == "none"


@pytest.mark.asyncio
async def test_environment_payload_keeps_blocking_person_as_medium_obstacle():
    payload = _normalize_environment_payload(
        {
            "summary": "A person is directly ahead blocking the walking path.",
            "spoken_alert": "A person is directly ahead blocking the walking path.",
            "risk_level": "high",
            "recommended_action": "",
            "objects": [],
            "obstacles": [],
            "hazards": [
                {
                    "type": "person",
                    "severity": "high",
                    "position": "ahead",
                    "reason": "blocking the walking path",
                }
            ],
        }
    )

    assert payload is not None
    assert payload["hazards"] == [
        {
            "type": "person",
            "severity": "medium",
            "position": "ahead",
            "reason": "blocking the walking path",
        }
    ]
    assert payload["risk_level"] == "medium"


@pytest.mark.asyncio
async def test_environment_payload_keeps_blocking_chair_as_medium_obstacle():
    payload = _normalize_environment_payload(
        {
            "summary": "There is a chair directly ahead blocking the walking path.",
            "spoken_alert": "There is a chair directly ahead blocking the walking path.",
            "risk_level": "high",
            "recommended_action": "",
            "objects": [],
            "obstacles": [],
            "hazards": [
                {
                    "type": "chair",
                    "severity": "high",
                    "position": "ahead",
                    "reason": "blocking the walking path",
                }
            ],
        }
    )

    assert payload is not None
    assert payload["hazards"] == [
        {
            "type": "chair",
            "severity": "medium",
            "position": "ahead",
            "reason": "blocking the walking path",
        }
    ]
    assert payload["risk_level"] == "medium"


@pytest.mark.asyncio
async def test_environment_payload_downgrades_stairs_ahead_to_medium():
    payload = _normalize_environment_payload(
        {
            "summary": "Escalier devant vous.",
            "spoken_alert": "Escalier devant vous.",
            "risk_level": "high",
            "recommended_action": "",
            "objects": [],
            "obstacles": [
                {"name": "escalier", "position": "devant", "distance": "proche"},
            ],
            "hazards": [],
        }
    )

    assert payload is not None
    assert payload["hazards"] == []
    assert payload["risk_level"] == "medium"


@pytest.mark.asyncio
async def test_local_fallback_ignores_low_confidence_fire(monkeypatch):
    async def fake_scene_analysis(image, language):
        del image, language
        return {
            "caption": "There is a chair in front of you and a table on your right.",
            "objects": [
                {"name": "chair"},
                {"name": "table"},
            ],
        }

    async def fake_hazard_detection(image, language):
        del image, language
        return {
            "hazards": [
                {
                    "type": "fire",
                    "type_en": "fire",
                    "confidence": 0.54,
                    "area_percentage": 3.2,
                }
            ],
            "severity": "high",
            "advice_text": "CRITICAL DANGER! Fire detected!",
        }

    monkeypatch.setattr("app.services.ai_environment.scene_service.analyze_scene", fake_scene_analysis)
    monkeypatch.setattr(
        "app.services.ai_environment.hazard_service.detect_hazards", fake_hazard_detection
    )

    result = await _build_local_fallback(Image.new("RGB", (64, 64), color="white"), language="en")

    assert result["hazards"] == []
    assert result["risk_level"] == "none"
    assert result["summary"] == "There is a chair in front of you and a table on your right."
    assert result["spoken_alert"] == "There is a chair in front of you and a table on your right."


@pytest.mark.asyncio
async def test_local_fallback_ignores_scene_failure_caption(monkeypatch):
    async def fake_scene_analysis(image, language):
        del image, language
        return {
            "caption": "Analyse impossible.",
            "objects": [],
        }

    async def fake_hazard_detection(image, language):
        del image, language
        return {
            "hazards": [],
            "severity": "none",
            "advice_text": "",
        }

    monkeypatch.setattr("app.services.ai_environment.scene_service.analyze_scene", fake_scene_analysis)
    monkeypatch.setattr(
        "app.services.ai_environment.hazard_service.detect_hazards", fake_hazard_detection
    )

    result = await _build_local_fallback(Image.new("RGB", (64, 64), color="white"), language="fr")

    assert result["summary"] == "La zone a ete analysee."
    assert result["spoken_alert"] == "La zone a ete analysee."


@pytest.mark.asyncio
async def test_environment_endpoint_returns_structured_response(client: AsyncClient, monkeypatch):
    async def fake_analyze_environment(
        image,
        language="en",
        user_profile="blind",
        analysis_mode="standard",
    ):
        del image, language, user_profile, analysis_mode
        return {
            "confidence": 0.91,
            "summary": "Open path ahead",
            "spoken_alert": "Open path ahead",
            "risk_level": "low",
            "recommended_action": "Continue carefully",
            "objects": [{"name": "door", "position": "ahead", "distance": "near"}],
            "obstacles": [],
            "hazards": [],
        }

    monkeypatch.setattr(
        "app.services.ai_environment.environment_service.analyze_environment",
        fake_analyze_environment,
    )

    headers = await register_and_authenticate(client, "environment-api@example.com")
    response = await client.post(
        "/ai/environment",
        data={"language": "en", "user_profile": "blind"},
        files={"file": ("scene.png", _build_test_png_bytes(), "image/png")},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["language"] == "en"
    assert payload["confidence"] == 0.91
    assert payload["result"]["summary"] == "Open path ahead"
    assert payload["result"]["spoken_alert"] == "Open path ahead"
    assert payload["result"]["risk_level"] == "low"
