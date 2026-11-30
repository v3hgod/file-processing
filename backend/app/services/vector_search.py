"""In-memory semantic vector index synchronized with SQLite `asset_embeddings`."""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

import numpy as np

from app.db.session import get_db_connection


class VectorSearchIndex:
    """Fast vectorized cosine similarity search over normalized image embeddings."""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._lock = threading.RLock()
        self._asset_ids: list[str] = []
        self._id_to_pos: dict[str, int] = {}
        self._matrix: np.ndarray | None = None
        self._dim: int = 0

    @property
    def count(self) -> int:
        with self._lock:
            return len(self._asset_ids)

    def reload_from_db(self) -> int:
        with get_db_connection(self._db_path) as conn:
            rows = conn.execute(
                """
                SELECT ae.asset_id, ae.dim, ae.vector_blob
                FROM asset_embeddings ae
                JOIN assets a ON a.id = ae.asset_id
                WHERE a.is_missing = 0
                """
            ).fetchall()

        with self._lock:
            self._asset_ids = []
            self._id_to_pos = {}
            vecs: list[np.ndarray] = []
            expected_dim: int | None = None
            for row in rows:
                vec = np.frombuffer(row["vector_blob"], dtype=np.float32)
                if expected_dim is None:
                    expected_dim = int(vec.shape[0])
                if vec.shape[0] != expected_dim:
                    continue
                self._id_to_pos[row["asset_id"]] = len(self._asset_ids)
                self._asset_ids.append(row["asset_id"])
                vecs.append(vec)
            if vecs and expected_dim:
                self._matrix = np.stack(vecs, axis=0)
                self._dim = expected_dim
            else:
                self._matrix = None
                self._dim = 0
            return len(self._asset_ids)

    def upsert_vector(self, asset_id: str, embedding: list[float]) -> None:
        vec = np.asarray(embedding, dtype=np.float32)
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            vec = vec / norm

        with self._lock:
            if self._matrix is None:
                self._matrix = vec.reshape(1, -1)
                self._dim = int(vec.shape[0])
                self._asset_ids = [asset_id]
                self._id_to_pos = {asset_id: 0}
                return
            if vec.shape[0] != self._dim:
                return
            if asset_id in self._id_to_pos:
                self._matrix[self._id_to_pos[asset_id]] = vec
            else:
                self._id_to_pos[asset_id] = len(self._asset_ids)
                self._asset_ids.append(asset_id)
                self._matrix = np.vstack([self._matrix, vec.reshape(1, -1)])

    def search(
        self,
        query_embedding: list[float],
        top_k: int = 120,
        min_score: float = 0.21,
        allowed_ids: set[str] | None = None,
    ) -> list[tuple[str, float]]:
        q = np.asarray(query_embedding, dtype=np.float32)
        norm = float(np.linalg.norm(q))
        if norm > 0:
            q = q / norm

        with self._lock:
            if self._matrix is None or len(self._asset_ids) == 0 or q.shape[0] != self._dim:
                return []
            scores = self._matrix @ q
            if allowed_ids is not None:
                positions = [self._id_to_pos[asset_id] for asset_id in sorted(allowed_ids) if asset_id in self._id_to_pos]
                idx_sorted = np.asarray(positions, dtype=np.intp)[np.argsort(-scores[positions], kind="stable")]
            else:
                idx_sorted = np.argsort(-scores, kind="stable")
            hits: list[tuple[str, float]] = []
            for idx in idx_sorted[:top_k]:
                score = float(scores[idx])
                if score < min_score:
                    break
                hits.append((self._asset_ids[int(idx)], round(score, 4)))
            return hits
