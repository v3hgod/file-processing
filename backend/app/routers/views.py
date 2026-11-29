"""Albums, People, Places, and Unified Super Search endpoints."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.routers.assets import query_assets_shared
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
    asset_ids: list[str] = Field(default_factory=list)
    description: str | None = None


class AddAlbumAssetsRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)


class SearchRequest(BaseModel):
    query: str | None = None
    node_id: str | None = None
    album_id: str | None = None
    person_id: str | None = None
    dominant_subject: str | None = None
    city: str | None = None
    date_from: str | None = None
    date_to: str | None = None
    triage_status: str | None = "all"
    limit: int = Field(default=120, ge=1, le=500)
    offset: int = Field(default=0, ge=0)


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
            ORDER BY al.updated_at DESC, al.created_at DESC
            """
        ).fetchall()
    return {
        "items": [
            {
                "id": r["id"],
                "title": r["title"],
                "album_type": r["album_type"],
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
    with get_db_connection(settings.db_path) as conn:
        conn.execute(
            """
            INSERT INTO albums (id, title, album_type, cover_asset_id, description, is_locked)
            VALUES (?, ?, ?, ?, ?, 1)
            """,
            (album_id, payload.title.strip(), payload.album_type, cover_id, payload.description),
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
    return {"id": album_id, "title": payload.title.strip(), "asset_count": len(payload.asset_ids)}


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
def list_people(request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            """
            SELECT p.*, COUNT(DISTINCT af.asset_id) AS asset_count
            FROM people p
            LEFT JOIN asset_faces af ON af.person_id = p.id
            WHERE p.is_hidden = 0 AND p.merged_into_id IS NULL
            GROUP BY p.id
            ORDER BY asset_count DESC, p.created_at ASC
            """
        ).fetchall()
    return {
        "items": [
            {
                "id": r["id"],
                "name": r["name"],
                "display_label": r["display_label"],
                "cover_face_id": r["cover_face_id"],
                "asset_count": r["asset_count"],
            }
            for r in rows
        ]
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
            WHERE a.is_missing = 0 AND pd.latitude IS NOT NULL AND pd.longitude IS NOT NULL
            """
        ).fetchone()
        city_rows = conn.execute(
            """
            SELECT
                pd.country,
                pd.province,
                pd.city,
                COALESCE(NULLIF(pd.city, ''), NULLIF(pd.province, ''), '未解析GPS坐标') AS filter_city,
                COUNT(*) AS asset_count,
                MAX(a.id) AS cover_asset_id
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND pd.latitude IS NOT NULL AND pd.longitude IS NOT NULL
            GROUP BY pd.country, pd.province, pd.city, filter_city
            ORDER BY asset_count DESC
            """
        ).fetchall()
    return {
        "gps_total": gps_count_row["gps_total"] if gps_count_row else 0,
        "places": [
            {
                "label": (
                    f"{r['province']} · {r['city']}"
                    if r["province"] and r["city"] and r["province"] != r["city"]
                    else (r["city"] or r["province"] or r["country"] or "未知地点")
                ),
                "filter_city": r["filter_city"],
                "country": r["country"],
                "province": r["province"],
                "city": r["city"],
                "asset_count": r["asset_count"],
                "cover_asset_id": r["cover_asset_id"],
            }
            for r in city_rows
        ],
    }


@router.post("/api/search")
def unified_search(payload: SearchRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        total, items = query_assets_shared(
            conn,
            node_id=payload.node_id,
            album_id=payload.album_id,
            person_id=payload.person_id,
            triage_status=payload.triage_status,
            dominant_subject=payload.dominant_subject,
            city=payload.city,
            date_from=payload.date_from,
            date_to=payload.date_to,
            q=payload.query,
            limit=payload.limit,
            offset=payload.offset,
        )

        # Augment with Chinese-CLIP semantic vector matches when query has semantic words
        raw_q = (payload.query or "").strip()
        if raw_q and not raw_q.isdigit():
            ai_manager = getattr(request.app.state, "ai_manager", None)
            vector_index = getattr(request.app.state, "vector_index", None)
            if ai_manager is not None and vector_index is not None and vector_index.count > 0:
                q_vec = ai_manager.clip_engine.encode_text(raw_q)
                if q_vec is not None:
                    vec_hits = vector_index.search(q_vec, top_k=payload.limit)
                    if vec_hits:
                        score_map = dict(vec_hits)
                        _, vec_items = query_assets_shared(
                            conn,
                            node_id=payload.node_id,
                            album_id=payload.album_id,
                            person_id=payload.person_id,
                            triage_status=payload.triage_status,
                            dominant_subject=payload.dominant_subject,
                            city=payload.city,
                            date_from=payload.date_from,
                            date_to=payload.date_to,
                            asset_ids_filter=list(score_map.keys()),
                            limit=payload.limit,
                            offset=0,
                        )
                        existing_ids = {item["id"] for item in items}
                        vec_items.sort(
                            key=lambda it: score_map.get(it["id"], 0.0),
                            reverse=True,
                        )
                        for it in vec_items:
                            it["semantic_score"] = score_map.get(it["id"])
                            if it["id"] not in existing_ids:
                                items.append(it)
                        total = max(total, len(items))
    return {"total": total, "items": items[: payload.limit]}
