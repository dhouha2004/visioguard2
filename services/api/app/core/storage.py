from __future__ import annotations

import logging
import os
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path, PurePosixPath
from typing import Any, Literal, NotRequired, TypedDict

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)

LOCAL_MEDIA_DIR = str((Path(__file__).resolve().parent.parent.parent / "media_uploads").resolve())
S3_FAILURE_COOLDOWN_SECONDS = 60
Path(LOCAL_MEDIA_DIR).mkdir(parents=True, exist_ok=True)

StorageLocation = Literal["local", "s3"]
StorageBackendMode = Literal["local", "hybrid"]


class StorageWriteResult(TypedDict):
    key: str
    storage: StorageLocation
    local_path: str | None


class MediaAccessDetails(TypedDict):
    key: str
    storage: StorageLocation
    url: str
    local_path: str | None
    exists: bool


class StorageBackendStatus(TypedDict):
    mode: StorageBackendMode
    local_dir: str
    s3_configured: bool
    s3_available: bool
    cooldown_active: NotRequired[bool]
    last_primary_failure_reason: NotRequired[str | None]
    bucket: NotRequired[str]
    endpoint: NotRequired[str]


class MediaStorageError(RuntimeError):
    def __init__(self, message: str, *, key: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.key = key
        self.details = details or {}


@dataclass(frozen=True)
class StrategyHealth:
    configured: bool
    available: bool
    reason: str | None = None


class StorageStrategy(ABC):
    name: str

    @abstractmethod
    def health_check(self) -> StrategyHealth:
        raise NotImplementedError

    @abstractmethod
    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        raise NotImplementedError

    @abstractmethod
    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        raise NotImplementedError

    @abstractmethod
    def delete_file(self, key: str) -> None:
        raise NotImplementedError


class StorageService(ABC):
    @abstractmethod
    def check_backend(self) -> StorageBackendStatus:
        raise NotImplementedError

    @abstractmethod
    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        raise NotImplementedError

    @abstractmethod
    def get_media_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        raise NotImplementedError

    @abstractmethod
    def get_presigned_url(self, key: str, *, expires_in: int = 3600) -> str:
        raise NotImplementedError

    @abstractmethod
    def delete_file(self, key: str) -> None:
        raise NotImplementedError

    @abstractmethod
    def resolve_local_media_path(self, key: str, *, require_exists: bool = False) -> str | None:
        raise NotImplementedError


@dataclass
class StorageCircuitBreaker:
    cooldown_seconds: int
    disabled_until_monotonic: float = 0.0

    def can_attempt(self) -> bool:
        return self.disabled_until_monotonic <= time.monotonic()

    def is_open(self) -> bool:
        return not self.can_attempt()

    def mark_failure(self) -> None:
        next_retry_at = time.monotonic() + self.cooldown_seconds
        if next_retry_at > self.disabled_until_monotonic:
            self.disabled_until_monotonic = next_retry_at

    def mark_success(self) -> bool:
        was_open = self.disabled_until_monotonic > 0.0
        self.disabled_until_monotonic = 0.0
        return was_open


def _normalize_storage_key(key: str) -> str:
    candidate = key.strip().replace("\\", "/")
    if not candidate:
        raise ValueError("Storage key must not be empty.")

    normalized = PurePosixPath(candidate)
    if normalized.is_absolute() or any(part in {"", ".", ".."} for part in normalized.parts):
        raise ValueError("Storage key must be a safe relative path.")

    return str(normalized)


def _storage_help_message(reason: Exception | str) -> str:
    text = f"{reason}".lower()
    if "connection refused" in text or "endpointconnectionerror" in text or "failed to connect" in text:
        return "MinIO appears to be offline. Start MinIO if you want S3-backed media."
    if "connect timeout" in text or "read timeout" in text or "timed out" in text:
        return "MinIO is timing out. Local fallback will continue until connectivity returns."
    if "nosuchbucket" in text or "404" in text or "not found" in text:
        return "The MinIO bucket is missing. Create the bucket visioguard-media before using S3-backed media."
    return "S3 storage check failed. Start MinIO or create the bucket if you want S3-backed media."


class LocalStorageStrategy(StorageStrategy):
    name = "local"

    def __init__(self, base_dir: str | Path) -> None:
        self.base_dir = Path(base_dir).resolve()
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def _path_for_key(self, key: str) -> Path:
        normalized_key = _normalize_storage_key(key)
        candidate = (self.base_dir / Path(*normalized_key.split("/"))).resolve()
        if self.base_dir != candidate and self.base_dir not in candidate.parents:
            raise ValueError("Storage key resolves outside the local media directory.")
        return candidate

    def resolve_local_path(self, key: str, *, require_exists: bool = False) -> str | None:
        try:
            path = self._path_for_key(key)
        except ValueError:
            return None

        if require_exists and not path.exists():
            return None
        return str(path)

    def health_check(self) -> StrategyHealth:
        try:
            self.base_dir.mkdir(parents=True, exist_ok=True)
            return StrategyHealth(configured=True, available=True)
        except Exception as exc:
            return StrategyHealth(configured=True, available=False, reason=str(exc))

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        del content_type  # Content type is irrelevant for local binary writes.

        path = self._path_for_key(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as handle:
            handle.write(file_bytes)

        return {
            "key": _normalize_storage_key(key),
            "storage": "local",
            "local_path": str(path),
        }

    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        del expires_in

        normalized_key = _normalize_storage_key(key)
        local_path = self.resolve_local_path(normalized_key, require_exists=False)
        exists = bool(local_path and os.path.exists(local_path))
        return {
            "key": normalized_key,
            "storage": "local",
            "url": f"/media/{normalized_key}",
            "local_path": local_path,
            "exists": exists,
        }

    def delete_file(self, key: str) -> None:
        local_path = self.resolve_local_path(key, require_exists=False)
        if not local_path:
            return

        path = Path(local_path)
        if path.exists():
            path.unlink()

        current_dir = path.parent
        while current_dir != self.base_dir and current_dir.exists():
            try:
                current_dir.rmdir()
            except OSError:
                break
            current_dir = current_dir.parent


class S3StorageStrategy(StorageStrategy):
    name = "s3"

    def __init__(
        self,
        *,
        client: Any,
        bucket_name: str,
        endpoint_url: str,
    ) -> None:
        self._client = client
        self.bucket_name = bucket_name
        self.endpoint_url = endpoint_url

    def health_check(self) -> StrategyHealth:
        try:
            self._client.head_bucket(Bucket=self.bucket_name)
            return StrategyHealth(configured=True, available=True)
        except Exception as exc:
            return StrategyHealth(configured=True, available=False, reason=str(exc))

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        normalized_key = _normalize_storage_key(key)
        self._client.put_object(
            Bucket=self.bucket_name,
            Key=normalized_key,
            Body=file_bytes,
            ContentType=content_type,
        )
        return {
            "key": normalized_key,
            "storage": "s3",
            "local_path": None,
        }

    def get_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        normalized_key = _normalize_storage_key(key)
        url = self._client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket_name, "Key": normalized_key},
            ExpiresIn=expires_in,
        )
        return {
            "key": normalized_key,
            "storage": "s3",
            "url": str(url),
            "local_path": None,
            "exists": True,
        }

    def delete_file(self, key: str) -> None:
        normalized_key = _normalize_storage_key(key)
        self._client.delete_object(Bucket=self.bucket_name, Key=normalized_key)


