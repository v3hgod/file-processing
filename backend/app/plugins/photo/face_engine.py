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
                import ctypes
                import onnxruntime as ort
                from insightface.app import FaceAnalysis

                self._models_dir.mkdir(parents=True, exist_ok=True)
                avail = ort.get_available_providers()
                cuda_usable = False
                if "CUDAExecutionProvider" in avail:
                    try:
                        ctypes.WinDLL("cublasLt64_13.dll")
                        cuda_usable = True
                    except OSError:
                        cuda_usable = False
                providers = (
                    ["CUDAExecutionProvider", "CPUExecutionProvider"]
                    if cuda_usable
                    else ["CPUExecutionProvider"]
                )
                app = FaceAnalysis(
                    name="buffalo_l",
                    root=str(self._models_dir),
                    allowed_modules=["detection", "recognition"],
                    providers=providers,
                )
                ctx_id = 0 if cuda_usable else -1
                app.prepare(ctx_id=ctx_id, det_thresh=0.40, det_size=(640, 640))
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

        try:
            faces = self._app.get(bgr)
        except Exception as exc:
            self._last_error = f"{type(exc).__name__}: {exc}"
            logger.warning("Face detection skipped on %s: %s", image_path.name, exc)
            return []

        results: list[FaceDetectionResult] = []
        for f in faces or []:
            score = float(getattr(f, "det_score", 0.0))
            bbox = f.bbox  # [x1, y1, x2, y2] in det_w x det_h coordinates
            x1 = max(0.0, min(1.0, float(bbox[0]) / max(1, det_w)))
            y1 = max(0.0, min(1.0, float(bbox[1]) / max(1, det_h)))
            x2 = max(0.0, min(1.0, float(bbox[2]) / max(1, det_w)))
            y2 = max(0.0, min(1.0, float(bbox[3]) / max(1, det_h)))
            w = max(0.0, x2 - x1)
            h = max(0.0, y2 - y1)
            area = w * h
            if area < 0.0018 and score < 0.72:
                continue
            if score < (0.40 if area >= 0.06 else 0.50):
                continue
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
    exclude_person_ids: set[str] | None = None,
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
        if exclude_person_ids and pid in exclude_person_ids:
            continue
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


