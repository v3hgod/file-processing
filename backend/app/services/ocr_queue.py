"""Persistent, low-priority OCR jobs with a bounded cache of decoded inputs."""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
import uuid
from collections import OrderedDict
from dataclasses import asdict
from pathlib import Path

from PIL import Image

from app.db.fts_sync import sync_asset_fts
from app.db.session import create_connection
from app.plugins.photo.inference_image import inference_image
from app.plugins.photo.ocr_engine import OcrEngine, OcrResult
from app.plugins.photo.subject_judge import receipt_keyword
from app.services.events import event_bus
from app.services.photo_version import indexed_file_version, unlocked_photo
from app.services.taxonomy_service import resolve_node_by_path

logger = logging.getLogger(__name__)


def ocr_counts(conn: sqlite3.Connection) -> dict[str, int]:
    counts = dict(conn.execute("SELECT status, COUNT(*) FROM photo_ocr_jobs GROUP BY status").fetchall())
    return {f"ocr_{status}": counts.get(status, 0) for status in ("pending", "ready", "failed")}


class PhotoOcrQueue:
    def __init__(self, db_path: Path, engine: OcrEngine) -> None:
        self._db_path = db_path
        self._engine = engine
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._cache_lock = threading.Lock()
        self._images: OrderedDict[str, Image.Image] = OrderedDict()
        self._worker = threading.Thread(target=self._run, name="photo-ocr", daemon=True)

    def start(self) -> None:
        self._worker.start()
        self._wake.set()

    def shutdown(self) -> None:
        self._stop.set()
        self._wake.set()
        self._worker.join(timeout=2)

    def enqueue(
        self,
        conn: sqlite3.Connection,
        row: sqlite3.Row,
        version: tuple[int, int],
        image: Image.Image | None,
    ) -> None:
        generation = uuid.uuid4().hex
        conn.execute(
            """
            INSERT INTO photo_ocr_jobs(asset_id, generation, file_mtime_ns, file_size, sha256, status)
            VALUES (?, ?, ?, ?, ?, 'pending')
            ON CONFLICT(asset_id) DO UPDATE SET generation = excluded.generation,
              file_mtime_ns = excluded.file_mtime_ns, file_size = excluded.file_size,
              sha256 = excluded.sha256, status = 'pending', error = NULL,
              boxes_json = CASE WHEN photo_ocr_jobs.sha256 IS excluded.sha256
                THEN photo_ocr_jobs.boxes_json END
            """,
            (row["id"], generation, *version, row["sha256"]),
        )
        if image is not None:
            thumbnail = inference_image(image, 1280)
            with self._cache_lock:
                self._images[generation] = thumbnail
                while len(self._images) > 4:
                    self._images.popitem(last=False)

    def notify(self) -> None:
        self._wake.set()

    def retry(self, conn: sqlite3.Connection) -> int:
        cursor = conn.execute(
            """
            UPDATE photo_ocr_jobs SET status = 'pending', error = NULL
            WHERE status = 'failed' AND EXISTS (
                SELECT 1 FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
                WHERE a.id = photo_ocr_jobs.asset_id AND a.is_missing = 0
                    AND a.is_locked = 0 AND COALESCE(ms.is_locked, 0) = 0
            )
            """
        )
        conn.commit()
        self.notify()
        return cursor.rowcount

    def _run(self) -> None:
        conn = create_connection(self._db_path)
        try:
            while not self._stop.is_set():
                self._wake.wait(timeout=3)
                self._wake.clear()
                completed = 0
                try:
                    while not self._stop.is_set():
                        job = conn.execute(
                            """
                            SELECT q.* FROM photo_ocr_jobs q JOIN assets a ON a.id = q.asset_id
                            JOIN photo_details pd ON pd.asset_id = a.id
                            LEFT JOIN media_sources ms ON ms.id = a.source_id
                            WHERE q.status = 'pending' AND a.is_missing = 0 AND a.is_locked = 0
                                AND COALESCE(ms.is_locked, 0) = 0
                            ORDER BY q.rowid LIMIT 1
                            """
                        ).fetchone()
                        if job is None:
                            break
                        self._process(conn, job)
                        completed += 1
                        if completed % 8 == 0:
                            event_bus.publish_sync("analysis.ocr_progress", ocr_counts(conn))
                except Exception:
                    conn.rollback()
                    logger.exception("OCR queue failed; pending work will be retried")
                if completed and not self._stop.is_set():
                    event_bus.publish_sync("analysis.ocr_progress", ocr_counts(conn))
                    event_bus.publish_sync("taxonomy.updated", {"reason": "ocr_completed"})
        finally:
            conn.close()

    def _process(self, conn: sqlite3.Connection, job: sqlite3.Row) -> None:
        asset_id = job["asset_id"]
        generation = job["generation"]
        version = (job["file_mtime_ns"], job["file_size"])
        asset = unlocked_photo(conn, asset_id)
        if asset is None:
            return

        error = None
        result = None
        try:
            if asset["sha256"] != job["sha256"] or indexed_file_version(asset) != version:
                raise ValueError("照片文件已变化，请重新扫描后识别")
            path = Path(asset["current_path"])
            with self._cache_lock:
                image = self._images.pop(generation, None)
            if isinstance(self._engine, OcrEngine):
                result = self._engine.recognize(image if image is not None else path)
            else:
                result = OcrResult(self._engine.extract_text(path), [])
        except Exception as exc:
            error = str(exc)
        if self._stop.is_set():
            return

        conn.execute("BEGIN IMMEDIATE")
        with conn:
            current = unlocked_photo(conn, asset_id)
            if current is None:
                return
            error = error or (
                "照片文件已变化，请重新扫描后识别"
                if current["sha256"] != job["sha256"] or indexed_file_version(current) != version
                else None
            )
            if error is not None:
                conn.execute(
                    "UPDATE photo_ocr_jobs SET status = 'failed', error = ? WHERE asset_id = ? AND generation = ?",
                    (error, asset_id, generation),
                )
                return
            assert result is not None
            boxes = (
                json.dumps([asdict(line) for line in result.lines], ensure_ascii=False)
                if result.text is not None else None
            )
            updated = conn.execute(
                """
                UPDATE photo_ocr_jobs SET status = 'ready', boxes_json = COALESCE(?, boxes_json), error = NULL
                WHERE asset_id = ? AND generation = ?
                """,
                (boxes, asset_id, generation),
            )
            if not updated.rowcount:
                return
            if result.text is not None:
                conn.execute("UPDATE photo_details SET ocr_text = ? WHERE asset_id = ?", (result.text, asset_id))
            keyword = receipt_keyword(result.text)
            if keyword and not current["face_count"] and current["triage_status"] == "normal":
                self._apply_receipt(conn, current, keyword)
            sync_asset_fts(conn, asset_id)

    @staticmethod
    def _apply_receipt(conn: sqlite3.Connection, asset: sqlite3.Row, keyword: str) -> None:
        if not (asset["classification_reason"] or "").startswith("用户"):
            node = resolve_node_by_path(conn, ("照片", "生活", "截图与票据"))
            conn.execute(
                """
                UPDATE assets SET triage_status = 'junk_suspected', junk_reason = 'receipt',
                    primary_node_id = COALESCE(?, primary_node_id), primary_confidence = 0.84,
                    classification_reason = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id = ?
                """,
                (node, f"OCR 识别到票据/订单关键词「{keyword}」", asset["id"]),
            )
            conn.execute("UPDATE photo_details SET dominant_subject = 'life' WHERE asset_id = ?", (asset["id"],))
        conn.execute(
            """
            INSERT OR IGNORE INTO asset_tags(id, asset_id, dimension, tag_value, confidence, source)
            VALUES (?, ?, 'life', '票据截图', 1, 'ocr')
            """,
            (uuid.uuid4().hex, asset["id"]),
        )
