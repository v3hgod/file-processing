"""Stage-2 asynchronous GPU/CPU AI pipeline (InsightFace + Chinese-CLIP + RapidOCR + VLM)."""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from app.config.settings import Settings
from app.db.fts_sync import sync_asset_fts
from app.db.session import create_connection
from app.plugins.base import FastMetadataResult, TagCandidate, TriageDisposition
from app.plugins.photo.clip_engine import DEFAULT_CLIP_MODEL, ClipEngine
from app.plugins.photo.face_engine import (
    FaceEngine,
    assign_face_to_person,
    recluster_people_faces,
)
from app.plugins.photo.ocr_engine import OcrEngine
from app.plugins.photo.inference_image import inference_image
from app.plugins.photo.subject_judge import resolve_dominant_subject
from app.plugins.photo.vlm_optional import refine_with_vlm
from app.services.events import event_bus
from app.services.ocr_queue import PhotoOcrQueue, ocr_counts
from app.services.photo_version import indexed_file_version, unlocked_photo
from app.services.taxonomy_service import build_taxonomy_tree, ensure_node_by_path
from app.services.vector_search import VectorSearchIndex


def _fast_metadata(row: sqlite3.Row) -> FastMetadataResult:
    return FastMetadataResult(
        sha256=row["sha256"] or "",
        perceptual_hash=row["perceptual_hash"],
        blur_score=row["blur_score"],
        width=row["width"],
        height=row["height"],
        triage_disposition=TriageDisposition(row["triage_status"])
        if row["triage_status"] in {"normal", "junk_suspected"}
        else TriageDisposition.NORMAL,
        junk_reason=row["junk_reason"],
        detail_fields={
            "camera_model": row["camera_model"],
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "province": row["province"],
            "city": row["city"],
        },
    )


@dataclass(slots=True)
class AiProgress:
    is_running: bool = False
    total: int = 0
    processed: int = 0
    failed: int = 0
    skipped: int = 0
    current_file: str = ""
    last_error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "is_running": self.is_running,
            "total": self.total,
            "processed": self.processed,
            "failed": self.failed,
            "skipped": self.skipped,
            "current_file": self.current_file,
            "last_error": self.last_error,
        }


