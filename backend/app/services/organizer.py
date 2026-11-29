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
    target_root: str,
    mode: str = "move",
    materialize_event_albums: bool = True,
    junk_strategy: str = "quarantine",
    force_regenerate: bool = False,
) -> dict[str, Any]:
    """Populate `organization_proposals` without modifying any file on disk (Dry-run)."""
    root_path = Path(target_root).expanduser().resolve()
    if mode not in ("move", "copy"):
        raise ValueError("mode must be 'move' or 'copy'")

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
                    "mode": mode,
                    "target_root": str(root_path),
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

    # Map each asset to at most one primary event/inherited album when materializing folders
    album_map: dict[str, tuple[str, str]] = {}
    if materialize_event_albums:
        for row in conn.execute(
            """
            SELECT aa.asset_id, al.id AS album_id, al.title
            FROM album_assets aa
            JOIN albums al ON al.id = aa.album_id
            WHERE al.album_type IN ('event_auto', 'folder_inherited')
            ORDER BY CASE al.album_type WHEN 'event_auto' THEN 0 ELSE 1 END, al.created_at DESC
            """
        ).fetchall():
            if row["asset_id"] not in album_map:
                album_map[row["asset_id"]] = (row["album_id"], row["title"])

    assets = conn.execute(
        """
        SELECT id, file_name, current_path, triage_status, junk_reason,
               primary_node_id, primary_confidence, classification_reason
        FROM assets
        WHERE is_missing = 0
        ORDER BY COALESCE(captured_at, file_mtime) DESC
        """
    ).fetchall()

    created = 0
    updated = 0
    skipped = 0

    for asset in assets:
        aid = asset["id"]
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
        proposed_album_id = album_info[0] if album_info else None
        album_title = album_info[1] if album_info else None

        if triage == "ignored":
            target_path = Path(asset["current_path"])
            action_type = "skip"
        else:
            target_path, resolved_action = _build_target_path(
                conn,
                target_root=root_path,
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
                action_type = mode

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
    return {"created": created, "updated": updated, "skipped": skipped, "target_root": str(root_path)}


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
        SELECT op.*, a.file_name, a.triage_status, a.junk_reason
        FROM organization_proposals op
        JOIN assets a ON a.id = op.asset_id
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
    target_root_str = cfg.get("target_root") or str(Path(prop["proposed_target_path"]).parent)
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
        target_root = str(Path(rows[0]["proposed_target_path"]).parent)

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

    target_root = Path(batch["target_root"]) if batch["target_root"] else None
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
                        _prune_empty_dirs(dst.parent, target_root)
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
