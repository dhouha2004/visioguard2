from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import get_db
from app.main import app
from app.models.base import Base
from app.models.models import EmergencyAlert, User

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


class MockResponse:
    def __init__(self, payload, status_code: int = 200, url: str = "http://test") -> None:
        self._payload = payload
        self.status_code = status_code
        self._request = httpx.Request("GET", url)

    def json(self):
        return self._payload

    def raise_for_status(self):
        if self.status_code < 400:
            return

        response = httpx.Response(self.status_code, request=self._request, json=self._payload)
        raise httpx.HTTPStatusError(
            f"HTTP {self.status_code}",
            request=self._request,
            response=response,
        )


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
            "full_name": "Navigation Tester",
            "mode": "low_vision",
            "language": "en",
        },
    )
    assert response.status_code == 201
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.asyncio
async def test_navigation_route_prefers_mapbox_walking_provider(client: AsyncClient, monkeypatch):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            del args, kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            del exc_type, exc, tb

        async def get(self, url, params=None, headers=None):
            del headers

            if "api.mapbox.com/search/geocode/v6/forward" in url:
                assert params is not None
                assert params["access_token"] == "test-mapbox-token"
                return MockResponse(
                    {
                        "features": [
                            {
                                "geometry": {"coordinates": [-120.2, 38.5]},
                                "properties": {"full_address": "Destination Ave, Test City"},
                                "name": "Destination Ave",
                            }
                        ]
                    },
                    url=url,
                )

            if "api.mapbox.com/directions/v5/mapbox/walking/" in url:
                assert params is not None
                assert params["access_token"] == "test-mapbox-token"
                return MockResponse(
                    {
                        "routes": [
                            {
                                "distance": 1200,
                                "duration": 420,
                                "geometry": {
                                    "coordinates": [
                                        [-120.0, 38.0],
                                        [-120.0, 38.1],
                                        [-120.2, 38.5],
                                    ]
                                },
                                "legs": [
                                    {
                                        "steps": [
                                            {
                                                "distance": 300,
                                                "duration": 90,
                                                "name": "1st Ave",
                                                "maneuver": {
                                                    "instruction": "Head north on 1st Ave",
                                                    "location": [-120.0, 38.0],
                                                    "type": "depart",
                                                    "modifier": "straight",
                                                    "bearing_after": 0,
                                                },
                                            },
                                            {
                                                "distance": 900,
                                                "duration": 330,
                                                "name": "Main St",
                                                "maneuver": {
                                                    "instruction": "Turn right onto Main St",
                                                    "location": [-120.0, 38.1],
                                                    "type": "turn",
                                                    "modifier": "right",
                                                    "bearing_after": 90,
                                                },
                                            },
                                        ]
                                    }
                                ],
                            }
                        ]
                    },
                    url=url,
                )

            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(
        "app.api.navigation.get_settings",
        lambda: SimpleNamespace(
            NAVIGATION_PROVIDER="auto",
            MAPBOX_ACCESS_TOKEN="test-mapbox-token",
            NAVIGATION_OSRM_BASE_URL="https://router.project-osrm.org",
        ),
    )
    monkeypatch.setattr("app.api.navigation.httpx.AsyncClient", FakeAsyncClient)

    headers = await register_and_authenticate(client, "nav-mapbox@example.com")
    response = await client.post(
        "/navigation/route",
        json={
            "origin_lat": 38.0,
            "origin_lng": -120.0,
            "destination": "Destination Ave",
            "language": "en",
            "travel_mode": "walking",
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["provider"] == "mapbox"
    assert payload["destination_label"] == "Destination Ave, Test City"
    assert len(payload["geometry"]) >= 2
    assert payload["steps"][-1]["maneuver_type"] == "arrive"
    assert payload["steps"][1]["modifier"] == "right"


@pytest.mark.asyncio
async def test_navigation_route_falls_back_to_osrm_when_mapbox_times_out(
    client: AsyncClient, monkeypatch
):
    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            del args, kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            del exc_type, exc, tb

        async def get(self, url, params=None, headers=None):
            del params, headers
            if "api.mapbox.com/search/geocode/v6/forward" in url:
                return MockResponse(
                    {
                        "features": [
                            {
                                "geometry": {"coordinates": [-120.2, 38.5]},
                                "properties": {"full_address": "Destination Ave, Test City"},
                                "name": "Destination Ave",
                            }
                        ]
                    },
                    url=url,
                )
            if "api.mapbox.com/directions/v5/mapbox/walking/" in url:
                raise httpx.TimeoutException("mapbox timeout")
            if "nominatim.openstreetmap.org" in url:
                return MockResponse(
                    [
                        {
                            "lat": "38.5",
                            "lon": "-120.2",
                            "display_name": "Destination Ave, Test City",
                        }
                    ],
                    url=url,
                )
            if "router.project-osrm.org" in url:
                return MockResponse(
                    {
                        "code": "Ok",
                        "routes": [
                            {
                                "distance": 1500,
                                "duration": 500,
                                "geometry": {
                                    "coordinates": [
                                        [-120.0, 38.0],
                                        [-120.0, 38.1],
                                        [-120.2, 38.5],
                                    ]
                                },
                                "legs": [
                                    {
                                        "steps": [
                                            {
                                                "distance": 400,
                                                "duration": 120,
                                                "name": "1st Ave",
                                                "maneuver": {
                                                    "location": [-120.0, 38.0],
                                                    "type": "depart",
                                                    "modifier": "straight",
                                                    "bearing_after": 0,
                                                },
                                            },
                                            {
                                                "distance": 1100,
                                                "duration": 380,
                                                "name": "Main St",
                                                "maneuver": {
                                                    "location": [-120.0, 38.1],
                                                    "type": "turn",
                                                    "modifier": "right",
                                                    "bearing_after": 90,
                                                },
                                            },
                                            {
                                                "distance": 0,
                                                "duration": 0,
                                                "name": "",
                                                "maneuver": {
                                                    "location": [-120.2, 38.5],
                                                    "type": "arrive",
                                                    "modifier": "straight",
                                                    "bearing_after": 0,
                                                },
                                            },
                                        ]
                                    }
                                ],
                            }
                        ],
                    },
                    url=url,
                )
            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(
        "app.api.navigation.get_settings",
        lambda: SimpleNamespace(
            NAVIGATION_PROVIDER="auto",
            MAPBOX_ACCESS_TOKEN="test-mapbox-token",
            NAVIGATION_OSRM_BASE_URL="https://router.project-osrm.org",
        ),
    )
    monkeypatch.setattr("app.api.navigation.httpx.AsyncClient", FakeAsyncClient)

    headers = await register_and_authenticate(client, "nav-fallback@example.com")
    response = await client.post(
        "/navigation/route",
        json={
            "origin_lat": 38.0,
            "origin_lng": -120.0,
            "destination": "Destination Ave",
            "language": "en",
            "travel_mode": "walking",
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["provider"] == "osrm"
    assert payload["destination_label"] == "Destination Ave, Test City"
    assert payload["steps"][-1]["maneuver_type"] == "arrive"
    assert payload["steps"][1]["modifier"] == "right"


@pytest.mark.asyncio
async def test_navigation_route_retries_transient_osrm_timeout(client: AsyncClient, monkeypatch):
    attempts = {"osrm": 0}

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            del args, kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            del exc_type, exc, tb

        async def get(self, url, params=None, headers=None):
            del params, headers

            if "nominatim.openstreetmap.org" in url:
                return MockResponse(
                    [
                        {
                            "lat": "38.5",
                            "lon": "-120.2",
                            "display_name": "Destination Ave, Test City",
                        }
                    ],
                    url=url,
                )

            if "router.project-osrm.org" in url:
                attempts["osrm"] += 1
                if attempts["osrm"] == 1:
                    raise httpx.TimeoutException("osrm timeout")

                return MockResponse(
                    {
                        "code": "Ok",
                        "routes": [
                            {
                                "distance": 1500,
                                "duration": 500,
                                "geometry": {
                                    "coordinates": [
                                        [-120.0, 38.0],
                                        [-120.0, 38.1],
                                        [-120.2, 38.5],
                                    ]
                                },
                                "legs": [
                                    {
                                        "steps": [
                                            {
                                                "distance": 400,
                                                "duration": 120,
                                                "name": "1st Ave",
                                                "maneuver": {
                                                    "location": [-120.0, 38.0],
                                                    "type": "depart",
                                                    "modifier": "straight",
                                                    "bearing_after": 0,
                                                },
                                            },
                                            {
                                                "distance": 1100,
                                                "duration": 380,
                                                "name": "Main St",
                                                "maneuver": {
                                                    "location": [-120.0, 38.1],
                                                    "type": "turn",
                                                    "modifier": "right",
                                                    "bearing_after": 90,
                                                },
                                            },
                                        ]
                                    }
                                ],
                            }
                        ],
                    },
                    url=url,
                )

            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(
        "app.api.navigation.get_settings",
        lambda: SimpleNamespace(
            NAVIGATION_PROVIDER="osrm",
            MAPBOX_ACCESS_TOKEN="",
            NAVIGATION_OSRM_BASE_URL="https://router.project-osrm.org",
        ),
    )
    monkeypatch.setattr("app.api.navigation.httpx.AsyncClient", FakeAsyncClient)

    headers = await register_and_authenticate(client, "nav-retry@example.com")
    response = await client.post(
        "/navigation/route",
        json={
            "origin_lat": 38.0,
            "origin_lng": -120.0,
            "destination": "Destination Ave",
            "language": "en",
            "travel_mode": "walking",
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["provider"] == "osrm"
    assert payload["steps"][-1]["maneuver_type"] == "arrive"
    assert attempts["osrm"] == 2


@pytest.mark.asyncio
async def test_navigation_danger_alert_dispatches_assistant_notification(
    client: AsyncClient, monkeypatch
):
    captured: dict = {}
    alert_id = uuid4()

    async def fake_dispatch_assistant_alert(db, **kwargs):
        del db
        captured.update(kwargs)
        return SimpleNamespace(
            alert=SimpleNamespace(id=alert_id),
            assistant_alert_sent=True,
            assistant_delivery_state="realtime",
            created=True,
            paired_assistant_count=1,
            push_notified=True,
            suppressed=False,
            websocket_notified=True,
        )

    monkeypatch.setattr(
        "app.api.navigation.dispatch_assistant_alert",
        fake_dispatch_assistant_alert,
    )

    headers = await register_and_authenticate(client, "nav-danger@example.com")
    response = await client.post(
        "/navigation/danger-alert",
        json={
            "message": "Fire detected nearby. Stop immediately.",
            "risk_level": "HIGH",
            "hazard_type": "fire",
            "latitude": 6.5244,
            "longitude": 3.3792,
            "accuracy": 4.5,
        },
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["alert_id"] == str(alert_id)
    assert payload["assistant_alert_sent"] is True
    assert payload["assistant_delivery_state"] == "realtime"
    assert payload["created"] is True
    assert payload["paired_assistant_count"] == 1
    assert captured["alert_type"] == "navigation_fire"
    assert captured["risk_level"] == "HIGH"
    assert captured["latitude"] == 6.5244
    assert captured["longitude"] == 3.3792
    assert captured["accuracy"] == 4.5
    assert captured["notification_type"] == "navigation_alert"
    assert captured["push_title"] == "Fire danger for Navigation Tester"


@pytest.mark.asyncio
async def test_navigation_location_updates_open_navigation_alert_coordinates(
    client: AsyncClient, db_session: AsyncSession
):
    email = "nav-location@example.com"
    headers = await register_and_authenticate(client, email)
    user = (
        await db_session.execute(select(User).where(User.email == email))
    ).scalar_one()

    alert = EmergencyAlert(
        blind_user_id=user.id,
        alert_type="navigation_obstacle",
        risk_level="MEDIUM",
        status="created",
        latitude=6.5000,
        longitude=3.3000,
        accuracy=9.0,
        message="Obstacle ahead.",
        trigger_source="navigation_ai",
    )
    db_session.add(alert)
    await db_session.commit()

    response = await client.post(
        "/navigation/location",
        json={
            "latitude": 6.5244,
            "longitude": 3.3792,
            "heading": 90,
            "accuracy": 3.5,
        },
        headers=headers,
    )

    assert response.status_code == 200
    await db_session.refresh(alert)
    assert alert.latitude == pytest.approx(6.5244)
    assert alert.longitude == pytest.approx(3.3792)
    assert alert.accuracy == pytest.approx(3.5)
