"""Taxonomy node tree management endpoints (Mind Map + Directory Tree)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.services.events import event_bus
from app.services.taxonomy_service import (
    build_taxonomy_tree,
    get_descendant_ids,
    sanitize_folder_name,
    slugify_segment,
)

router = APIRouter(prefix="/api/taxonomy", tags=["taxonomy"])


class CreateNodeRequest(BaseModel):
    parent_id: str
    name: str = Field(..., min_length=1, max_length=64)
    folder_name: str | None = None
    sort_order: int = 99


class UpdateNodeRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    folder_name: str | None = None
    sort_order: int | None = None


@router.get("/tree")
def get_tree(
    request: Request,
    media_type: str | None = Query(default="photo"),
    include_disabled: bool = Query(default=False),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        roots = build_taxonomy_tree(
            conn,
            media_type=media_type or None,
            include_disabled=include_disabled,
        )
    return {"roots": roots}


@router.post("/nodes", status_code=201)
def create_node(payload: CreateNodeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    clean_name = payload.name.strip()
    folder_name = sanitize_folder_name(payload.folder_name or clean_name)

    with get_db_connection(settings.db_path) as conn:
        parent = conn.execute(
            "SELECT id, media_type, level, slug FROM taxonomy_nodes WHERE id = ?",
            (payload.parent_id,),
        ).fetchone()
        if parent is None:
            raise HTTPException(status_code=404, detail="父节点不存在")

        dup = conn.execute(
            "SELECT id FROM taxonomy_nodes WHERE parent_id = ? AND name = ?",
            (payload.parent_id, clean_name),
        ).fetchone()
        if dup is not None:
            raise HTTPException(status_code=409, detail=f"同级已存在节点：{clean_name}")

        node_id = f"custom_{uuid.uuid4().hex[:10]}"
        new_level = parent["level"] + 1
        node_kind = "category" if new_level == 1 else "subcategory" if new_level == 2 else "custom"
        slug = f"{parent['slug']}-{slugify_segment(clean_name)}-{uuid.uuid4().hex[:4]}"

        conn.execute(
            """
            INSERT INTO taxonomy_nodes (
                id, parent_id, media_type, name, slug, level, node_kind,
                folder_name, sort_order, is_enabled, is_system
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)
            """,
            (
                node_id,
                parent["id"],
                parent["media_type"],
                clean_name,
                slug,
                new_level,
                node_kind,
                folder_name,
                payload.sort_order,
            ),
        )
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "node_created", "node_id": node_id})
    return {"id": node_id, "name": clean_name, "parent_id": payload.parent_id, "level": new_level}


@router.patch("/nodes/{node_id}")
def update_node(node_id: str, payload: UpdateNodeRequest, request: Request) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        node = conn.execute("SELECT * FROM taxonomy_nodes WHERE id = ?", (node_id,)).fetchone()
        if node is None:
            raise HTTPException(status_code=404, detail="节点不存在")
        new_name = payload.name.strip() if payload.name else node["name"]
        new_folder = sanitize_folder_name(payload.folder_name) if payload.folder_name else node["folder_name"]
        new_order = payload.sort_order if payload.sort_order is not None else node["sort_order"]

        conn.execute(
            """
            UPDATE taxonomy_nodes
            SET name = ?, folder_name = ?, sort_order = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
            """,
            (new_name, new_folder, new_order, node_id),
        )
        conn.commit()
    event_bus.publish_sync("taxonomy.updated", {"reason": "node_updated", "node_id": node_id})
    return {"id": node_id, "name": new_name, "folder_name": new_folder, "sort_order": new_order}


@router.delete("/nodes/{node_id}")
def delete_node(
    node_id: str,
    request: Request,
    migrate_to: str | None = Query(default=None),
) -> dict:
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        node = conn.execute("SELECT * FROM taxonomy_nodes WHERE id = ?", (node_id,)).fetchone()
        if node is None:
            raise HTTPException(status_code=404, detail="分类节点不存在")
        if node["level"] == 0:
            raise HTTPException(status_code=400, detail="根级媒体域节点不可删除")

        descendants = get_descendant_ids(conn, node_id)
        target_id = migrate_to or node["parent_id"]
        if target_id:
            if target_id in descendants:
                raise HTTPException(status_code=400, detail="不能把照片迁移到即将被删除的子节点中")
            target_row = conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE id = ?",
                (target_id,),
            ).fetchone()
            if target_row is None:
                raise HTTPException(status_code=404, detail="指定的迁移目标节点不存在")

        placeholders = ",".join("?" for _ in descendants)
        affected_assets = conn.execute(
            f"SELECT id FROM assets WHERE primary_node_id IN ({placeholders})",
            descendants,
        ).fetchall()

        conn.execute(
            f"UPDATE assets SET primary_node_id = ? WHERE primary_node_id IN ({placeholders})",
            [target_id, *descendants],
        )
        conn.execute(
            f"UPDATE organization_proposals SET proposed_node_id = ? WHERE proposed_node_id IN ({placeholders})",
            [target_id, *descendants],
        )
        conn.execute(
            f"UPDATE albums SET primary_node_id = ? WHERE primary_node_id IN ({placeholders})",
            [target_id, *descendants],
        )

        for r in affected_assets:
            sync_asset_fts(conn, r["id"])

        conn.execute("DELETE FROM taxonomy_nodes WHERE id = ?", (node_id,))
        conn.commit()

    event_bus.publish_sync("taxonomy.updated", {"reason": "node_deleted", "node_id": node_id})
    return {
        "deleted": node_id,
        "migrated_to": target_id,
        "migrated_assets": len(affected_assets),
    }
