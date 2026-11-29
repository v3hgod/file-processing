"""AI Stage-2 control, People cluster management (rename/merge/hide), face crops, and VLM config."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection

router = APIRouter(tags=["ai_people"])


class AnalyzeTriggerRequest(BaseModel):
    asset_ids: list[str] | None = None
    force: bool = False


class RenamePersonRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)


class MergePeopleRequest(BaseModel):
    source_ids: list[str] = Field(..., min_length=1)
    target_id: str


class HidePersonRequest(BaseModel):
    is_hidden: bool = True


class VlmConfigRequest(BaseModel):
    enabled: bool = False
    provider: str = Field(default="ollama", pattern="^(ollama|openai_compat)$")
    base_url: str = "http://127.0.0.1:11434"
    model: str = "qwen2.5vl:7b"
    api_key: str = ""


@router.get("/api/ai/status")
def get_ai_status(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    ai_manager = request.app.state.ai_manager
    with get_db_connection(settings.db_path) as conn:
        pending_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM assets
            WHERE is_missing = 0 AND media_type = 'photo' AND analysis_status IN ('pending', 'fast_done')
            """
        ).fetchone()
        done_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM assets
            WHERE is_missing = 0 AND media_type = 'photo' AND analysis_status = 'done'
            """
        ).fetchone()
        vec_row = conn.execute("SELECT COUNT(*) AS cnt FROM asset_embeddings").fetchone()
    status_data = ai_manager.get_status()
    status_data["counts"] = {
        "pending_stage2": pending_row["cnt"] if pending_row else 0,
        "done_stage2": done_row["cnt"] if done_row else 0,
        "indexed_vectors": vec_row["cnt"] if vec_row else 0,
    }
    return status_data


@router.post("/api/ai/analyze-pending", status_code=202)
def trigger_ai_analysis(
    request: Request,
    payload: AnalyzeTriggerRequest | None = None,
) -> dict[str, Any]:
    ai_manager = request.app.state.ai_manager
    return ai_manager.start_analyze_pending(
        asset_ids=payload.asset_ids if payload else None,
        force=payload.force if payload else False,
    )


@router.get("/api/ai/vlm-config")
def get_vlm_config(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
        ).fetchone()
    if not row:
        return {"enabled": False, "provider": "ollama", "base_url": "http://127.0.0.1:11434", "model": "qwen2.5vl:7b", "api_key": ""}
    data = json.loads(row["value_json"])
    if data.get("api_key"):
        data["api_key"] = "***"
    return data


@router.put("/api/ai/vlm-config")
def update_vlm_config(payload: VlmConfigRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        existing_row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = 'vlm_config'"
        ).fetchone()
        existing = json.loads(existing_row["value_json"]) if existing_row else {}
        api_key = existing.get("api_key", "") if payload.api_key == "***" else payload.api_key
        saved = {
            "enabled": payload.enabled,
            "provider": payload.provider,
            "base_url": payload.base_url.strip(),
            "model": payload.model.strip(),
            "api_key": api_key,
        }
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json)
            VALUES ('vlm_config', ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            """,
            (json.dumps(saved, ensure_ascii=False),),
        )
        conn.commit()
    return {"saved": True, "enabled": payload.enabled, "provider": payload.provider, "model": payload.model}


@router.get("/api/faces/{face_id}/thumb")
def get_face_thumb(face_id: str, request: Request) -> FileResponse:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT thumb_crop_path FROM asset_faces WHERE id = ?",
            (face_id,),
        ).fetchone()
    if row is None or not row["thumb_crop_path"]:
        raise HTTPException(status_code=404, detail="人脸头像切片不存在")
    path = Path(row["thumb_crop_path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="人脸切片文件缺失")
    return FileResponse(path, media_type="image/webp")


@router.patch("/api/people/{person_id}")
def rename_person(person_id: str, payload: RenamePersonRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    new_name = payload.name.strip()
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            """
            UPDATE people
            SET name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_name, person_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="人物不存在")
        asset_rows = conn.execute(
            "SELECT DISTINCT asset_id FROM asset_faces WHERE person_id = ?",
            (person_id,),
        ).fetchall()
        for r in asset_rows:
            sync_asset_fts(conn, r["asset_id"])
        conn.commit()
    return {"id": person_id, "name": new_name}


@router.post("/api/people/merge")
def merge_people(payload: MergePeopleRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        target = conn.execute("SELECT id FROM people WHERE id = ?", (payload.target_id,)).fetchone()
        if target is None:
            raise HTTPException(status_code=404, detail="目标人物不存在")
        merged_sources = [sid for sid in payload.source_ids if sid != payload.target_id]
        if not merged_sources:
            return {"target_id": payload.target_id, "merged": 0}
        ph = ",".join("?" for _ in merged_sources)
        affected_assets = conn.execute(
            f"SELECT DISTINCT asset_id FROM asset_faces WHERE person_id IN ({ph})",
            merged_sources,
        ).fetchall()
        conn.execute(
            f"UPDATE asset_faces SET person_id = ? WHERE person_id IN ({ph})",
            [payload.target_id, *merged_sources],
        )
        conn.execute(
            f"UPDATE people SET merged_into_id = ?, is_hidden = 1 WHERE id IN ({ph})",
            [payload.target_id, *merged_sources],
        )
        for r in affected_assets:
            sync_asset_fts(conn, r["asset_id"])
        conn.commit()
    return {"target_id": payload.target_id, "merged": len(merged_sources)}


@router.patch("/api/people/{person_id}/hide")
def hide_person(person_id: str, payload: HidePersonRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cur = conn.execute(
            "UPDATE people SET is_hidden = ? WHERE id = ?",
            (1 if payload.is_hidden else 0, person_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="人物不存在")
        conn.commit()
    return {"id": person_id, "is_hidden": payload.is_hidden}
