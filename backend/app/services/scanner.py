"""Multi-source recursive folder scanner and Stage-1 indexing pipeline."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image

from app.config.settings import Settings
from app.db.fts_sync import sync_asset_fts
from app.db.session import create_connection
from app.plugins.base import AssetInput, MediaType, PluginRegistry
from app.services.album_clusterer import recluster_event_albums
from app.services.dedup_service import auto_dedup_execute, get_dedup_settings
from app.services.events import event_bus
from app.services.live_photos import STILL_EXTENSIONS, index_component, reconcile_pairs, still_content_identifier
from app.services.taxonomy_service import build_taxonomy_tree, resolve_node_by_path

_SKIP_DIR_NAMES = frozenset(
    {
        ".git",
        ".svn",
        ".venv",
        "node_modules",
        "__pycache__",
        "$recycle.bin",
        "system volume information",
    }
)


@dataclass(slots=True)
class ScanProgress:
    is_scanning: bool = False
    job_id: str | None = None
    current_source: str = ""
    discovered: int = 0
    processed: int = 0
    skipped: int = 0
    failed: int = 0
    started_at: str | None = None
    finished_at: str | None = None
    last_error: str | None = None
    active_source_ids: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "is_scanning": self.is_scanning,
            "job_id": self.job_id,
            "current_source": self.current_source,
            "discovered": self.discovered,
            "processed": self.processed,
            "skipped": self.skipped,
            "failed": self.failed,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "last_error": self.last_error,
        }


class ScanManager:
    """Coordinates background disk scanning, Stage-1 metadata extraction, and SSE updates."""

    def __init__(self, settings: Settings, registry: PluginRegistry) -> None:
        self._settings = settings
        self._registry = registry
        self._executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="scanner")
        self._lock = threading.RLock()
        self._status = ScanProgress()

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return self._status.to_dict()

    def start_scan(self, source_ids: list[str] | None = None) -> dict[str, Any]:
        with self._lock:
            if self._status.is_scanning:
                return self._status.to_dict()
            job_id = uuid.uuid4().hex[:12]
            self._status = ScanProgress(
                is_scanning=True,
                job_id=job_id,
                started_at=datetime.now(timezone.utc).isoformat(),
                active_source_ids=list(source_ids or []),
            )
            snapshot = self._status.to_dict()

        self._executor.submit(self._run_scan_job, job_id, source_ids)
        return snapshot

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)

    def _run_scan_job(self, job_id: str, source_ids: list[str] | None) -> None:
        conn = create_connection(self._settings.db_path)
        try:
            if source_ids:
                placeholders = ",".join("?" for _ in source_ids)
                sources = conn.execute(
                    f"SELECT * FROM media_sources WHERE id IN ({placeholders})",
                    source_ids,
                ).fetchall()
            else:
                sources = conn.execute("SELECT * FROM media_sources ORDER BY created_at ASC").fetchall()

            taxonomy_tree = build_taxonomy_tree(conn, media_type="photo")
            candidates: list[tuple[sqlite3.Row, Path]] = []

            for src in sources:
                root_path = Path(src["path"])
                if not root_path.exists() or not root_path.is_dir():
                    continue
                ignore_patterns = [p.lower() for p in json.loads(src["ignore_patterns_json"] or "[]")]
                with self._lock:
                    self._status.current_source = str(root_path)

                for dirpath, dirnames, filenames in os.walk(root_path):
                    dirnames[:] = [
                        d
                        for d in dirnames
                        if d.lower() not in _SKIP_DIR_NAMES and not d.startswith(".")
                    ]
                    for fname in filenames:
                        fpath = Path(dirpath) / fname
                        if any(pat in str(fpath).lower() for pat in ignore_patterns):
                            continue
                        if self._registry.resolve_for_path(fpath) is not None:
                            candidates.append((src, fpath))

            with self._lock:
                self._status.discovered = len(candidates)
            event_bus.publish_sync("scan.progress", self.get_status())

            node_cache: dict[tuple[str, ...], str | None] = {}
            folder_groups: dict[Path, list[str]] = {}

            for idx, (src, fpath) in enumerate(candidates, start=1):
                try:
                    asset_id, skipped = self._process_file(
                        conn=conn,
                        source_row=src,
                        file_path=fpath,
                        taxonomy_tree=taxonomy_tree,
                        node_cache=node_cache,
                    )
                    if asset_id and fpath.parent != Path(src["path"]):
                        folder_groups.setdefault(fpath.parent, []).append(asset_id)

                    with self._lock:
                        if skipped:
                            self._status.skipped += 1
                        else:
                            self._status.processed += 1
                except Exception as exc:
                    with self._lock:
                        self._status.failed += 1
                        self._status.last_error = f"{fpath.name}: {exc}"

                if idx % 5 == 0 or idx == len(candidates):
                    conn.commit()
                    status_snapshot = self.get_status()
                    event_bus.publish_sync("scan.progress", status_snapshot)
                    event_bus.publish_sync(
                        "analysis.stage1_ready",
                        {"processed": status_snapshot["processed"], "total": len(candidates)},
                    )

            reconcile_pairs(conn)
            self._create_inherited_folder_albums(conn, folder_groups)
            recluster_event_albums(conn)
            dedup_cfg = get_dedup_settings(conn)
            if dedup_cfg.get("auto_dedup_after_scan"):
                auto_dedup_execute(
                    conn,
                    scope=dedup_cfg.get("auto_scope", "exact_only"),
                    delete_mode=dedup_cfg.get("delete_mode", "trash"),
                )
            now_iso = datetime.now(timezone.utc).isoformat()
            for src in sources:
                conn.execute(
                    "UPDATE media_sources SET last_scanned_at = ?, updated_at = ? WHERE id = ?",
                    (now_iso, now_iso, src["id"]),
                )
            conn.commit()
        except Exception as exc:
            with self._lock:
                self._status.last_error = str(exc)
        finally:
            conn.close()
            with self._lock:
                self._status.is_scanning = False
                self._status.finished_at = datetime.now(timezone.utc).isoformat()
                final_status = self._status.to_dict()
            event_bus.publish_sync("scan.completed", final_status)
            event_bus.publish_sync("taxonomy.updated", {"reason": "scan_completed"})

    def _process_file(
        self,
        conn: sqlite3.Connection,
        source_row: sqlite3.Row,
        file_path: Path,
        taxonomy_tree: list[dict[str, Any]],
        node_cache: dict[tuple[str, ...], str | None],
    ) -> tuple[str | None, bool]:
        plugin = self._registry.resolve_for_path(file_path)
        if plugin is None:
            return None, True

        stat = file_path.stat()
        mtime_iso = datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat()
        path_str = str(file_path)

        existing = conn.execute(
            """
            SELECT a.id, a.file_size, a.file_mtime, a.preview_status, a.thumb_path, a.sha256,
                   a.is_locked, c.asset_id IS NOT NULL AS live_indexed
            FROM assets a LEFT JOIN live_photo_components c ON c.asset_id = a.id
            WHERE a.current_path = ?
            """,
            (path_str,),
        ).fetchone()
        is_video = plugin.media_type is MediaType.VIDEO
        is_live_still = file_path.suffix.lower().lstrip(".") in STILL_EXTENSIONS
        if existing is not None:
            unchanged = existing["file_size"] == stat.st_size and existing["file_mtime"] == mtime_iso
            locked = existing["is_locked"] or bool(source_row["is_locked"])
            if unchanged and is_live_still and not existing["live_indexed"]:
                # Backfill the separate read-only index without reclassifying or unlocking the still.
                with Image.open(file_path) as image:
                    index_component(conn, existing["id"], still_content_identifier(image.getexif()))
            if locked or (unchanged and (
                (existing["preview_status"] == "ready" and existing["thumb_path"] and Path(existing["thumb_path"]).is_file())
                or (is_video and existing["live_indexed"] and existing["preview_status"] == "failed")
            )):
                return existing["id"], True

        asset_id = existing["id"] if existing is not None else uuid.uuid4().hex
        asset_input = AssetInput(
            asset_id=asset_id,
            source_id=source_row["id"],
            path=file_path,
            file_name=file_path.name,
            extension=file_path.suffix.lower().lstrip("."),
            file_size=stat.st_size,
            file_mtime=datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc),
            source_label=source_row["label"],
        )

        fast_meta = plugin.extract_fast_metadata(asset_input)
        if existing is not None and existing["sha256"] != fast_meta.sha256:
            conn.execute("DELETE FROM photo_ocr_jobs WHERE asset_id = ?", (asset_id,))
            conn.execute("UPDATE photo_details SET ocr_text = NULL WHERE asset_id = ?", (asset_id,))
            conn.execute("DELETE FROM asset_tags WHERE asset_id = ? AND source = 'ocr'", (asset_id,))
        thumb_path = plugin.generate_thumbnail(
            asset_input,
            self._settings.thumbs_dir,
            max_edge=self._settings.thumb_max_edge,
        )
        analysis = plugin.analyze_deep(asset_input, fast_meta, taxonomy_tree)

        if analysis.suggested_node_path not in node_cache:
            node_cache[analysis.suggested_node_path] = resolve_node_by_path(
                conn, analysis.suggested_node_path
            )
        primary_node_id = node_cache[analysis.suggested_node_path]

        captured_iso = (fast_meta.captured_at or asset_input.file_mtime).isoformat()
        now_iso = datetime.now(timezone.utc).isoformat()

        conn.execute(
            """
            INSERT INTO assets (
                id, source_id, media_type, file_name, extension,
                original_path, current_path, file_size, sha256, perceptual_hash,
                blur_score, width, height, duration_ms, page_count,
                captured_at, captured_tz, file_mtime, thumb_path,
                preview_status, analysis_status, triage_status, junk_reason,
                primary_node_id, primary_confidence, classification_reason,
                metadata_json, is_missing, updated_at
            ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?,
                ?, 0, ?
            )
            ON CONFLICT(id) DO UPDATE SET
                source_id = excluded.source_id,
                file_size = excluded.file_size,
                sha256 = excluded.sha256,
                perceptual_hash = excluded.perceptual_hash,
                width = excluded.width,
                height = excluded.height,
                duration_ms = excluded.duration_ms,
                captured_at = excluded.captured_at,
                file_mtime = excluded.file_mtime,
                thumb_path = excluded.thumb_path,
                preview_status = excluded.preview_status,
                analysis_status = excluded.analysis_status,
                triage_status = excluded.triage_status,
                junk_reason = excluded.junk_reason,
                primary_node_id = COALESCE(assets.primary_node_id, excluded.primary_node_id),
                primary_confidence = excluded.primary_confidence,
                classification_reason = excluded.classification_reason,
                metadata_json = excluded.metadata_json,
                is_missing = 0,
                updated_at = excluded.updated_at
            """,
            (
                asset_id,
                source_row["id"],
                plugin.media_type.value,
                asset_input.file_name,
                asset_input.extension,
                path_str,
                path_str,
                stat.st_size,
                fast_meta.sha256,
                fast_meta.perceptual_hash,
                fast_meta.blur_score,
                fast_meta.width,
                fast_meta.height,
                fast_meta.duration_ms,
                fast_meta.page_count,
                captured_iso,
                fast_meta.captured_tz,
                mtime_iso,
                str(thumb_path) if thumb_path else None,
                "ready" if thumb_path else "failed",
                "done" if is_video else "fast_done",
                fast_meta.triage_disposition.value,
                fast_meta.junk_reason,
                primary_node_id,
                analysis.classification_confidence,
                analysis.classification_reason,
                json.dumps(fast_meta.raw_metadata, ensure_ascii=False),
                now_iso,
            ),
        )

        if is_video or is_live_still:
            index_component(conn, asset_id, fast_meta.raw_metadata.get("live_content_identifier"))
        if is_video:
            sync_asset_fts(conn, asset_id)
            return asset_id, False

        df = fast_meta.detail_fields
        conn.execute(
            """
            INSERT INTO photo_details (
                asset_id, camera_make, camera_model, lens_model,
                iso, f_number, exposure_time, focal_length,
                latitude, longitude, altitude, country, province, city,
                location_source, is_screenshot, dominant_subject
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(asset_id) DO UPDATE SET
                camera_make = excluded.camera_make,
                camera_model = excluded.camera_model,
                lens_model = excluded.lens_model,
                iso = excluded.iso,
                f_number = excluded.f_number,
                exposure_time = excluded.exposure_time,
                focal_length = excluded.focal_length,
                latitude = excluded.latitude,
                longitude = excluded.longitude,
                altitude = excluded.altitude,
                country = excluded.country,
                province = excluded.province,
                city = excluded.city,
                location_source = excluded.location_source,
                is_screenshot = excluded.is_screenshot,
                dominant_subject = excluded.dominant_subject
            """,
            (
                asset_id,
                df.get("camera_make"),
                df.get("camera_model"),
                df.get("lens_model"),
                df.get("iso"),
                df.get("f_number"),
                df.get("exposure_time"),
                df.get("focal_length"),
                df.get("latitude"),
                df.get("longitude"),
                df.get("altitude"),
                df.get("country"),
                df.get("province"),
                df.get("city"),
                df.get("location_source"),
                int(df.get("is_screenshot", 0)),
                analysis.dominant_subject.value,
            ),
        )

        for tag in analysis.tags:
            conn.execute(
                """
                INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (uuid.uuid4().hex, asset_id, tag.dimension, tag.value, tag.confidence, tag.source),
            )

        sync_asset_fts(conn, asset_id)
        return asset_id, False

    def _create_inherited_folder_albums(
        self,
        conn: sqlite3.Connection,
        folder_groups: dict[Path, list[str]],
    ) -> None:
        """Create inherited folder albums for meaningful non-generic source subfolders."""
        paired_movies = {row["video_id"] for row in conn.execute("SELECT video_id FROM live_photo_pairs")}
        row_cnt = conn.execute("SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0").fetchone()
        total_assets = int(row_cnt["c"]) if row_cnt else 0
        min_items = 2 if total_assets <= 20 else 8
        for folder_path, asset_ids in folder_groups.items():
            asset_ids = [asset_id for asset_id in asset_ids if asset_id not in paired_movies]
            if len(asset_ids) < min_items:
                continue
            title = folder_path.name.strip()
            if not title or title.lower() in {
                "dcim",
                "camera",
                "images",
                "pictures",
                "photos",
                "screenshots",
                "新建文件夹",
                "微信图片",
            }:
                continue
            existing = conn.execute(
                "SELECT id FROM albums WHERE title = ? AND album_type = 'folder_inherited'",
                (title,),
            ).fetchone()
            album_id = existing["id"] if existing else uuid.uuid4().hex
            if existing is None:
                stats = conn.execute(
                    f"""
                    SELECT MIN(captured_at) AS min_t, MAX(captured_at) AS max_t
                    FROM assets WHERE id IN ({','.join('?' for _ in asset_ids)})
                    """,
                    asset_ids,
                ).fetchone()
                conn.execute(
                    """
                    INSERT INTO albums (
                        id, title, album_type, physical_folder_name,
                        cover_asset_id, start_at, end_at, description
                    ) VALUES (?, ?, 'folder_inherited', ?, ?, ?, ?, ?)
                    """,
                    (
                        album_id,
                        title,
                        title,
                        asset_ids[0],
                        stats["min_t"] if stats else None,
                        stats["max_t"] if stats else None,
                        f"继承自原文件夹：{folder_path}",
                    ),
                )
            for idx, aid in enumerate(asset_ids):
                conn.execute(
                    """
                    INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
                    VALUES (?, ?, ?, 'folder_import')
                    """,
                    (album_id, aid, idx),
                )
                sync_asset_fts(conn, aid)
