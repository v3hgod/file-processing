from datetime import datetime, timezone
from pathlib import Path
import sqlite3


def indexed_file_version(row: sqlite3.Row) -> tuple[int, int] | None:
    """Get the on-disk version only if it matches the last scan."""
    try:
        stat = Path(row["current_path"]).stat()
        indexed = datetime.fromisoformat(row["file_mtime"])
        if indexed.tzinfo is None:
            indexed = indexed.replace(tzinfo=timezone.utc)
        if stat.st_size == row["file_size"] and abs(stat.st_mtime - indexed.timestamp()) < 0.001:
            return stat.st_mtime_ns, stat.st_size
    except (OSError, ValueError):
        pass
    return None


def unlocked_photo(conn: sqlite3.Connection, asset_id: str) -> sqlite3.Row | None:
    return conn.execute(
        """
        SELECT a.*, pd.latitude, pd.longitude, pd.province, pd.city, pd.camera_model,
               pd.face_count, pd.ocr_text
        FROM assets a JOIN photo_details pd ON pd.asset_id = a.id
        LEFT JOIN media_sources ms ON ms.id = a.source_id
        WHERE a.id = ? AND a.media_type = 'photo' AND a.is_missing = 0
          AND a.is_locked = 0 AND COALESCE(ms.is_locked, 0) = 0
        """,
        (asset_id,),
    ).fetchone()
