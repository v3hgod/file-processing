"""Index the shared content identifier of Apple's still and movie resources."""

from collections import defaultdict
from pathlib import Path
from sqlite3 import Connection
from struct import unpack_from
from uuid import UUID

from PIL import Image

STILL_EXTENSIONS = frozenset({"jpg", "jpeg", "heic", "heif"})


def normalize_identifier(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return str(UUID(value.strip().strip("\0")))
    except ValueError:
        return None


def still_content_identifier(exif: Image.Exif) -> str | None:
    try:
        maker = exif.get_ifd(0x8769).get(0x927C)
    except (OSError, SyntaxError, ValueError):
        return None
    if not isinstance(maker, bytes) or len(maker) < 16 or not maker.startswith(b"Apple iOS\0"):
        return None
    endian = {b"MM": ">", b"II": "<"}.get(maker[12:14])
    if endian is None:
        return None
    entries, = unpack_from(endian + "H", maker, 14)
    for at in range(16, min(16 + 12 * entries, len(maker) - 11), 12):
        tag, kind, count, offset = unpack_from(endian + "HHII", maker, at)
        if tag == 0x0011 and kind == 2 and 36 <= count <= 40 and offset + count <= len(maker):
            return normalize_identifier(maker[offset:offset + count].decode("ascii", errors="replace"))
    return None


def index_component(conn: Connection, asset_id: str, identifier: str | None) -> None:
    conn.execute(
        """INSERT INTO live_photo_components(asset_id, content_identifier) VALUES (?, ?)
           ON CONFLICT(asset_id) DO UPDATE SET content_identifier = excluded.content_identifier""",
        (asset_id, identifier),
    )


def reconcile_pairs(conn: Connection) -> None:
    rows = conn.execute(
        """SELECT a.id, a.source_id, a.media_type, a.current_path, c.content_identifier
           FROM live_photo_components c JOIN assets a ON a.id = c.asset_id
           WHERE c.content_identifier IS NOT NULL AND a.is_missing = 0 AND a.media_type IN ('photo', 'video')"""
    )
    by_identifier = defaultdict(list)
    for row in rows:
        by_identifier[(row["source_id"], row["content_identifier"])].append(row)

    pairs = set()
    for group in by_identifier.values():
        photos = [row for row in group if row["media_type"] == "photo"]
        videos = [row for row in group if row["media_type"] == "video"]
        if len(photos) == len(videos) == 1:
            pairs.add((photos[0]["id"], videos[0]["id"]))
            continue
        folders = defaultdict(lambda: {"photo": [], "video": []})
        for row in group:
            folders[Path(row["current_path"]).parent][row["media_type"]].append(row["id"])
        for parts in folders.values():
            if len(parts["photo"]) == len(parts["video"]) == 1:
                pairs.add((parts["photo"][0], parts["video"][0]))

    existing = {(row["photo_id"], row["video_id"]) for row in conn.execute("SELECT * FROM live_photo_pairs")}
    conn.executemany("DELETE FROM live_photo_pairs WHERE photo_id = ? AND video_id = ?", existing - pairs)
    conn.executemany("INSERT INTO live_photo_pairs(photo_id, video_id) VALUES (?, ?)", pairs - existing)
