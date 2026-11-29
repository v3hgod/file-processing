"""Asset listing, timeline grouping, node assignment, and cached media streaming."""

from __future__ import annotations

import mimetypes
import sqlite3
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.db.fts_sync import build_fts_match_query, sync_asset_fts
from app.db.session import get_db_connection
from app.plugins.base import AssetInput
from app.plugins.photo.fast_meta import PhotoAnalyzerPlugin
from app.services.events import event_bus
from app.services.taxonomy_service import get_descendant_ids

router = APIRouter(tags=["assets"])


class AssignNodeRequest(BaseModel):
    node_id: str
    triage_status: str | None = None


class BatchAssignNodeRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    node_id: str
    triage_status: str | None = None


def query_assets_shared(
    conn: sqlite3.Connection,
    *,
    node_id: str | None = None,
    album_id: str | None = None,
    person_id: str | None = None,
    triage_status: str | None = None,
    dominant_subject: str | None = None,
    city: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    q: str | None = None,
    asset_ids_filter: list[str] | None = None,
    limit: int = 120,
    offset: int = 0,
) -> tuple[int, list[dict[str, Any]]]:
    """Unified relational + FTS5 asset query shared by Gallery, Timeline, and Super Search."""
    where: list[str] = ["a.is_missing = 0"]
    params: list[Any] = []
    joins: list[str] = [
        "LEFT JOIN photo_details pd ON pd.asset_id = a.id",
        "LEFT JOIN taxonomy_nodes tn ON tn.id = a.primary_node_id",
    ]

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

    if triage_status and triage_status != "all":
        where.append("a.triage_status = ?")
        params.append(triage_status)

    if dominant_subject:
        where.append("pd.dominant_subject = ?")
        params.append(dominant_subject)

    if city:
        where.append("(pd.city = ? OR pd.province = ?)")
        params.extend([city, city])

    if date_from:
        where.append("a.captured_at >= ?")
        params.append(date_from)

    if date_to:
        where.append("a.captured_at <= ?")
        params.append(date_to)

    if q and q.strip():
        fts_query = build_fts_match_query(q)
        if fts_query:
            where.append(
                """
                (
                    a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?)
                    OR a.file_name LIKE ?
                    OR a.current_path LIKE ?
                )
                """
            )
            like_val = f"%{q.strip()}%"
            params.extend([fts_query, like_val, like_val])
        else:
            like_val = f"%{q.strip()}%"
            where.append("(a.file_name LIKE ? OR a.current_path LIKE ?)")
            params.extend([like_val, like_val])

    join_sql = "\n".join(joins)
    where_sql = " AND ".join(where)

    total_row = conn.execute(
        f"SELECT COUNT(DISTINCT a.id) AS total FROM assets a {join_sql} WHERE {where_sql}",
        params,
    ).fetchone()
    total = total_row["total"] if total_row else 0

    rows = conn.execute(
        f"""
        SELECT DISTINCT
            a.id, a.media_type, a.file_name, a.extension, a.current_path,
            a.file_size, a.blur_score, a.width, a.height, a.captured_at, a.triage_status,
            a.junk_reason, a.primary_node_id, a.primary_confidence,
            a.classification_reason, a.preview_status,
            tn.name AS node_name,
            pd.camera_make, pd.camera_model, pd.latitude, pd.longitude,
            pd.country, pd.province, pd.city, pd.dominant_subject, pd.is_screenshot,
            pd.face_count, pd.ocr_text
        FROM assets a
        {join_sql}
        WHERE {where_sql}
        ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC, a.created_at DESC
        LIMIT ? OFFSET ?
        """,
        [*params, limit, offset],
    ).fetchall()

    items = [
        {
            "id": r["id"],
            "media_type": r["media_type"],
            "file_name": r["file_name"],
            "extension": r["extension"],
            "current_path": r["current_path"],
            "file_size": r["file_size"],
            "blur_score": r["blur_score"],
            "width": r["width"],
            "height": r["height"],
            "captured_at": r["captured_at"],
            "triage_status": r["triage_status"],
            "junk_reason": r["junk_reason"],
            "primary_node_id": r["primary_node_id"],
            "node_name": r["node_name"],
            "primary_confidence": r["primary_confidence"],
            "classification_reason": r["classification_reason"],
            "preview_status": r["preview_status"],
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


@router.get("/api/assets")
def list_assets(
    request: Request,
    node_id: str | None = None,
    album_id: str | None = None,
    person_id: str | None = None,
    triage_status: str | None = None,
    dominant_subject: str | None = None,
    city: str | None = None,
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
            triage_status=triage_status,
            dominant_subject=dominant_subject,
            city=city,
            q=q,
            limit=limit,
            offset=offset,
        )
    return {"total": total, "limit": limit, "offset": offset, "items": items}


@router.get("/api/timeline")
def get_timeline(
    request: Request,
    triage_status: str | None = Query(default="normal"),
    node_id: str | None = None,
    q: str | None = None,
    limit: int = Query(default=200, ge=1, le=600),
    offset: int = Query(default=0, ge=0),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        total, items = query_assets_shared(
            conn,
            node_id=node_id,
            triage_status=triage_status,
            q=q,
            limit=limit,
            offset=offset,
        )

    groups_map: dict[str, dict[str, Any]] = {}
    for item in items:
        ts = item.get("captured_at") or ""
        ym = ts[:7] if len(ts) >= 7 else "未知时间"
        if ym not in groups_map:
            label = f"{ym[:4]}年{int(ym[5:7])}月" if len(ym) == 7 and ym[4] == "-" else ym
            groups_map[ym] = {"year_month": ym, "label": label, "items": []}
        groups_map[ym]["items"].append(item)

    groups = [
        {"year_month": g["year_month"], "label": g["label"], "count": len(g["items"]), "items": g["items"]}
        for g in groups_map.values()
    ]
    return {"total": total, "groups": groups}


@router.patch("/api/assets/{asset_id}/assign-node")
def assign_node(asset_id: str, payload: AssignNodeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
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
    with get_db_connection(settings.db_path) as conn:
        node = conn.execute("SELECT id, name FROM taxonomy_nodes WHERE id = ?", (payload.node_id,)).fetchone()
        if node is None:
            raise HTTPException(status_code=404, detail="目标分类节点不存在")
        for aid in payload.asset_ids:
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
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "batch_reassigned"})
    return {"updated_count": len(payload.asset_ids), "node_id": payload.node_id}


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

        plugin: PhotoAnalyzerPlugin = request.app.state.photo_plugin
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
    mime_type, _ = mimetypes.guess_type(str(src))
    return FileResponse(src, media_type=mime_type or "application/octet-stream")
