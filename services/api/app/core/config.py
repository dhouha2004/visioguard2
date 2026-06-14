import json
import os
import re
from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from dotenv import dotenv_values


CONFIG_FILE = Path(__file__).resolve()
API_ROOT_DIR = CONFIG_FILE.parent.parent.parent
WORKSPACE_ROOT_DIR = API_ROOT_DIR.parent.parent
ENV_FILE_CANDIDATES = [
    API_ROOT_DIR / ".env",
    API_ROOT_DIR / ".env.local",
    WORKSPACE_ROOT_DIR / ".env",
    WORKSPACE_ROOT_DIR / ".env.local",
]
EXISTING_ENV_FILES: tuple[str, ...] = ()
PLACEHOLDER_JWT_SECRET = "change-me-to-a-random-secret-key-at-least-32-chars"
PLACEHOLDER_S3_ACCESS_KEY = "minioadmin"
PLACEHOLDER_S3_SECRET_KEY = "minioadmin"
EDGE_TTS_RATE_PATTERN = re.compile(r"^[+-]\d+%$")


def load_env_files() -> tuple[str, ...]:
    global EXISTING_ENV_FILES

    existing_env_files = tuple(str(path) for path in ENV_FILE_CANDIDATES if path.exists())

    merged_values: dict[str, str] = {}
    for env_file in existing_env_files:
        for key, value in dotenv_values(env_file).items():
            if value is None:
                continue

            cleaned_value = value.strip()
            if not cleaned_value:
                continue

            merged_values[key] = cleaned_value

    for key, value in merged_values.items():
        current_value = os.environ.get(key)
        if current_value is None or not current_value.strip():
            os.environ[key] = value

    EXISTING_ENV_FILES = existing_env_files
    return EXISTING_ENV_FILES


def get_loaded_env_files() -> tuple[str, ...]:
    return EXISTING_ENV_FILES or load_env_files()


def normalize_sqlite_database_url(value: str) -> str:
    normalized = value.strip()
    sqlite_prefixes = ("sqlite:///", "sqlite+aiosqlite:///")

    for prefix in sqlite_prefixes:
        if not normalized.startswith(prefix):
            continue

        database_path = normalized[len(prefix):].strip()
        if not database_path:
            return f"{prefix}{(API_ROOT_DIR / 'visioguard.db').as_posix()}"

        windows_drive_pattern = re.match(r"^[A-Za-z]:[\\/]", database_path)
        if database_path.startswith("/") or windows_drive_pattern:
            return f"{prefix}{Path(database_path).as_posix()}"

        return f"{prefix}{(API_ROOT_DIR / database_path).resolve().as_posix()}"

    return normalized


load_env_files()


