"""Dry-run organization proposal generator, safe execution engine, and batch rollback."""

from __future__ import annotations

import json
import shutil
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.db.fts_sync import sync_asset_fts
from app.services.events import event_bus
from app.services.taxonomy_service import resolve_node_by_path, sanitize_folder_name


def compute_node_folder_segments(conn: sqlite3.Connection, node_id: str) -> list[str]:
    """Walk up `taxonomy_nodes` from leaf to root and return sanitized path segments."""
    segments: list[str] = []
    cur_id: str | None = node_id
    visited: set[str] = set()
    while cur_id and cur_id not in visited:
        visited.add(cur_id)
        row = conn.execute(
            "SELECT id, parent_id, folder_name, name FROM taxonomy_nodes WHERE id = ?",
            (cur_id,),
        ).fetchone()
        if row is None:
            break
        segments.append(sanitize_folder_name(row["folder_name"] or row["name"]))
        cur_id = row["parent_id"]
    segments.reverse()
    return segments or ["照片", "生活", "日常随拍"]


def resolve_non_colliding_path(dst: Path) -> tuple[Path, bool]:
    """Never overwrite an existing file on disk; append `_1`, `_2` on name conflict."""
    if not dst.exists():
        return dst, False
    stem = dst.stem
    suffix = dst.suffix
    parent = dst.parent
    counter = 1
    while True:
        candidate = parent / f"{stem}_{counter}{suffix}"
        if not candidate.exists():
            return candidate, True
        counter += 1


def _build_target_path(
    conn: sqlite3.Connection,
    *,
    target_root: Path,
    file_name: str,
    node_id: str,
    album_title: str | None,
    triage_status: str,
    junk_reason: str | None,
    junk_strategy: str,
) -> tuple[Path, str]:
    if triage_status in ("junk_suspected", "junk_confirmed") and junk_strategy == "quarantine":
        reason_dir = sanitize_folder_name(junk_reason or "待清理")
        return target_root / "_待清理杂图" / reason_dir / file_name, "quarantine"

    segments = compute_node_folder_segments(conn, node_id)
    dest_dir = target_root.joinpath(*segments)
    if album_title and triage_status == "normal":
        dest_dir = dest_dir / sanitize_folder_name(album_title)
    return dest_dir / file_name, "move"


