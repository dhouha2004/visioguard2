# ruff: noqa: E402

import asyncio
import json
import logging
import sys
import time
import traceback
import uuid
from contextlib import asynccontextmanager

from app.core.config import load_env_files, reload_settings

load_env_files()

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import text

from app.api.auth_routes import router as auth_router
from app.api.users import router as users_router
from app.api.contacts import router as contacts_router
from app.api.pairing import router as pairing_router
from app.api.ai import router as ai_router
from app.api.assistance import router as assist_router
from app.api.alerts import router as alerts_router
from app.api.push import router as push_router
from app.api.webrtc_rooms import router as webrtc_rooms_router
from app.api.websocket import router as ws_router
from app.api.navigation import router as nav_router
from app.core.storage import LOCAL_MEDIA_DIR, check_storage_backend
from app.services.ai_voice_assistant import get_voice_assistant_config_status
from app.services.media_cleanup import cleanup_expired_media
from app.services.gemini_voice_chat import get_voice_chat_config_status
from app.services.startup_diagnostics import collect_startup_diagnostics, log_startup_diagnostics
from app.services.transcription_service import preload_local_whisper_model

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

scheduler = AsyncIOScheduler()
SENSITIVE_REQUEST_HEADERS = frozenset(
    {
        "authorization",
        "cookie",
        "set-cookie",
        "x-api-key",
        "proxy-authorization",
    }
)


def _redact_header_value(name: str, value: str) -> str:
    header_name = name.strip().lower()
    raw_value = value.strip()

    if header_name in {"authorization", "proxy-authorization"}:
        if raw_value.lower().startswith("bearer "):
            suffix = raw_value[-6:] if len(raw_value) > 14 else "***"
            return f"Bearer ***{suffix}"
        return "***redacted***"

    if header_name in SENSITIVE_REQUEST_HEADERS:
        return "***redacted***"

    return raw_value


def _format_request_headers(request: Request) -> str:
    formatted_headers = {
        name: _redact_header_value(name, value)
        for name, value in request.headers.items()
    }
    return json.dumps(formatted_headers, ensure_ascii=False, sort_keys=True)


def _safe_console_log(message: str) -> None:
    encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
    safe_message = message.encode(encoding, errors="replace").decode(encoding, errors="replace")
    print(safe_message, flush=True)


