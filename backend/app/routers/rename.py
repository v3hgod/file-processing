"""Rule-based batch rename preview and execution endpoints."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from app.db.session import get_db_connection
from app.services.rename_service import (
    RENAME_PRESETS,
    build_rename_preview,
    execute_rename_plan,
)

router = APIRouter(prefix="/api/rename", tags=["rename"])


class RenamePreviewRequest(BaseModel):
    template: str = Field(..., min_length=1, max_length=200)
    asset_ids: list[str] | None = None
    node_id: str | None = None
    album_id: str | None = None
    person_id: str | None = None
    city: str | None = None
    limit: int = Field(default=400, ge=1, le=1000)


class RenameExecuteItem(BaseModel):
    asset_id: str
    new_name: str


class RenameExecuteRequest(BaseModel):
    items: list[RenameExecuteItem] = Field(..., min_length=1)
    scope_label: str | None = None


@router.get("/presets")
def get_rename_presets() -> dict[str, Any]:
    return {
        "presets": RENAME_PRESETS,
        "variables": [
            {"token": "{YYYYMMDD}", "label": "拍摄日期"},
            {"token": "{HHmmss}", "label": "拍摄时间"},
            {"token": "{大类}", "label": "一级大类"},
            {"token": "{小类}", "label": "二级小类"},
            {"token": "{图集}", "label": "所属图集"},
            {"token": "{地点}", "label": "城市/地点"},
            {"token": "{人物}", "label": "人物姓名"},
            {"token": "{相机}", "label": "相机型号"},
            {"token": "{类型}", "label": "文件类型"},
            {"token": "{原文件名}", "label": "原文件名"},
            {"token": "{序号}", "label": "三位序号"},
        ],
    }


@router.post("/preview")
def preview_rename(payload: RenamePreviewRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        items = build_rename_preview(
            conn,
            template=payload.template,
            asset_ids=payload.asset_ids,
            node_id=payload.node_id,
            album_id=payload.album_id,
            person_id=payload.person_id,
            city=payload.city,
            limit=payload.limit,
        )
    return {
        "total": len(items),
        "changed_count": sum(1 for it in items if it["changed"]),
        "items": items,
    }


@router.post("/execute")
def execute_rename(payload: RenameExecuteRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        return execute_rename_plan(
            conn,
            items=[it.model_dump() for it in payload.items],
            scope_label=payload.scope_label,
        )