class AiPipelineManager:
    """Runs deep Stage-2 analysis (faces, CLIP vectors, OCR, subject weight) without blocking UI."""

    def __init__(
        self,
        settings: Settings,
        *,
        face_engine: FaceEngine,
        clip_engine: ClipEngine,
        ocr_engine: OcrEngine,
        vector_index: VectorSearchIndex,
    ) -> None:
        self._settings = settings
        self.face_engine = face_engine
        self.clip_engine = clip_engine
        self.ocr_engine = ocr_engine
        self.vector_index = vector_index
        self.ocr_queue = PhotoOcrQueue(settings.db_path, ocr_engine)
        self._stop = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ai-stage2")
        self._lock = threading.RLock()
        self._progress = AiProgress()

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            progress = self._progress.to_dict()
        return {
            "progress": progress,
            "engines": {
                "face": self.face_engine.status(),
                "clip": self.clip_engine.status(),
                "ocr": self.ocr_engine.status(),
            },
        }

    def start_analyze_pending(
        self,
        asset_ids: list[str] | None = None,
        force: bool = False,
        scope_type: str = "all",
        scope_id: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if self._progress.is_running:
                return self._progress.to_dict()
            self._progress = AiProgress(is_running=True)
            snapshot = self._progress.to_dict()
        self._executor.submit(self._run_job, asset_ids, force, scope_type, scope_id)
        return snapshot

    def shutdown(self) -> None:
        self._stop.set()
        self._executor.shutdown(wait=False, cancel_futures=True)
        self.ocr_queue.shutdown()

    def _run_job(
        self,
        asset_ids: list[str] | None,
        force: bool,
        scope_type: str = "all",
        scope_id: str | None = None,
    ) -> None:
        conn = create_connection(self._settings.db_path)
        try:
            taxonomy_tree = build_taxonomy_tree(conn, media_type="photo")
            vlm_row = conn.execute(
                "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
            ).fetchone()
            vlm_config = json.loads(vlm_row["value_json"]) if vlm_row else None

            if asset_ids:
                ph = ",".join("?" for _ in asset_ids)
                rows = conn.execute(
                    f"""
                    SELECT a.*, pd.latitude, pd.longitude, pd.province, pd.city, pd.camera_model, pd.ocr_text
                    FROM assets a
                    LEFT JOIN photo_details pd ON pd.asset_id = a.id
                    LEFT JOIN media_sources ms ON ms.id = a.source_id
                    WHERE a.id IN ({ph}) AND a.is_missing = 0 AND a.media_type = 'photo'
                      AND COALESCE(a.is_locked, 0) = 0 AND COALESCE(ms.is_locked, 0) = 0
                    """,
                    asset_ids,
                ).fetchall()
            else:
                status_filter = "IN ('pending', 'fast_done', 'done', 'failed')" if force else "IN ('pending', 'fast_done', 'failed')"
                extra_joins = ""
                extra_where = ""
                scope_params: list[Any] = []
                if scope_type == "source" and scope_id:
                    extra_where = " AND a.source_id = ?"
                    scope_params.append(scope_id)
                elif scope_type == "album" and scope_id:
                    extra_joins = " JOIN album_assets sa ON sa.asset_id = a.id"
                    extra_where = " AND sa.album_id = ?"
                    scope_params.append(scope_id)
                elif scope_type == "node" and scope_id:
                    from app.services.taxonomy_service import get_descendant_ids

                    desc = get_descendant_ids(conn, scope_id)
                    ph_n = ",".join("?" for _ in desc)
                    extra_where = f" AND a.primary_node_id IN ({ph_n})"
                    scope_params.extend(desc)

                rows = conn.execute(
                    f"""
                    SELECT a.*, pd.latitude, pd.longitude, pd.province, pd.city, pd.camera_model, pd.ocr_text
                    FROM assets a
                    LEFT JOIN photo_details pd ON pd.asset_id = a.id
                    LEFT JOIN media_sources ms ON ms.id = a.source_id
                    {extra_joins}
                    WHERE a.media_type = 'photo' AND a.is_missing = 0
                      AND COALESCE(a.is_locked, 0) = 0 AND COALESCE(ms.is_locked, 0) = 0
                      AND a.analysis_status {status_filter}
                      {extra_where}
                    ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC
                    """,
                    scope_params,
                ).fetchall()

            with self._lock:
                self._progress.total = len(rows)
            event_bus.publish_sync("analysis.stage2_progress", self._progress.to_dict())

            node_cache: dict[tuple[str, ...], str | None] = {}
            candidate_paths = [
                f"{cat['name']}/{sub['name']}"
                for root in taxonomy_tree
                for cat in root.get("children", [])
                for sub in cat.get("children", [])
            ]

            batched_clip = isinstance(self.clip_engine, ClipEngine)
            clip_available = batched_clip and bool(rows) and self.clip_engine.ensure_loaded()
            for offset in range(0, len(rows), 4):
                if self._stop.is_set():
                    break
                chunk = rows[offset : offset + 4]
                decoded = {}
                errors = {}
                for row in chunk:
                    version = indexed_file_version(row)
                    if version is None:
                        continue
                    try:
                        image = inference_image(Path(row["current_path"]), 2400)
                        decoded[row["id"]] = (version, image)
                    except Exception as exc:
                        errors[row["id"]] = (version, exc)

                vectors = self.clip_engine.encode_images([image for _, image in decoded.values()]) if clip_available else ()
                embeddings = dict(zip(decoded, vectors))
                for row in chunk:
                    if self._stop.is_set():
                        break
                    asset_id = row["id"]
                    with self._lock:
                        self._progress.current_file = row["file_name"]
                    work = decoded.get(asset_id)
                    failure = errors.get(asset_id)
                    try:
                        if failure is not None:
                            raise failure[1]
                        stored = bool(work and self.analyze_single_row(
                            conn=conn,
                            row=row,
                            version=work[0],
                            image=work[1],
                            clip_vec=embeddings.get(asset_id) if batched_clip
                                else self.clip_engine.encode_image(Path(row["current_path"])),
                            taxonomy_tree=taxonomy_tree,
                            node_cache=node_cache,
                            vlm_config=vlm_config,
                            candidate_paths=candidate_paths,
                        ))
                        with self._lock:
                            if stored:
                                self._progress.processed += 1
                            else:
                                self._progress.skipped += 1
                    except Exception as exc:
                        conn.rollback()
                        node_cache.clear()
                        version = work[0] if work else failure[0] if failure else None
                        conn.execute("BEGIN IMMEDIATE")
                        with conn:
                            current = unlocked_photo(conn, asset_id)
                            if current is not None and current["sha256"] == row["sha256"] and indexed_file_version(current) == version:
                                conn.execute(
                                    "UPDATE assets SET analysis_status = 'failed', analysis_error = ? WHERE id = ?",
                                    (str(exc), asset_id),
                                )
                        with self._lock:
                            self._progress.failed += 1
                            self._progress.last_error = f"{row['file_name']}: {exc}"
                with self._lock:
                    snap = self._progress.to_dict()
                event_bus.publish_sync("analysis.stage2_progress", snap)
                event_bus.publish_sync("analysis.ocr_progress", ocr_counts(conn))

            if self._progress.processed > 0 and not self._stop.is_set():
                recluster_people_faces(conn)
        finally:
            conn.close()
            with self._lock:
                self._progress.is_running = False
                self._progress.current_file = ""
                final_snap = self._progress.to_dict()
            event_bus.publish_sync("analysis.stage2_progress", final_snap)
            event_bus.publish_sync("taxonomy.updated", {"reason": "stage2_ai_completed"})

    def analyze_single_row(
        self,
        *,
        conn: sqlite3.Connection,
        row: sqlite3.Row,
        version: tuple[int, int],
        image: Image.Image,
        clip_vec: list[float] | None,
        taxonomy_tree: list[dict[str, Any]],
        node_cache: dict[tuple[str, ...], str | None],
        vlm_config: dict[str, Any] | None = None,
        candidate_paths: list[str] | None = None,
    ) -> bool:
        """Compute face/CLIP classification, then enqueue OCR in the same commit."""
        fpath = Path(row["current_path"])
        asset_id = row["id"]
        face_input = image if isinstance(self.face_engine, FaceEngine) else fpath
        faces = self.face_engine.detect_and_embed(face_input)
        face_inference_ok = not self.face_engine.status().get("last_error")
        clip_scores = self.clip_engine.score_taxonomy_prompts(clip_vec, taxonomy_tree) if clip_vec is not None else {}

        # Optional network inference must finish before taking the database write lock.
        vlm_res = None
        if vlm_config and vlm_config.get("enabled"):
            decision = resolve_dominant_subject(
                fast_meta=_fast_metadata(row), faces=faces, clip_scores=clip_scores,
                ocr_text=row["ocr_text"],
            )
            if (decision.confidence < 0.86 or vlm_config.get("analysis_mode") == "all") and indexed_file_version(row) == version:
                vlm_res = refine_with_vlm(
                    image_path=fpath, vlm_config=vlm_config, candidate_categories=candidate_paths or [],
                )

        if self._stop.is_set():
            return False
        conn.execute("BEGIN IMMEDIATE")
        current = unlocked_photo(conn, asset_id)
        if current is None or current["sha256"] != row["sha256"] or indexed_file_version(current) != version:
            conn.rollback()
            return False
        row = current

        old_face_ids = [
            r["id"]
            for r in conn.execute("SELECT id FROM asset_faces WHERE asset_id = ?", (asset_id,)).fetchall()
        ]
        if face_inference_ok:
            conn.execute("DELETE FROM asset_faces WHERE asset_id = ?", (asset_id,))
        matched_labels: list[str] = []
        seen_person_ids: set[str] = set()
        img_w = int(row["width"] or 0)
        img_h = int(row["height"] or 0)
        is_collage = img_w > 0 and img_h > 0 and (img_h / img_w >= 2.0 or img_w / img_h >= 2.2)
        for face in faces:
            face_id = uuid.uuid4().hex
            person_id, person_label, sim = assign_face_to_person(
                conn,
                face_id=face_id,
                embedding=face.embedding,
                exclude_person_ids=None if is_collage else seen_person_ids,
            )
            seen_person_ids.add(person_id)
            crop_path = self.face_engine.save_face_crop(face_input, face, face_id)
            if old_face_ids:
                ph_old = ",".join("?" for _ in old_face_ids)
                conn.execute(
                    f"UPDATE people SET cover_face_id = ? WHERE id = ? AND cover_face_id IN ({ph_old})",
                    [face_id, person_id, *old_face_ids],
                )
            emb_blob = np.asarray(face.embedding, dtype=np.float32).tobytes()
            conn.execute(
                """
                INSERT INTO asset_faces (
                    id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h,
                    det_score, face_area_ratio, embedding_blob, cluster_confidence, thumb_crop_path
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    face_id,
                    asset_id,
                    person_id,
                    face.bbox_x,
                    face.bbox_y,
                    face.bbox_w,
                    face.bbox_h,
                    face.det_score,
                    face.area_ratio,
                    emb_blob,
                    sim,
                    str(crop_path) if crop_path else None,
                ),
            )
            matched_labels.append(person_label)

        if clip_vec is not None:
            vec_blob = np.asarray(clip_vec, dtype=np.float32).tobytes()
            conn.execute(
                """
                INSERT INTO asset_embeddings (asset_id, model_name, dim, vector_blob)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    model_name = excluded.model_name,
                    dim = excluded.dim,
                    vector_blob = excluded.vector_blob,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                """,
                (asset_id, DEFAULT_CLIP_MODEL, len(clip_vec), vec_blob),
            )

        # 4. Dominant subject conflict resolution
        decision = resolve_dominant_subject(
            fast_meta=_fast_metadata(row),
            faces=faces,
            clip_scores=clip_scores,
            ocr_text=row["ocr_text"],
            matched_people_labels=matched_labels,
        )

        if vlm_res and vlm_res.get("category") and vlm_res.get("subcategory"):
            allowed_roots = {"人像", "地点", "风景", "生活"}
            cat_name = str(vlm_res["category"]).strip()
            sub_name = str(vlm_res["subcategory"]).strip()[:16]
            if cat_name in allowed_roots and sub_name:
                vlm_path = ("照片", cat_name, sub_name)
                if ensure_node_by_path(conn, vlm_path):
                    decision.suggested_node_path = vlm_path
                    decision.reason = str(vlm_res.get("reason") or decision.reason)
                    decision.confidence = 0.90
                    scene_tag = str(vlm_res.get("scene_tag") or "").strip()
                    if scene_tag:
                        decision.tags.append(
                            TagCandidate(dimension="scene", value=scene_tag, confidence=0.9, source="vlm")
                        )
                    for extra_tag in (vlm_res.get("tags") or [])[:4]:
                        t_str = str(extra_tag).strip()
                        if t_str:
                            decision.tags.append(
                                TagCandidate(dimension="semantic", value=t_str, confidence=0.88, source="vlm")
                            )
                    if vlm_res.get("is_junk") is True:
                        decision.is_receipt_junk = True


        if decision.suggested_node_path not in node_cache:
            node_cache[decision.suggested_node_path] = ensure_node_by_path(
                conn, decision.suggested_node_path
            )
        suggested_node_id = node_cache[decision.suggested_node_path]

        # Preserve manual user assignment; only update auto classification if not manually pinned
        is_manual = (row["classification_reason"] or "").startswith("用户")
        new_triage = (
            "junk_suspected"
            if decision.is_receipt_junk and row["triage_status"] == "normal"
            else row["triage_status"]
        )
        new_junk_reason = "receipt" if decision.is_receipt_junk else row["junk_reason"]

        if is_manual:
            conn.execute(
                """
                UPDATE assets
                SET analysis_status = 'done',
                    analysis_error = NULL,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id = ?
                """,
                (asset_id,),
            )
        else:
            conn.execute(
                """
                UPDATE assets
                SET primary_node_id = COALESCE(?, primary_node_id),
                    primary_confidence = ?,
                    classification_reason = ?,
                    triage_status = ?,
                    junk_reason = ?,
                    analysis_status = 'done',
                    analysis_error = NULL,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id = ?
                """,
                (
                    suggested_node_id,
                    decision.confidence,
                    decision.reason,
                    new_triage,
                    new_junk_reason,
                    asset_id,
                ),
            )

        conn.execute(
            """
            UPDATE photo_details
            SET has_faces = ?,
                face_count = ?,
                dominant_subject = ?
            WHERE asset_id = ?
            """,
            (
                int(bool(faces) if face_inference_ok else bool(row["face_count"])),
                len(faces) if face_inference_ok else row["face_count"],
                decision.dominant_subject.value,
                asset_id,
            ),
        )

        for tag in decision.tags:
            conn.execute(
                """
                INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (uuid.uuid4().hex, asset_id, tag.dimension, tag.value, tag.confidence, tag.source),
            )

        if self._stop.is_set() or indexed_file_version(row) != version:
            conn.rollback()
            node_cache.clear()
            return False
        self.ocr_queue.enqueue(conn, row, version, image)
        sync_asset_fts(conn, asset_id)
        conn.commit()
        if clip_vec is not None:
            self.vector_index.upsert_vector(asset_id, clip_vec)
        self.ocr_queue.notify()
        return True
