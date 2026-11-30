"""Rule-based smart photo renaming engine with preview and reversible batch logs."""

from __future__ import annotations

import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.db.fts_sync import sync_asset_fts
from app.services.events import event_bus
from app.services.organizer import resolve_non_colliding_path
from app.services.taxonomy_service import get_descendant_ids

RENAME_PRESETS: list[dict[str, str]] = [
    {
        "id": "travel_daily",
        "name": "日期 + 地点 + 场景小类 + 序号（推荐）",
        "template": "{YYYYMMDD}_{地点}_{小类}_{序号}",
    },
    {
        "id": "people_memory",
        "name": "人物纪念（日期 + 人物 + 图集 + 序号）",
        "template": "{YYYYMMDD}_{人物}_{图集}_{序号}",
    },
    {
        "id": "camera_archive",
        "name": "摄影归档（日期时间 + 相机 + 小类）",
        "template": "{YYYYMMDD}_{HHmmss}_{相机}_{小类}",
    },
    {
        "id": "type_prefix",
        "name": "按类型区分（类型 + 日期 + 原文件名）",
        "template": "{类型}_{YYYYMMDD}_{原文件名}",
    },
]

_INVALID_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_MULTI_SEP_RE = re.compile(r"[_\-\s]{2,}")


def _sanitize_filename_stem(text: str) -> str:
    cleaned = _INVALID_CHARS_RE.sub("_", text.strip())
    # Collapse repeated underscores when optional tokens like {地点} or {人物} are empty
    cleaned = re.sub(r"_+", "_", cleaned)
    cleaned = re.sub(r"-+", "-", cleaned)
    cleaned = cleaned.strip(" _-.")
    return cleaned[:160] or "未命名照片"


