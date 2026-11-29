"""System overview dashboard, version checking, and update download endpoints."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from app.db.session import get_db_connection
from app.services.dedup_service import list_duplicate_groups
from app.services.updater import (
    APP_NAME,
    APP_VERSION,
    check_remote_version,
    get_update_config,
    save_update_config,
)

router = APIRouter(prefix="/api/system", tags=["system"])


class UpdateConfigRequest(BaseModel):
    auto_check: bool | None = None
    primary_url: str | None = None
    backup_url: str | None = None
    custom_url: str | None = None
    ignored_version: str | None = None


class DownloadUpdateRequest(BaseModel):
    url: str
    sha256: str = ""
    file_name: str = "文件处理-更新安装包.exe"


@router.get("/overview")
def get_system_overview(request: Request) -> dict[str, Any]:
    """Aggregate pure-Chinese dashboard metrics for the Home View."""
    settings = request.app.state.settings
    week_ago = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()

    with get_db_connection(settings.db_path) as conn:
        total_photos = conn.execute(
            "SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND media_type = 'photo'"
        ).fetchone()["c"]
        weekly_new = conn.execute(
            "SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND created_at >= ?",
            (week_ago,),
        ).fetchone()["c"]
        categorized = conn.execute(
            "SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND primary_node_id IS NOT NULL"
        ).fetchone()["c"]

        cat_count = conn.execute(
            "SELECT COUNT(*) AS c FROM taxonomy_nodes WHERE media_type = 'photo' AND level = 1 AND is_enabled = 1"
        ).fetchone()["c"]
        sub_count = conn.execute(
            "SELECT COUNT(*) AS c FROM taxonomy_nodes WHERE media_type = 'photo' AND level >= 2 AND is_enabled = 1"
        ).fetchone()["c"]

        sources_count = conn.execute("SELECT COUNT(*) AS c FROM media_sources").fetchone()["c"]
        watching_count = conn.execute(
            "SELECT COUNT(*) AS c FROM media_sources WHERE watch_enabled = 1"
        ).fetchone()["c"]

        people_count = conn.execute(
            "SELECT COUNT(*) AS c FROM people WHERE is_hidden = 0 AND merged_into_id IS NULL"
        ).fetchone()["c"]
        cities_count = conn.execute(
            """
            SELECT COUNT(DISTINCT COALESCE(NULLIF(city, ''), province)) AS c
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND (pd.city IS NOT NULL OR pd.province IS NOT NULL)
            """
        ).fetchone()["c"]

        pending_proposals = conn.execute(
            "SELECT COUNT(*) AS c FROM organization_proposals WHERE status IN ('pending', 'modified', 'approved')"
        ).fetchone()["c"]
        junk_count = conn.execute(
            "SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND triage_status = 'junk_suspected'"
        ).fetchone()["c"]

        recent_batches = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM execution_batches ORDER BY created_at DESC LIMIT 5"
            ).fetchall()
        ]
        recent_albums = [
            {
                "id": r["id"],
                "title": r["title"],
                "album_type": r["album_type"],
                "cover_asset_id": r["cover_asset_id"],
                "asset_count": r["asset_count"],
            }
            for r in conn.execute(
                """
                SELECT al.*, COUNT(aa.asset_id) AS asset_count
                FROM albums al
                LEFT JOIN album_assets aa ON aa.album_id = al.id
                GROUP BY al.id
                ORDER BY al.updated_at DESC, al.created_at DESC
                LIMIT 6
                """
            ).fetchall()
        ]

        dedup_info = list_duplicate_groups(conn, max_hamming=6)

    categorized_pct = round((categorized * 100) / total_photos) if total_photos > 0 else 100

    return {
        "app_name": APP_NAME,
        "version": APP_VERSION,
        "total_photos": total_photos,
        "weekly_new": weekly_new,
        "categorized_pct": categorized_pct,
        "categories_count": cat_count,
        "subcategories_count": sub_count,
        "sources_count": sources_count,
        "watching_count": watching_count,
        "dedup_groups_count": dedup_info["exact_count"] + dedup_info["similar_count"],
        "dedup_exact_count": dedup_info["exact_count"],
        "dedup_reclaimable_bytes": dedup_info["total_reclaimable_bytes"],
        "people_count": people_count,
        "cities_count": cities_count,
        "pending_proposals_count": pending_proposals,
        "junk_suspected_count": junk_count,
        "recent_batches": recent_batches,
        "recent_albums": recent_albums,
    }


@router.get("/version")
def get_version_info(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cfg = get_update_config(conn)
    return {
        "app_name": APP_NAME,
        "version": APP_VERSION,
        "platform": "win_x64",
        "update_config": cfg,
    }


@router.put("/update-config")
def put_update_config(payload: UpdateConfigRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        updated = save_update_config(conn, payload.model_dump(exclude_none=True))
    return {"update_config": updated}


@router.post("/check-update")
def post_check_update(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        cfg = get_update_config(conn)
    return check_remote_version(cfg, current_version=APP_VERSION)


@router.post("/download-update", status_code=202)
def post_download_update(payload: DownloadUpdateRequest, request: Request) -> dict[str, Any]:
    if not payload.url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="无效的更新下载地址")
    mgr = request.app.state.update_manager
    return mgr.start_download(
        url=payload.url,
        expected_sha256=payload.sha256,
        file_name=payload.file_name,
    )


@router.get("/update-progress")
def get_update_progress(request: Request) -> dict[str, Any]:
    return request.app.state.update_manager.get_state()
