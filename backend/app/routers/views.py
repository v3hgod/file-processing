"""Albums, People, Places, and Unified Super Search endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.routers.assets import SearchMode, exact_people, photo_search_candidates, query_assets_shared
from app.services.album_clusterer import recluster_event_albums
from app.services.events import event_bus

router = APIRouter(tags=["views"])


class ReclusterAlbumsRequest(BaseModel):
    max_gap_hours: float | None = None
    max_distance_km: float | None = None
    min_assets: int | None = None


class CreateAlbumRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=100)
    album_type: str = "virtual_curated"
    theme_category: str = "事件主题"
    asset_ids: list[str] = Field(default_factory=list)
    description: str | None = None


class UpdateAlbumRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=100)
    theme_category: str | None = None
    is_locked: bool | None = None
    description: str | None = None
    cover_asset_id: str | None = None


class CreateAlbumThemeRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=32)
    icon: str = Field(default="📁", max_length=8)


class AddAlbumAssetsRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)


class SmartCurateAlbumRequest(BaseModel):
    album_id: str | None = None
    title: str = Field(default="", max_length=100)
    theme_category: str = Field(default="事件主题", max_length=32)
    prompt_keywords: str = Field(..., min_length=1)
    scope_type: str = Field(default="all", pattern="^(all|source|node)$")
    scope_id: str | None = None
    tag_name: str | None = None
    asset_ids: list[str] | None = None
    dry_run: bool = True
    limit: int = Field(default=80, ge=1, le=300)


class SearchRequest(BaseModel):
    search_mode: SearchMode = "semantic"
    query: str | None = None
    node_id: str | None = None
    album_id: str | None = None
    person_id: str | None = None
    person_ids: list[str] | None = None
    source_id: str | None = None
    device: str | None = None
    media_kind: str | None = None
    dominant_subject: str | None = None
    city: str | None = None
    cities: list[str] | None = None
    themes: list[str] | None = None
    tags: list[str] | None = None
    year: str | None = None
    year_month: str | None = None
    day: str | None = None
    locked_only: bool | None = None
    date_from: str | None = None
    date_to: str | None = None
    triage_status: str | None = "all"
    limit: int = Field(default=120, ge=1, le=500)
    offset: int = Field(default=0, ge=0)


_THEME_EMOJI: dict[str, str] = {
    "风景": "🏔️",
    "山水自然": "🏔️",
    "景观": "🏞️",
    "露营": "⛺",
    "登山徒步": "🥾",
    "聚餐": "🍲",
    "多人合影": "👥",
    "婚礼": "💒",
    "生日": "🎂",
    "毕业": "🎓",
    "食物": "🍿",
    "美食": "🍜",
    "动物": "🐾",
    "宠物": "🐱",
    "自拍": "🤳",
    "家人": "🏠",
    "朋友": "🤝",
    "证件照": "🪪",
    "旅行足迹": "🧳",
    "城市街景": "🏙️",
    "人文建筑": "🏛️",
    "海滨日落": "🌅",
    "夜景星空": "🌃",
    "运动兴趣": "⚽",
    "日常随拍": "📷",
    "截图与票据": "🧾",
}


@router.get("/api/gallery/facets")
def get_gallery_facets(request: Request) -> dict:
    """Return Quark/Apple-style filter facets: devices, sources, media types, people, places, themes & smart memories."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        device_rows = conn.execute(
            """
            SELECT COALESCE(NULLIF(TRIM(pd.camera_model), ''), '__unknown__') AS val,
                   COUNT(*) AS cnt
            FROM assets a
            LEFT JOIN photo_details pd ON pd.asset_id = a.id
            WHERE a.is_missing = 0 AND a.media_type = 'photo'
            GROUP BY val
            ORDER BY cnt DESC
            """
        ).fetchall()
        devices = [
            {
                "value": r["val"],
                "label": "未记录相机" if r["val"] == "__unknown__" else r["val"],
                "count": r["cnt"],
            }
            for r in device_rows
        ]

        source_rows = conn.execute(
            """
            SELECT ms.id, ms.label, ms.path, COUNT(a.id) AS cnt
            FROM media_sources ms
            LEFT JOIN assets a ON a.source_id = ms.id AND a.is_missing = 0
            GROUP BY ms.id
            HAVING cnt > 0
            ORDER BY cnt DESC
            """
        ).fetchall()
        sources = [
            {"id": r["id"], "label": r["label"] or r["path"], "count": r["cnt"]}
            for r in source_rows
        ]

        mt_row = conn.execute(
            """
            SELECT
                COUNT(*) - COUNT(still.id) AS total_cnt,
                SUM(CASE WHEN a.media_type = 'photo' AND COALESCE(pd.is_screenshot, 0) = 0 THEN 1 ELSE 0 END) AS photo_cnt,
                SUM(CASE WHEN a.media_type = 'photo' AND live_video.id IS NULL THEN 1 ELSE 0 END) AS still_photo_cnt,
                SUM(CASE WHEN a.media_type = 'video' THEN 1 ELSE 0 END) AS video_cnt,
                SUM(CASE WHEN a.media_type = 'video' AND still.id IS NULL THEN 1 ELSE 0 END) AS standalone_video_cnt,
                COUNT(live_video.id) AS live_cnt,
                SUM(CASE WHEN COALESCE(pd.face_count, 0) > 0 THEN 1 ELSE 0 END) AS portrait_cnt,
                SUM(CASE WHEN a.primary_node_id = 'sub_portrait_selfie' THEN 1 ELSE 0 END) AS selfie_cnt,
                (SELECT COUNT(*) FROM screenshot_photos) AS screenshot_cnt,
                SUM(CASE WHEN a.media_type = 'photo' AND a.width > 0 AND a.height > 0 AND (CAST(a.height AS REAL) / a.width >= 2.1 OR CAST(a.width AS REAL) / a.height >= 2.4) THEN 1 ELSE 0 END) AS long_cnt,
                SUM(CASE WHEN LOWER(a.extension) IN ('.gif', '.webp') THEN 1 ELSE 0 END) AS animated_cnt
            FROM assets a
            LEFT JOIN photo_details pd ON pd.asset_id = a.id
            LEFT JOIN live_photo_pairs live ON live.photo_id = a.id
            LEFT JOIN assets live_video ON live_video.id = live.video_id AND live_video.is_missing = 0
            LEFT JOIN live_photo_pairs paired ON paired.video_id = a.id
            LEFT JOIN assets still ON still.id = paired.photo_id AND still.is_missing = 0
            WHERE a.is_missing = 0 AND a.media_type IN ('photo', 'video')
            """
        ).fetchone()
        media_types = [
            {"id": "all", "label": "全部类型", "count": int((mt_row["total_cnt"] if mt_row else 0) or 0)},
            {"id": "photo", "label": "照片原图", "count": int((mt_row["photo_cnt"] if mt_row else 0) or 0)},
            {"id": "still_photo", "label": "静态照片", "count": int(mt_row["still_photo_cnt"] or 0)},
            {"id": "live_photo", "label": "实况照片", "count": int(mt_row["live_cnt"] or 0)},
            {"id": "standalone_video", "label": "独立视频", "count": int(mt_row["standalone_video_cnt"] or 0)},
            {"id": "video", "label": "视频（含实况片段）", "count": int(mt_row["video_cnt"] or 0)},
            {"id": "portrait", "label": "人像画面", "count": int((mt_row["portrait_cnt"] if mt_row else 0) or 0)},
            {"id": "selfie", "label": "自拍", "count": int((mt_row["selfie_cnt"] if mt_row else 0) or 0)},
            {"id": "screenshot", "label": "屏幕截图", "count": int((mt_row["screenshot_cnt"] if mt_row else 0) or 0)},
            {"id": "long", "label": "长图 / 全景", "count": int((mt_row["long_cnt"] if mt_row else 0) or 0)},
            {"id": "animated", "label": "动图", "count": int((mt_row["animated_cnt"] if mt_row else 0) or 0)},
        ]

        people_rows = conn.execute(
            """
            SELECT p.id, p.name, p.display_label, p.cover_face_id, COUNT(DISTINCT af.asset_id) AS cnt
            FROM people p
            JOIN asset_faces af ON af.person_id = p.id
            JOIN assets a ON a.id = af.asset_id
            WHERE p.is_hidden = 0 AND p.merged_into_id IS NULL AND a.is_missing = 0
            GROUP BY p.id
            ORDER BY cnt DESC
            LIMIT 24
            """
        ).fetchall()
        people = [
            {
                "id": r["id"],
                "label": r["name"] or r["display_label"],
                "cover_face_id": r["cover_face_id"],
                "asset_count": r["cnt"],
            }
            for r in people_rows
        ]

        place_rows = conn.execute(
            """
            SELECT COALESCE(NULLIF(pd.city, ''), pd.province) AS city_key,
                   COUNT(*) AS cnt
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND (NULLIF(pd.city, '') IS NOT NULL OR NULLIF(pd.province, '') IS NOT NULL)
            GROUP BY city_key
            ORDER BY cnt DESC
            LIMIT 24
            """
        ).fetchall()
        places = [{"city": r["city_key"], "label": r["city_key"], "asset_count": r["cnt"]} for r in place_rows]

        # Combine populated taxonomy sub-categories + AI/CLIP semantic tags into Quark-style "事物/主题" chips
        theme_counts: dict[str, int] = {}
        for r in conn.execute(
            "SELECT name FROM tag_definitions"
        ).fetchall():
            theme_counts.setdefault(r["name"], 0)

        for r in conn.execute(
            """
            SELECT tn.name AS theme_name, COUNT(a.id) AS cnt
            FROM taxonomy_nodes tn
            JOIN assets a ON a.primary_node_id = tn.id
            WHERE a.is_missing = 0 AND tn.level >= 1
            GROUP BY tn.name
            """
        ).fetchall():
            theme_counts[r["theme_name"]] = max(theme_counts.get(r["theme_name"], 0), r["cnt"])

        for r in conn.execute(
            """
            SELECT atag.tag_value AS theme_name, COUNT(DISTINCT atag.asset_id) AS cnt
            FROM asset_tags atag
            JOIN assets a ON a.id = atag.asset_id
            WHERE a.is_missing = 0
            GROUP BY atag.tag_value
            """
        ).fetchall():
            name = str(r["theme_name"] or "").strip()
            if name and len(name) <= 16:
                theme_counts[name] = max(theme_counts.get(name, 0), r["cnt"])

        themes = [
            {
                "label": name,
                "emoji": _THEME_EMOJI.get(name, "🏷️"),
                "asset_count": cnt,
            }
            for name, cnt in sorted(theme_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ][:60]

        year_rows = conn.execute(
            """
            SELECT DISTINCT substr(COALESCE(captured_at, file_mtime), 1, 4) AS y
            FROM assets
            WHERE is_missing = 0 AND media_type = 'photo'
            ORDER BY y DESC
            """
        ).fetchall()
        years = [r["y"] for r in year_rows if r["y"] and r["y"].isdigit()]

        month_rows = conn.execute(
            """
            SELECT DISTINCT substr(COALESCE(captured_at, file_mtime), 1, 7) AS ym
            FROM assets
            WHERE is_missing = 0 AND media_type = 'photo'
            ORDER BY ym DESC
            LIMIT 60
            """
        ).fetchall()
        months = [r["ym"] for r in month_rows if r["ym"] and len(r["ym"]) == 7 and r["ym"][4] == "-"]

        # Apple Photos inspired dynamic thematic memories
        smart_defs = [
            {
                "id": "sc_portrait",
                "title": "人物与温情时光",
                "subtitle": "自动汇集正脸人像、自拍与亲友合影",
                "accent": "#e11d48",
                "filter": {"media_kind": "portrait"},
                "sql": "SELECT a.id FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id WHERE a.is_missing = 0 AND COALESCE(pd.face_count, 0) > 0 ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC",
            },
            {
                "id": "sc_travel",
                "title": "城市足迹与远行",
                "subtitle": "含拍摄定位或旅行城市标记的精彩瞬间",
                "accent": "#0284c7",
                "filter": {"dominant_subject": "location"},
                "sql": "SELECT a.id FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id WHERE a.is_missing = 0 AND (pd.city IS NOT NULL OR pd.dominant_subject = 'location') ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC",
            },
            {
                "id": "sc_scenery",
                "title": "自然与风光视界",
                "subtitle": "山河湖海、日落晚霞与户外景观记录",
                "accent": "#059669",
                "filter": {"themes": ["风景", "山水自然", "海滨日落", "人文建筑", "夜景星空"]},
                "sql": "SELECT a.id FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id LEFT JOIN taxonomy_nodes tn ON tn.id = a.primary_node_id WHERE a.is_missing = 0 AND (pd.dominant_subject = 'landscape' OR tn.parent_id = 'cat_photo_landscape') ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC",
            },
            {
                "id": "sc_life",
                "title": "美食、萌宠与生活烟火",
                "subtitle": "聚餐美食、毛孩子陪伴与日常温暖片段",
                "accent": "#d97706",
                "filter": {"themes": ["美食", "食物", "聚餐", "宠物", "动物", "日常随拍"]},
                "sql": "SELECT a.id FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id LEFT JOIN taxonomy_nodes tn ON tn.id = a.primary_node_id WHERE a.is_missing = 0 AND ((pd.dominant_subject = 'life' AND COALESCE(pd.is_screenshot, 0) = 0) OR tn.id IN ('sub_life_food', 'sub_life_pet', 'sub_life_daily')) ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC",
            },
            {
                "id": "sc_screenshots",
                "title": "截图、票据与速记备忘",
                "subtitle": "集中查看截屏与电子单据，便于批量整理或清理",
                "accent": "#475569",
                "filter": {"media_kind": "screenshot"},
                "sql": "SELECT a.id FROM assets a LEFT JOIN photo_details pd ON pd.asset_id = a.id WHERE a.is_missing = 0 AND (COALESCE(pd.is_screenshot, 0) = 1 OR a.junk_reason = 'screenshot' OR a.primary_node_id = 'sub_life_receipts') ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC",
            },
            {
                "id": "sc_capture_album",
                "title": "截图",
                "subtitle": "自动收集屏幕截图和标为截图的照片",
                "accent": "#475569",
                "filter": {"media_kind": "screenshot"},
                "sql": "SELECT a.id FROM assets a JOIN screenshot_photos s ON s.asset_id = a.id ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC, a.id LIMIT 4",
            },
        ]
        smart_collections = []
        for sdef in smart_defs:
            matched = [r["id"] for r in conn.execute(sdef["sql"]).fetchall()]
            screenshots = sdef["id"] == "sc_capture_album"
            if matched or screenshots:
                smart_collections.append(
                    {
                        "id": sdef["id"],
                        "title": sdef["title"],
                        "subtitle": sdef["subtitle"],
                        "accent": sdef["accent"],
                        "asset_count": int(mt_row["screenshot_cnt"] or 0) if screenshots else len(matched),
                        "cover_asset_ids": matched[:4],
                        "filter": sdef["filter"],
                    }
                )

    return {
        "devices": devices,
        "sources": sources,
        "media_types": media_types,
        "people": people,
        "places": places,
        "themes": themes,
        "years": years,
        "months": months,
        "smart_collections": smart_collections,
    }


@router.get("/api/album-themes")
def list_album_themes(request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            "SELECT id, name, icon, sort_order, is_system FROM album_themes ORDER BY sort_order ASC, created_at ASC"
        ).fetchall()
    return {
        "items": [
            {
                "id": r["id"],
                "name": r["name"],
                "icon": r["icon"],
                "is_system": bool(r["is_system"]),
            }
            for r in rows
        ]
    }


@router.post("/api/album-themes", status_code=201)
def create_album_theme(payload: CreateAlbumThemeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    name = payload.name.strip()
    tid = f"theme_{uuid.uuid4().hex[:10]}"
    with get_db_connection(settings.db_path) as conn:
        existing = conn.execute("SELECT id, name, icon, is_system FROM album_themes WHERE name = ?", (name,)).fetchone()
        if existing:
            return {"id": existing["id"], "name": existing["name"], "icon": existing["icon"], "is_system": bool(existing["is_system"])}
        conn.execute(
            "INSERT INTO album_themes (id, name, icon, sort_order, is_system) VALUES (?, ?, ?, 100, 0)",
            (tid, name, payload.icon.strip() or "📁"),
        )
        conn.commit()
    return {"id": tid, "name": name, "icon": payload.icon.strip() or "📁", "is_system": False}


@router.delete("/api/album-themes/{theme_id}")
def delete_album_theme(theme_id: str, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute("SELECT name, is_system FROM album_themes WHERE id = ?", (theme_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="主题分类不存在")
        if row["is_system"]:
            raise HTTPException(status_code=400, detail="内置主题分类不可删除")
        conn.execute("UPDATE albums SET theme_category = '事件主题' WHERE theme_category = ?", (row["name"],))
        conn.execute("DELETE FROM album_themes WHERE id = ?", (theme_id,))
        conn.commit()
    return {"deleted": theme_id}


@router.get("/api/albums")
def list_albums(request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            """
            SELECT al.*, COUNT(aa.asset_id) AS asset_count
            FROM albums al
            LEFT JOIN album_assets aa ON aa.album_id = al.id
            GROUP BY al.id
            ORDER BY al.is_locked DESC, al.updated_at DESC, al.created_at DESC
            """
        ).fetchall()
    return {
        "items": [
            {
                "id": r["id"],
                "title": r["title"],
                "album_type": r["album_type"],
                "theme_category": r["theme_category"] if "theme_category" in r.keys() else "事件主题",
                "is_locked": bool(r["is_locked"]),
                "physical_folder_name": r["physical_folder_name"],
                "cover_asset_id": r["cover_asset_id"],
                "start_at": r["start_at"],
                "end_at": r["end_at"],
                "location_summary": r["location_summary"],
                "description": r["description"],
                "asset_count": r["asset_count"],
            }
            for r in rows
        ]
    }


@router.post("/api/albums", status_code=201)
def create_album(payload: CreateAlbumRequest, request: Request) -> dict:
    settings = request.app.state.settings
    album_id = uuid.uuid4().hex
    cover_id = payload.asset_ids[0] if payload.asset_ids else None
    theme_cat = payload.theme_category.strip() or "事件主题"
    with get_db_connection(settings.db_path) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO album_themes (id, name, icon, sort_order, is_system) VALUES (?, ?, '📁', 100, 0)",
            (f"theme_{uuid.uuid5(uuid.NAMESPACE_DNS, theme_cat).hex[:10]}", theme_cat),
        )
        conn.execute(
            """
            INSERT INTO albums (id, title, album_type, theme_category, cover_asset_id, description, is_locked)
            VALUES (?, ?, ?, ?, ?, ?, 1)
            """,
            (album_id, payload.title.strip(), payload.album_type, theme_cat, cover_id, payload.description),
        )
        for idx, aid in enumerate(payload.asset_ids):
            conn.execute(
                """
                INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
                VALUES (?, ?, ?, 'manual')
                """,
                (album_id, aid, idx),
            )
            sync_asset_fts(conn, aid)
        conn.commit()
    return {
        "id": album_id,
        "title": payload.title.strip(),
        "theme_category": theme_cat,
        "is_locked": True,
        "asset_count": len(payload.asset_ids),
    }


@router.patch("/api/albums/{album_id}")
def update_album(album_id: str, payload: UpdateAlbumRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="图集不存在")
        currently_locked = bool(row["is_locked"])
        unlocking = payload.is_locked is False
        cur_theme = row["theme_category"] if "theme_category" in row.keys() else "事件主题"
        wants_attr_change = (
            (payload.title is not None and payload.title.strip() != row["title"])
            or (payload.theme_category is not None and payload.theme_category.strip() != cur_theme)
            or (payload.description is not None and payload.description != row["description"])
        )
        if currently_locked and not unlocking and wants_attr_change:
            raise HTTPException(
                status_code=409,
                detail="图集已锁定（仅支持新增照片，不可调整属性或删减），请先解锁",
            )
        new_title = payload.title.strip() if payload.title else row["title"]
        new_theme = (
            payload.theme_category.strip()
            if payload.theme_category is not None
            else cur_theme
        )
        new_locked = row["is_locked"] if payload.is_locked is None else (1 if payload.is_locked else 0)
        new_desc = payload.description if payload.description is not None else row["description"]
        new_cover_id = row["cover_asset_id"]
        if payload.cover_asset_id is not None:
            cover_exists = conn.execute(
                "SELECT id FROM assets WHERE id = ? AND is_missing = 0",
                (payload.cover_asset_id,),
            ).fetchone()
            if cover_exists is None:
                raise HTTPException(status_code=404, detail="所选封面照片不存在")
            new_cover_id = payload.cover_asset_id
        if new_theme:
            conn.execute(
                "INSERT OR IGNORE INTO album_themes (id, name, icon, sort_order, is_system) VALUES (?, ?, '📁', 100, 0)",
                (f"theme_{uuid.uuid5(uuid.NAMESPACE_DNS, new_theme).hex[:10]}", new_theme),
            )
        conn.execute(
            """
            UPDATE albums
            SET title = ?, theme_category = ?, is_locked = ?, description = ?, cover_asset_id = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_title, new_theme, new_locked, new_desc, new_cover_id, album_id),
        )
        conn.commit()
    return {
        "id": album_id,
        "title": new_title,
        "theme_category": new_theme,
        "is_locked": bool(new_locked),
        "description": new_desc,
        "cover_asset_id": new_cover_id,
    }


@router.delete("/api/albums/{album_id}")
def delete_album(album_id: str, request: Request) -> dict:
    """Delete an unlocked album (locked albums cannot be deleted)."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute(
            "SELECT id, title, COALESCE(is_locked, 0) AS is_locked FROM albums WHERE id = ?",
            (album_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="图集不存在")
        if row["is_locked"]:
            raise HTTPException(
                status_code=409,
                detail="图集已锁定（只新增不删减、不调整），请先解锁后再删除",
            )
        affected_rows = conn.execute(
            "SELECT asset_id FROM album_assets WHERE album_id = ?",
            (album_id,),
        ).fetchall()
        conn.execute("DELETE FROM album_assets WHERE album_id = ?", (album_id,))
        conn.execute("DELETE FROM albums WHERE id = ?", (album_id,))
        for r in affected_rows:
            sync_asset_fts(conn, r["asset_id"])
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "album_deleted", "album_id": album_id})
    return {"deleted": album_id, "title": row["title"]}


@router.post("/api/albums/{album_id}/assets")
def add_assets_to_album(album_id: str, payload: AddAlbumAssetsRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        album = conn.execute("SELECT id, cover_asset_id FROM albums WHERE id = ?", (album_id,)).fetchone()
        if album is None:
            raise HTTPException(status_code=404, detail="图集不存在")
        for idx, aid in enumerate(payload.asset_ids):
            conn.execute(
                """
                INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
                VALUES (?, ?, ?, 'manual')
                """,
                (album_id, aid, idx),
            )
            sync_asset_fts(conn, aid)
        if album["cover_asset_id"] is None and payload.asset_ids:
            conn.execute(
                "UPDATE albums SET cover_asset_id = ? WHERE id = ?",
                (payload.asset_ids[0], album_id),
            )
        conn.commit()
    return {"album_id": album_id, "added": len(payload.asset_ids)}


@router.post("/api/albums/{album_id}/assets/remove")
def remove_assets_from_album(album_id: str, payload: AddAlbumAssetsRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        album = conn.execute(
            "SELECT id, COALESCE(is_locked, 0) AS is_locked FROM albums WHERE id = ?",
            (album_id,),
        ).fetchone()
        if album is None:
            raise HTTPException(status_code=404, detail="图集不存在")
        if album["is_locked"]:
            raise HTTPException(
                status_code=409,
                detail="图集已锁定（仅支持新增照片，不可从中移出），请先解锁",
            )
        removed = 0
        skipped_locked = 0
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
            cur = conn.execute(
                "DELETE FROM album_assets WHERE album_id = ? AND asset_id = ?",
                (album_id, aid),
            )
            if cur.rowcount:
                removed += cur.rowcount
                sync_asset_fts(conn, aid)
        conn.commit()
    return {"album_id": album_id, "removed": removed, "skipped_locked": skipped_locked}


@router.post("/api/albums/smart-curate")
def smart_curate_album(payload: SmartCurateAlbumRequest, request: Request) -> dict:
    """Semantically search & match photos for a custom event/album (e.g. 家庭旅行) and curate into album."""
    settings = request.app.state.settings
    ai_manager = getattr(request.app.state, "ai_manager", None)
    vector_index = getattr(request.app.state, "vector_index", None)

    with get_db_connection(settings.db_path) as conn:
        # 1. Resolve candidates from CLIP vectors + keyword text/OCR/tags within chosen scope
        scope_source = payload.scope_id if payload.scope_type == "source" else None
        scope_node = payload.scope_id if payload.scope_type == "node" else None

        score_map: dict[str, float] = {}
        kw_tokens = [w.strip() for w in payload.prompt_keywords.replace("，", " ").replace(",", " ").split() if w.strip()]
        text_matched: list[dict] = []
        for token in kw_tokens[:6]:
            _, hits = query_assets_shared(
                conn,
                source_id=scope_source,
                node_id=scope_node,
                triage_status="all",
                q=token,
                limit=payload.limit,
            )
            for h in hits:
                score_map[h["id"]] = max(score_map.get(h["id"], 0.0), 0.78)
                text_matched.append(h)

        clip_hits: list[dict] = []
        if ai_manager is not None and vector_index is not None and vector_index.count > 0:
            q_vec = ai_manager.clip_engine.encode_text(payload.prompt_keywords.strip())
            if q_vec is not None:
                vec_pairs = vector_index.search(q_vec, top_k=payload.limit, min_score=0.19)
                if vec_pairs:
                    for aid, sc in vec_pairs:
                        score_map[aid] = max(score_map.get(aid, 0.0), float(sc))
                    _, clip_hits = query_assets_shared(
                        conn,
                        source_id=scope_source,
                        node_id=scope_node,
                        triage_status="all",
                        asset_ids_filter=[aid for aid, _ in vec_pairs],
                        limit=payload.limit,
                    )

        merged_map: dict[str, dict] = {}
        for it in [*text_matched, *clip_hits]:
            it_copy = dict(it)
            it_copy["semantic_score"] = round(score_map.get(it["id"], 0.5), 4)
            merged_map[it["id"]] = it_copy

        candidates = sorted(
            merged_map.values(),
            key=lambda x: x.get("semantic_score") or 0.0,
            reverse=True,
        )[: payload.limit]

        if payload.dry_run:
            return {
                "dry_run": True,
                "total": len(candidates),
                "items": candidates,
            }

        chosen_ids = payload.asset_ids if payload.asset_ids is not None else [c["id"] for c in candidates]
        target_album_id = payload.album_id
        if not target_album_id:
            clean_title = (payload.title or payload.prompt_keywords.strip()[:24]).strip() or "主题精选"
            theme_cat = payload.theme_category.strip() or "事件主题"
            conn.execute(
                "INSERT OR IGNORE INTO album_themes (id, name, icon, sort_order, is_system) VALUES (?, ?, '🕯️', 100, 0)",
                (f"theme_{uuid.uuid5(uuid.NAMESPACE_DNS, theme_cat).hex[:10]}", theme_cat),
            )
            target_album_id = uuid.uuid4().hex
            conn.execute(
                """
                INSERT INTO albums (id, title, album_type, theme_category, cover_asset_id, description, is_locked)
                VALUES (?, ?, 'virtual_curated', ?, ?, ?, 1)
                """,
                (
                    target_album_id,
                    clean_title,
                    theme_cat,
                    chosen_ids[0] if chosen_ids else None,
                    f"智能场景检索收纳：{payload.prompt_keywords}",
                ),
            )

        added = 0
        for idx, aid in enumerate(chosen_ids):
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
                VALUES (?, ?, ?, 'manual')
                """,
                (target_album_id, aid, idx),
            )
            if cur.rowcount:
                added += 1
            if payload.tag_name and payload.tag_name.strip():
                tname = payload.tag_name.strip()
                conn.execute(
                    "INSERT OR IGNORE INTO tag_definitions (id, name, category, emoji, color, is_system, sort_order) VALUES (?, ?, '人生大事与仪式', '🕯️', '#475569', 0, 100)",
                    (f"tag_{uuid.uuid5(uuid.NAMESPACE_DNS, tname).hex[:12]}", tname),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source) VALUES (?, ?, 'custom', ?, 1.0, 'manual')",
                    (uuid.uuid4().hex, aid, tname),
                )
            sync_asset_fts(conn, aid)
        conn.commit()

    event_bus.publish_sync("taxonomy.updated", {"reason": "album_smart_curated", "album_id": target_album_id})
    return {
        "dry_run": False,
        "album_id": target_album_id,
        "added": added,
        "matched_total": len(chosen_ids),
    }


@router.post("/api/albums/recluster")
def api_recluster_albums(
    request: Request,
    payload: ReclusterAlbumsRequest | None = None,
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        result = recluster_event_albums(
            conn,
            max_gap_hours=payload.max_gap_hours if payload else None,
            max_distance_km=payload.max_distance_km if payload else None,
            min_assets=payload.min_assets if payload else None,
        )
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "albums_reclustered"})
    return result


@router.get("/api/people")
def list_people(
    request: Request,
    include_hidden: bool = Query(default=False),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        hidden_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM people WHERE is_hidden = 1 AND merged_into_id IS NULL"
        ).fetchone()
        hidden_count = int(hidden_row["cnt"]) if hidden_row else 0
        where_hidden = "" if include_hidden else "AND p.is_hidden = 0"
        rows = conn.execute(
            f"""
            SELECT p.*,
                   COALESCE(
                       (SELECT af_cur.id FROM asset_faces af_cur WHERE af_cur.id = p.cover_face_id LIMIT 1),
                       (SELECT af_best.id FROM asset_faces af_best JOIN assets a_best ON a_best.id = af_best.asset_id WHERE af_best.person_id = p.id AND a_best.is_missing = 0 ORDER BY af_best.det_score DESC LIMIT 1),
                       p.cover_face_id
                   ) AS resolved_cover_face_id,
                   COUNT(DISTINCT af.asset_id) AS asset_count
            FROM people p
            LEFT JOIN asset_faces af ON af.person_id = p.id
            WHERE p.merged_into_id IS NULL {where_hidden}
            GROUP BY p.id
            ORDER BY p.is_hidden ASC, asset_count DESC, p.created_at ASC
            """
        ).fetchall()
    return {
        "hidden_count": hidden_count,
        "items": [
            {
                "id": r["id"],
                "name": r["name"],
                "display_label": r["display_label"],
                "cover_face_id": r["resolved_cover_face_id"] or r["cover_face_id"],
                "cover_asset_id": r["cover_asset_id"] if "cover_asset_id" in r.keys() else None,
                "is_hidden": bool(r["is_hidden"]),
                "asset_count": r["asset_count"],
            }
            for r in rows
        ],
    }


@router.get("/api/places/stats")
def get_places_stats(request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        gps_count_row = conn.execute(
            """
            SELECT COUNT(*) AS gps_total
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND pd.latitude BETWEEN -90 AND 90 AND pd.longitude BETWEEN -180 AND 180
            """
        ).fetchone()
        city_rows = conn.execute(
            """
            SELECT
                NULLIF(TRIM(pd.country), '') AS country_label,
                MAX(pd.province) AS province,
                COALESCE(NULLIF(pd.city, ''), NULLIF(pd.province, ''), '未解析定位') AS filter_city,
                COUNT(*) AS asset_count,
                MAX(a.id) AS cover_asset_id,
                MIN(pd.latitude) AS south, MAX(pd.latitude) AS north,
                MIN(pd.longitude) AS west, MAX(pd.longitude) AS east
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND pd.latitude BETWEEN -90 AND 90 AND pd.longitude BETWEEN -180 AND 180
            GROUP BY country_label, filter_city
            ORDER BY asset_count DESC, country_label, filter_city
            """
        ).fetchall()
        country_rows = conn.execute(
            """
            SELECT TRIM(pd.country) AS country, COUNT(*) AS asset_count, MAX(a.id) AS cover_asset_id,
                   MIN(pd.latitude) AS south, MAX(pd.latitude) AS north,
                   MIN(pd.longitude) AS west, MAX(pd.longitude) AS east
            FROM photo_details pd JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND pd.latitude BETWEEN -90 AND 90 AND pd.longitude BETWEEN -180 AND 180
              AND NULLIF(TRIM(pd.country), '') IS NOT NULL
            GROUP BY TRIM(pd.country) ORDER BY asset_count DESC, country
            """
        ).fetchall()
    return {
        "gps_total": gps_count_row["gps_total"] if gps_count_row else 0,
        "countries": [
            {"label": r["country"], "asset_count": r["asset_count"], "cover_asset_id": r["cover_asset_id"],
             "bounds": {name: r[name] for name in ("south", "north", "west", "east")}}
            for r in country_rows
        ],
        "places": [
            {
                "label": r["filter_city"],
                "filter_city": r["filter_city"],
                "country": r["country_label"],
                "province": r["province"],
                "city": r["filter_city"],
                "asset_count": r["asset_count"],
                "cover_asset_id": r["cover_asset_id"],
                "bounds": {name: r[name] for name in ("south", "north", "west", "east")},
            }
            for r in city_rows
        ],
    }


def _place_cell_bounds(row: int, column: int, step: float) -> tuple[float, float, float, float]:
    return row * step, (row + 1) * step, column * step, (column + 1) * step


@router.get("/api/places/map")
def get_places_map(
    request: Request,
    step: float = Query(default=24, ge=0.025, le=90, allow_inf_nan=False),
    south: float = Query(default=-90, ge=-90, le=90, allow_inf_nan=False),
    north: float = Query(default=90, ge=-90, le=90, allow_inf_nan=False),
    west: float = Query(default=-180, ge=-180, le=180, allow_inf_nan=False),
    east: float = Query(default=180, ge=-180, le=180, allow_inf_nan=False),
    city: str | None = None,
    country: str | None = None,
    q: str = "",
) -> dict:
    if south > north or west > east:
        raise HTTPException(400, "地图范围无效")
    with get_db_connection(request.app.state.settings.db_path) as conn:
        rows = conn.execute(
            """
            WITH points AS (
                SELECT floor(pd.latitude / ?) AS cell_row, floor(pd.longitude / ?) AS cell_col,
                       pd.latitude, pd.longitude, a.id, COALESCE(a.captured_at, a.file_mtime) AS sort_time,
                       COALESCE(NULLIF(pd.city, ''), NULLIF(pd.province, ''), '未解析定位') AS label
                FROM photo_details pd JOIN assets a ON a.id = pd.asset_id
                WHERE a.is_missing = 0 AND pd.latitude BETWEEN ? AND ?
                  AND pd.longitude BETWEEN ? AND ?
                  AND (? IS NULL OR COALESCE(NULLIF(pd.city, ''), NULLIF(pd.province, ''), '未解析定位') = ?)
                  AND (? IS NULL OR TRIM(pd.country) = ?)
                  AND instr(lower(COALESCE(pd.city, '') || ' ' || COALESCE(pd.province, '') || ' ' || COALESCE(pd.country, '')), lower(?)) > 0
            ), ranked AS (
                SELECT *, ROW_NUMBER() OVER (
                    PARTITION BY cell_row, cell_col ORDER BY sort_time DESC, id DESC
                ) AS preferred FROM points
            )
            SELECT cell_row AS row, cell_col AS column, AVG(latitude) AS latitude, AVG(longitude) AS longitude,
                   COUNT(*) AS count, MAX(CASE WHEN preferred = 1 THEN id END) AS cover_id,
                   CASE WHEN MIN(label) = MAX(label) THEN MIN(label) END AS label
            FROM ranked GROUP BY cell_row, cell_col ORDER BY count DESC, row, column LIMIT 300
            """,
            (step, step, south, north, west, east, city, city, country, country, q.strip()),
        ).fetchall()
    return {"clusters": [dict(row) for row in rows]}


@router.get("/api/places/map/photos")
def get_place_photos(
    request: Request,
    row: int | None = Query(default=None, ge=-4000, le=4000),
    column: int | None = Query(default=None, ge=-8000, le=8000),
    step: float | None = Query(default=None, ge=0.025, le=90, allow_inf_nan=False),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=60, ge=1, le=100),
    city: str | None = None,
    country: str | None = None,
    q: str = "",
) -> dict:
    if row is not None and column is not None and step is not None:
        south, north, west, east = _place_cell_bounds(row, column, step)
    elif row is None and column is None and step is None and (city or country):
        south, north, west, east = -90, 91, -180, 181
    else:
        raise HTTPException(400, "请选择地点或地图区域")
    with get_db_connection(request.app.state.settings.db_path) as conn:
        matches = conn.execute(
            """
            SELECT a.id, COUNT(*) OVER () AS total
            FROM photo_details pd JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND pd.latitude >= ? AND pd.latitude < ?
              AND pd.longitude >= ? AND pd.longitude < ?
              AND pd.latitude BETWEEN -90 AND 90 AND pd.longitude BETWEEN -180 AND 180
              AND (? IS NULL OR COALESCE(NULLIF(pd.city, ''), NULLIF(pd.province, ''), '未解析定位') = ?)
              AND (? IS NULL OR TRIM(pd.country) = ?)
              AND instr(lower(COALESCE(pd.city, '') || ' ' || COALESCE(pd.province, '') || ' ' || COALESCE(pd.country, '')), lower(?)) > 0
            ORDER BY COALESCE(a.captured_at, a.file_mtime) DESC, a.created_at DESC, a.id DESC
            LIMIT ? OFFSET ?
            """,
            (south, north, west, east, city, city, country, country, q.strip(), limit, offset),
        ).fetchall()
        _, items = query_assets_shared(conn, asset_ids_filter=[match["id"] for match in matches], limit=limit)
    return {"items": items, "total": matches[0]["total"] if matches else 0}


@router.post("/api/search")
def unified_search(payload: SearchRequest, request: Request) -> dict:
    settings = request.app.state.settings
    scope = dict(
    node_id=payload.node_id,
    album_id=payload.album_id,
    person_id=payload.person_id,
    person_ids=payload.person_ids,
    source_id=payload.source_id,
    device=payload.device,
    media_kind=payload.media_kind,
    triage_status=payload.triage_status,
    dominant_subject=payload.dominant_subject,
    city=payload.city,
    cities=payload.cities,
    themes=payload.themes,
    tags=payload.tags,
    year=payload.year,
    year_month=payload.year_month,
    day=payload.day,
    locked_only=payload.locked_only,
    date_from=payload.date_from,
    date_to=payload.date_to,
    )
    with get_db_connection(settings.db_path) as conn:
        scores = photo_search_candidates(conn, request, payload.query, scope) if payload.search_mode == "semantic" else {}
        total, items = query_assets_shared(
            conn, **scope, q=payload.query, semantic_ids=list(scores), search_mode=payload.search_mode,
            exact_person_ids=exact_people(conn, payload.query, payload.search_mode),
            limit=payload.limit, offset=payload.offset,
        )
    for item in items:
        if item["id"] in scores:
            item["semantic_score"] = scores[item["id"]]
    return {"total": total, "items": items}
