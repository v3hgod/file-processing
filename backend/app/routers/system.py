"""System overview dashboard, version checking, and update download endpoints."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.db.session import get_db_connection
from app.services.dedup_service import list_duplicate_groups
from app.services.organizer import enrich_execution_batches
from app.services.updater import (
    APP_NAME,
    APP_VERSION,
    check_remote_version,
    get_update_config,
    save_update_config,
)

router = APIRouter(prefix="/api/system", tags=["system"])

DEFAULT_USER_PREFERENCES: dict[str, Any] = {
    "theme_mode": "light",
    "accent_color": "#0066ff",
    "density": "standard",
    "grid_thumb_size": 164,
    "show_card_badges": True,
    "show_donate_card": True,
    "default_organize_mode": "copy",
    "default_target_root": "",
    "default_junk_strategy": "quarantine",
    "materialize_event_albums": True,
    "default_rename_template": "{YYYYMMDD}_{地点}_{小类}_{序号}",
    "custom_rename_presets": [],
    "cluster_custom_enabled": False,
    "cluster_max_gap_hours": 24,
    "cluster_max_distance_km": 45,
    "cluster_min_assets": 4,
    "confirm_batch_threshold": 50,
    "offline_privacy_lock": True,
}


class CustomRenamePresetItem(BaseModel):
    id: str
    name: str
    template: str


class UserPreferencesRequest(BaseModel):
    theme_mode: str | None = None
    accent_color: str | None = None
    density: str | None = None
    grid_thumb_size: int | None = Field(default=None, ge=110, le=260)
    show_card_badges: bool | None = None
    show_donate_card: bool | None = None
    default_organize_mode: str | None = Field(default=None, pattern="^(copy|move)$")
    default_target_root: str | None = None
    default_junk_strategy: str | None = Field(default=None, pattern="^(quarantine|receipts)$")
    materialize_event_albums: bool | None = None
    default_rename_template: str | None = None
    custom_rename_presets: list[CustomRenamePresetItem] | None = None
    cluster_custom_enabled: bool | None = None
    cluster_max_gap_hours: float | None = Field(default=None, ge=1, le=168)
    cluster_max_distance_km: float | None = Field(default=None, ge=1, le=500)
    cluster_min_assets: int | None = Field(default=None, ge=2, le=50)
    confirm_batch_threshold: int | None = Field(default=None, ge=1, le=5000)
    offline_privacy_lock: bool | None = None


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

        recent_batch_rows = conn.execute(
            "SELECT * FROM execution_batches ORDER BY created_at DESC LIMIT 8"
        ).fetchall()
        recent_batches = enrich_execution_batches(conn, recent_batch_rows)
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


def _load_preferences(conn: Any) -> dict[str, Any]:
    row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'user_preferences'"
    ).fetchone()
    stored = json.loads(row["value_json"]) if row else {}
    merged = {**DEFAULT_USER_PREFERENCES, **stored}

    exec_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'execution_mode'"
    ).fetchone()
    if exec_row:
        ec = json.loads(exec_row["value_json"])
        if ec.get("target_root") and not stored.get("default_target_root"):
            merged["default_target_root"] = ec["target_root"]
        if ec.get("mode") in ("copy", "move") and "default_organize_mode" not in stored:
            merged["default_organize_mode"] = ec["mode"]
    return merged


def _lock_stats(conn: Any) -> dict[str, int]:
    s_cnt = conn.execute("SELECT COUNT(*) AS c FROM media_sources WHERE COALESCE(is_locked, 0) = 1").fetchone()["c"]
    a_cnt = conn.execute("SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND COALESCE(is_locked, 0) = 1").fetchone()["c"]
    return {"locked_sources_count": int(s_cnt), "locked_assets_count": int(a_cnt)}


@router.get("/preferences")
def get_user_preferences(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        prefs = _load_preferences(conn)
        locks = _lock_stats(conn)
    return {"preferences": prefs, **locks}


@router.put("/preferences")
def update_user_preferences(payload: UserPreferencesRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    updates = payload.model_dump(exclude_none=True)
    with get_db_connection(settings.db_path) as conn:
        current = _load_preferences(conn)
        merged = {**current, **updates}
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json, updated_at)
            VALUES ('user_preferences', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (json.dumps(merged, ensure_ascii=False),),
        )

        # Keep execution_mode & album_clustering synchronized with user DIY preferences
        exec_row = conn.execute("SELECT value_json FROM app_settings WHERE key = 'execution_mode'").fetchone()
        exec_cfg = json.loads(exec_row["value_json"]) if exec_row else {}
        exec_cfg["mode"] = merged["default_organize_mode"]
        exec_cfg["target_root"] = merged["default_target_root"]
        exec_cfg["materialize_event_albums"] = bool(merged["materialize_event_albums"])
        exec_cfg["junk_strategy"] = merged["default_junk_strategy"]
        conn.execute(
            """
            INSERT INTO app_settings (key, value_json, updated_at)
            VALUES ('execution_mode', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (json.dumps(exec_cfg, ensure_ascii=False),),
        )

        if merged.get("cluster_custom_enabled"):
            conn.execute(
                """
                INSERT INTO app_settings (key, value_json, updated_at)
                VALUES ('album_clustering', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                ON CONFLICT(key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = excluded.updated_at
                """,
                (
                    json.dumps(
                        {
                            "max_gap_hours": merged["cluster_max_gap_hours"],
                            "max_distance_km": merged["cluster_max_distance_km"],
                            "min_assets_per_event_album": merged["cluster_min_assets"],
                        },
                        ensure_ascii=False,
                    ),
                ),
            )
        conn.commit()
        locks = _lock_stats(conn)
    return {"preferences": merged, **locks}