def _parse_dt(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def _get_node_hierarchy_map(conn: sqlite3.Connection) -> dict[str, dict[str, Any]]:
    rows = conn.execute("SELECT id, parent_id, name, level FROM taxonomy_nodes").fetchall()
    return {r["id"]: dict(r) for r in rows}


def _resolve_cat_sub(
    node_id: str | None,
    nodes_map: dict[str, dict[str, Any]],
) -> tuple[str, str]:
    if not node_id or node_id not in nodes_map:
        return "", ""
    chain: list[dict[str, Any]] = []
    cur = nodes_map.get(node_id)
    seen: set[str] = set()
    while cur and cur["id"] not in seen:
        seen.add(cur["id"])
        chain.append(cur)
        pid = cur["parent_id"]
        cur = nodes_map.get(pid) if pid else None
    chain.reverse()
    category = chain[1]["name"] if len(chain) >= 2 else ""
    subcategory = chain[-1]["name"] if len(chain) >= 3 else (chain[1]["name"] if len(chain) == 2 else "")
    return category, subcategory


def _asset_type_label(triage_status: str, junk_reason: str | None) -> str:
    if junk_reason == "screenshot":
        return "截图"
    if junk_reason == "receipt":
        return "票据"
    if triage_status != "normal":
        return "待审图"
    return "照片"


def build_rename_preview(
    conn: sqlite3.Connection,
    *,
    template: str,
    asset_ids: list[str] | None = None,
    node_id: str | None = None,
    album_id: str | None = None,
    person_id: str | None = None,
    city: str | None = None,
    limit: int = 400,
) -> list[dict[str, Any]]:
    """Compute preview `old_name -> new_name` without modifying disk files."""
    where = ["a.is_missing = 0", "COALESCE(a.is_locked, 0) = 0", "COALESCE(ms.is_locked, 0) = 0"]
    params: list[Any] = []
    joins = [
        "LEFT JOIN photo_details pd ON pd.asset_id = a.id",
        "LEFT JOIN media_sources ms ON ms.id = a.source_id",
    ]

    if asset_ids:
        ph = ",".join("?" for _ in asset_ids)
        where.append(f"a.id IN ({ph})")
        params.extend(asset_ids)
    elif album_id:
        joins.append("JOIN album_assets aa ON aa.asset_id = a.id")
        where.append("aa.album_id = ?")
        params.append(album_id)
    elif person_id:
        joins.append("JOIN asset_faces af ON af.asset_id = a.id")
        where.append("af.person_id = ?")
        params.append(person_id)
    elif city:
        where.append("(pd.city = ? OR pd.province = ?)")
        params.extend([city, city])
    elif node_id:
        desc = get_descendant_ids(conn, node_id)
        ph = ",".join("?" for _ in desc)
        where.append(f"a.primary_node_id IN ({ph})")
        params.extend(desc)

    rows = conn.execute(
        f"""
        SELECT DISTINCT
            a.id, a.file_name, a.extension, a.current_path,
            a.captured_at, a.file_mtime, a.triage_status, a.junk_reason,
            a.primary_node_id,
            pd.camera_model, pd.province, pd.city
        FROM assets a
        {' '.join(joins)}
        WHERE {' AND '.join(where)}
        ORDER BY COALESCE(a.captured_at, a.file_mtime) ASC, a.file_name ASC
        LIMIT ?
        """,
        [*params, limit],
    ).fetchall()

    nodes_map = _get_node_hierarchy_map(conn)

    # Pre-load people & album titles per asset
    people_map: dict[str, list[str]] = {}
    for pr in conn.execute(
        """
        SELECT af.asset_id, COALESCE(p.name, p.display_label) AS label
        FROM asset_faces af
        JOIN people p ON p.id = af.person_id
        WHERE p.is_hidden = 0 AND p.merged_into_id IS NULL
        """
    ).fetchall():
        label = pr["label"]
        if label and not label.startswith("未命名人物"):
            people_map.setdefault(pr["asset_id"], []).append(label)

    album_map: dict[str, str] = {}
    for ar in conn.execute(
        """
        SELECT aa.asset_id, al.title
        FROM album_assets aa
        JOIN albums al ON al.id = aa.album_id
        ORDER BY CASE al.album_type WHEN 'event_auto' THEN 0 WHEN 'folder_inherited' THEN 1 ELSE 2 END
        """
    ).fetchall():
        if ar["asset_id"] not in album_map:
            album_map[ar["asset_id"]] = ar["title"]

    planned_targets: set[str] = set()
    items: list[dict[str, Any]] = []

    for idx, r in enumerate(rows, start=1):
        src_path = Path(r["current_path"])
        dt = _parse_dt(r["captured_at"]) or _parse_dt(r["file_mtime"])
        yyyy = f"{dt.year:04d}" if dt else ""
        mm = f"{dt.month:02d}" if dt else ""
        dd = f"{dt.day:02d}" if dt else ""
        yyyymmdd = f"{yyyy}{mm}{dd}" if dt else ""
        hhmmss = f"{dt.hour:02d}{dt.minute:02d}{dt.second:02d}" if dt else ""

        cat_name, sub_name = _resolve_cat_sub(r["primary_node_id"], nodes_map)
        place = r["city"] or r["province"] or ""
        people_str = "、".join(dict.fromkeys(people_map.get(r["id"], [])))
        album_title = album_map.get(r["id"], "")
        camera = r["camera_model"] or ""
        type_label = _asset_type_label(r["triage_status"], r["junk_reason"])
        orig_stem = Path(r["file_name"]).stem
        ext = src_path.suffix or (f".{r['extension']}" if r["extension"] else "")

        values = {
            "YYYY": yyyy,
            "MM": mm,
            "DD": dd,
            "YYYYMMDD": yyyymmdd,
            "HHmmss": hhmmss,
            "大类": cat_name,
            "小类": sub_name,
            "图集": album_title,
            "地点": place,
            "人物": people_str,
            "相机": camera,
            "类型": type_label,
            "原文件名": orig_stem,
            "序号": f"{idx:03d}",
        }

        rendered = template
        for key, val in values.items():
            rendered = rendered.replace(f"{{{key}}}", val)

        new_stem = _sanitize_filename_stem(rendered)
        candidate = src_path.with_name(f"{new_stem}{ext}")
        counter = 1
        while str(candidate).lower() in planned_targets or (
            candidate.exists() and str(candidate).lower() != str(src_path).lower()
        ):
            candidate = src_path.with_name(f"{new_stem}_{counter}{ext}")
            counter += 1

        planned_targets.add(str(candidate).lower())
        changed = candidate.name != r["file_name"]
        items.append(
            {
                "asset_id": r["id"],
                "old_name": r["file_name"],
                "new_name": candidate.name,
                "current_path": str(src_path),
                "new_path": str(candidate),
                "changed": changed,
                "scene_label": f"{cat_name}/{sub_name}".strip("/") or "未分类",
            }
        )

    return items


def execute_rename_plan(
    conn: sqlite3.Connection,
    items: list[dict[str, str]],
    *,
    scope_label: str | None = None,
) -> dict[str, Any]:
    """Execute user-approved rename pairs in place and log reversible batch history."""
    batch_id = uuid.uuid4().hex[:16]
    valid_items = [it for it in items if it.get("asset_id") and it.get("new_name")]
    target_desc = (scope_label or "原地规则重命名").strip()[:120] or "原地规则重命名"
    conn.execute(
        """
        INSERT INTO execution_batches (id, mode, target_root, total_count, status)
        VALUES (?, 'rename', ?, ?, 'running')
        """,
        (batch_id, target_desc, len(valid_items)),
    )
    conn.commit()

    success_count = 0
    failed_count = 0

    for entry in valid_items:
        aid = entry["asset_id"]
        row = conn.execute(
            """
            SELECT a.id, a.file_name, a.current_path, a.primary_node_id,
                   COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
            FROM assets a
            LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE a.id = ?
            """,
            (aid,),
        ).fetchone()
        if row is None:
            failed_count += 1
            continue
        if row["a_lock"] or row["s_lock"]:
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status, error_message
                ) VALUES (?, ?, ?, 'rename', ?, ?, ?, ?, 'skipped', '照片或图库已锁定保护')
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    aid,
                    row["current_path"],
                    row["current_path"],
                    row["primary_node_id"],
                    row["primary_node_id"],
                ),
            )
            continue

        src = Path(row["current_path"])
        if not src.exists():
            failed_count += 1
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status, error_message
                ) VALUES (?, ?, ?, 'rename', ?, ?, ?, ?, 'failed', '源文件不存在')
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    aid,
                    str(src),
                    str(src),
                    row["primary_node_id"],
                    row["primary_node_id"],
                ),
            )
            continue

        desired_name = _sanitize_filename_stem(Path(entry["new_name"]).stem) + (
            Path(entry["new_name"]).suffix or src.suffix
        )
        dst = src.with_name(desired_name)
        if str(dst) == str(src):
            continue

        try:
            # Handle case-only rename on Windows safely via temp swap if needed
            if str(dst).lower() == str(src).lower():
                tmp_path = src.with_name(f"__tmp_rename_{uuid.uuid4().hex[:8]}{src.suffix}")
                src.rename(tmp_path)
                tmp_path.rename(dst)
                actual_dst = dst
            else:
                actual_dst, _ = resolve_non_colliding_path(dst)
                src.rename(actual_dst)

            conn.execute(
                """
                UPDATE assets
                SET file_name = ?,
                    current_path = ?,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                WHERE id = ?
                """,
                (actual_dst.name, str(actual_dst), aid),
            )
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status
                ) VALUES (?, ?, ?, 'rename', ?, ?, ?, ?, 'success')
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    aid,
                    str(src),
                    str(actual_dst),
                    row["primary_node_id"],
                    row["primary_node_id"],
                ),
            )
            sync_asset_fts(conn, aid)
            success_count += 1
        except Exception as exc:
            failed_count += 1
            conn.execute(
                """
                INSERT INTO execution_items (
                    id, batch_id, asset_id, action, src_path, dst_path,
                    src_node_id, dst_node_id, status, error_message
                ) VALUES (?, ?, ?, 'rename', ?, ?, ?, ?, 'failed', ?)
                """,
                (
                    uuid.uuid4().hex,
                    batch_id,
                    aid,
                    str(src),
                    str(dst),
                    row["primary_node_id"],
                    row["primary_node_id"],
                    str(exc),
                ),
            )

    final_status = "completed" if failed_count == 0 else "partial_failed"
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
    event_bus.publish_sync("taxonomy.updated", {"reason": "batch_renamed", "batch_id": batch_id})

    return {
        "batch_id": batch_id,
        "success_count": success_count,
        "failed_count": failed_count,
        "status": final_status,
    }
