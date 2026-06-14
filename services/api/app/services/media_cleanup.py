import logging
from datetime import datetime, timezone

from sqlalchemy import select, delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal
from app.core.storage import get_storage_service
from app.models.models import MediaAsset, Location

logger = logging.getLogger(__name__)


async def cleanup_expired_media():
    """Delete media assets and locations older than TTL. Runs every hour."""
    logger.info("Running media TTL cleanup...")
    now = datetime.now(timezone.utc)
    storage_service = get_storage_service()

    async with AsyncSessionLocal() as db:
        try:
            # Get expired media
            result = await db.execute(
                select(MediaAsset).where(MediaAsset.expires_at <= now).limit(500)
            )
            expired_media = result.scalars().all()

            deleted_count = 0
            for media in expired_media:
                try:
                    storage_service.delete_file(media.s3_key)
                except Exception as e:
                    logger.warning(f"Failed to delete S3 object {media.s3_key}: {e}")

                await db.delete(media)
                deleted_count += 1

            # Delete expired locations
            await db.execute(
                delete(Location).where(Location.expires_at <= now)
            )

            await db.commit()
            logger.info(f"Cleanup complete: {deleted_count} media assets deleted")

        except Exception as e:
            await db.rollback()
            logger.error(f"Cleanup failed: {e}")