async def ensure_sqlite_schema(conn) -> None:
    """Apply additive local-dev migrations to existing SQLite databases."""
    column_additions = {
        "users": {
            "role": "ALTER TABLE users ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'CLIENT_BLIND'",
            "language": "ALTER TABLE users ADD COLUMN language VARCHAR(5) NOT NULL DEFAULT 'fr'",
            "avatar_url": "ALTER TABLE users ADD COLUMN avatar_url VARCHAR(2048)",
            "pairing_code": "ALTER TABLE users ADD COLUMN pairing_code VARCHAR(6)",
            "pairing_code_expires_at": "ALTER TABLE users ADD COLUMN pairing_code_expires_at DATETIME",
        },
        "assistant_pairings": {
            "expires_at": "ALTER TABLE assistant_pairings ADD COLUMN expires_at DATETIME",
        },
        "assistance_sessions": {
            "location_accuracy": "ALTER TABLE assistance_sessions ADD COLUMN location_accuracy FLOAT",
            "accepted_at": "ALTER TABLE assistance_sessions ADD COLUMN accepted_at DATETIME",
            "last_location_at": "ALTER TABLE assistance_sessions ADD COLUMN last_location_at DATETIME",
            "cleared_at": "ALTER TABLE assistance_sessions ADD COLUMN cleared_at DATETIME",
        },
        "emergency_alerts": {
            "trigger_source": (
                "ALTER TABLE emergency_alerts ADD COLUMN trigger_source VARCHAR(20) "
                "NOT NULL DEFAULT 'button'"
            ),
            "dismissed_at": "ALTER TABLE emergency_alerts ADD COLUMN dismissed_at DATETIME",
        },
        "user_settings": {
            "sos_enabled": "ALTER TABLE user_settings ADD COLUMN sos_enabled BOOLEAN NOT NULL DEFAULT 1",
            "sos_share_location": "ALTER TABLE user_settings ADD COLUMN sos_share_location BOOLEAN NOT NULL DEFAULT 1",
            "sos_notify_contacts": "ALTER TABLE user_settings ADD COLUMN sos_notify_contacts BOOLEAN NOT NULL DEFAULT 1",
            "sos_notify_assistant": "ALTER TABLE user_settings ADD COLUMN sos_notify_assistant BOOLEAN NOT NULL DEFAULT 1",
            "emergency_message": "ALTER TABLE user_settings ADD COLUMN emergency_message TEXT",
        },
        "media_assets": {
            "processing_status": (
                "ALTER TABLE media_assets ADD COLUMN processing_status VARCHAR(20) "
                "NOT NULL DEFAULT 'skipped'"
            ),
        },
    }

    for table, additions in column_additions.items():
        result = await conn.execute(text(f"PRAGMA table_info({table})"))
        existing_columns = {row[1] for row in result.fetchall()}
        for column, statement in additions.items():
            if column not in existing_columns:
                await conn.execute(text(statement))

    await conn.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ix_users_pairing_code ON users (pairing_code)"
        )
    )
    await conn.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_assistance_sessions_cleared_at "
            "ON assistance_sessions (cleared_at)"
        )
    )
    await conn.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_emergency_alerts_dismissed_at "
            "ON emergency_alerts (dismissed_at)"
        )
    )
    await conn.execute(
        text(
            "UPDATE users SET pairing_code = NULL, pairing_code_expires_at = NULL "
            "WHERE role = 'ASSISTANT'"
        )
    )
    await conn.execute(
        text(
            "UPDATE users SET pairing_code = NULL, pairing_code_expires_at = NULL "
            "WHERE pairing_code IS NOT NULL "
            "AND pairing_code NOT GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'"
        )
    )
    await conn.execute(
        text(
            "UPDATE users SET pairing_code_expires_at = NULL "
            "WHERE pairing_code IS NULL"
        )
    )
    await conn.execute(
        text(
            """
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id, assistant_user_id
                           ORDER BY COALESCE(accepted_at, created_at) DESC, created_at DESC, id DESC
                       ) AS rn
                FROM assistant_pairings
                WHERE status = 'active' AND assistant_user_id IS NOT NULL
            )
            UPDATE assistant_pairings
            SET status = 'unlinked',
                assistant_user_id = NULL,
                invite_code = 'UNLINKED' || substr(replace(id, '-', ''), 1, 12),
                expires_at = COALESCE(expires_at, CURRENT_TIMESTAMP)
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    await conn.execute(
        text(
            """
            UPDATE assistant_pairings
            SET invite_code = 'UNLINKED' || substr(replace(id, '-', ''), 1, 12),
                expires_at = COALESCE(expires_at, CURRENT_TIMESTAMP)
            WHERE status != 'active'
              AND invite_code IN (
                  SELECT pairing_code
                  FROM users
                  WHERE pairing_code IS NOT NULL
              )
            """
        )
    )
    await conn.execute(
        text(
            """
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id, assistant_user_id
                           ORDER BY created_at DESC, id DESC
                       ) AS rn
                FROM connections
                WHERE status = 'active'
            )
            UPDATE connections
            SET status = 'revoked',
                revoked_at = CURRENT_TIMESTAMP
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_assistant_pairings_active_blind_user")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_assistant_pairings_active_assistant_user")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_connections_active_blind_user")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_connections_active_assistant_user")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_assistant_pairings_active_pair")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ux_connections_active_pair")
    )
    await conn.execute(
        text("DROP INDEX IF EXISTS ix_assistant_pairings_invite_code")
    )
    await conn.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_assistant_pairings_invite_code "
            "ON assistant_pairings (invite_code)"
        )
    )
    await conn.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_assistant_pairings_active_pair "
            "ON assistant_pairings (blind_user_id, assistant_user_id) "
            "WHERE status = 'active' AND assistant_user_id IS NOT NULL"
        )
    )
    await conn.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_connections_active_pair "
            "ON connections (blind_user_id, assistant_user_id) WHERE status = 'active'"
        )
    )