class ResilientStorageService(StorageService):
    def __init__(
        self,
        *,
        fallback_strategy: LocalStorageStrategy,
        primary_strategy: S3StorageStrategy | StorageStrategy | None = None,
        cooldown_seconds: int = S3_FAILURE_COOLDOWN_SECONDS,
    ) -> None:
        self._fallback_strategy = fallback_strategy
        self._primary_strategy = primary_strategy
        self._circuit_breaker = StorageCircuitBreaker(cooldown_seconds=cooldown_seconds)
        self._last_primary_failure_reason: str | None = None

    @property
    def local_media_dir(self) -> str:
        return str(self._fallback_strategy.base_dir)

    def _can_attempt_primary(self) -> bool:
        return self._primary_strategy is not None and self._circuit_breaker.can_attempt()

    def _mark_primary_unavailable(self, reason: Exception | str) -> None:
        if self._primary_strategy is None:
            return

        self._last_primary_failure_reason = str(reason)
        self._circuit_breaker.mark_failure()
        logger.warning(
            "S3 storage unavailable for the next %ss; local fallback will be used. reason=%s",
            self._circuit_breaker.cooldown_seconds,
            reason,
        )

    def _mark_primary_available(self) -> None:
        if self._primary_strategy is None:
            return

        self._last_primary_failure_reason = None
        was_open = self._circuit_breaker.mark_success()
        if was_open:
            logger.info("S3 storage connectivity restored; resuming S3 uploads.")

    def _write_local_mirror(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str,
    ) -> str | None:
        try:
            result = self._fallback_strategy.store_bytes(
                file_bytes,
                key,
                content_type=content_type,
            )
            logger.debug(
                "Mirrored S3 media locally at path=%s for key=%s",
                result["local_path"],
                key,
            )
            return result["local_path"]
        except Exception as exc:
            logger.warning(
                "Local mirror write failed for key=%s after a successful S3 upload. reason=%s",
                key,
                exc,
            )
            return None

    def check_backend(self) -> StorageBackendStatus:
        self._fallback_strategy.base_dir.mkdir(parents=True, exist_ok=True)

        status: StorageBackendStatus = {
            "mode": "local" if self._primary_strategy is None else "hybrid",
            "local_dir": self.local_media_dir,
            "s3_configured": self._primary_strategy is not None,
            "s3_available": False,
            "cooldown_active": self._circuit_breaker.is_open(),
            "last_primary_failure_reason": self._last_primary_failure_reason,
        }

        if self._primary_strategy is None:
            logger.info("Media storage is running in local-only mode. local_dir=%s", self.local_media_dir)
            return status

        if isinstance(self._primary_strategy, S3StorageStrategy):
            status["bucket"] = self._primary_strategy.bucket_name
            status["endpoint"] = self._primary_strategy.endpoint_url

        if self._circuit_breaker.is_open():
            logger.info(
                "Skipping S3 media storage probe because the backend is in cooldown. Local fallback directory: %s",
                self.local_media_dir,
            )
            return status

        health = self._primary_strategy.health_check()
        if health.available:
            self._mark_primary_available()
            status["s3_available"] = True
            if isinstance(self._primary_strategy, S3StorageStrategy):
                logger.info(
                    "S3 media storage is available. endpoint=%s bucket=%s",
                    self._primary_strategy.endpoint_url,
                    self._primary_strategy.bucket_name,
                )
            return status

        self._mark_primary_unavailable(health.reason or "unknown")
        if isinstance(self._primary_strategy, S3StorageStrategy):
            logger.warning(
                "S3 media storage check failed. endpoint=%s bucket=%s. %s Local fallback directory: %s",
                self._primary_strategy.endpoint_url,
                self._primary_strategy.bucket_name,
                _storage_help_message(health.reason or "unknown"),
                self.local_media_dir,
            )

        return status

    def store_bytes(
        self,
        file_bytes: bytes,
        key: str,
        *,
        content_type: str = "application/octet-stream",
    ) -> StorageWriteResult:
        normalized_key = _normalize_storage_key(key)

        if self._can_attempt_primary():
            try:
                result = self._primary_strategy.store_bytes(
                    file_bytes,
                    normalized_key,
                    content_type=content_type,
                )
                self._mark_primary_available()
                local_path = self._write_local_mirror(
                    file_bytes,
                    normalized_key,
                    content_type=content_type,
                )
                return {
                    "key": result["key"],
                    "storage": result["storage"],
                    "local_path": local_path or result.get("local_path"),
                }
            except Exception as exc:
                logger.exception(
                    "S3 upload failed for key=%s content_type=%s; falling back to local storage",
                    normalized_key,
                    content_type,
                )
                self._mark_primary_unavailable(exc)
        elif self._primary_strategy is not None:
            logger.info(
                "Skipping S3 upload for key=%s because the backend is in cooldown; writing locally instead.",
                normalized_key,
            )

        try:
            result = self._fallback_strategy.store_bytes(
                file_bytes,
                normalized_key,
                content_type=content_type,
            )
            logger.info(
                "Stored media locally at path=%s for key=%s",
                result["local_path"],
                normalized_key,
            )
            return result
        except Exception as exc:
            local_path = self._fallback_strategy.resolve_local_path(normalized_key, require_exists=False)
            logger.exception("Local storage write failed for key=%s path=%s", normalized_key, local_path)
            raise MediaStorageError(
                "Failed to store media in S3 and local fallback.",
                key=normalized_key,
                details={
                    "key": normalized_key,
                    "local_path": local_path,
                    "content_type": content_type,
                    "s3_enabled": self._primary_strategy is not None,
                    "s3_cooldown_active": self._circuit_breaker.is_open(),
                    "exception_type": exc.__class__.__name__,
                    "reason": str(exc),
                },
            ) from exc

    def get_media_access_details(self, key: str, *, expires_in: int = 3600) -> MediaAccessDetails:
        normalized_key = _normalize_storage_key(key)
        local_path = self._fallback_strategy.resolve_local_path(normalized_key, require_exists=True)

        if self._can_attempt_primary():
            try:
                details = self._primary_strategy.get_access_details(normalized_key, expires_in=expires_in)
                self._mark_primary_available()
                return details
            except Exception as exc:
                logger.exception("Failed to generate S3 presigned URL for key=%s", normalized_key)
                self._mark_primary_unavailable(exc)
        elif self._primary_strategy is not None:
            logger.info(
                "Skipping S3 presigned URL generation for key=%s because the backend is in cooldown.",
                normalized_key,
            )

        if local_path:
            return self._fallback_strategy.get_access_details(normalized_key, expires_in=expires_in)

        if self._primary_strategy is not None:
            logger.warning(
                "Falling back to local access details for key=%s but no local mirror exists.",
                normalized_key,
            )

        return self._fallback_strategy.get_access_details(normalized_key, expires_in=expires_in)

    def get_presigned_url(self, key: str, *, expires_in: int = 3600) -> str:
        return str(self.get_media_access_details(key, expires_in=expires_in)["url"])

    def delete_file(self, key: str) -> None:
        normalized_key = _normalize_storage_key(key)

        if self._can_attempt_primary():
            try:
                self._primary_strategy.delete_file(normalized_key)
            except Exception as exc:
                logger.exception("Failed to delete S3 key=%s", normalized_key)
                self._mark_primary_unavailable(exc)

        self._fallback_strategy.delete_file(normalized_key)

    def resolve_local_media_path(self, key: str, *, require_exists: bool = False) -> str | None:
        return self._fallback_strategy.resolve_local_path(key, require_exists=require_exists)


