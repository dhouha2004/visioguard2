import pytest

from app.services.ai_intent import intent_service


@pytest.mark.asyncio
async def test_intent_ocr_fr():
    result = await intent_service.classify_intent("lis ce texte", "fr")
    assert result["intent"] == "ocr"
    assert result["confidence"] > 0


@pytest.mark.asyncio
async def test_intent_scene_en():
    result = await intent_service.classify_intent("analyze the object in front of me", "en")
    assert result["intent"] == "scene"


@pytest.mark.asyncio
async def test_intent_scene_fr_accented_command():
    result = await intent_service.classify_intent(
        "D\u00e9cris l'environnement devant moi",
        "fr",
    )
    assert result["intent"] == "scene"
    assert result["confidence"] > 0


@pytest.mark.asyncio
async def test_intent_navigate_fr():
    result = await intent_service.classify_intent("aller a la gare", "fr")
    assert result["intent"] == "navigate"
    assert "destination" in result["extracted_params"]


@pytest.mark.asyncio
async def test_intent_navigate_fr_accented_destination():
    result = await intent_service.classify_intent("aller \u00e0 la gare", "fr")
    assert result["intent"] == "navigate"
    assert result["extracted_params"]["destination"] == "la gare"


@pytest.mark.asyncio
async def test_intent_navigate_gps_en():
    result = await intent_service.classify_intent("open gps navigation", "en")
    assert result["intent"] == "navigate"


@pytest.mark.asyncio
async def test_intent_help_ar():
    result = await intent_service.classify_intent("أحتاج مساعدة", "ar")
    assert result["intent"] == "help"


@pytest.mark.asyncio
async def test_intent_expiry():
    result = await intent_service.classify_intent("check expiration date", "en")
    assert result["intent"] == "expiry"


@pytest.mark.asyncio
async def test_intent_expiry_fr_noisy_command():
    result = await intent_service.classify_intent("verife la date", "fr")
    assert result["intent"] == "expiry"
    assert result["confidence"] > 0


@pytest.mark.asyncio
async def test_intent_expiry_fr_accented_command():
    result = await intent_service.classify_intent(
        "V\u00e9rifie la date de p\u00e9remption",
        "fr",
    )
    assert result["intent"] == "expiry"
    assert result["confidence"] > 0


@pytest.mark.asyncio
async def test_intent_voice_assistant_en():
    result = await intent_service.classify_intent("talk to visioguard", "en")
    assert result["intent"] == "voice_assistant"


@pytest.mark.asyncio
async def test_intent_voice_assistant_visionassist_en():
    result = await intent_service.classify_intent("open vision assist", "en")
    assert result["intent"] == "voice_assistant"


@pytest.mark.asyncio
async def test_intent_voice_assistant_fr():
    result = await intent_service.classify_intent("ouvre vision assistant", "fr")
    assert result["intent"] == "voice_assistant"


@pytest.mark.asyncio
async def test_intent_unknown():
    result = await intent_service.classify_intent("", "en")
    assert result["intent"] == "unknown"