class Settings(BaseSettings):
    ENVIRONMENT: str = "development"

    # Database (defaults to SQLite for local dev; set to postgresql+asyncpg://... for production)
    DATABASE_URL: str = "sqlite+aiosqlite:///./visioguard.db"

    # JWT
    JWT_SECRET_KEY: str = PLACEHOLDER_JWT_SECRET
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # S3 / MinIO
    S3_ENDPOINT_URL: str = "http://localhost:9000"
    S3_ACCESS_KEY: str = PLACEHOLDER_S3_ACCESS_KEY
    S3_SECRET_KEY: str = PLACEHOLDER_S3_SECRET_KEY
    S3_BUCKET_NAME: str = "visioguard-media"
    S3_REGION: str = "us-east-1"

    # Media TTL
    MEDIA_TTL_HOURS: int = 24

    # SMTP
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = "noreply@visioguard.app"

    # Password reset
    PASSWORD_RESET_CODE_TTL_MINUTES: int = Field(default=10, ge=3, le=60)
    PASSWORD_RESET_RESEND_COOLDOWN_SECONDS: int = Field(default=60, ge=15, le=900)
    PASSWORD_RESET_MAX_VERIFY_ATTEMPTS: int = Field(default=5, ge=3, le=10)
    PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW: int = Field(default=3, ge=1, le=10)
    PASSWORD_RESET_RATE_LIMIT_WINDOW_MINUTES: int = Field(default=15, ge=5, le=120)

    # Social auth
    GOOGLE_OAUTH_CLIENT_ID: str = ""
    GOOGLE_OAUTH_CLIENT_SECRET: str = ""
    APPLE_OAUTH_CLIENT_ID: str = ""
    APPLE_OAUTH_TEAM_ID: str = ""
    APPLE_OAUTH_KEY_ID: str = ""
    APPLE_OAUTH_PRIVATE_KEY: str = ""

    # Expo Push
    EXPO_PUSH_URL: str = "https://exp.host/--/api/v2/push/send"

    # Navigation
    NAVIGATION_PROVIDER: str = "auto"
    MAPBOX_ACCESS_TOKEN: str = ""
    NAVIGATION_OSRM_BASE_URL: str = "https://router.project-osrm.org"

    # WebRTC
    TWILIO_ACCOUNT_SID: str = ""
    TWILIO_AUTH_TOKEN: str = ""
    TWILIO_NTS_TTL_SECONDS: int = Field(default=3600, ge=1, le=86400)
    WEBRTC_ICE_SERVERS_JSON: str = '[{"urls":["stun:stun.l.google.com:19302"]}]'

    # AI
    AI_MODELS_DIR: str = "./models"
    TRANSCRIPTION_PROVIDER_MODE: str = "provider_resilient"
    GEMINI_API_KEY: str = ""
    GEMINI_CHAT_MODEL: str = "gemini-1.5-flash"
    EDGE_TTS_VOICE_EN: str = "en-US-EmmaMultilingualNeural"
    EDGE_TTS_VOICE_FR: str = "fr-FR-VivienneMultilingualNeural"
    EDGE_TTS_VOICE_AR: str = "ar-TN-ReemNeural"
    EDGE_TTS_RATE: str = "+8%"
    OPENAI_API_KEY: str = ""
    OPENAI_TRANSCRIBE_MODEL: str = "gpt-4o-transcribe"
    OPENAI_VOICE_ROUTER_MODEL: str = "gpt-4o-mini"
    OPENAI_CHAT_MODEL: str = "gpt-4o-mini"
    OPENAI_TTS_MODEL: str = "gpt-4o-mini-tts"
    OPENAI_TTS_VOICE: str = "cedar"
    OPENAI_TTS_RESPONSE_FORMAT: str = "mp3"
    LOCAL_WHISPER_MODEL: str = "base"
    LOCAL_WHISPER_CACHE_DIR: str = "./models/whisper"
    LOCAL_WHISPER_DEVICE: str = "cpu"
    LOCAL_WHISPER_PRELOAD_ON_STARTUP: bool = False
    ELEVENLABS_API_KEY: str = ""
    ELEVENLABS_VOICE_ID: str = ""
    ELEVENLABS_MODEL_ID: str = "eleven_flash_v2_5"
    ELEVENLABS_OUTPUT_FORMAT: str = "mp3_44100_128"
    VOICE_ASSISTANT_TEMP_DIR: str = "./temp/voice-assistant"
    VOICE_ASSISTANT_INLINE_AUDIO_MAX_BYTES: int = Field(default=1_500_000, ge=0, le=5_000_000)
    VOICE_ASSISTANT_HISTORY_LIMIT: int = Field(default=10, ge=2, le=30)
    STARTUP_VALIDATE_EXTERNAL_AI: bool = False
    STARTUP_VALIDATION_TIMEOUT_SECONDS: float = Field(default=3.0, ge=1.0, le=30.0)

    # Server
    HOST: str = "0.0.0.0"
    PORT: int = 8000
    DEBUG: bool = True

    model_config = SettingsConfigDict(extra="ignore")

    @field_validator("DEBUG", mode="before")
    @classmethod
    def normalize_debug(cls, value):
        if isinstance(value, str):
            normalized = value.strip().lower()
            if normalized in {"1", "true", "yes", "on", "debug", "development", "dev"}:
                return True
            if normalized in {"0", "false", "no", "off", "release", "production", "prod"}:
                return False
        return value

    @field_validator("ENVIRONMENT", mode="before")
    @classmethod
    def normalize_environment(cls, value):
        if value is None:
            return "development"

        normalized = str(value).strip().lower()
        aliases = {
            "dev": "development",
            "development": "development",
            "local": "development",
            "test": "test",
            "testing": "test",
            "stage": "staging",
            "staging": "staging",
            "prod": "production",
            "production": "production",
        }
        return aliases.get(normalized, normalized)

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def normalize_database_url(cls, value):
        if value is None:
            return normalize_sqlite_database_url(
                f"sqlite+aiosqlite:///{(API_ROOT_DIR / 'visioguard.db').as_posix()}"
            )

        return normalize_sqlite_database_url(str(value))

    @field_validator("TRANSCRIPTION_PROVIDER_MODE", mode="before")
    @classmethod
    def normalize_transcription_provider_mode(cls, value):
        if value is None:
            return "provider_resilient"

        normalized = str(value).strip().lower()
        aliases = {
            "auto": "provider_resilient",
            "resilient": "provider_resilient",
            "provider_resilient": "provider_resilient",
            "fallback": "provider_resilient",
            "openai": "openai_only",
            "openai_only": "openai_only",
            "remote": "openai_only",
            "whisper": "local_only",
            "local": "local_only",
            "local_only": "local_only",
        }
        if normalized not in aliases:
            raise ValueError(
                "TRANSCRIPTION_PROVIDER_MODE must be one of: "
                "provider_resilient, openai_only, local_only."
            )

        return aliases[normalized]

    @field_validator("GEMINI_API_KEY", mode="before")
    @classmethod
    def normalize_gemini_api_key(cls, value):
        if isinstance(value, str) and value.strip():
            return value.strip()

        fallback_keys = (
            "EXPO_PUBLIC_VISION_API_KEY",
            "GOOGLE_API_KEY",
        )
        for env_key in fallback_keys:
            fallback_value = (os.environ.get(env_key) or "").strip()
            if fallback_value:
                return fallback_value

        return ""

    @field_validator("EDGE_TTS_RATE", mode="before")
    @classmethod
    def normalize_edge_tts_rate(cls, value):
        normalized = str(value or "").strip()
        if not normalized:
            return "+8%"

        if normalized.endswith("%"):
            rate_body = normalized[:-1].strip()
            if rate_body.startswith(("+", "-")):
                sign = rate_body[0]
                digits = rate_body[1:].strip()
            else:
                sign = "+"
                digits = rate_body
            if digits.isdigit():
                return f"{sign}{int(digits)}%"
        else:
            if normalized.startswith(("+", "-")):
                sign = normalized[0]
                digits = normalized[1:].strip()
            else:
                sign = "+"
                digits = normalized
            if digits.isdigit():
                return f"{sign}{int(digits)}%"

        return "+8%"

    @field_validator("NAVIGATION_PROVIDER", mode="before")
    @classmethod
    def normalize_navigation_provider(cls, value):
        if value is None:
            return "auto"

        normalized = str(value).strip().lower()
        aliases = {
            "auto": "auto",
            # Legacy Google settings now fall back to the pedestrian-first chain.
            "google": "auto",
            "google_maps": "auto",
            "directions": "auto",
            "mapbox": "mapbox",
            "osrm": "osrm",
        }
        if normalized not in aliases:
            raise ValueError("NAVIGATION_PROVIDER must be one of: auto, mapbox, osrm.")

        return aliases[normalized]

    @model_validator(mode="after")
    def validate_production_configuration(self) -> "Settings":
        if self.ENVIRONMENT != "production":
            return self

        issues: list[str] = []
        jwt_secret = self.JWT_SECRET_KEY.strip()
        if jwt_secret == PLACEHOLDER_JWT_SECRET or len(jwt_secret) < 32:
            issues.append(
                "JWT_SECRET_KEY must be replaced with a unique secret that is at least 32 characters long."
            )

        if self.DEBUG:
            issues.append("DEBUG must be disabled in production.")

        if self.S3_ACCESS_KEY.strip() == PLACEHOLDER_S3_ACCESS_KEY:
            issues.append("S3_ACCESS_KEY must not use the default MinIO placeholder in production.")

        if self.S3_SECRET_KEY.strip() == PLACEHOLDER_S3_SECRET_KEY:
            issues.append("S3_SECRET_KEY must not use the default MinIO placeholder in production.")

        if issues:
            raise ValueError(f"Invalid production configuration: {' '.join(issues)}")

        return self

    @property
    def webrtc_ice_servers(self) -> list[dict]:
        try:
            parsed = json.loads(self.WEBRTC_ICE_SERVERS_JSON)
        except json.JSONDecodeError:
            parsed = None

        if isinstance(parsed, list) and all(isinstance(item, dict) for item in parsed):
            return parsed

        return [{"urls": ["stun:stun.l.google.com:19302"]}]


@lru_cache()
def get_settings() -> Settings:
    load_env_files()
    return Settings()


def reload_settings() -> Settings:
    load_env_files()
    get_settings.cache_clear()
    return get_settings()