def _load_active_person_clusters(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    """Load unmerged people clusters with normalized face embeddings and asset sets."""
    p_rows = conn.execute(
        """
        SELECT p.id, p.name, p.display_label, p.cover_face_id, p.is_hidden
        FROM people p
        WHERE p.merged_into_id IS NULL
        """
    ).fetchall()
    clusters: dict[str, dict[str, Any]] = {}
    for r in p_rows:
        clusters[r["id"]] = {
            "id": r["id"],
            "name": r["name"],
            "display_label": r["display_label"],
            "cover_face_id": r["cover_face_id"],
            "is_hidden": int(r["is_hidden"] or 0),
            "vecs": [],
            "assets": set(),
            "centroid": None,
        }

    f_rows = conn.execute(
        """
        SELECT person_id, asset_id, embedding_blob
        FROM asset_faces
        WHERE person_id IS NOT NULL
        """
    ).fetchall()
    for fr in f_rows:
        cl = clusters.get(fr["person_id"])
        if cl is None or not fr["embedding_blob"]:
            continue
        v = np.frombuffer(fr["embedding_blob"], dtype=np.float32)
        n = float(np.linalg.norm(v))
        if n > 0:
            cl["vecs"].append(v / n)
        cl["assets"].add(fr["asset_id"])

    active: dict[str, dict[str, Any]] = {}
    for pid, cl in clusters.items():
        if not cl["vecs"]:
            continue
        m = np.mean(np.stack(cl["vecs"], axis=0), axis=0)
        n = float(np.linalg.norm(m))
        if n > 0:
            cl["centroid"] = m / n
            active[pid] = cl
    return active


def recluster_people_faces(
    conn: sqlite3.Connection,
    *,
    merge_threshold: float = 0.54,
    collage_threshold: float = 0.67,
) -> dict[str, Any]:
    """Post-merge split face clusters (e.g. side angles / collages) safely using centroid similarity."""
    from app.db.fts_sync import sync_asset_fts

    clusters = _load_active_person_clusters(conn)
    if len(clusters) < 2:
        return {"merged_clusters": 0, "total_people": len(clusters), "merges": []}

    merges_log: list[dict[str, Any]] = []
    affected_assets: set[str] = set()

    # Iterative agglomerative pass: pick highest-similarity valid pair and merge until converged
    while True:
        ids = list(clusters.keys())
        if len(ids) < 2:
            break
        mat = np.stack([clusters[k]["centroid"] for k in ids], axis=0)
        sim_mat = mat @ mat.T
        best_sim = -1.0
        best_pair: tuple[str, str] | None = None

        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                s = float(sim_mat[i, j])
                if s < merge_threshold:
                    continue
                c1, c2 = clusters[ids[i]], clusters[ids[j]]
                # Never auto-merge two distinct user-named individuals
                if c1["name"] and c2["name"] and c1["name"] != c2["name"]:
                    continue
                co_occur = len(c1["assets"] & c2["assets"]) > 0
                if co_occur and s < collage_threshold:
                    continue
                if s > best_sim:
                    best_sim = s
                    best_pair = (ids[i], ids[j])

        if best_pair is None:
            break

        id_a, id_b = best_pair
        ca, cb = clusters[id_a], clusters[id_b]
        # Keep priority: named > visible > more faces
        score_a = (1 if ca["name"] else 0, 1 if ca["is_hidden"] == 0 else 0, len(ca["vecs"]))
        score_b = (1 if cb["name"] else 0, 1 if cb["is_hidden"] == 0 else 0, len(cb["vecs"]))
        keep_id, drop_id = (id_a, id_b) if score_a >= score_b else (id_b, id_a)
        keep_c, drop_c = clusters[keep_id], clusters[drop_id]

        affected_assets.update(drop_c["assets"])
        conn.execute("UPDATE asset_faces SET person_id = ? WHERE person_id = ?", (keep_id, drop_id))
        conn.execute(
            """
            UPDATE people
            SET merged_into_id = ?, is_hidden = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (keep_id, drop_id),
        )
        merges_log.append(
            {
                "from_label": drop_c["name"] or drop_c["display_label"],
                "to_label": keep_c["name"] or keep_c["display_label"],
                "similarity": round(best_sim, 4),
                "moved_faces": len(drop_c["vecs"]),
            }
        )

        # Merge in-memory state for chained clusters (e.g. #33 -> #27 -> #6 -> #9)
        keep_c["vecs"].extend(drop_c["vecs"])
        keep_c["assets"].update(drop_c["assets"])
        m = np.mean(np.stack(keep_c["vecs"], axis=0), axis=0)
        keep_c["centroid"] = m / max(1e-8, float(np.linalg.norm(m)))
        del clusters[drop_id]

    for aid in affected_assets:
        sync_asset_fts(conn, aid)
    conn.commit()
    return {
        "merged_clusters": len(merges_log),
        "total_people": len(clusters),
        "merges": merges_log[:20],
    }


def list_similar_person_pairs(
    conn: sqlite3.Connection,
    *,
    min_sim: float = 0.48,
    limit: int = 24,
) -> list[dict[str, Any]]:
    """Return borderline high-similarity person cluster pairs for quick manual review."""
    import json

    dismissed_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'dismissed_face_merges'"
    ).fetchone()
    dismissed: set[tuple[str, str]] = set()
    if dismissed_row:
        try:
            for pair in json.loads(dismissed_row["value_json"]):
                if len(pair) == 2:
                    dismissed.add(tuple(sorted((str(pair[0]), str(pair[1])))))
        except Exception:
            pass

    clusters = _load_active_person_clusters(conn)
    ids = [k for k, c in clusters.items() if c["is_hidden"] == 0]
    if len(ids) < 2:
        return []

    mat = np.stack([clusters[k]["centroid"] for k in ids], axis=0)
    sim_mat = mat @ mat.T
    candidates: list[dict[str, Any]] = []
    for i in range(len(ids)):
        for j in range(i + 1, len(ids)):
            s = float(sim_mat[i, j])
            if s < min_sim:
                continue
            p1, p2 = clusters[ids[i]], clusters[ids[j]]
            if p1["name"] and p2["name"] and p1["name"] != p2["name"]:
                continue
            if tuple(sorted((p1["id"], p2["id"]))) in dismissed:
                continue
            if len(p1["vecs"]) < len(p2["vecs"]):
                p1, p2 = p2, p1
            candidates.append(
                {
                    "target_id": p1["id"],
                    "target_label": p1["name"] or p1["display_label"],
                    "target_cover_face_id": p1["cover_face_id"],
                    "target_count": len(p1["vecs"]),
                    "source_id": p2["id"],
                    "source_label": p2["name"] or p2["display_label"],
                    "source_cover_face_id": p2["cover_face_id"],
                    "source_count": len(p2["vecs"]),
                    "similarity": round(s, 4),
                    "co_occur_count": len(p1["assets"] & p2["assets"]),
                }
            )
    candidates.sort(key=lambda x: x["similarity"], reverse=True)
    return candidates[:limit]
