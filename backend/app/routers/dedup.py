"""Duplicate detection, four-layer safety verification, and one-click auto-dedup endpoints."""

from __future__ import annotations

import json
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.services.events import event_bus
from app.services.dedup_service import (
    apply_triage_action,
    auto_dedup_execute,
    get_dedup_settings,
    list_duplicate_groups,
    list_recoverable_assets,
    trash_junk_assets,
)

router = APIRouter(prefix="/api/dedup", tags=["dedup"])


class TriageUpdateRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    triage_status: str = Field(..., pattern="^(normal|junk_confirmed|ignored)$")
    junk_reason: str | None = None


class TrashJunkRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    delete_mode: str = Field(default="trash", pattern="^(trash|permanent)$")


class DeletePairItem(BaseModel):
    asset_id: str
    keep_id: str


class AutoDedupRequest(BaseModel):
    scope: str = Field(default="exact_only", pattern="^(exact_only|exact_and_high_burst)$")
    delete_mode: str = Field(default="trash", pattern="^(trash|permanent)$")
    selected_deletes: list[DeletePairItem] | None = None
    max_hamming: int = Field(default=6, ge=0, le=16)


class DedupSettingsRequest(BaseModel):
    auto_dedup_after_scan: bool = False
    auto_scope: str = Field(default="exact_only", pattern="^(exact_only|exact_and_high_burst)$")
    delete_mode: str = Field(default="trash", pattern="^(trash|permanent)$")


class BurstAlbumRequest(BaseModel):
    group_id: str
    asset_ids: list[str] = Field(min_length=2, max_length=600)
    cover_id: str | None = None
    max_hamming: int = Field(default=6, ge=0, le=16)


@router.get("/groups")
def get_dedup_groups(
    request: Request,
    max_hamming: int = Query(default=6, ge=0, le=16),
) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return list_duplicate_groups(conn, max_hamming=max_hamming)


@router.post("/burst-album")
def create_burst_album(payload: BurstAlbumRequest, request: Request) -> dict:
    ids = sorted(set(payload.asset_ids))
    with get_db_connection(request.app.state.settings.db_path) as conn:
        groups = list_duplicate_groups(conn, max_hamming=payload.max_hamming)["similar_groups"]
        group = next((group for group in groups if group["group_id"] == payload.group_id), None)
        if not group or group["similarity_level"] != "high_burst" or ids != sorted(item["id"] for item in group["items"]):
            raise HTTPException(409, "连拍组已变化，请刷新后重试")
        cover = payload.cover_id or group["recommended_keep_id"]
        if cover not in ids:
            raise HTTPException(400, "封面必须来自所选连拍组")
        album_id = uuid.uuid5(uuid.NAMESPACE_OID, "organizer-burst:" + "|".join(ids)).hex
        conn.execute("BEGIN IMMEDIATE")
        with conn:
            marks = ",".join("?" for _ in ids)
            assets = conn.execute(
                f"""
                SELECT id, COALESCE(captured_at, file_mtime) AS timestamp
                FROM assets WHERE is_missing = 0 AND id IN ({marks})
                ORDER BY timestamp, id
                """,
                ids,
            ).fetchall()
            if len(assets) != len(ids):
                raise HTTPException(409, "部分连拍照片已移出图库，请刷新后重试")
            if conn.execute("SELECT 1 FROM albums WHERE id = ?", (album_id,)).fetchone():
                return {"album_id": album_id, "created": False, "count": len(ids)}
            start = assets[0]["timestamp"]
            title = f"连拍 · {start[:16].replace('T', ' ')}"
            conn.execute(
                """
                INSERT OR IGNORE INTO album_themes(id, name, icon, sort_order, is_system)
                VALUES ('theme_burst', '连拍', '📷', 60, 0)
                """
            )
            conn.execute(
                """
                INSERT INTO albums(id, title, album_type, theme_category, cover_asset_id, start_at, end_at, is_locked)
                VALUES (?, ?, 'virtual_curated', '连拍', ?, ?, ?, 1)
                """,
                (album_id, title, cover, start, assets[-1]["timestamp"]),
            )
            for order, asset in enumerate(assets):
                conn.execute(
                    "INSERT INTO album_assets(album_id, asset_id, sort_order, added_source) VALUES (?, ?, ?, 'manual')",
                    (album_id, asset["id"], order),
                )
                sync_asset_fts(conn, asset["id"])
    event_bus.publish_sync("taxonomy.updated", {"reason": "burst_album_created"})
    return {"album_id": album_id, "created": True, "count": len(ids)}


@router.post("/auto-clean")
def api_auto_clean(payload: AutoDedupRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        try:
            return auto_dedup_execute(
                conn,
                scope=payload.scope,
                delete_mode=payload.delete_mode,
                selected_deletes=[d.model_dump() for d in payload.selected_deletes]
                if payload.selected_deletes is not None
                else None,
                max_hamming=payload.max_hamming,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/settings")
def api_get_dedup_settings(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return get_dedup_settings(conn)


@router.put("/settings")
def api_save_dedup_settings(payload: DedupSettingsRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    data = payload.model_dump()
    with get_db_connection(settings.db_path) as conn:
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json)
            VALUES ('dedup_settings', ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            """,
            (json.dumps(data, ensure_ascii=False),),
        )
        conn.commit()
    return data


@router.post("/triage")
def update_triage(payload: TriageUpdateRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        updated = apply_triage_action(
            conn,
            asset_ids=payload.asset_ids,
            triage_status=payload.triage_status,
            junk_reason=payload.junk_reason,
        )
    return {"updated": updated, "triage_status": payload.triage_status}


@router.post("/trash-junk")
def api_trash_junk(payload: TrashJunkRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        try:
            return trash_junk_assets(
                conn,
                asset_ids=payload.asset_ids,
                delete_mode=payload.delete_mode,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/recoverable")
def api_list_recoverable(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return list_recoverable_assets(conn)