def generate_proposals(
    conn: sqlite3.Connection,
    *,
    target_root: str = "",
    in_place: bool = False,
    mode: str = "move",
    materialize_event_albums: bool = True,
    junk_strategy: str = "quarantine",
    force_regenerate: bool = False,
    scope_type: str = "all",
    scope_id: str | None = None,
) -> dict[str, Any]:
    """Populate `organization_proposals` without modifying any file on disk (Dry-run), respecting locks, in-place mode, and scope."""
    clean_root = (target_root or "").strip()
    use_in_place = in_place or clean_root in ("", "__in_place__", "源文件目录就地整理")
    root_path = None if use_in_place else Path(clean_root).expanduser().resolve()
    display_root = "源文件目录就地整理" if use_in_place else str(root_path)
    if mode not in ("move", "copy"):
        raise ValueError("mode must be 'move' or 'copy'")
    # In-place source organization natively moves files inside their own source directory
    effective_mode = "move" if use_in_place else mode

    conn.execute(
        """
        INSERT INTO app_settings (key, value_json)
        VALUES ('execution_mode', ?)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        """,
        (
            json.dumps(
                {
                    "mode": effective_mode,
                    "target_root": "" if use_in_place else str(root_path),
                    "in_place": use_in_place,
                    "materialize_event_albums": materialize_event_albums,
                    "junk_strategy": junk_strategy,
                },
                ensure_ascii=False,
            ),
        ),
    )

    default_daily_id = resolve_node_by_path(conn, ("照片", "生活", "日常随拍"))
    default_receipt_id = resolve_node_by_path(conn, ("照片", "生活", "截图与票据")) or default_daily_id

    existing_props = {
        r["asset_id"]: r
        for r in conn.execute("SELECT * FROM organization_proposals").fetchall()
    }

    # Optional dedicated album theme folder override when organizing a single specific album
    scoped_album_info: tuple[str, str] | None = None
    if scope_type == "album" and scope_id:
        conn.execute(
            "DELETE FROM organization_proposals WHERE asset_id NOT IN (SELECT asset_id FROM album_assets WHERE album_id = ?)",
            (scope_id,),
        )
        al_row = conn.execute(
            "SELECT title, COALESCE(theme_category, '事件主题') AS theme_cat FROM albums WHERE id = ?",
            (scope_id,),
        ).fetchone()
        if al_row:
            scoped_album_info = (al_row["theme_cat"], al_row["title"])

    # Map each asset to at most one primary event/inherited album when materializing folders
    album_map: dict[str, tuple[str, str]] = {}
    if materialize_event_albums:
        for row in conn.execute(
            """
            SELECT aa.asset_id, al.id AS album_id, al.title
            FROM album_assets aa
            JOIN albums al ON al.id = aa.album_id
            WHERE al.album_type IN ('event_auto', 'folder_inherited', 'virtual_curated')
            ORDER BY CASE al.album_type WHEN 'virtual_curated' THEN 0 WHEN 'event_auto' THEN 1 ELSE 2 END, al.created_at DESC
            """
        ).fetchall():
            if row["asset_id"] not in album_map:
                album_map[row["asset_id"]] = (row["album_id"], row["title"])

    extra_joins = "LEFT JOIN media_sources ms ON ms.id = a.source_id"
    extra_where = ["a.is_missing = 0"]
    scope_params: list[Any] = []
    if scope_type == "source" and scope_id:
        conn.execute(
            "DELETE FROM organization_proposals WHERE asset_id IN (SELECT id FROM assets WHERE source_id != ? OR source_id IS NULL)",
            (scope_id,),
        )
        extra_where.append("a.source_id = ?")
        scope_params.append(scope_id)
    elif scope_type == "album" and scope_id:
        extra_joins += " JOIN album_assets sa ON sa.asset_id = a.id"
        extra_where.append("sa.album_id = ?")
        scope_params.append(scope_id)
    elif scope_type == "node" and scope_id:
        from app.services.taxonomy_service import get_descendant_ids

        desc = get_descendant_ids(conn, scope_id)
        ph_n = ",".join("?" for _ in desc)
        conn.execute(
            f"DELETE FROM organization_proposals WHERE asset_id IN (SELECT id FROM assets WHERE primary_node_id NOT IN ({ph_n}) OR primary_node_id IS NULL)",
            desc,
        )
        extra_where.append(f"a.primary_node_id IN ({ph_n})")
        scope_params.extend(desc)

    assets = conn.execute(
        f"""
        SELECT a.id, a.file_name, a.current_path, a.triage_status, a.junk_reason,
               a.primary_node_id, a.primary_confidence, a.classification_reason,
               COALESCE(a.is_locked, 0) AS a_lock,
               COALESCE(ms.is_locked, 0) AS s_lock,
               ms.path AS source_root
        FROM assets a
        {extra_joins}
        WHERE {' AND '.join(extra_where)}
        ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC
        """,
        scope_params,
    ).fetchall()

    created = 0
    updated = 0
    skipped = 0
    skipped_locked = 0

    for asset in assets:
        aid = asset["id"]
        # Global organize (scope='all') strictly skips locked assets and locked source libraries
        if (asset["a_lock"] or asset["s_lock"]) and scope_type == "all":
            skipped += 1
            skipped_locked += 1
            continue

        prev = existing_props.get(aid)
        if prev is not None and not force_regenerate and prev["status"] in ("modified", "executed"):
            continue

        triage = asset["triage_status"]
        node_id = asset["primary_node_id"] or (
            default_receipt_id if triage != "normal" else default_daily_id
        )
        if not node_id:
            continue

        album_info = album_map.get(aid) if triage == "normal" else None
        proposed_album_id = scope_id if scope_type == "album" else (album_info[0] if album_info else None)
        album_title = album_info[1] if album_info else None

        effective_root = (
            Path(asset["source_root"]).resolve()
            if (use_in_place and asset["source_root"])
            else (
                Path(asset["current_path"]).resolve().parent
                if use_in_place
                else root_path
            )
        )
        assert effective_root is not None

        if triage == "ignored":
            target_path = Path(asset["current_path"])
            action_type = "skip"
        elif scoped_album_info is not None and (triage == "normal" or junk_strategy != "quarantine"):
            theme_seg = sanitize_folder_name(scoped_album_info[0])
            album_seg = sanitize_folder_name(scoped_album_info[1])
            target_path = effective_root / theme_seg / album_seg / asset["file_name"]
            action_type = "skip" if Path(asset["current_path"]).resolve() == target_path.resolve() else effective_mode
        else:
            target_path, resolved_action = _build_target_path(
                conn,
                target_root=effective_root,
                file_name=asset["file_name"],
                node_id=node_id,
                album_title=album_title,
                triage_status=triage,
                junk_reason=asset["junk_reason"],
                junk_strategy=junk_strategy,
            )
            if Path(asset["current_path"]).resolve() == target_path.resolve():
                action_type = "skip"
            elif resolved_action == "quarantine":
                action_type = "quarantine"
            else:
                action_type = effective_mode

        if action_type == "skip":
            skipped += 1

        reason = asset["classification_reason"] or "系统规则推荐"
        if album_title and action_type in ("move", "copy"):
            reason = f"{reason} · 归入图集「{album_title}」"

        prop_id = prev["id"] if prev is not None else uuid.uuid4().hex
        conn.execute(
            """
            INSERT INTO organization_proposals (
                id, asset_id, proposed_node_id, proposed_album_id,
                proposed_target_path, action_type, reason, confidence, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
            ON CONFLICT(asset_id) DO UPDATE SET
                proposed_node_id = excluded.proposed_node_id,
                proposed_album_id = excluded.proposed_album_id,
                proposed_target_path = excluded.proposed_target_path,
                action_type = excluded.action_type,
                reason = excluded.reason,
                confidence = excluded.confidence,
                status = CASE
                    WHEN organization_proposals.status = 'executed' AND ? = 0 THEN 'executed'
                    ELSE 'pending'
                END,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            """,
            (
                prop_id,
                aid,
                node_id,
                proposed_album_id,
                str(target_path),
                action_type,
                reason,
                float(asset["primary_confidence"] or 0.6),
                1 if force_regenerate else 0,
            ),
        )
        if prev is None:
            created += 1
        else:
            updated += 1

    conn.commit()
    return {
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "skipped_locked": skipped_locked,
        "target_root": display_root,
        "in_place": use_in_place,
    }