async def _warmup_ocr_pipeline() -> None:
    try:
        from app.services.ai_ocr import ocr_service

        await ocr_service.warmup(("fr", "en", "ar"))
        logger.info("OCR warmup complete")
    except Exception:
        logger.exception("OCR warmup failed during startup.")


async def _warmup_expiry_ocr_pipeline() -> None:
    try:
        from app.services.ai_expiry import expiry_service

        await expiry_service.warmup(("en", "fr"))
        logger.info("Expiry OCR warmup complete")
    except Exception:
        logger.exception("Expiry OCR warmup failed during startup.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    del app

    # Startup
    logger.info("VisioGuard API starting up...")
    settings = reload_settings()
    diagnostics = await collect_startup_diagnostics(settings=settings)
    log_startup_diagnostics(logger, diagnostics)
    voice_status = get_voice_assistant_config_status()
    logger.info(
        "[DEBUG] Voice Assistant Keys Loaded: %s (GEMINI_API_KEY=%s, ELEVENLABS_API_KEY=%s, ELEVENLABS_VOICE_ID=%s)",
        "YES" if voice_status["enabled"] else "NO",
        "NO" if "GEMINI_API_KEY" in voice_status["missing"] else "YES",
        "NO" if "ELEVENLABS_API_KEY" in voice_status["missing"] else "YES",
        "NO" if "ELEVENLABS_VOICE_ID" in voice_status["missing"] else "YES",
    )
    if settings.LOCAL_WHISPER_PRELOAD_ON_STARTUP:
        try:
            await preload_local_whisper_model()
            logger.info(
                "Local Whisper preload complete. model=%s cache_dir=%s",
                settings.LOCAL_WHISPER_MODEL,
                voice_status.get("transcription", {}).get("local_cache_dir"),
            )
        except Exception:
            logger.exception("Local Whisper preload failed during startup.")

    asyncio.create_task(_warmup_ocr_pipeline())
    logger.info("OCR warmup scheduled in background")
    asyncio.create_task(_warmup_expiry_ocr_pipeline())
    logger.info("Expiry OCR warmup scheduled in background")

    # Auto-create tables for SQLite (dev mode)
    from app.core.database import engine
    if settings.DATABASE_URL.startswith("sqlite"):
        from app.models.base import Base
        import app.models.models  # noqa: F401 — ensure all models are loaded
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await ensure_sqlite_schema(conn)
        logger.info("SQLite tables created")

    # Schedule media cleanup every hour
    scheduler.add_job(cleanup_expired_media, "interval", hours=1, id="media_cleanup")
    scheduler.start()
    logger.info("Media cleanup scheduler started (every 1h)")

    yield

    # Shutdown
    scheduler.shutdown()
    logger.info("VisioGuard API shutting down...")


app = FastAPI(
    title="VisioGuard API",
    description="Accessibility assistant API for blind and low-vision users",
    version="1.0.0",
    lifespan=lifespan,
)
app.mount("/media", StaticFiles(directory=LOCAL_MEDIA_DIR), name="media")
app.mount("/media_uploads", StaticFiles(directory=LOCAL_MEDIA_DIR), name="media_uploads")

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def log_incoming_requests(request: Request, call_next):
    started_at = time.monotonic()
    client_host = request.client.host if request.client else "unknown"
    query = f"?{request.url.query}" if request.url.query else ""
    full_url = f"{request.url.path}{query}"

    start_message = (
        "🌐 [request:start] "
        f"{request.method} {full_url} client={client_host}"
    )
    headers_message = f"🌐 [request:headers] {full_url} headers={_format_request_headers(request)}"
    _safe_console_log(start_message)
    _safe_console_log(headers_message)
    logger.info(start_message)
    logger.info(headers_message)

    try:
        response = await call_next(request)
    except Exception as exc:
        elapsed_ms = int((time.monotonic() - started_at) * 1000)
        error_message = (
            "❌ [request:error] "
            f"{request.method} {full_url} "
            f"client={client_host} duration_ms={elapsed_ms} "
            f"exception_type={exc.__class__.__name__} reason={exc}"
        )
        _safe_console_log(error_message)
        traceback.print_exc()
        logger.exception(error_message)
        raise

    elapsed_ms = int((time.monotonic() - started_at) * 1000)
    finish_message = (
        "✅ [request:finish] "
        f"{request.method} {full_url} "
        f"status={response.status_code} client={client_host} duration_ms={elapsed_ms}"
    )
    _safe_console_log(finish_message)
    logger.info(finish_message)
    return response


@app.exception_handler(Exception)
async def handle_unexpected_exception(request: Request, exc: Exception):
    trace_id = str(uuid.uuid4())
    query = f"?{request.url.query}" if request.url.query else ""
    path = f"{request.url.path}{query}"
    client_host = request.client.host if request.client else "unknown"
    message = (
        "❌ [request:unhandled] "
        f"{request.method} {path} client={client_host} "
        f"trace_id={trace_id} exception_type={exc.__class__.__name__} reason={exc}"
    )
    _safe_console_log(message)
    traceback.print_exc()
    logger.exception(message)
    return JSONResponse(
        status_code=500,
        content={
            "ok": False,
            "error_code": "UNHANDLED_SERVER_ERROR",
            "message": "Unexpected server error.",
            "trace_id": trace_id,
            "details": {
                "method": request.method,
                "path": path,
                "exception_type": exc.__class__.__name__,
                "reason": str(exc),
            },
        },
    )

# Register routers
app.include_router(auth_router)
app.include_router(users_router)
app.include_router(contacts_router)
app.include_router(pairing_router)
app.include_router(ai_router)
app.include_router(assist_router)
app.include_router(alerts_router)
app.include_router(push_router)
app.include_router(ws_router)
app.include_router(webrtc_rooms_router)
app.include_router(nav_router)


@app.get("/health")
async def health():
    storage_status = await asyncio.to_thread(check_storage_backend)
    voice_status = get_voice_assistant_config_status()
    voice_chat_status = get_voice_chat_config_status()
    health_status = "ok"
    if (not voice_status["configured"] and not voice_chat_status["configured"]) or (
        storage_status.get("s3_configured") and not storage_status.get("s3_available")
    ):
        health_status = "degraded"

    return {
        "status": health_status,
        "service": "visioguard-api",
        "storage": {
            "mode": storage_status.get("mode"),
            "minio_status": (
                "connected"
                if storage_status.get("s3_available")
                else ("fallback" if storage_status.get("s3_configured") else "local_only")
            ),
            "cooldown_active": storage_status.get("cooldown_active", False),
            "last_failure_reason": storage_status.get("last_primary_failure_reason"),
            "endpoint": storage_status.get("endpoint"),
            "bucket": storage_status.get("bucket"),
            "local_dir": storage_status.get("local_dir"),
        },
        "voice_assistant": {
            "status": voice_status["status"],
            "enabled": voice_status["enabled"],
            "missing": voice_status["missing"],
            "disabled_reason": voice_status["disabled_reason"],
            "env_files": voice_status["env_files"],
            "temp_dir": voice_status["temp_dir"],
            "transcription": voice_status.get("transcription"),
            "warnings": voice_status.get("warnings", []),
            "instructions": voice_status["instructions"],
        },
        "voice_chat": {
            "status": voice_chat_status["status"],
            "enabled": voice_chat_status["enabled"],
            "missing": voice_chat_status["missing"],
            "warnings": voice_chat_status.get("warnings", []),
            "env_files": voice_chat_status["env_files"],
            "models": voice_chat_status["models"],
            "voice": voice_chat_status["voice"],
            "history_limit": voice_chat_status["history_limit"],
            "instructions": voice_chat_status["instructions"],
        },
    }
