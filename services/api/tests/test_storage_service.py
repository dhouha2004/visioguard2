from app.core.storage import (
    LocalStorageStrategy,
    MediaAccessDetails,
    ResilientStorageService,
    StorageWriteResult,
    StrategyHealth,
)


class UnavailableS3Strategy:
    name = "s3"
    bucket_name = "visioguard-media"
    endpoint_url = "http://localhost:9000"

    def health_check(self) -> StrategyHealth:
        return StrategyHealth(
            configured=True,
            available=False,
            reason='Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"',
        )

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del file_bytes, key, content_type
        raise TimeoutError('Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"')

    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        del key, expires_in
        raise TimeoutError('Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"')

    def delete_file(self, key: str) -> None:
        del key


class ToggleableS3Strategy:
    name = "s3"
    bucket_name = "visioguard-media"
    endpoint_url = "http://localhost:9000"

    def __init__(self) -> None:
        self.available = True
        self._stored: dict[str, bytes] = {}

    def health_check(self) -> StrategyHealth:
        if self.available:
            return StrategyHealth(configured=True, available=True)
        return StrategyHealth(
            configured=True,
            available=False,
            reason='Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"',
        )

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del content_type
        if not self.available:
            raise TimeoutError('Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"')

        self._stored[key] = file_bytes
        return {
            "key": key,
            "storage": "s3",
            "local_path": None,
        }

    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        del expires_in
        if not self.available:
            raise TimeoutError('Connect timeout on endpoint URL: "http://localhost:9000/visioguard-media"')

        return {
            "key": key,
            "storage": "s3",
            "url": f"https://minio.local/{key}",
            "local_path": None,
            "exists": key in self._stored,
        }

    def delete_file(self, key: str) -> None:
        self._stored.pop(key, None)


def test_resilient_storage_service_falls_back_to_local_strategy(tmp_path):
    service = ResilientStorageService(
        fallback_strategy=LocalStorageStrategy(tmp_path),
        primary_strategy=UnavailableS3Strategy(),
    )

    result = service.store_bytes(
        b"voice-bytes",
        "ai/audio/sample.wav",
        content_type="audio/wav",
    )

    assert result["storage"] == "local"
    assert service.resolve_local_media_path("ai/audio/sample.wav", require_exists=True) is not None


def test_resilient_storage_service_reports_hybrid_status_when_primary_is_down(tmp_path):
    service = ResilientStorageService(
        fallback_strategy=LocalStorageStrategy(tmp_path),
        primary_strategy=UnavailableS3Strategy(),
    )

    status = service.check_backend()

    assert status["mode"] == "hybrid"
    assert status["s3_configured"] is True
    assert status["s3_available"] is False
    assert status["local_dir"] == str(tmp_path.resolve())


def test_resilient_storage_service_mirrors_s3_uploads_locally(tmp_path):
    primary = ToggleableS3Strategy()
    service = ResilientStorageService(
        fallback_strategy=LocalStorageStrategy(tmp_path),
        primary_strategy=primary,
    )

    result = service.store_bytes(
        b"voice-bytes",
        "ai/audio/sample.wav",
        content_type="audio/wav",
    )

    assert result["storage"] == "s3"
    assert result["local_path"] is not None
    assert service.resolve_local_media_path("ai/audio/sample.wav", require_exists=True) is not None

    access_details = service.get_media_access_details("ai/audio/sample.wav")
    assert access_details["storage"] == "s3"
    assert access_details["url"] == "https://minio.local/ai/audio/sample.wav"


def test_resilient_storage_service_uses_local_mirror_when_s3_goes_down_after_upload(tmp_path):
    primary = ToggleableS3Strategy()
    service = ResilientStorageService(
        fallback_strategy=LocalStorageStrategy(tmp_path),
        primary_strategy=primary,
    )

    service.store_bytes(
        b"voice-bytes",
        "ai/audio/sample.wav",
        content_type="audio/wav",
    )
    primary.available = False

    access_details = service.get_media_access_details("ai/audio/sample.wav")
    status = service.check_backend()

    assert access_details["storage"] == "local"
    assert access_details["exists"] is True
    assert access_details["url"] == "/media/ai/audio/sample.wav"
    assert status["mode"] == "hybrid"
    assert status["s3_available"] is False
    assert status["cooldown_active"] is True
    assert "Connect timeout" in str(status["last_primary_failure_reason"])
