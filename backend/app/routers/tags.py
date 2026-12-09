"""Comprehensive photo tag catalog CRUD and lock-aware batch tagging endpoints."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.services.events import event_bus

router = APIRouter(tags=["tags"])


class CreateTagRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=32)
    category: str = Field(default="自定义", min_length=1, max_length=32)
    emoji: str = Field(default="🏷️", max_length=8)
    color: str = Field(default="#0071e3", max_length=16)


class UpdateTagRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=32)
    category: str | None = Field(default=None, min_length=1, max_length=32)
    emoji: str | None = Field(default=None, max_length=8)
    color: str | None = Field(default=None, max_length=16)


class BatchAssetTagsRequest(BaseModel):
    asset_ids: list[str] = Field(..., min_length=1)
    add_tags: list[str] = Field(default_factory=list)
    remove_tags: list[str] = Field(default_factory=list)
    allow_locked_append: bool = False


def _is_effectively_locked(conn: Any, asset_id: str) -> bool:
    row = conn.execute(
        """
        SELECT COALESCE(a.is_locked, 0) AS a_lock, COALESCE(ms.is_locked, 0) AS s_lock
        FROM assets a
        LEFT JOIN media_sources ms ON ms.id = a.source_id
        WHERE a.id = ?
        """,
        (asset_id,),
    ).fetchone()
    if row is None:
        return False
    return bool(row["a_lock"] or row["s_lock"])


@router.get("/api/tags/catalog")
def list_tag_catalog(request: Request) -> dict[str, Any]:
    """Return full tag taxonomy including unpopulated tags (count=0) plus ad-hoc tags."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        counts: dict[str, int] = {}
        for r in conn.execute(
            """
            SELECT atag.tag_value, COUNT(DISTINCT atag.asset_id) AS cnt
            FROM effective_asset_tags atag
            JOIN assets a ON a.id = atag.asset_id
            WHERE a.is_missing = 0
            GROUP BY atag.tag_value
            """
        ).fetchall():
            val = str(r["tag_value"] or "").strip()
            if val:
                counts[val] = int(r["cnt"] or 0)

        defs = conn.execute(
            "SELECT * FROM tag_definitions ORDER BY sort_order ASC, created_at ASC"
        ).fetchall()

        seen_names: set[str] = set()
        items: list[dict[str, Any]] = []
        for d in defs:
            name = str(d["name"]).strip()
            seen_names.add(name)
            items.append(
                {
                    "id": d["id"],
                    "name": name,
                    "category": d["category"],
                    "emoji": d["emoji"],
                    "color": d["color"],
                    "is_system": bool(d["is_system"]),
                    "asset_count": counts.get(name, 0),
                }
            )

        # Include dynamic AI/OCR/location tags not yet in tag_definitions
        for tag_val, cnt in sorted(counts.items(), key=lambda kv: kv[1], reverse=True):
            if tag_val in seen_names or len(tag_val) > 20:
                continue
            seen_names.add(tag_val)
            items.append(
                {
                    "id": f"auto_{uuid.uuid5(uuid.NAMESPACE_DNS, tag_val).hex[:12]}",
                    "name": tag_val,
                    "category": "智能识别标签",
                    "emoji": "✨",
                    "color": "#6e6e73",
                    "is_system": False,
                    "asset_count": cnt,
                }
            )

        categories: list[str] = []
        for it in items:
            if it["category"] not in categories:
                categories.append(it["category"])

    return {"categories": categories, "items": items}


@router.post("/api/tags/catalog", status_code=201)
def create_tag_definition(payload: CreateTagRequest, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    name = payload.name.strip()
    with get_db_connection(settings.db_path) as conn:
        existing = conn.execute(
            "SELECT id, name, category, emoji, color, is_system FROM tag_definitions WHERE name = ?",
            (name,),
        ).fetchone()
        if existing is not None:
            return {
                "id": existing["id"],
                "name": existing["name"],
                "category": existing["category"],
                "emoji": existing["emoji"],
                "color": existing["color"],
                "is_system": bool(existing["is_system"]),
                "asset_count": 0,
            }
        tid = f"tag_{uuid.uuid4().hex[:12]}"
        conn.execute(
            """
            INSERT INTO tag_definitions (id, name, category, emoji, color, is_system, sort_order)
            VALUES (?, ?, ?, ?, ?, 0, 100)
            """,
            (tid, name, payload.category.strip(), payload.emoji.strip() or "🏷️", payload.color),
        )
        conn.commit()
    return {
        "id": tid,
        "name": name,
        "category": payload.category.strip(),
        "emoji": payload.emoji.strip() or "🏷️",
        "color": payload.color,
        "is_system": False,
        "asset_count": 0,
    }


@router.patch("/api/tags/catalog/{tag_id}")
def update_tag_definition(
    tag_id: str,
    payload: UpdateTagRequest,
    request: Request,
) -> dict[str, Any]:
    """Edit tag metadata or rename a tag across all UNLOCKED assets cleanly."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute("SELECT * FROM tag_definitions WHERE id = ?", (tag_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="标签不存在或为临时智能标签（可直接新建/改名替换）")

        old_name = str(row["name"])
        new_name = payload.name.strip() if payload.name else old_name
        new_cat = payload.category.strip() if payload.category else row["category"]
        new_emoji = payload.emoji.strip() if payload.emoji is not None else row["emoji"]
        new_color = payload.color.strip() if payload.color else row["color"]

        if old_name == "截图" and old_name != new_name:
            raise HTTPException(status_code=400, detail="截图自动相册使用此标签名称")
        if new_name != old_name:
            dup = conn.execute(
                "SELECT id FROM tag_definitions WHERE name = ? AND id != ?",
                (new_name, tag_id),
            ).fetchone()
            if dup is not None:
                raise HTTPException(status_code=400, detail=f"标签名称「{new_name}」已存在")

        conn.execute(
            """
            UPDATE tag_definitions
            SET name = ?, category = ?, emoji = ?, color = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_name, new_cat, new_emoji or "🏷️", new_color, tag_id),
        )

        skipped_locked = 0
        if new_name != old_name:
            affected = conn.execute(
                """
                SELECT atag.id AS tag_row_id, atag.asset_id,
                       COALESCE(a.is_locked, 0) AS a_lock,
                       COALESCE(ms.is_locked, 0) AS s_lock
                FROM asset_tags atag
                JOIN assets a ON a.id = atag.asset_id
                LEFT JOIN media_sources ms ON ms.id = a.source_id
                WHERE atag.tag_value = ?
                """,
                (old_name,),
            ).fetchall()
            for r in affected:
                if r["a_lock"] or r["s_lock"]:
                    skipped_locked += 1
                    continue
                conn.execute(
                    "UPDATE OR IGNORE asset_tags SET tag_value = ? WHERE id = ?",
                    (new_name, r["tag_row_id"]),
                )
                # Remove old row if UPDATE OR IGNORE hit uniqueness conflict with existing new_name tag
                conn.execute(
                    "DELETE FROM asset_tags WHERE id = ? AND tag_value = ?",
                    (r["tag_row_id"], old_name),
                )
                sync_asset_fts(conn, r["asset_id"])

        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "tag_updated", "tag": new_name})
    return {
        "id": tag_id,
        "name": new_name,
        "category": new_cat,
        "emoji": new_emoji or "🏷️",
        "color": new_color,
        "skipped_locked": skipped_locked,
    }


