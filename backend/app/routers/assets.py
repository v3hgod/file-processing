"""Asset listing, timeline grouping, node assignment, and cached media streaming."""

from __future__ import annotations

import mimetypes
import json
import sqlite3
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.db.fts_sync import build_fts_match_query, sync_asset_fts
from app.db.session import get_db_connection
from app.plugins.base import AssetInput
from app.plugins.video import playable_video
from app.services.events import event_bus
from app.services.taxonomy_service import get_descendant_ids

router = APIRouter(tags=["assets"])
SearchMode = Literal["auto", "text", "name", "semantic"]


class AssignNodeRequest(BaseModel):
    node_id: str
    triage_status: str | None = None


class BatchAssignNodeRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    node_id: str
    triage_status: str | None = None


class LockAssetRequest(BaseModel):
    is_locked: bool


class BatchLockAssetsRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    is_locked: bool


def exact_people(conn: sqlite3.Connection, query: str | None, mode: SearchMode) -> list[str]:
    if mode != "auto" or not query or not query.strip():
        return []
    rows = conn.execute(
        "SELECT id FROM people WHERE merged_into_id IS NULL AND name = ? COLLATE NOCASE",
        (query.strip(),),
    )
    return [row["id"] for row in rows]


def query_assets_shared(
    conn: sqlite3.Connection,
    *,
    node_id: str | None = None,
    album_id: str | None = None,
    person_id: str | None = None,
    person_ids: list[str] | None = None,
    source_id: str | None = None,
    device: str | None = None,
    media_kind: str | None = None,
    triage_status: str | None = None,
    dominant_subject: str | None = None,
    city: str | None = None,
    cities: list[str] | None = None,
    themes: list[str] | None = None,
    year: str | None = None,
    year_month: str | None = None,
    day: str | None = None,
    tags: list[str] | None = None,
    locked_only: bool | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    q: str | None = None,
    asset_ids_filter: list[str] | None = None,
    semantic_ids: list[str] | None = None,
    search_mode: SearchMode = "semantic",
    rank_names: bool = True,
    exact_person_ids: list[str] | None = None,
    ids_only: bool = False,
    summary_granularity: str | None = None,
    limit: int = 120,
    offset: int = 0,
) -> tuple[int, list[dict[str, Any]]]:
    """Unified relational + FTS5 asset query shared by Gallery, Timeline, and Super Search."""
    where: list[str] = ["a.is_missing = 0"]
    params: list[Any] = []
    joins: list[str] = [
        "LEFT JOIN photo_details pd ON pd.asset_id = a.id",
        "LEFT JOIN taxonomy_nodes tn ON tn.id = a.primary_node_id",
        "LEFT JOIN media_sources ms ON ms.id = a.source_id",
        "LEFT JOIN live_photo_pairs lp ON lp.photo_id = a.id",
        "LEFT JOIN assets live_video ON live_video.id = lp.video_id AND live_video.is_missing = 0",
    ]

    if media_kind == "standalone_video" or (asset_ids_filter is None and media_kind != "video"):
        where.append("""NOT EXISTS (SELECT 1 FROM live_photo_pairs paired
                      JOIN assets still ON still.id = paired.photo_id AND still.is_missing = 0
                      WHERE paired.video_id = a.id)""")

    if asset_ids_filter is not None:
        if len(asset_ids_filter) == 0:
            return 0, []
        ph = ",".join("?" for _ in asset_ids_filter)
        where.append(f"a.id IN ({ph})")
        params.extend(asset_ids_filter)

    if node_id:
        desc_ids = get_descendant_ids(conn, node_id)
        placeholders = ",".join("?" for _ in desc_ids)
        where.append(f"a.primary_node_id IN ({placeholders})")
        params.extend(desc_ids)

    if album_id:
        joins.append("JOIN album_assets aa ON aa.asset_id = a.id")
        where.append("aa.album_id = ?")
        params.append(album_id)

    if person_id:
        joins.append("JOIN asset_faces af ON af.asset_id = a.id")
        where.append("af.person_id = ?")
        params.append(person_id)
    elif person_ids:
        ph = ",".join("?" for _ in person_ids)
        where.append(
            f"EXISTS (SELECT 1 FROM asset_faces af2 WHERE af2.asset_id = a.id AND af2.person_id IN ({ph}))"
        )
        params.extend(person_ids)

    if source_id:
        where.append("a.source_id = ?")
        params.append(source_id)

    if device:
        if device == "__unknown__":
            where.append("(pd.camera_model IS NULL OR pd.camera_model = '')")
        else:
            where.append("pd.camera_model = ?")
            params.append(device)

    if media_kind and media_kind != "all":
        if media_kind == "screenshot":
            where.append("a.id IN (SELECT asset_id FROM screenshot_photos)")
        elif media_kind == "portrait":
            where.append("COALESCE(pd.face_count, 0) > 0")
        elif media_kind == "selfie":
            where.append(
                "(a.primary_node_id = 'sub_portrait_selfie' OR EXISTS (SELECT 1 FROM asset_tags st WHERE st.asset_id = a.id AND st.tag_value LIKE '%自拍%'))"
            )
        elif media_kind == "long":
            where.append(
                "(a.media_type = 'photo' AND a.width > 0 AND a.height > 0 AND (CAST(a.height AS REAL) / a.width >= 2.1 OR CAST(a.width AS REAL) / a.height >= 2.4))"
            )
        elif media_kind == "animated":
            where.append("LOWER(a.extension) IN ('.gif', '.webp')")
        elif media_kind == "photo":
            where.append("a.media_type = 'photo' AND COALESCE(pd.is_screenshot, 0) = 0")
        elif media_kind == "still_photo":
            where.append("a.media_type = 'photo' AND live_video.id IS NULL")
        elif media_kind in {"video", "standalone_video"}:
            where.append("a.media_type = 'video'")
        elif media_kind == "live_photo":
            where.append("live_video.id IS NOT NULL")

    if triage_status and triage_status != "all":
        if triage_status == "junk_suspected":
            where.append("a.triage_status IN ('junk_suspected', 'junk_confirmed')")
        else:
            where.append("a.triage_status = ?")
            params.append(triage_status)

    if dominant_subject:
        where.append("pd.dominant_subject = ?")
        params.append(dominant_subject)

    if city:
        where.append("(pd.city = ? OR pd.province = ?)")
        params.extend([city, city])
    elif cities:
        ph = ",".join("?" for _ in cities)
        where.append(f"(pd.city IN ({ph}) OR pd.province IN ({ph}))")
        params.extend([*cities, *cities])

    if themes:
        ph = ",".join("?" for _ in themes)
        like_clauses = " OR ".join("a.classification_reason LIKE ?" for _ in themes)
        where.append(
            f"(tn.name IN ({ph}) OR EXISTS (SELECT 1 FROM asset_tags tg WHERE tg.asset_id = a.id AND tg.tag_value IN ({ph})) OR {like_clauses})"
        )
        params.extend([*themes, *themes, *(f"%{t}%" for t in themes)])

    if year and year != "all":
        where.append("substr(COALESCE(a.captured_at, a.file_mtime), 1, 4) = ?")
        params.append(year)

    if year_month and year_month != "all":
        where.append("substr(COALESCE(a.captured_at, a.file_mtime), 1, 7) = ?")
        params.append(year_month)

    if day and day != "all":
        where.append("substr(COALESCE(a.captured_at, a.file_mtime), 1, 10) = ?")
        params.append(day)

    if tags:
        ph = ",".join("?" for _ in tags)
        where.append(
            f"EXISTS (SELECT 1 FROM effective_asset_tags tgf WHERE tgf.asset_id = a.id AND tgf.tag_value IN ({ph}))"
        )
        params.extend(tags)

    if locked_only is True:
        where.append("(COALESCE(a.is_locked, 0) = 1 OR COALESCE(ms.is_locked, 0) = 1)")
    elif locked_only is False:
        where.append("(COALESCE(a.is_locked, 0) = 0 AND COALESCE(ms.is_locked, 0) = 0)")

    if date_from:
        where.append("a.captured_at >= ?")
        params.append(date_from)

    if date_to:
        where.append("a.captured_at <= ?")
        params.append(date_to)

    order_prefix = ""
    order_params: list[str] = []
    if exact_person_ids:
        placeholders = ",".join("?" for _ in exact_person_ids)
        where.append(f"a.id IN (SELECT asset_id FROM asset_faces WHERE person_id IN ({placeholders}))")
        params.extend(exact_person_ids)
    elif q and q.strip():
        term = q.strip()
        literal = term.replace("!", "!!").replace("%", "!%").replace("_", "!_")
        contains = f"%{literal}%"
        prefix = literal + "%"
        joins.append("""
            LEFT JOIN (
                SELECT af.asset_id, MIN(CASE
                    WHEN COALESCE(NULLIF(p.name, ''), p.display_label) = ? COLLATE NOCASE THEN 0
                    WHEN COALESCE(NULLIF(p.name, ''), p.display_label) LIKE ? ESCAPE '!' THEN 1
                    ELSE 2 END) AS priority
                FROM people p JOIN asset_faces af ON af.person_id = p.id
                WHERE p.merged_into_id IS NULL
                  AND COALESCE(NULLIF(p.name, ''), p.display_label) LIKE ? ESCAPE '!'
                GROUP BY af.asset_id
            ) named ON named.asset_id = a.id""")
        params = [term, prefix, contains, *params]
        text_conditions = ["a.file_name LIKE ? ESCAPE '!'", "named.priority IS NOT NULL"]
        params.append(contains)
        if search_mode != "name" and (search_mode == "semantic" or "/" in term or "\\" in term):
            text_conditions.append("a.current_path LIKE ? ESCAPE '!'")
            params.append(contains)
        if rank_names:
            order_prefix = """MIN(COALESCE(named.priority, 3), CASE
                WHEN a.file_name = ? COLLATE NOCASE OR a.file_name = (? || '.' || a.extension) COLLATE NOCASE THEN 0
                WHEN a.file_name LIKE ? ESCAPE '!' THEN 1
                WHEN a.file_name LIKE ? ESCAPE '!' THEN 2 ELSE 3 END),"""
            order_params = [term, term, prefix, contains]
        # OCR often joins invoice numbers to adjacent words. FTS token
        # boundaries then hide even an exact sequence of digits.
        if search_mode != "name" and len(term) >= 3 and term.isascii() and term.isdecimal():
            text_conditions.append("instr(pd.ocr_text, ?) > 0")
            params.append(term)
        fts_query = build_fts_match_query(term) if search_mode != "name" else ""
        if fts_query:
            text_conditions.append("a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?)")
            params.append(fts_query)
        if semantic_ids:
            text_conditions.append(f"a.id IN ({','.join('?' for _ in semantic_ids)})")
            params.extend(semantic_ids)
        where.append("(" + " OR ".join(text_conditions) + ")")

    join_sql = "\n".join(joins)
    where_sql = " AND ".join(where)

    if ids_only:
        rows = conn.execute(f"SELECT DISTINCT a.id FROM assets a {join_sql} WHERE {where_sql}", params).fetchall()
        return len(rows), [{"id": row["id"]} for row in rows]

    if summary_granularity is not None:
        period_length = 4 if summary_granularity == "year" else 7
        results = conn.execute(
            f"""
            WITH matching AS (
                SELECT DISTINCT a.id, a.created_at, COALESCE(a.captured_at, a.file_mtime) AS sort_time
                FROM assets a {join_sql} WHERE {where_sql}
            ), ranked AS (
                SELECT id, substr(sort_time, 1, ?) AS period,
                    COUNT(*) OVER (PARTITION BY substr(sort_time, 1, ?)) AS asset_count,
                    ROW_NUMBER() OVER (PARTITION BY substr(sort_time, 1, ?)
                        ORDER BY sort_time DESC, created_at DESC, id DESC) AS position
                FROM matching
            )
            SELECT period, MAX(asset_count) AS asset_count,
                   MAX(CASE WHEN position = 1 THEN id END) AS cover_id,
                   MAX(CASE WHEN position = 2 THEN id END) AS second_id,
                   MAX(CASE WHEN position = 3 THEN id END) AS third_id,
                   COUNT(*) OVER () AS total
            FROM ranked WHERE position <= 3 GROUP BY period ORDER BY period DESC LIMIT ? OFFSET ?
            """,
            [*params, period_length, period_length, period_length, limit, offset],
        ).fetchall()
        return (results[0]["total"] if results else 0), [
            {"key": row["period"], "label": row["period"], "count": row["asset_count"], "cover_id": row["cover_id"],
             "cover_ids": [row[name] for name in ("cover_id", "second_id", "third_id") if row[name] is not None]}
            for row in results
        ]

    total_row = conn.execute(
        f"SELECT COUNT(DISTINCT a.id) AS total FROM assets a {join_sql} WHERE {where_sql}",
        params,
    ).fetchone()
    total = total_row["total"] if total_row else 0

    rows = conn.execute(
        f"""
        SELECT DISTINCT
            a.id, a.source_id, a.media_type, a.file_name, a.extension, a.current_path,
            a.file_size, a.blur_score, a.width, a.height, a.duration_ms, a.captured_at, a.file_mtime, a.triage_status,
            live_video.id AS live_video_id, live_video.file_name AS live_video_name, live_video.current_path AS live_video_path,
            a.junk_reason, a.primary_node_id, a.primary_confidence,
            a.classification_reason, a.preview_status,
            COALESCE(a.is_locked, 0) AS is_locked,
            COALESCE(ms.is_locked, 0) AS source_locked,
            tn.name AS node_name,
            pd.camera_make, pd.camera_model, pd.latitude, pd.longitude,
            pd.country, pd.province, pd.city, pd.dominant_subject, pd.is_screenshot,
            pd.face_count, pd.ocr_text
        FROM assets a
        {join_sql}
        WHERE {where_sql}
        ORDER BY {order_prefix} COALESCE(a.captured_at, a.file_mtime) DESC, a.created_at DESC, a.id DESC
        LIMIT ? OFFSET ?
        """,
        [*params, *order_params, limit, offset],
    ).fetchall()

    tags_map: dict[str, list[str]] = {}
    if rows:
        id_list = [r["id"] for r in rows]
        ph = ",".join("?" for _ in id_list)
        for tr in conn.execute(
            f"SELECT asset_id, tag_value FROM effective_asset_tags WHERE asset_id IN ({ph}) ORDER BY CASE source WHEN 'manual' THEN 0 ELSE 1 END, tag_value ASC",
            id_list,
        ).fetchall():
            lst = tags_map.setdefault(tr["asset_id"], [])
            if tr["tag_value"] not in lst:
                lst.append(tr["tag_value"])

    items = [
        {
            "id": r["id"],
            "source_id": r["source_id"],
            "media_type": r["media_type"],
            "file_name": r["file_name"],
            "extension": r["extension"],
            "current_path": r["current_path"],
            "file_size": r["file_size"],
            "blur_score": r["blur_score"],
            "width": r["width"],
            "height": r["height"],
            "duration_ms": r["duration_ms"],
            "live_video": {"id": r["live_video_id"], "file_name": r["live_video_name"],
                           "current_path": r["live_video_path"]} if r["live_video_id"] else None,
            "captured_at": r["captured_at"],
            "file_mtime": r["file_mtime"],
            "triage_status": r["triage_status"],
            "junk_reason": r["junk_reason"],
            "primary_node_id": r["primary_node_id"],
            "node_name": r["node_name"],
            "primary_confidence": r["primary_confidence"],
            "classification_reason": r["classification_reason"],
            "preview_status": r["preview_status"],
            "is_locked": bool(r["is_locked"]),
            "source_locked": bool(r["source_locked"]),
            "tags": tags_map.get(r["id"], []),
            "camera_model": r["camera_model"],
            "latitude": r["latitude"],
            "longitude": r["longitude"],
            "country": r["country"],
            "province": r["province"],
            "city": r["city"] or r["province"],
            "dominant_subject": r["dominant_subject"],
            "is_screenshot": bool(r["is_screenshot"]),
            "face_count": r["face_count"] or 0,
            "ocr_text": r["ocr_text"],
        }
        for r in rows
    ]
    return total, items