def update_proposal(
    conn: sqlite3.Connection,
    proposal_id: str,
    *,
    proposed_node_id: str | None = None,
    action_type: str | None = None,
    status: str | None = None,
) -> dict[str, Any]:
    """Modify target node, action, or approval state of a single proposal."""
    prop = conn.execute(
        """
        SELECT op.*, a.file_name, a.triage_status, a.junk_reason, ms.path AS source_root
        FROM organization_proposals op
        JOIN assets a ON a.id = op.asset_id
        LEFT JOIN media_sources ms ON ms.id = a.source_id
        WHERE op.id = ?
        """,
        (proposal_id,),
    ).fetchone()
    if prop is None:
        raise KeyError("整理提案不存在")

    cfg_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'execution_mode'"
    ).fetchone()
    cfg = json.loads(cfg_row["value_json"]) if cfg_row else {}
    target_root_str = (
        (prop["source_root"] or str(Path(prop["proposed_target_path"]).parent))
        if cfg.get("in_place")
        else (cfg.get("target_root") or prop["source_root"] or str(Path(prop["proposed_target_path"]).parent))
    )
    junk_strategy = cfg.get("junk_strategy", "quarantine")

    new_node_id = proposed_node_id or prop["proposed_node_id"]
    new_action = action_type or prop["action_type"]
    new_status = status or ("modified" if proposed_node_id else prop["status"])
    new_target_path = prop["proposed_target_path"]

    if proposed_node_id:
        album_title = None
        if prop["proposed_album_id"]:
            al = conn.execute(
                "SELECT title FROM albums WHERE id = ?",
                (prop["proposed_album_id"],),
            ).fetchone()
            album_title = al["title"] if al else None
        computed, _ = _build_target_path(
            conn,
            target_root=Path(target_root_str),
            file_name=prop["file_name"],
            node_id=proposed_node_id,
            album_title=album_title,
            triage_status="normal" if new_action != "quarantine" else prop["triage_status"],
            junk_reason=prop["junk_reason"],
            junk_strategy=junk_strategy,
        )
        new_target_path = str(computed)

    conn.execute(
        """
        UPDATE organization_proposals
        SET proposed_node_id = ?,
            proposed_target_path = ?,
            action_type = ?,
            status = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?
        """,
        (new_node_id, new_target_path, new_action, new_status, proposal_id),
    )
    conn.commit()
    return {
        "id": proposal_id,
        "proposed_node_id": new_node_id,
        "proposed_target_path": new_target_path,
        "action_type": new_action,
        "status": new_status,
    }


