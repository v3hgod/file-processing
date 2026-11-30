"""Spatiotemporal event album clustering service (Prefecture-city aware)."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime
from typing import Any

from app.db.fts_sync import sync_asset_fts
from app.plugins.photo.geo_offline import haversine_km, normalize_place_labels


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def recluster_event_albums(
    conn: sqlite3.Connection,
    *,
    max_gap_hours: float | None = None,
    max_distance_km: float | None = None,
    min_assets: int | None = None,
) -> dict[str, int]:
    """Group normal photos into cohesive spatiotemporal event albums (`event_auto`) without fragment spam."""
    cfg_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'album_clustering'"
    ).fetchone()
    cfg = json.loads(cfg_row["value_json"]) if cfg_row else {}
    pref_row = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'user_preferences'"
    ).fetchone()
    prefs = json.loads(pref_row["value_json"]) if pref_row else {}
    custom_cluster = bool(prefs.get("cluster_custom_enabled"))

    if max_gap_hours is not None:
        base_gap = float(max_gap_hours)
    elif custom_cluster and prefs.get("cluster_max_gap_hours") is not None:
        base_gap = float(prefs["cluster_max_gap_hours"])
    else:
        base_gap = float(max(24.0, float(cfg.get("max_gap_hours", 24))))

    if max_distance_km is not None:
        dist_km = float(max_distance_km)
    elif custom_cluster and prefs.get("cluster_max_distance_km") is not None:
        dist_km = float(prefs["cluster_max_distance_km"])
    else:
        dist_km = float(max(45.0, float(cfg.get("max_distance_km", 45.0))))

    # Clear previously auto-generated unlocked event albums and resync affected assets later
    affected_rows = conn.execute(
        """
        SELECT DISTINCT aa.asset_id
        FROM album_assets aa
        JOIN albums al ON al.id = aa.album_id
        WHERE al.album_type = 'event_auto' AND al.is_locked = 0
        """
    ).fetchall()
    conn.execute("DELETE FROM albums WHERE album_type = 'event_auto' AND is_locked = 0")

    rows = conn.execute(
        """
        SELECT
            a.id,
            COALESCE(a.captured_at, a.file_mtime) AS ts,
            pd.latitude, pd.longitude, pd.country, pd.province, pd.city
        FROM assets a
        LEFT JOIN photo_details pd ON pd.asset_id = a.id
        LEFT JOIN media_sources ms ON ms.id = a.source_id
        WHERE a.media_type = 'photo'
          AND a.is_missing = 0
          AND a.triage_status = 'normal'
          AND COALESCE(a.is_locked, 0) = 0
          AND COALESCE(ms.is_locked, 0) = 0
          AND a.id NOT IN (
              SELECT aa.asset_id FROM album_assets aa
              JOIN albums al ON al.id = aa.album_id
              WHERE al.album_type = 'event_auto' AND al.is_locked = 1
          )
        ORDER BY ts ASC
        """
    ).fetchall()

    # Adaptive min_assets: keep 4 for small libraries (<80), scale cleanly for large 1000+ libraries
    if min_assets is not None:
        min_count = int(min_assets)
    elif custom_cluster and prefs.get("cluster_min_assets") is not None:
        min_count = max(2, int(prefs["cluster_min_assets"]))
    elif len(rows) <= 80:
        min_count = int(cfg.get("min_assets_per_event_album", 4))
    else:
        min_count = max(10, min(28, len(rows) // 90))

    # In large libraries, prune legacy generic or micro folder_inherited albums (< 6 photos) so recluster fixes 100+ spam
    if len(rows) > 80:
        conn.execute(
            """
            DELETE FROM albums
            WHERE album_type = 'folder_inherited'
              AND is_locked = 0
              AND (
                  LOWER(TRIM(title)) IN ('dcim', 'camera', 'images', 'pictures', 'photos', 'screenshots', '新建文件夹', '微信图片')
                  OR (SELECT COUNT(*) FROM album_assets aa WHERE aa.album_id = albums.id) < 6
              )
            """
        )

    clusters: list[list[sqlite3.Row]] = []
    current: list[sqlite3.Row] = []

    def _norm_city(row: sqlite3.Row) -> str | None:
        _, p, ct = normalize_place_labels(row["country"], row["province"], row["city"])
        return ct or p

    for row in rows:
        if not current:
            current.append(row)
            continue
        prev = current[-1]
        prev_dt = _parse_iso(prev["ts"])
        curr_dt = _parse_iso(row["ts"])
        prev_city = _norm_city(prev)
        curr_city = _norm_city(row)
        same_city = bool(prev_city and curr_city and prev_city == curr_city)
        effective_gap = 72.0 if (same_city and max_gap_hours is None) else base_gap

        split = False
        if prev_dt and curr_dt:
            diff_hours = abs((curr_dt - prev_dt).total_seconds()) / 3600.0
            if diff_hours > effective_gap:
                split = True

        if (
            not split
            and not same_city
            and prev["latitude"] is not None
            and prev["longitude"] is not None
            and row["latitude"] is not None
            and row["longitude"] is not None
        ):
            if (
                haversine_km(
                    float(prev["latitude"]),
                    float(prev["longitude"]),
                    float(row["latitude"]),
                    float(row["longitude"]),
                )
                > dist_km
            ):
                split = True

        if split:
            clusters.append(current)
            current = [row]
        else:
            current.append(row)

    if current:
        clusters.append(current)

    created_count = 0
    grouped_assets = 0
    touched_assets: set[str] = {r["asset_id"] for r in affected_rows}

    used_titles: set[str] = {
        r["title"] for r in conn.execute("SELECT title FROM albums").fetchall()
    }

    for cluster in clusters:
        if len(cluster) < min_count:
            continue

        start_ts = cluster[0]["ts"]
        end_ts = cluster[-1]["ts"]
        city_counts: dict[str, int] = {}
        for item in cluster:
            place = _norm_city(item)
            if place:
                city_counts[place] = city_counts.get(place, 0) + 1

        dominant_place = (
            max(city_counts.items(), key=lambda kv: kv[1])[0] if city_counts else None
        )
        ym = start_ts[:7] if start_ts and len(start_ts) >= 7 else "未定日期"
        ymd = start_ts[:10] if start_ts and len(start_ts) >= 10 else ym

        base_title = f"{ym} {dominant_place}之旅" if dominant_place else f"{ymd} 事件图集"
        title = base_title
        suffix = 2
        while title in used_titles:
            title = f"{base_title} ({suffix})"
            suffix += 1
        used_titles.add(title)

        album_id = uuid.uuid4().hex
        conn.execute(
            """
            INSERT INTO albums (
                id, title, album_type, cover_asset_id,
                start_at, end_at, location_summary, description, is_locked
            ) VALUES (?, ?, 'event_auto', ?, ?, ?, ?, ?, 0)
            """,
            (
                album_id,
                title,
                cluster[0]["id"],
                start_ts,
                end_ts,
                dominant_place,
                f"时空自动聚类（{len(cluster)} 张照片）",
            ),
        )
        for idx, item in enumerate(cluster):
            aid = item["id"]
            conn.execute(
                """
                INSERT OR IGNORE INTO album_assets (album_id, asset_id, sort_order, added_source)
                VALUES (?, ?, ?, 'auto_cluster')
                """,
                (album_id, aid, idx),
            )
            touched_assets.add(aid)
        created_count += 1
        grouped_assets += len(cluster)

    for aid in touched_assets:
        sync_asset_fts(conn, aid)

    return {"albums_created": created_count, "assets_grouped": grouped_assets}
