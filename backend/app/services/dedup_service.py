"""Four-layer duplicate detection, quality scoring, safe verification, and one-click auto-dedup."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from send2trash import send2trash

from app.db.fts_sync import sync_asset_fts
from app.services.events import event_bus


def _hamming_distance_hex(h1: str, h2: str) -> int:
    try:
        return (int(h1, 16) ^ int(h2, 16)).bit_count()
    except ValueError:
        return 64


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(65536):
            hasher.update(chunk)
    return hasher.hexdigest()


def _quality_score(r: sqlite3.Row) -> tuple[Any, ...]:
    """Rank best photo to retain per duplicate group (higher tuple wins)."""
    pixels = (r["width"] or 0) * (r["height"] or 0)
    blur = float(r["blur_score"] or 0.0)
    has_exif = 1 if (r["camera_model"] or r["latitude"] is not None) else 0
    non_cache = 0 if "wechat" in str(r["current_path"]).lower() or "cache" in str(r["current_path"]).lower() else 1
    size = int(r["file_size"] or 0)
    # Earlier captured_at is preferred as tie-breaker -> invert via string check or keep negative
    return (pixels, blur, has_exif, non_cache, size)


def _choose_best_id(items: list[sqlite3.Row]) -> str:
    best = max(items, key=_quality_score)
    return str(best["id"])


def _serialize_item(r: sqlite3.Row, best_id: str) -> dict[str, Any]:
    return {
        "id": r["id"],
        "file_name": r["file_name"],
        "current_path": r["current_path"],
        "file_size": r["file_size"],
        "width": r["width"],
        "height": r["height"],
        "blur_score": r["blur_score"],
        "captured_at": r["captured_at"],
        "camera_model": r["camera_model"],
        "has_gps": r["latitude"] is not None,
        "triage_status": r["triage_status"],
        "is_recommended_keep": r["id"] == best_id,
    }


def list_duplicate_groups(
    conn: sqlite3.Connection,
    max_hamming: int = 6,
) -> dict[str, Any]:
    """Identify exact SHA256 duplicates and perceptual-hash near-duplicate burst groups."""
    rows = conn.execute(
        """
        SELECT a.id, a.file_name, a.current_path, a.file_size, a.sha256, a.perceptual_hash,
               a.blur_score, a.width, a.height, a.captured_at, a.triage_status,
               pd.camera_model, pd.latitude
        FROM assets a
        LEFT JOIN photo_details pd ON pd.asset_id = a.id
        WHERE a.is_missing = 0 AND a.triage_status != 'ignored'
        ORDER BY COALESCE(a.captured_at, a.file_mtime) ASC
        """
    ).fetchall()

    by_sha: dict[str, list[sqlite3.Row]] = {}
    for row in rows:
        if row["sha256"]:
            by_sha.setdefault(row["sha256"], []).append(row)

    exact_groups: list[dict[str, Any]] = []
    exact_reclaim_bytes = 0
    for sha, grp in by_sha.items():
        if len(grp) < 2:
            continue
        best_id = _choose_best_id(grp)
        grp_reclaim = sum(int(r["file_size"] or 0) for r in grp if r["id"] != best_id)
        exact_reclaim_bytes += grp_reclaim
        exact_groups.append(
            {
                "group_id": f"exact_{sha[:12]}",
                "kind": "exact_sha256",
                "similarity_level": "exact",
                "max_distance": 0,
                "count": len(grp),
                "reclaimable_bytes": grp_reclaim,
                "recommended_keep_id": best_id,
                "items": [_serialize_item(r, best_id) for r in grp],
            }
        )

    # Near-duplicates using Union-Find on unique representative photos per sha256
    reps: list[sqlite3.Row] = []
    seen_sha: set[str] = set()
    for row in rows:
        sha = row["sha256"] or row["id"]
        if sha in seen_sha:
            continue
        seen_sha.add(sha)
        if row["perceptual_hash"]:
            reps.append(row)

    parent = list(range(len(reps)))
    pair_max_dist: dict[int, int] = {}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int, dist: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra
            pair_max_dist[ra] = max(pair_max_dist.get(ra, 0), pair_max_dist.get(rb, 0), dist)
        else:
            pair_max_dist[ra] = max(pair_max_dist.get(ra, 0), dist)

    n = len(reps)
    for i in range(n):
        hi = reps[i]["perceptual_hash"]
        window_end = min(n, i + 80) if n > 1500 else n
        for j in range(i + 1, window_end):
            hj = reps[j]["perceptual_hash"]
            dist = _hamming_distance_hex(hi, hj)
            if dist <= max_hamming:
                union(i, j, dist)

    comp: dict[int, list[sqlite3.Row]] = {}
    for i in range(n):
        comp.setdefault(find(i), []).append(reps[i])

    similar_groups: list[dict[str, Any]] = []
    similar_reclaim_bytes = 0
    for root_idx, grp in comp.items():
        if len(grp) < 2:
            continue
        best_id = _choose_best_id(grp)
        max_d = pair_max_dist.get(root_idx, max_hamming)
        sim_level = "high_burst" if max_d <= 3 else "normal_similar"
        grp_reclaim = sum(int(r["file_size"] or 0) for r in grp if r["id"] != best_id)
        similar_reclaim_bytes += grp_reclaim
        similar_groups.append(
            {
                "group_id": f"similar_{reps[root_idx]['id'][:10]}",
                "kind": "near_phash",
                "similarity_level": sim_level,
                "max_distance": max_d,
                "count": len(grp),
                "reclaimable_bytes": grp_reclaim,
                "recommended_keep_id": best_id,
                "items": [_serialize_item(r, best_id) for r in grp],
            }
        )

    return {
        "exact_count": len(exact_groups),
        "similar_count": len(similar_groups),
        "exact_reclaimable_bytes": exact_reclaim_bytes,
        "similar_reclaimable_bytes": similar_reclaim_bytes,
        "total_reclaimable_bytes": exact_reclaim_bytes + similar_reclaim_bytes,
        "exact_groups": exact_groups,
        "similar_groups": similar_groups,
    }


def _migrate_asset_references(
    conn: sqlite3.Connection,
    from_asset_id: str,
    to_asset_id: str,
) -> None:
    """Transfer album memberships and node/album covers from duplicate copy to retained master."""
    conn.execute(
        "UPDATE taxonomy_nodes SET cover_asset_id = ? WHERE cover_asset_id = ?",
        (to_asset_id, from_asset_id),
    )
    conn.execute(
        "UPDATE albums SET cover_asset_id = ? WHERE cover_asset_id = ?",
        (to_asset_id, from_asset_id),
    )
    album_rows = conn.execute(
        "SELECT album_id, sort_order, added_source FROM album_assets WHERE asset_id = ?",
        (from_asset_id,),
    ).fetchall()
    for ar in album_rows:
        conn.execute(
            """
            INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
            VALUES (?, ?, ?, ?)
            """,
            (ar["album_id"], to_asset_id, ar["sort_order"], ar["added_source"]),
        )
    sync_asset_fts(conn, to_asset_id)


def auto_dedup_execute(
    conn: sqlite3.Connection,
    *,
    scope: str = "exact_only",
    delete_mode: str = "trash",
    selected_deletes: list[dict[str, str]] | None = None,
    max_hamming: int = 6,
) -> dict[str, Any]:
    """Run four-layer safety checks and clean duplicate copies while retaining >= 1 master per group.

    `scope`: 'exact_only' | 'exact_and_high_burst'
    `delete_mode`: 'trash' (send2trash Recycle Bin) | 'permanent'
    `selected_deletes`: optional explicit list of `{"asset_id": ..., "keep_id": ...}` overrides
    """
    if delete_mode not in ("trash", "permanent"):
        raise ValueError("delete_mode 必须为 'trash' 或 'permanent'")

    groups_data = list_duplicate_groups(conn, max_hamming=max_hamming)
    candidate_pairs: list[tuple[str, str, str]] = []  # (delete_id, keep_id, group_kind)

    if selected_deletes is not None:
        # Enforce group safety invariant even on manual selection:
        # build lookup of all grouped asset sets so user can never delete every copy of a group
        all_groups = groups_data["exact_groups"] + groups_data["similar_groups"]
        group_members: dict[str, set[str]] = {}
        for g in all_groups:
            ids = {it["id"] for it in g["items"]}
            for aid in ids:
                group_members[aid] = ids

        delete_set = {d["asset_id"] for d in selected_deletes}
        for d in selected_deletes:
            aid = d["asset_id"]
            members = group_members.get(aid)
            if members and members.issubset(delete_set):
                raise ValueError("安全拦截：同一重复组至少必须保留 1 张照片，禁止全部删除")
            candidate_pairs.append((aid, d["keep_id"], "manual"))
    else:
        protected_ids = {row[0] for row in conn.execute(
            "SELECT photo_id FROM live_photo_pairs UNION SELECT id FROM assets WHERE media_type = 'video'"
        )}
        for grp in groups_data["exact_groups"]:
            keep_id = grp["recommended_keep_id"]
            for it in grp["items"]:
                if it["id"] != keep_id and it["id"] not in protected_ids:
                    candidate_pairs.append((it["id"], keep_id, "exact_sha256"))
        if scope == "exact_and_high_burst":
            for grp in groups_data["similar_groups"]:
                if grp["similarity_level"] != "high_burst":
                    continue
                keep_id = grp["recommended_keep_id"]
                for it in grp["items"]:
                    if it["id"] != keep_id and it["id"] not in protected_ids:
                        candidate_pairs.append((it["id"], keep_id, "high_burst"))

    if not candidate_pairs:
        return {
            "batch_id": None,
            "deleted_count": 0,
            "reclaimed_bytes": 0,
            "skipped": [],
            "delete_mode": delete_mode,
        }

    batch_id = uuid.uuid4().hex[:16]
    action_name = "dedup_trash" if delete_mode == "trash" else "dedup_delete"
    conn.execute(
        """
        INSERT INTO execution_batches (id, mode, target_root, total_count, status)
        VALUES (?, 'dedup', ?, ?, 'running')
        """,
        (batch_id, "系统回收站" if delete_mode == "trash" else "永久清理", len(candidate_pairs)),
    )
    conn.commit()

    deleted_count = 0
    failed_count = 0
    reclaimed_bytes = 0
    skipped: list[dict[str, str]] = []
    seen_deleted: set[str] = set()

    for del_id, keep_id, _kind in candidate_pairs:
        if del_id == keep_id or del_id in seen_deleted:
            continue

        row = conn.execute(
            """
            SELECT a.id, a.file_name, a.current_path, a.file_size, a.sha256, a.thumb_path, a.primary_node_id,
                   COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
            FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE a.id = ?
            """,
            (del_id,),
        ).fetchone()
        keep_row = conn.execute(
            "SELECT id, current_path FROM assets WHERE id = ? AND is_missing = 0",
            (keep_id,),
        ).fetchone()

        if row is None or keep_row is None or not Path(keep_row["current_path"]).exists():
            skipped.append({"id": del_id, "reason": "保留主图不存在于磁盘，安全跳过"})
            continue
        if row["a_lock"] or row["s_lock"]:
            skipped.append({"id": del_id, "reason": f"{row['file_name']} 或所属图库已锁定，安全跳过"})
            continue

        fpath = Path(row["current_path"])
        if not fpath.exists():
            skipped.append({"id": del_id, "reason": "待删文件已在磁盘不存在"})
            continue

        # Safety check: verify file wasn't modified externally since scan
        try:
            stat = fpath.stat()
            if stat.st_size != row["file_size"]:
                skipped.append({"id": del_id, "reason": f"{row['file_name']} 大小已变化，请先重新扫描"})
                continue
            if row["sha256"] and _sha256_file(fpath) != row["sha256"]:
                skipped.append({"id": del_id, "reason": f"{row['file_name']} 内容哈希已变化，已安全拦截"})
                continue
        except OSError as exc:
            skipped.append({"id": del_id, "reason": str(exc)})
            continue

        try:
            _migrate_asset_references(conn, del_id, keep_id)

            if delete_mode == "trash":
                send2trash(str(fpath))
            else:
                fpath.unlink()

            if row["thumb_path"]:
                tp = Path(row["thumb_path"])
                if tp.exists():
                    tp.unlink(missing_ok=True)

            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'success')
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    None,  # asset row is deleted cleanly below
                    action_name,
                    str(fpath),
                    "系统回收站" if delete_mode == "trash" else "已彻底删除",
                    row["primary_node_id"],
                    row["primary_node_id"],
                ),
            )
            conn.execute("DELETE FROM assets_fts WHERE asset_id = ?", (del_id,))
            conn.execute("DELETE FROM assets WHERE id = ?", (del_id,))
            seen_deleted.add(del_id)
            deleted_count += 1
            reclaimed_bytes += int(row["file_size"] or 0)
        except Exception as exc:
            failed_count += 1
            skipped.append({"id": del_id, "reason": f"{row['file_name']}: {exc}"})

    now_iso = datetime.now(timezone.utc).isoformat()
    final_status = "completed" if failed_count == 0 else "partial_failed"
    conn.execute(
        """
        UPDATE execution_batches
        SET success_count = ?, failed_count = ?, status = ?, completed_at = ?
        WHERE id = ?
        """,
        (deleted_count, failed_count, final_status, now_iso, batch_id),
    )
    conn.commit()
    event_bus.publish_sync(
        "taxonomy.updated",
        {"reason": "dedup_executed", "deleted_count": deleted_count, "reclaimed_bytes": reclaimed_bytes},
    )

    return {
        "batch_id": batch_id,
        "deleted_count": deleted_count,
        "reclaimed_bytes": reclaimed_bytes,
        "skipped": skipped,
        "delete_mode": delete_mode,
        "pending_similar_count": len(
            [g for g in groups_data["similar_groups"] if scope == "exact_only" or g["similarity_level"] != "high_burst"]
        ),
    }


def apply_triage_action(
    conn: sqlite3.Connection,
    asset_ids: list[str],
    triage_status: str,
    junk_reason: str | None = None,
) -> int:
    """Update triage status (`normal | junk_confirmed | ignored`) for review/dedup cleanup."""
    updated = 0
    for aid in asset_ids:
        lock_row = conn.execute(
            """
            SELECT COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
            FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE a.id = ?
            """,
            (aid,),
        ).fetchone()
        if lock_row and (lock_row["a_lock"] or lock_row["s_lock"]):
            continue
        cur = conn.execute(
            """
            UPDATE assets
            SET triage_status = ?,
                junk_reason = CASE WHEN ? = 'normal' THEN NULL ELSE COALESCE(?, junk_reason) END,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (triage_status, triage_status, junk_reason, aid),
        )
        if cur.rowcount:
            updated += 1
            sync_asset_fts(conn, aid)
    conn.commit()
    return updated


