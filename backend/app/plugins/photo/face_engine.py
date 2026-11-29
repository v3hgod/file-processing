"""InsightFace face detection, thumbnail cropping, and incremental cosine clustering."""

from __future__ import annotations

import logging
import sqlite3
import threading
import uuid
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

from app.plugins.base import FaceDetectionResult

logger = logging.getLogger(__name__)


class FaceEngine:
    """Lazy-loaded InsightFace wrapper supporting CUDA (RTX 4060) with CPU fallback."""

    def __init__(self, models_dir: Path, faces_dir: Path) -> None:
        self._models_dir = models_dir / "insightface"
        self._faces_dir = faces_dir
        self._lock = threading.Lock()
        self._app: Any = None
        self._provider: str = "uninitialized"
        self._last_error: str | None = None

    def status(self) -> dict[str, Any]:
        return {
            "loaded": self._app is not None,
            "provider": self._provider,
            "last_error": self._last_error,
            "models_dir": str(self._models_dir),
        }

    def ensure_loaded(self) -> bool:
        if self._app is not None:
            return True
        with self._lock:
            if self._app is not None:
                return True
            try:
                import onnxruntime as ort
                from insightface.app import FaceAnalysis

                self._models_dir.mkdir(parents=True, exist_ok=True)
                avail = ort.get_available_providers()
                providers = (
                    ["CUDAExecutionProvider", "CPUExecutionProvider"]
                    if "CUDAExecutionProvider" in avail
                    else ["CPUExecutionProvider"]
                )
                app = FaceAnalysis(
                    name="buffalo_l",
                    root=str(self._models_dir),
                    providers=providers,
                )
                ctx_id = 0 if "CUDAExecutionProvider" in providers else -1
                app.prepare(ctx_id=ctx_id, det_size=(640, 640))
                self._app = app
                self._provider = providers[0]
                self._last_error = None
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("InsightFace unavailable: %s", exc)
                return False

    def detect_and_embed(self, image_path: Path) -> list[FaceDetectionResult]:
        if not self.ensure_loaded():
            return []

        with Image.open(image_path) as raw:
            img = ImageOps.exif_transpose(raw)
            if img.mode != "RGB":
                img = img.convert("RGB")
            orig_w, orig_h = img.size
            # Downscale ultra-large images for fast detection while normalizing bboxes
            img.thumbnail((1600, 1600), Image.Resampling.BILINEAR)
            det_w, det_h = img.size
            rgb = np.asarray(img, dtype=np.uint8)
            bgr = rgb[:, :, ::-1].copy()

        faces = self._app.get(bgr)
        results: list[FaceDetectionResult] = []
        for f in faces:
            score = float(getattr(f, "det_score", 0.0))
            if score < 0.50:
                continue
            bbox = f.bbox  # [x1, y1, x2, y2] in det_w x det_h coordinates
            x1 = max(0.0, min(1.0, float(bbox[0]) / max(1, det_w)))
            y1 = max(0.0, min(1.0, float(bbox[1]) / max(1, det_h)))
            x2 = max(0.0, min(1.0, float(bbox[2]) / max(1, det_w)))
            y2 = max(0.0, min(1.0, float(bbox[3]) / max(1, det_h)))
            w = max(0.0, x2 - x1)
            h = max(0.0, y2 - y1)
            emb = getattr(f, "normed_embedding", None)
            if emb is None:
                raw_emb = getattr(f, "embedding", None)
                if raw_emb is None:
                    continue
                norm = float(np.linalg.norm(raw_emb))
                emb = raw_emb / norm if norm > 0 else raw_emb
            results.append(
                FaceDetectionResult(
                    bbox_x=round(x1, 5),
                    bbox_y=round(y1, 5),
                    bbox_w=round(w, 5),
                    bbox_h=round(h, 5),
                    det_score=round(score, 4),
                    embedding=[float(v) for v in emb],
                )
            )
        return results

    def save_face_crop(
        self,
        image_path: Path,
        face: FaceDetectionResult,
        face_id: str,
    ) -> Path | None:
        self._faces_dir.mkdir(parents=True, exist_ok=True)
        out_path = self._faces_dir / f"{face_id}.webp"
        if out_path.exists():
            return out_path
        try:
            with Image.open(image_path) as raw:
                img = ImageOps.exif_transpose(raw)
                if img.mode != "RGB":
                    img = img.convert("RGB")
                w, h = img.size
                pad_x = face.bbox_w * 0.25
                pad_y = face.bbox_h * 0.25
                left = max(0, int((face.bbox_x - pad_x) * w))
                top = max(0, int((face.bbox_y - pad_y) * h))
                right = min(w, int((face.bbox_x + face.bbox_w + pad_x) * w))
                bottom = min(h, int((face.bbox_y + face.bbox_h + pad_y) * h))
                if right <= left or bottom <= top:
                    return None
                crop = img.crop((left, top, right, bottom))
                crop.thumbnail((192, 192), Image.Resampling.LANCZOS)
                crop.save(out_path, format="WEBP", quality=85)
            return out_path
        except Exception:
            return None


def assign_face_to_person(
    conn: sqlite3.Connection,
    *,
    face_id: str,
    embedding: list[float],
    similarity_threshold: float = 0.44,
) -> tuple[str, str, float]:
    """Match a 512-d face embedding against existing clusters or create a new person."""
    vec = np.asarray(embedding, dtype=np.float32)
    norm = float(np.linalg.norm(vec))
    if norm > 0:
        vec = vec / norm

    rows = conn.execute(
        """
        SELECT af.person_id, af.embedding_blob, COALESCE(p.name, p.display_label) AS label
        FROM asset_faces af
        JOIN people p ON p.id = af.person_id
        WHERE p.merged_into_id IS NULL AND af.person_id IS NOT NULL
        """
    ).fetchall()

    best_person_id: str | None = None
    best_label: str = ""
    best_sim: float = -1.0

    # Compute mean vector per person for stable cluster centroid matching
    grouped: dict[str, tuple[str, list[np.ndarray]]] = {}
    for row in rows:
        pid = row["person_id"]
        emb = np.frombuffer(row["embedding_blob"], dtype=np.float32)
        if emb.shape != vec.shape:
            continue
        if pid not in grouped:
            grouped[pid] = (row["label"], [])
        grouped[pid][1].append(emb)

    for pid, (label, vecs) in grouped.items():
        centroid = np.mean(np.stack(vecs, axis=0), axis=0)
        c_norm = float(np.linalg.norm(centroid))
        if c_norm > 0:
            centroid = centroid / c_norm
        sim = float(np.dot(vec, centroid))
        if sim > best_sim:
            best_sim = sim
            best_person_id = pid
            best_label = label

    if best_person_id is not None and best_sim >= similarity_threshold:
        return best_person_id, best_label, round(best_sim, 4)

    count_row = conn.execute("SELECT COUNT(*) AS cnt FROM people").fetchone()
    next_num = (count_row["cnt"] if count_row else 0) + 1
    person_id = uuid.uuid4().hex[:16]
    display_label = f"未命名人物 #{next_num}"
    conn.execute(
        """
        INSERT INTO people (id, name, display_label, cover_face_id)
        VALUES (?, NULL, ?, ?)
        """,
        (person_id, display_label, face_id),
    )
    return person_id, display_label, 1.0