def execute_batch(
    conn: sqlite3.Connection,
    *,
    mode: str | None = None,
    proposal_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Safely execute approved proposals onto disk and record full rollback log."""
    cfg_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'execution_mode'"
    ).fetchone()
    cfg = json.loads(cfg_row["value_json"]) if cfg_row else {}
    exec_mode = mode or cfg.get("mode", "move")
    target_root = cfg.get("target_root") or ""
    if exec_mode not in ("move", "copy"):
        raise ValueError("Invalid execution mode")

    if proposal_ids:
        placeholders = ",".join("?" for _ in proposal_ids)
        rows = conn.execute(
            f"""
            SELECT op.*, a.current_path, a.primary_node_id AS src_node_id
            FROM organization_proposals op
            JOIN assets a ON a.id = op.asset_id
            WHERE op.id IN ({placeholders})
              AND op.action_type != 'skip'
              AND op.status != 'rejected'
              AND op.status != 'executed'
            """,
            proposal_ids,
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT op.*, a.current_path, a.primary_node_id AS src_node_id
            FROM organization_proposals op
            JOIN assets a ON a.id = op.asset_id
            WHERE op.status IN ('approved', 'modified')
              AND op.action_type != 'skip'
            """
        ).fetchall()

    if not target_root and rows:
        target_root = "源文件目录就地整理" if cfg.get("in_place") else str(Path(rows[0]["proposed_target_path"]).parent)

    batch_id = uuid.uuid4().hex[:16]
    conn.execute(
        """
        INSERT INTO execution_batches (id, mode, target_root, total_count, status)
        VALUES (?, ?, ?, ?, 'running')
        """,
        (batch_id, exec_mode, target_root, len(rows)),
    )
    conn.commit()

    success_count = 0
    failed_count = 0

    for idx, prop in enumerate(rows, start=1):
        src = Path(prop["current_path"])
        intended_dst = Path(prop["proposed_target_path"])
        item_id = uuid.uuid4().hex
        src_node_id = prop["src_node_id"]
        dst_node_id = prop["proposed_node_id"]

        if not src.exists():
            failed_count += 1
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, proposal_id, action,
                    src_path, dst_path, src_node_id, dst_node_id, status, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', '源文件在磁盘上不存在')
                """,
                (
                    item_id,
                    batch_id,
                    prop["asset_id"],
                    prop["id"],
                    exec_mode,
                    str(src),
                    str(intended_dst),
                    src_node_id,
                    dst_node_id,
                ),
            )
            continue

        if src.resolve() == intended_dst.resolve():
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, proposal_id, action,
                    src_path, dst_path, src_node_id, dst_node_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'skipped')
                """,
                (
                    item_id,
                    batch_id,
                    prop["asset_id"],
                    prop["id"],
                    exec_mode,
                    str(src),
                    str(intended_dst),
                    src_node_id,
                    dst_node_id,
                ),
            )
            conn.execute(
                "UPDATE organization_proposals SET status = 'executed' WHERE id = ?",
                (prop["id"],),
            )
            continue

        try:
            intended_dst.parent.mkdir(parents=True, exist_ok=True)
            actual_dst, renamed = resolve_non_colliding_path(intended_dst)
            action_logged = (
                "quarantine"
                if prop["action_type"] == "quarantine"
                else ("rename_on_conflict" if renamed else exec_mode)
            )

            if exec_mode == "move":
                shutil.move(str(src), str(actual_dst))
                conn.execute(
                    """
                    UPDATE assets
                    SET current_path = ?,
                        primary_node_id = COALESCE(?, primary_node_id),
                        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    WHERE id = ?
                    """,
                    (str(actual_dst), dst_node_id, prop["asset_id"]),
                )
            else:
                shutil.copy2(str(src), str(actual_dst))
                conn.execute(
                    """
                    UPDATE assets
                    SET primary_node_id = COALESCE(?, primary_node_id),
                        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    WHERE id = ?
                    """,
                    (dst_node_id, prop["asset_id"]),
                )

            if prop["proposed_album_id"]:
                conn.execute(
                    """
                    UPDATE albums
                    SET physical_folder_name = COALESCE(physical_folder_name, title),
                        primary_node_id = COALESCE(primary_node_id, ?)
                    WHERE id = ?
                    """,
                    (dst_node_id, prop["proposed_album_id"]),
                )

            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, proposal_id, action,
                    src_path, dst_path, src_node_id, dst_node_id,
                    dst_album_id, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'success')
                """,
                (
                    item_id,
                    batch_id,
                    prop["asset_id"],
                    prop["id"],
                    action_logged,
                    str(src),
                    str(actual_dst),
                    src_node_id,
                    dst_node_id,
                    prop["proposed_album_id"],
                ),
            )
            conn.execute(
                "UPDATE organization_proposals SET status = 'executed' WHERE id = ?",
                (prop["id"],),
            )
            sync_asset_fts(conn, prop["asset_id"])
            success_count += 1
        except Exception as exc:
            failed_count += 1
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, proposal_id, action,
                    src_path, dst_path, src_node_id, dst_node_id, status, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?)
                """,
                (
                    item_id,
                    batch_id,
                    prop["asset_id"],
                    prop["id"],
                    exec_mode,
                    str(src),
                    str(intended_dst),
                    src_node_id,
                    dst_node_id,
                    str(exc),
                ),
            )

        if idx % 10 == 0 or idx == len(rows):
            event_bus.publish_sync(
                "batch.execution_progress",
                {"batch_id": batch_id, "done": idx, "total": len(rows)},
            )

    final_status = (
        "completed" if failed_count == 0 else ("partial_failed" if success_count > 0 else "partial_failed")
    )
    now_iso = datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        UPDATE execution_batches
        SET success_count = ?, failed_count = ?, status = ?, completed_at = ?
        WHERE id = ?
        """,
        (success_count, failed_count, final_status, now_iso, batch_id),
    )
    conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "batch_executed", "batch_id": batch_id})

    return {
        "batch_id": batch_id,
        "mode": exec_mode,
        "total": len(rows),
        "success_count": success_count,
        "failed_count": failed_count,
        "status": final_status,
    }


def _prune_empty_dirs(start_dir: Path, stop_root: Path | None) -> None:
    cur = start_dir
    stop_resolved = stop_root.resolve() if stop_root else None
    while cur.exists() and cur.is_dir():
        if stop_resolved and cur.resolve() == stop_resolved:
            break
        try:
            if any(cur.iterdir()):
                break
            cur.rmdir()
            cur = cur.parent
        except OSError:
            break


def rollback_batch(conn: sqlite3.Connection, batch_id: str) -> dict[str, Any]:
    """Atomically revert every file operation inside `batch_id` back to its origin."""
    batch = conn.execute(
        "SELECT * FROM execution_batches WHERE id = ?",
        (batch_id,),
    ).fetchone()
    if batch is None:
        raise KeyError("批处理记录不存在")
    if batch["status"] == "rolled_back":
        raise ValueError("该批处理已撤销过")
    if batch["mode"] == "dedup":
        raise ValueError("去重清理记录移入系统回收站，请直接在 Windows 回收站中还原")

    items = conn.execute(
        """
        SELECT * FROM execution_items
        WHERE batch_id = ? AND status = 'success'
        ORDER BY executed_at DESC, rowid DESC
        """,
        (batch_id,),
    ).fetchall()

    raw_tr = str(batch["target_root"] or "")
    target_root = Path(raw_tr) if (raw_tr and raw_tr != "源文件目录就地整理" and Path(raw_tr).exists()) else None
    reverted = 0
    errors: list[str] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    for item in items:
        src = Path(item["src_path"])
        dst = Path(item["dst_path"])
        try:
            if batch["mode"] in ("move", "rename"):
                if dst.exists():
                    src.parent.mkdir(parents=True, exist_ok=True)
                    restore_target, _ = resolve_non_colliding_path(src)
                    shutil.move(str(dst), str(restore_target))
                    if batch["mode"] == "move":
                        stop_at = target_root
                        if stop_at is None and item["asset_id"]:
                            sr = conn.execute(
                                "SELECT ms.path FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id WHERE a.id = ?",
                                (item["asset_id"],),
                            ).fetchone()
                            if sr and sr["path"]:
                                stop_at = Path(sr["path"])
                        _prune_empty_dirs(dst.parent, stop_at)
                    if item["asset_id"]:
                        conn.execute(
                            """
                            UPDATE assets
                            SET file_name = ?,
                                current_path = ?,
                                primary_node_id = COALESCE(?, primary_node_id),
                                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                            WHERE id = ?
                            """,
                            (
                                restore_target.name,
                                str(restore_target),
                                item["src_node_id"],
                                item["asset_id"],
                            ),
                        )
            else:
                # Copy mode rollback removes the newly created duplicate in target_root only
                if dst.exists() and (not src.exists() or dst.resolve() != src.resolve()):
                    dst.unlink()
                    _prune_empty_dirs(dst.parent, target_root)
                if item["asset_id"]:
                    conn.execute(
                        """
                        UPDATE assets
                        SET primary_node_id = ?,
                            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                        WHERE id = ?
                        """,
                        (item["src_node_id"], item["asset_id"]),
                    )

            if item["proposal_id"]:
                conn.execute(
                    "UPDATE organization_proposals SET status = 'approved' WHERE id = ?",
                    (item["proposal_id"],),
                )
            if item["asset_id"]:
                sync_asset_fts(conn, item["asset_id"])

            conn.execute(
                "UPDATE execution_items SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?",
                (now_iso, item["id"]),
            )
            reverted += 1
        except Exception as exc:
            errors.append(f"{dst.name}: {exc}")

    conn.execute(
        "UPDATE execution_batches SET status = 'rolled_back', rolled_back_at = ? WHERE id = ?",
        (now_iso, batch_id),
    )
    conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "batch_rolled_back", "batch_id": batch_id})

    return {"batch_id": batch_id, "reverted_count": reverted, "errors": errors, "status": "rolled_back"}


_BATCH_CATEGORY_META: dict[str, dict[str, str]] = {
    "move": {
        "batch_category": "move_archive",
        "category_key": "move",
        "category_label": "移动归档",
        "type_description": "跨目录安全移动归档（支持整批一键无损还原回原位置）",
    },
    "copy": {
        "batch_category": "copy_archive",
        "category_key": "copy",
        "category_label": "复制归档",
        "type_description": "保留原图安全复制归档（一键撤销将自动清理目标副本）",
    },
    "rename": {
        "batch_category": "rename",
        "category_key": "rename",
        "category_label": "规则重命名",
        "type_description": "按拍摄日期/地点/人物/小类规则原地重命名（支持一键恢复原名）",
    },
    "dedup": {
        "batch_category": "dedup",
        "category_key": "dedup",
        "category_label": "去重清理",
        "type_description": "完全重复与相似连拍清理（已保留最清晰主图，误删可从回收站找回）",
    },
}


def enrich_execution_batches(
    conn: sqlite3.Connection,
    rows: list[sqlite3.Row],
) -> list[dict[str, Any]]:
    """Attach structured category labels, rollback eligibility, and sample file diffs to batch rows."""
    enriched: list[dict[str, Any]] = []
    for r in rows:
        mode = str(r["mode"] or "move")
        meta = _BATCH_CATEGORY_META.get(
            mode,
            {
                "batch_category": mode,
                "category_key": mode,
                "category_label": mode,
                "type_description": "文件批处理记录",
            },
        )
        samples_rows = conn.execute(
            """
            SELECT src_path, dst_path, action, status
            FROM execution_items
            WHERE batch_id = ?
            ORDER BY rowid ASC
            LIMIT 3
            """,
            (r["id"],),
        ).fetchall()
        sample_items = [
            {
                "src_name": Path(sr["src_path"]).name if sr["src_path"] else "",
                "dst_name": Path(sr["dst_path"]).name if sr["dst_path"] else "",
                "action": sr["action"],
                "status": sr["status"],
            }
            for sr in samples_rows
        ]
        can_rollback = bool(
            r["status"] == "completed"
            and mode != "dedup"
            and int(r["success_count"] or 0) > 0
        )
        enriched.append(
            {
                "id": r["id"],
                "mode": mode,
                "batch_category": meta["batch_category"],
                "category_key": meta["category_key"],
                "category_label": meta["category_label"],
                "type_description": meta["type_description"],
                "can_rollback": can_rollback,
                "target_root": r["target_root"],
                "total_count": r["total_count"],
                "success_count": r["success_count"],
                "failed_count": r["failed_count"],
                "status": r["status"],
                "created_at": r["created_at"],
                "completed_at": r["completed_at"],
                "rolled_back_at": r["rolled_back_at"],
                "sample_items": sample_items,
            }
        )
    return enriched