def _build_s3_client(settings: Settings) -> Any | None:
    try:
        import boto3
        from botocore.config import Config as BotoConfig
    except ImportError:
        logger.warning("boto3 not installed - using local file storage fallback")
        return None

    try:
        return boto3.client(
            "s3",
            endpoint_url=settings.S3_ENDPOINT_URL,
            aws_access_key_id=settings.S3_ACCESS_KEY,
            aws_secret_access_key=settings.S3_SECRET_KEY,
            region_name=settings.S3_REGION,
            config=BotoConfig(
                signature_version="s3v4",
                connect_timeout=2,
                read_timeout=5,
                retries={"max_attempts": 1, "mode": "standard"},
            ),
        )
    except Exception as exc:
        logger.warning("Failed to initialize boto3 S3 client; using local file storage fallback. reason=%s", exc)
        return None


def build_storage_service(
    *,
    settings: Settings | None = None,
    local_media_dir: str | Path = LOCAL_MEDIA_DIR,
    cooldown_seconds: int = S3_FAILURE_COOLDOWN_SECONDS,
    primary_strategy: S3StorageStrategy | StorageStrategy | None = None,
    fallback_strategy: LocalStorageStrategy | None = None,
) -> ResilientStorageService:
    resolved_settings = settings or get_settings()
    local_strategy = fallback_strategy or LocalStorageStrategy(local_media_dir)

    resolved_primary = primary_strategy
    if resolved_primary is None:
        client = _build_s3_client(resolved_settings)
        if client is not None:
            resolved_primary = S3StorageStrategy(
                client=client,
                bucket_name=resolved_settings.S3_BUCKET_NAME,
                endpoint_url=resolved_settings.S3_ENDPOINT_URL,
            )

    return ResilientStorageService(
        fallback_strategy=local_strategy,
        primary_strategy=resolved_primary,
        cooldown_seconds=cooldown_seconds,
    )


@lru_cache()
def get_storage_service() -> ResilientStorageService:
    return build_storage_service()


def reset_storage_service() -> None:
    get_storage_service.cache_clear()


def get_storage_service_dependency() -> StorageService:
    return get_storage_service()


def upload_file(file_bytes: bytes, key: str, content_type: str = "application/octet-stream") -> str:
    return get_storage_service().store_bytes(file_bytes, key, content_type=content_type)["key"]


def get_media_access_details(key: str, expires_in: int = 3600) -> MediaAccessDetails:
    return get_storage_service().get_media_access_details(key, expires_in=expires_in)


def get_presigned_url(key: str, expires_in: int = 3600) -> str:
    return get_storage_service().get_presigned_url(key, expires_in=expires_in)


def delete_file(key: str) -> None:
    get_storage_service().delete_file(key)


def resolve_local_media_path(key: str, *, require_exists: bool = False) -> str | None:
    return get_storage_service().resolve_local_media_path(key, require_exists=require_exists)


def check_storage_backend() -> StorageBackendStatus:
    return get_storage_service().check_backend()
