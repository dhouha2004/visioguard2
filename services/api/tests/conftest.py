import pytest

from app.core.storage import reset_storage_service


@pytest.fixture(autouse=True)
def reset_storage_service_singleton():
    reset_storage_service()
    yield
    reset_storage_service()