def get_dedup_settings(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT value_json FROM app_settings WHERE key = 'dedup_settings'").fetchone()
    if not row:
        return {"auto_dedup_after_scan": False, "auto_scope": "exact_only", "delete_mode": "trash"}
    return json.loads(row["value_json"])


def trash_junk_assets(
    conn: sqlite3.Connection,
    asset_ids: list[str],
    *,
    delete_mode: str = "trash",
) -> dict[str, Any]:
    """Safely move standalone suspected/confirmed junk photos to Recycle Bin (or unlink)."""
    if delete_mode not in ("trash", "permanent"):
        raise ValueError("delete_mode 必须为 'trash' 或 'permanent'")

    unique_ids = list(dict.fromkeys(aid for aid in asset_ids if aid))
    if not unique_ids:
        return {"batch_id": None, "deleted_count": 0, "reclaimed_bytes": 0, "skipped": [], "delete_mode": delete_mode}

    batch_id = uuid.uuid4().hex[:16]
    action_name = "dedup_trash" if delete_mode == "trash" else "dedup_delete"
    conn.execute(
        """
        INSERT INTO execution_batches (id, mode, target_root, total_count, status)
        VALUES (?, 'dedup', ?, ?, 'running')
        """,
        (batch_id, "杂图回收站清理" if delete_mode == "trash" else "杂图永久清理", len(unique_ids)),
    )
    conn.commit()

    deleted_count = 0
    failed_count = 0
    reclaimed_bytes = 0
    skipped: list[dict[str, str]] = []

    for aid in unique_ids:
        row = conn.execute(
            """
            SELECT a.id, a.file_name, a.current_path, a.file_size, a.thumb_path, a.primary_node_id,
                   COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
            FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE a.id = ?
            """,
            (aid,),
        ).fetchone()
        if row is None:
            skipped.append({"id": aid, "reason": "资产记录不存在"})
            continue
        if row["a_lock"] or row["s_lock"]:
            skipped.append({"id": aid, "reason": f"{row['file_name']} 或所属图库已锁定保护"})
            continue

        fpath = Path(row["current_path"])
        try:
            if fpath.exists():
                if delete_mode == "trash":
                    send2trash(str(fpath))
                else:
                    fpath.unlink()

            if row["thumb_path"]:
                Path(row["thumb_path"]).unlink(missing_ok=True)

            conn.execute("UPDATE taxonomy_nodes SET cover_asset_id = NULL WHERE cover_asset_id = ?", (aid,))
            conn.execute("UPDATE albums SET cover_asset_id = NULL WHERE cover_asset_id = ?", (aid,))
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'success')
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    None,
                    action_name,
                    str(fpath),
                    "系统回收站" if delete_mode == "trash" else "已彻底删除",
                    row["primary_node_id"],
                    row["primary_node_id"],
                ),
            )
            conn.execute("DELETE FROM assets_fts WHERE asset_id = ?", (aid,))
            conn.execute("DELETE FROM assets WHERE id = ?", (aid,))
            deleted_count += 1
            reclaimed_bytes += int(row["file_size"] or 0)
        except Exception as exc:
            failed_count += 1
            skipped.append({"id": aid, "reason": f"{row['file_name']}: {exc}"})

    now_iso = datetime.now(timezone.utc).isoformat()
    final_status = "completed" if failed_count == 0 else "partial_failed"
    conn.execute(
        """
        UPDATE execution_batches
        SET success_count = ?, failed_count = ?, status = ?, completed_at = ?
        WHERE id = ?
        """,
        (deleted_count, failed_count, final_status, now_iso, batch_id),
    )
    conn.commit()
    event_bus.publish_sync(
        "taxonomy.updated",
        {"reason": "junk_trashed", "deleted_count": deleted_count, "reclaimed_bytes": reclaimed_bytes},
    )
    return {
        "batch_id": batch_id,
        "deleted_count": deleted_count,
        "reclaimed_bytes": reclaimed_bytes,
        "skipped": skipped,
        "delete_mode": delete_mode,
    }


def list_recoverable_assets(conn: sqlite3.Connection, *, limit: int = 300) -> dict[str, Any]:
    """List photos currently excluded/flagged (`ignored`, `junk_confirmed`, `junk_suspected`) for recovery."""
    rows = conn.execute(
        """
        SELECT a.id, a.file_name, a.current_path, a.file_size, a.width, a.height,
               a.triage_status, a.junk_reason, a.captured_at
        FROM assets a
        WHERE a.is_missing = 0
          AND a.triage_status IN ('junk_confirmed', 'ignored', 'junk_suspected')
        ORDER BY CASE a.triage_status
            WHEN 'junk_confirmed' THEN 0
            WHEN 'ignored' THEN 1
            ELSE 2
        END, a.updated_at DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return {
        "total": len(rows),
        "items": [dict(r) for r in rows],
    }