def photo_search_candidates(conn: sqlite3.Connection, request: Request, query: str | None, scope: dict) -> dict[str, float]:
    text = (query or "").strip()
    if not text or text.isdigit() or len(text.split()) > 1:
        return {}
    manager = getattr(request.app.state, "ai_manager", None)
    index = getattr(request.app.state, "vector_index", None)
    if manager is None or index is None or not index.count:
        return {}
    vector = manager.clip_engine.encode_text(text)
    if vector is None:
        return {}
    _, eligible = query_assets_shared(conn, **scope, ids_only=True)
    return dict(index.search(vector, top_k=600, allowed_ids={item["id"] for item in eligible}))


def _parse_csv(raw: str | None) -> list[str] | None:
    if not raw or not raw.strip():
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    return parts or None


@router.get("/api/assets")
def list_assets(
    request: Request,
    node_id: str | None = None,
    album_id: str | None = None,
    person_id: str | None = None,
    person_ids: str | None = None,
    source_id: str | None = None,
    device: str | None = None,
    media_kind: str | None = None,
    triage_status: str | None = None,
    dominant_subject: str | None = None,
    city: str | None = None,
    cities: str | None = None,
    themes: str | None = None,
    tags: str | None = None,
    year: str | None = None,
    year_month: str | None = None,
    day: str | None = None,
    locked_only: bool | None = None,
    q: str | None = None,
    limit: int = Query(default=120, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        total, items = query_assets_shared(
            conn,
            node_id=node_id,
            album_id=album_id,
            person_id=person_id,
            person_ids=_parse_csv(person_ids),
            source_id=source_id,
            device=device,
            media_kind=media_kind,
            triage_status=triage_status,
            dominant_subject=dominant_subject,
            city=city,
            cities=_parse_csv(cities),
            themes=_parse_csv(themes),
            tags=_parse_csv(tags),
            year=year,
            year_month=year_month,
            day=day,
            locked_only=locked_only,
            q=q,
            limit=limit,
            offset=offset,
        )
    return {"total": total, "limit": limit, "offset": offset, "items": items}


_WEEKDAYS_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


def _format_day_label(key: str) -> str:
    if len(key) == 10 and key[4] == "-" and key[7] == "-":
        from datetime import date

        try:
            d = date.fromisoformat(key)
            return f"{d.year}年{d.month}月{d.day}日 · {_WEEKDAYS_ZH[d.weekday()]}"
        except ValueError:
            pass
    return key


@router.get("/api/timeline")
def get_timeline(
    request: Request,
    triage_status: str | None = Query(default="normal"),
    granularity: str = Query(default="month", pattern="^(year|month|day|all)$"),
    node_id: str | None = None,
    source_id: str | None = None,
    device: str | None = None,
    media_kind: str | None = None,
    person_ids: str | None = None,
    cities: str | None = None,
    themes: str | None = None,
    tags: str | None = None,
    year: str | None = None,
    year_month: str | None = None,
    day: str | None = None,
    locked_only: bool | None = None,
    q: str | None = None,
    summary: bool = False,
    search_mode: SearchMode = "semantic",
    limit: int = Query(default=300, ge=1, le=600),
    offset: int = Query(default=0, ge=0),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        scope = dict(
            node_id=node_id,
            source_id=source_id,
            device=device,
            media_kind=media_kind,
            person_ids=_parse_csv(person_ids),
            cities=_parse_csv(cities),
            themes=_parse_csv(themes),
            tags=_parse_csv(tags),
            year=year,
            year_month=year_month,
            day=day,
            locked_only=locked_only,
            triage_status=triage_status,
        )
        matched = exact_people(conn, q, search_mode)
        scores = photo_search_candidates(conn, request, q, scope) if search_mode == "semantic" else {}
        summary_kind = granularity if summary and granularity in {"year", "month"} else None
        total, items = query_assets_shared(
            conn, **scope, q=q, semantic_ids=list(scores), summary_granularity=summary_kind,
            limit=limit, offset=offset, search_mode=search_mode, rank_names=granularity == "all", exact_person_ids=matched,
        )
        if summary_kind:
            return {"total": total, "years": [], "groups": [], "summaries": items, "matched_person": bool(matched)}
        year_rows = conn.execute(
            """
            SELECT DISTINCT substr(COALESCE(captured_at, file_mtime), 1, 4) AS y
            FROM assets
            WHERE is_missing = 0 AND media_type IN ('photo', 'video')
            ORDER BY y DESC
            """
        ).fetchall()

    years = [r["y"] for r in year_rows if r["y"] and r["y"].isdigit()]
    groups_map: dict[str, dict[str, Any]] = {}
    for item in items:
        ts = item.get("captured_at") or item.get("file_mtime") or ""
        if granularity == "all":
            key, label = "all", "全部照片"
        elif granularity == "year":
            key = ts[:4] if len(ts) >= 4 else "未知时间"
            label = f"{key} 年" if len(key) == 4 and key.isdigit() else key
        elif granularity == "day":
            key = ts[:10] if len(ts) >= 10 else "未知时间"
            label = _format_day_label(key)
        else:
            key = ts[:7] if len(ts) >= 7 else "未知时间"
            label = f"{key[:4]} 年 {int(key[5:7])} 月" if len(key) == 7 and key[4] == "-" else key

        if key not in groups_map:
            groups_map[key] = {"year_month": key, "label": label, "items": []}
        groups_map[key]["items"].append(item)

    groups = [
        {"year_month": g["year_month"], "label": g["label"], "count": len(g["items"]), "items": g["items"]}
        for g in groups_map.values()
    ]
    return {"total": total, "years": years, "groups": groups, "matched_person": bool(matched)}


@router.get("/api/assets/{asset_id}/ocr")
def get_asset_ocr(asset_id: str, request: Request) -> dict:
    with get_db_connection(request.app.state.settings.db_path) as conn:
        row = conn.execute(
            """
            SELECT pd.ocr_text, q.status, q.boxes_json, q.error
            FROM photo_details pd LEFT JOIN photo_ocr_jobs q ON q.asset_id = pd.asset_id
            WHERE pd.asset_id = ?
            """,
            (asset_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="照片不存在")
    return {
        "text": row["ocr_text"],
        "status": row["status"] or ("legacy" if row["ocr_text"] else "not_analyzed"),
        "lines": json.loads(row["boxes_json"]) if row["boxes_json"] else [],
        "error": row["error"],
    }


@router.patch("/api/assets/{asset_id}/lock")
def toggle_asset_lock(asset_id: str, payload: LockAssetRequest, request: Request) -> dict:
    """Lock/unlock a single photo asset against global modifications."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            "UPDATE assets SET is_locked = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            (1 if payload.is_locked else 0, asset_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="照片资产不存在")
    return {"id": asset_id, "is_locked": payload.is_locked}


@router.post("/api/assets/batch-lock")
def batch_toggle_asset_lock(payload: BatchLockAssetsRequest, request: Request) -> dict:
    settings = request.app.state.settings
    ph = ",".join("?" for _ in payload.asset_ids)
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            f"UPDATE assets SET is_locked = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id IN ({ph})",
            [1 if payload.is_locked else 0, *payload.asset_ids],
        )
        conn.commit()
    return {"updated": cur.rowcount, "is_locked": payload.is_locked}


@router.patch("/api/assets/{asset_id}/assign-node")
def assign_node(asset_id: str, payload: AssignNodeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        lock_row = conn.execute(
            """
            SELECT COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
            FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE a.id = ?
            """,
            (asset_id,),
        ).fetchone()
        if lock_row is None:
            raise HTTPException(status_code=404, detail="照片资产不存在")
        if lock_row["a_lock"] or lock_row["s_lock"]:
            raise HTTPException(status_code=409, detail="该照片或其所属图库已锁定，请先解锁后再调整分类")

        node = conn.execute("SELECT id, name FROM taxonomy_nodes WHERE id = ?", (payload.node_id,)).fetchone()
        if node is None:
            raise HTTPException(status_code=404, detail="目标分类节点不存在")
        triage_sql = ", triage_status = ?" if payload.triage_status else ""
        params: list[Any] = [payload.node_id]
        if payload.triage_status:
            params.append(payload.triage_status)
        params.append(asset_id)

        cur = conn.execute(
            f"""
            UPDATE assets
            SET primary_node_id = ?,
                classification_reason = '用户手动拖拽调整分类',
                primary_confidence = 1.0
                {triage_sql},
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            params,
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="照片资产不存在")
        sync_asset_fts(conn, asset_id)
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "asset_reassigned", "asset_id": asset_id})
    return {"asset_id": asset_id, "node_id": payload.node_id, "node_name": node["name"]}


@router.post("/api/assets/batch-assign-node")
def batch_assign_node(payload: BatchAssignNodeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    updated_count = 0
    skipped_locked = 0
    with get_db_connection(settings.db_path) as conn:
        node = conn.execute("SELECT id, name FROM taxonomy_nodes WHERE id = ?", (payload.node_id,)).fetchone()
        if node is None:
            raise HTTPException(status_code=404, detail="目标分类节点不存在")
        for aid in payload.asset_ids:
            lock_row = conn.execute(
                """
                SELECT COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
                FROM assets a LEFT JOIN media_sources ms ON ms.id = a.source_id
                WHERE a.id = ?
                """,
                (aid,),
            ).fetchone()
            if lock_row and (lock_row["a_lock"] or lock_row["s_lock"]):
                skipped_locked += 1
                continue
            if payload.triage_status:
                conn.execute(
                    """
                    UPDATE assets
                    SET primary_node_id = ?, triage_status = ?,
                        classification_reason = '用户批量调整分类', primary_confidence = 1.0,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    WHERE id = ?
                    """,
                    (payload.node_id, payload.triage_status, aid),
                )
            else:
                conn.execute(
                    """
                    UPDATE assets
                    SET primary_node_id = ?,
                        classification_reason = '用户批量调整分类', primary_confidence = 1.0,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                    WHERE id = ?
                    """,
                    (payload.node_id, aid),
                )
            sync_asset_fts(conn, aid)
            updated_count += 1
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "batch_reassigned"})
    return {"updated_count": updated_count, "skipped_locked": skipped_locked, "node_id": payload.node_id}