@router.delete("/api/tags/catalog/{tag_id}")
def delete_tag_definition(tag_id: str, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        row = conn.execute("SELECT name, is_system FROM tag_definitions WHERE id = ?", (tag_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="标签定义不存在")
        name = row["name"]
        if name == "截图":
            raise HTTPException(status_code=400, detail="截图自动相册使用此标签")
        affected = conn.execute(
            """
            SELECT atag.id AS tag_row_id, atag.asset_id,
                   COALESCE(a.is_locked, 0) AS a_lock,
                   COALESCE(ms.is_locked, 0) AS s_lock
            FROM asset_tags atag
            JOIN assets a ON a.id = atag.asset_id
            LEFT JOIN media_sources ms ON ms.id = a.source_id
            WHERE atag.tag_value = ?
            """,
            (name,),
        ).fetchall()
        for r in affected:
            if r["a_lock"] or r["s_lock"]:
                continue
            conn.execute("DELETE FROM asset_tags WHERE id = ?", (r["tag_row_id"],))
            sync_asset_fts(conn, r["asset_id"])
        conn.execute("DELETE FROM tag_definitions WHERE id = ?", (tag_id,))
        conn.commit()
    return {"deleted": tag_id, "name": name}


@router.get("/api/assets/{asset_id}/tags")
def get_asset_tags(asset_id: str, request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, dimension, tag_value, confidence, source
            FROM effective_asset_tags
            WHERE asset_id = ?
            ORDER BY CASE source WHEN 'manual' THEN 0 ELSE 1 END, tag_value ASC
            """,
            (asset_id,),
        ).fetchall()
    return {"asset_id": asset_id, "items": [dict(r) for r in rows]}


@router.post("/api/assets/batch-tags")
def batch_update_asset_tags(payload: BatchAssetTagsRequest, request: Request) -> dict[str, Any]:
    """Add or remove tags on multiple assets while strictly respecting asset & library locks."""
    settings = request.app.state.settings
    add_clean = [t.strip() for t in payload.add_tags if t.strip()]
    remove_clean = [t.strip() for t in payload.remove_tags if t.strip()]
    updated_assets = 0
    skipped_locked = 0

    with get_db_connection(settings.db_path) as conn:
        for tag_name in add_clean:
            conn.execute(
                """
                INSERT OR IGNORE INTO tag_definitions (id, name, category, emoji, color, is_system, sort_order)
                VALUES (?, ?, '自定义', '🏷️', '#0071e3', 0, 100)
                """,
                (f"tag_{uuid.uuid5(uuid.NAMESPACE_DNS, tag_name).hex[:12]}", tag_name),
            )

        for aid in payload.asset_ids:
            is_locked = _is_effectively_locked(conn, aid)
            if is_locked and (not payload.allow_locked_append or not add_clean):
                skipped_locked += 1
                continue
            changed = False
            if "截图" in add_clean and not is_locked:
                conn.execute("DELETE FROM dismissed_screenshot_tags WHERE asset_id = ?", (aid,))
            for tag_name in add_clean:
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source)
                    VALUES (?, ?, 'custom', ?, 1.0, 'manual')
                    """,
                    (uuid.uuid4().hex, aid, tag_name),
                )
                if cur.rowcount:
                    changed = True
            if is_locked:
                if remove_clean:
                    skipped_locked += 1
            else:
                if "截图" in remove_clean:
                    dismissed = conn.execute(
                        "INSERT OR IGNORE INTO dismissed_screenshot_tags SELECT asset_id "
                        "FROM detected_screenshots WHERE asset_id = ?", (aid,)
                    )
                    changed = dismissed.rowcount > 0 or changed
                for tag_name in remove_clean:
                    cur = conn.execute(
                        "DELETE FROM asset_tags WHERE asset_id = ? AND tag_value = ?",
                        (aid, tag_name),
                    )
                    if cur.rowcount:
                        changed = True
            if changed:
                sync_asset_fts(conn, aid)
                updated_assets += 1
        conn.commit()
    return {
        "updated_assets": updated_assets,
        "skipped_locked": skipped_locked,
    }
