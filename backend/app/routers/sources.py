"""Media source folder management and scan orchestration endpoints."""

from __future__ import annotations

import json
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.db.session import get_db_connection

router = APIRouter(prefix="/api/sources", tags=["sources"])


class AddSourcesRequest(BaseModel):
    paths: list[str] = Field(..., min_length=1)
    watch_enabled: bool = False


class ToggleWatchRequest(BaseModel):
    watch_enabled: bool


class ToggleSourceLockRequest(BaseModel):
    is_locked: bool


class TriggerScanRequest(BaseModel):
    source_ids: list[str] | None = None


@router.get("")
def list_sources(request: Request) -> list[dict]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            """
            SELECT ms.*, COUNT(a.id) AS asset_count
            FROM media_sources ms
            LEFT JOIN assets a ON a.source_id = ms.id AND a.is_missing = 0
            GROUP BY ms.id
            ORDER BY ms.created_at DESC
            """
        ).fetchall()
    return [
        {
            "id": r["id"],
            "path": r["path"],
            "label": r["label"],
            "enabled_media_types": json.loads(r["enabled_media_types"] or '["photo"]'),
            "watch_enabled": bool(r["watch_enabled"]),
            "is_locked": bool(r["is_locked"]) if "is_locked" in r.keys() else False,
            "last_scanned_at": r["last_scanned_at"],
            "asset_count": r["asset_count"],
            "created_at": r["created_at"],
        }
        for r in rows
    ]


@router.post("")
def add_sources(payload: AddSourcesRequest, request: Request) -> dict:
    settings = request.app.state.settings
    added: list[dict] = []
    with get_db_connection(settings.db_path) as conn:
        for raw_path in payload.paths:
            cleaned_path = raw_path.strip().strip('"').strip("'")
            if not cleaned_path:
                continue
            folder = Path(cleaned_path).expanduser().resolve()
            if not folder.exists() or not folder.is_dir():
                raise HTTPException(status_code=400, detail=f"文件夹不存在或无法访问: {cleaned_path}")
            norm_path = str(folder)
            existing = conn.execute(
                "SELECT id, path, label FROM media_sources WHERE path = ?",
                (norm_path,),
            ).fetchone()
            if existing is not None:
                added.append({"id": existing["id"], "path": existing["path"], "label": existing["label"]})
                continue
            source_id = uuid.uuid4().hex
            label = folder.name or norm_path
            conn.execute(
                """
                INSERT INTO media_sources (id, path, label, watch_enabled)
                VALUES (?, ?, ?, ?)
                """,
                (source_id, norm_path, label, 1 if payload.watch_enabled else 0),
            )
            added.append({"id": source_id, "path": norm_path, "label": label})
        conn.commit()
    return {"sources": added}


@router.patch("/{source_id}/watch")
def toggle_watch(source_id: str, payload: ToggleWatchRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            "UPDATE media_sources SET watch_enabled = ? WHERE id = ?",
            (1 if payload.watch_enabled else 0, source_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到对应目录源")
    watcher_manager = getattr(request.app.state, "watcher_manager", None)
    if watcher_manager is not None:
        watcher_manager.sync_from_db()
    return {"id": source_id, "watch_enabled": payload.watch_enabled}


@router.patch("/{source_id}/lock")
def toggle_source_lock(source_id: str, payload: ToggleSourceLockRequest, request: Request) -> dict:
    """Lock/unlock an entire media library source against global mutations."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            "UPDATE media_sources SET is_locked = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            (1 if payload.is_locked else 0, source_id),
        )
        conn.commit()
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到对应目录源")
    return {"id": source_id, "is_locked": payload.is_locked}


@router.delete("/{source_id}")
def remove_source(source_id: str, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT COALESCE(is_locked, 0) AS is_locked FROM media_sources WHERE id = ?",
            (source_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="未找到对应目录源")
        if row["is_locked"]:
            raise HTTPException(status_code=409, detail="该图库源已锁定（只新增不删减），请先解锁后再移除")
        conn.execute("DELETE FROM media_sources WHERE id = ?", (source_id,))
        conn.commit()
    watcher_manager = getattr(request.app.state, "watcher_manager", None)
    if watcher_manager is not None:
        watcher_manager.sync_from_db()
    return {"deleted": source_id}


@router.post("/scan", status_code=202)
def trigger_scan(request: Request, payload: TriggerScanRequest | None = None) -> dict:
    scan_manager = request.app.state.scan_manager
    source_ids = payload.source_ids if payload else None
    return scan_manager.start_scan(source_ids=source_ids)


@router.get("/scan/status")
def get_scan_status(request: Request) -> dict:
    return request.app.state.scan_manager.get_status()