@router.get("/api/media/{asset_id}/thumb")
def get_thumbnail(asset_id: str, request: Request) -> FileResponse:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT id, source_id, file_name, extension, file_size, current_path, thumb_path FROM assets WHERE id = ?",
            (asset_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="照片不存在")

    thumb = Path(row["thumb_path"]) if row["thumb_path"] else (settings.thumbs_dir / f"{asset_id}.webp")
    if not thumb.exists():
        src_path = Path(row["current_path"])
        if not src_path.exists():
            raise HTTPException(status_code=404, detail="原始文件已丢失")
        from datetime import datetime, timezone

        plugin = request.app.state.registry.resolve_for_path(src_path)
        if plugin is None:
            raise HTTPException(status_code=415, detail="不支持生成此文件的缩略图")
        thumb = plugin.generate_thumbnail(
            AssetInput(
                asset_id=row["id"],
                source_id=row["source_id"] or "",
                path=src_path,
                file_name=row["file_name"],
                extension=row["extension"],
                file_size=row["file_size"],
                file_mtime=datetime.now(timezone.utc),
            ),
            settings.thumbs_dir,
            max_edge=settings.thumb_max_edge,
        )
        if thumb is None or not thumb.exists():
            raise HTTPException(status_code=500, detail="缩略图生成失败")

    return FileResponse(
        thumb,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


def _sniff_browser_safe_mime(src: Path) -> str | None:
    """Detect Chromium-native raster image MIME from file header magic bytes."""
    try:
        with src.open("rb") as fh:
            head = fh.read(32)
    except OSError:
        return None
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


def _needs_preview_transcode(src: Path, sniffed_mime: str | None) -> bool:
    """Return True when file is HEIC/AVIF/TIFF/CMYK or rotated EXIF requiring WebP transcode."""
    if sniffed_mime is None:
        return True
    try:
        from PIL import Image

        with Image.open(src) as im:
            if im.mode not in ("RGB", "RGBA", "L", "LA", "P"):
                return True
            if sniffed_mime == "image/jpeg":
                exif = im.getexif()
                if exif and int(exif.get(274, 1) or 1) not in (1, 0):
                    return True
    except Exception:
        return True
    return False


def _ensure_highres_preview(src: Path, dest: Path, max_edge: int = 1920) -> Path | None:
    """Transcode HEIC/TIFF/AVIF/CMYK/disguised-JPG assets into browser-ready RGB WebP."""
    try:
        src_mtime = src.stat().st_mtime
        if dest.exists() and dest.stat().st_mtime >= src_mtime and dest.stat().st_size > 0:
            return dest
    except OSError:
        pass

    try:
        from PIL import Image, ImageOps

        dest.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(src) as im:
            transposed = ImageOps.exif_transpose(im)
            if transposed.mode == "RGBA" or "A" in transposed.mode:
                out_im = transposed.convert("RGBA")
            else:
                out_im = transposed.convert("RGB")
            if max(out_im.size) > max_edge:
                out_im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
            out_im.save(dest, format="WEBP", quality=90, method=4)
        return dest if dest.exists() else None
    except Exception:
        return None


@router.get("/api/media/{asset_id}/preview")
def get_preview_media(asset_id: str, request: Request) -> FileResponse:
    """Serve browser-compatible full/high-res preview (auto-transcoding HEIC/CMYK/disguised extensions)."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT current_path, thumb_path, media_type FROM assets WHERE id = ?",
            (asset_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="照片不存在")

    src = Path(row["current_path"])
    if src.exists() and row["media_type"] == "photo":
        sniffed = _sniff_browser_safe_mime(src)
        if not _needs_preview_transcode(src, sniffed):
            return FileResponse(
                src,
                media_type=sniffed or "image/jpeg",
                headers={"Cache-Control": "public, max-age=86400"},
            )
        cached_preview = settings.previews_dir / f"{asset_id}.webp"
        rendered = _ensure_highres_preview(src, cached_preview, max_edge=max(1600, settings.preview_max_edge))
        if rendered is not None and rendered.exists():
            return FileResponse(
                rendered,
                media_type="image/webp",
                headers={"Cache-Control": "public, max-age=86400"},
            )

    # Fallback gracefully to thumbnail if original moved or unsupported
    thumb = Path(row["thumb_path"]) if row["thumb_path"] else (settings.thumbs_dir / f"{asset_id}.webp")
    if thumb.exists():
        return FileResponse(thumb, media_type="image/webp")
    raise HTTPException(status_code=404, detail="文件预览不可用且原始文件不存在")


@router.get("/api/media/{asset_id}/video")
def get_video(asset_id: str, request: Request, compatibility: bool = False) -> FileResponse:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT current_path FROM assets WHERE id = ? AND is_missing = 0 AND media_type = 'video'",
            (asset_id,),
        ).fetchone()
    if row is None or not (path := Path(row["current_path"])).is_file():
        raise HTTPException(status_code=404, detail="未找到视频原文件")
    preview = playable_video(path, settings.previews_dir, asset_id, compatibility=compatibility)
    if preview is None:
        raise HTTPException(status_code=422, detail="暂无法生成可播放的视频预览")
    return FileResponse(preview[0], media_type=preview[1], headers={"Cache-Control": "private, no-cache"})


@router.get("/api/media/{asset_id}/original")
def get_original(asset_id: str, request: Request) -> FileResponse:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute("SELECT current_path FROM assets WHERE id = ?", (asset_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="照片不存在")
    src = Path(row["current_path"])
    if not src.exists():
        raise HTTPException(status_code=404, detail="文件在磁盘不存在")
    sniffed = _sniff_browser_safe_mime(src)
    mime_type = sniffed or mimetypes.guess_type(str(src))[0] or "application/octet-stream"
    return FileResponse(src, media_type=mime_type)
