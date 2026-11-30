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


@router.get("/knowledge-graph")
def get_knowledge_graph(
    request: Request,
    max_per_kind: int = Query(default=8, ge=3, le=18),
) -> dict:
    """Build multi-entity knowledge graph linking categories, people, cities, tags, and albums by photo co-occurrence."""
    settings = request.app.state.settings
    with get_db_connection(settings.db_path) as conn:
        total_active = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM assets WHERE is_missing = 0 AND media_type = 'photo'"
            ).fetchone()["c"]
        )

        # Level-1 categories
        cat_rows = conn.execute(
            """
            SELECT c.id, c.name, COUNT(a.id) AS cnt, MAX(a.id) AS cover_asset_id
            FROM taxonomy_nodes c
            LEFT JOIN taxonomy_nodes sub ON sub.parent_id = c.id
            LEFT JOIN assets a ON a.is_missing = 0 AND (a.primary_node_id = c.id OR a.primary_node_id = sub.id)
            WHERE c.media_type = 'photo' AND c.level = 1 AND c.is_enabled = 1
            GROUP BY c.id
            HAVING cnt > 0
            ORDER BY cnt DESC
            """
        ).fetchall()

        nodes: list[dict] = [
            {
                "id": "kg_hub",
                "kind": "hub",
                "label": "智能图库知识图谱",
                "subtitle": f"共纳管 {total_active} 项资产",
                "count": total_active,
                "filter": {},
            }
        ]
        node_ids: set[str] = {"kg_hub"}
        edges: list[dict] = []
        edge_seen: set[tuple[str, str, str]] = set()

        def _add_edge(src: str, dst: str, relation: str, weight: int) -> None:
            if src not in node_ids or dst not in node_ids or src == dst or weight <= 0:
                return
            key = (src, dst, relation)
            if key in edge_seen:
                return
            edge_seen.add(key)
            edges.append(
                {
                    "id": f"e_{src}_{dst}_{relation}",
                    "source": src,
                    "target": dst,
                    "relation": relation,
                    "weight": int(weight),
                }
            )

        # Map node_id -> level1 category kg id
        node_to_cat_kg: dict[str, str] = {}
        for cr in cat_rows:
            cid = cr["id"]
            kg_id = f"cat:{cid}"
            node_to_cat_kg[cid] = kg_id
            for sub in conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE parent_id = ?", (cid,)
            ).fetchall():
                node_to_cat_kg[sub["id"]] = kg_id
            nodes.append(
                {
                    "id": kg_id,
                    "kind": "category",
                    "label": cr["name"],
                    "subtitle": "核心大类",
                    "count": int(cr["cnt"]),
                    "cover_asset_id": cr["cover_asset_id"],
                    "filter": {"node_id": cid},
                }
            )
            node_ids.add(kg_id)
            _add_edge("kg_hub", kg_id, "主类目", int(cr["cnt"]))

        # Active people
        ppl_rows = conn.execute(
            """
            SELECT p.id, COALESCE(p.name, p.display_label) AS label, p.cover_face_id,
                   COUNT(DISTINCT af.asset_id) AS cnt
            FROM people p
            JOIN asset_faces af ON af.person_id = p.id
            JOIN assets a ON a.id = af.asset_id
            WHERE p.is_hidden = 0 AND p.merged_into_id IS NULL AND a.is_missing = 0
            GROUP BY p.id
            ORDER BY cnt DESC
            LIMIT ?
            """,
            (max_per_kind,),
        ).fetchall()
        top_people_ids = [r["id"] for r in ppl_rows]
        for pr in ppl_rows:
            kg_id = f"person:{pr['id']}"
            nodes.append(
                {
                    "id": kg_id,
                    "kind": "person",
                    "label": pr["label"],
                    "subtitle": "高频人物",
                    "count": int(pr["cnt"]),
                    "cover_face_id": pr["cover_face_id"],
                    "filter": {"person_id": pr["id"]},
                }
            )
            node_ids.add(kg_id)

        # Top cities (prefecture-level)
        city_rows = conn.execute(
            """
            SELECT COALESCE(NULLIF(pd.city, ''), pd.province) AS city_name,
                   COUNT(DISTINCT a.id) AS cnt,
                   MAX(a.id) AS cover_asset_id
            FROM photo_details pd
            JOIN assets a ON a.id = pd.asset_id
            WHERE a.is_missing = 0 AND COALESCE(NULLIF(pd.city, ''), pd.province) IS NOT NULL
            GROUP BY city_name
            ORDER BY cnt DESC
            LIMIT ?
            """,
            (max_per_kind,),
        ).fetchall()
        top_cities = [r["city_name"] for r in city_rows]
        for cr in city_rows:
            kg_id = f"city:{cr['city_name']}"
            nodes.append(
                {
                    "id": kg_id,
                    "kind": "city",
                    "label": cr["city_name"],
                    "subtitle": "地级市足迹",
                    "count": int(cr["cnt"]),
                    "cover_asset_id": cr["cover_asset_id"],
                    "filter": {"city": cr["city_name"]},
                }
            )
            node_ids.add(kg_id)

        # Top semantic/custom tags
        cat_labels = {r["name"] for r in cat_rows}
        city_label_set = set(top_cities)
        tag_rows = conn.execute(
            """
            SELECT atag.tag_value, COUNT(DISTINCT atag.asset_id) AS cnt
            FROM asset_tags atag
            JOIN assets a ON a.id = atag.asset_id
            WHERE a.is_missing = 0
              AND atag.dimension IN ('life', 'landscape', 'custom', 'portrait')
              AND LENGTH(TRIM(atag.tag_value)) BETWEEN 2 AND 12
            GROUP BY atag.tag_value
            ORDER BY cnt DESC
            LIMIT ?
            """,
            (max_per_kind * 2,),
        ).fetchall()
        top_tags: list[str] = []
        for tr in tag_rows:
            tname = tr["tag_value"].strip()
            if tname in cat_labels or tname in city_label_set or tname in ("人像", "照片", "未分类"):
                continue
            if len(top_tags) >= max_per_kind:
                break
            top_tags.append(tname)
            kg_id = f"tag:{tname}"
            nodes.append(
                {
                    "id": kg_id,
                    "kind": "tag",
                    "label": tname,
                    "subtitle": "场景标签",
                    "count": int(tr["cnt"]),
                    "filter": {"tag": tname},
                }
            )
            node_ids.add(kg_id)

        # Top albums
        alb_rows = conn.execute(
            """
            SELECT al.id, al.title, COALESCE(al.theme_category, '事件主题') AS theme_cat,
                   al.cover_asset_id, COUNT(DISTINCT aa.asset_id) AS cnt
            FROM albums al
            JOIN album_assets aa ON aa.album_id = al.id
            JOIN assets a ON a.id = aa.asset_id AND a.is_missing = 0
            GROUP BY al.id
            ORDER BY cnt DESC
            LIMIT 6
            """
        ).fetchall()
        for ar in alb_rows:
            kg_id = f"album:{ar['id']}"
            nodes.append(
                {
                    "id": kg_id,
                    "kind": "album",
                    "label": ar["title"],
                    "subtitle": ar["theme_cat"],
                    "count": int(ar["cnt"]),
                    "cover_asset_id": ar["cover_asset_id"],
                    "filter": {"album_id": ar["id"]},
                }
            )
            node_ids.add(kg_id)

        # Co-occurrence edges: person <-> category
        if top_people_ids:
            ph_p = ",".join("?" for _ in top_people_ids)
            for row in conn.execute(
                f"""
                SELECT af.person_id, a.primary_node_id, COUNT(DISTINCT a.id) AS w
                FROM asset_faces af
                JOIN assets a ON a.id = af.asset_id AND a.is_missing = 0
                WHERE af.person_id IN ({ph_p}) AND a.primary_node_id IS NOT NULL
                GROUP BY af.person_id, a.primary_node_id
                ORDER BY w DESC
                LIMIT 24
                """,
                top_people_ids,
            ).fetchall():
                cat_kg = node_to_cat_kg.get(row["primary_node_id"])
                if cat_kg:
                    _add_edge(cat_kg, f"person:{row['person_id']}", "人物关联", int(row["w"]))

        # Co-occurrence edges: person <-> city
        if top_people_ids and top_cities:
            ph_p = ",".join("?" for _ in top_people_ids)
            ph_c = ",".join("?" for _ in top_cities)
            for row in conn.execute(
                f"""
                SELECT af.person_id,
                       COALESCE(NULLIF(pd.city, ''), pd.province) AS city_name,
                       COUNT(DISTINCT a.id) AS w
                FROM asset_faces af
                JOIN assets a ON a.id = af.asset_id AND a.is_missing = 0
                JOIN photo_details pd ON pd.asset_id = a.id
                WHERE af.person_id IN ({ph_p})
                  AND COALESCE(NULLIF(pd.city, ''), pd.province) IN ({ph_c})
                GROUP BY af.person_id, city_name
                ORDER BY w DESC
                LIMIT 16
                """,
                [*top_people_ids, *top_cities],
            ).fetchall():
                _add_edge(
                    f"person:{row['person_id']}",
                    f"city:{row['city_name']}",
                    "拍摄于",
                    int(row["w"]),
                )

        # Co-occurrence edges: city <-> category & category <-> tag & city <-> tag
        if top_cities:
            ph_c = ",".join("?" for _ in top_cities)
            for row in conn.execute(
                f"""
                SELECT COALESCE(NULLIF(pd.city, ''), pd.province) AS city_name,
                       a.primary_node_id, COUNT(DISTINCT a.id) AS w
                FROM photo_details pd
                JOIN assets a ON a.id = pd.asset_id AND a.is_missing = 0
                WHERE COALESCE(NULLIF(pd.city, ''), pd.province) IN ({ph_c})
                  AND a.primary_node_id IS NOT NULL
                GROUP BY city_name, a.primary_node_id
                ORDER BY w DESC
                LIMIT 20
                """,
                top_cities,
            ).fetchall():
                cat_kg = node_to_cat_kg.get(row["primary_node_id"])
                if cat_kg:
                    _add_edge(cat_kg, f"city:{row['city_name']}", "地域分布", int(row["w"]))

        if top_tags:
            ph_t = ",".join("?" for _ in top_tags)
            for row in conn.execute(
                f"""
                SELECT atag.tag_value, a.primary_node_id, COUNT(DISTINCT a.id) AS w
                FROM asset_tags atag
                JOIN assets a ON a.id = atag.asset_id AND a.is_missing = 0
                WHERE atag.tag_value IN ({ph_t}) AND a.primary_node_id IS NOT NULL
                GROUP BY atag.tag_value, a.primary_node_id
                ORDER BY w DESC
                LIMIT 24
                """,
                top_tags,
            ).fetchall():
                cat_kg = node_to_cat_kg.get(row["primary_node_id"])
                if cat_kg:
                    _add_edge(cat_kg, f"tag:{row['tag_value']}", "语义标签", int(row["w"]))

            if top_cities:
                ph_c = ",".join("?" for _ in top_cities)
                for row in conn.execute(
                    f"""
                    SELECT COALESCE(NULLIF(pd.city, ''), pd.province) AS city_name,
                           atag.tag_value, COUNT(DISTINCT a.id) AS w
                    FROM photo_details pd
                    JOIN assets a ON a.id = pd.asset_id AND a.is_missing = 0
                    JOIN asset_tags atag ON atag.asset_id = a.id
                    WHERE COALESCE(NULLIF(pd.city, ''), pd.province) IN ({ph_c})
                      AND atag.tag_value IN ({ph_t})
                    GROUP BY city_name, atag.tag_value
                    ORDER BY w DESC
                    LIMIT 16
                    """,
                    [*top_cities, *top_tags],
                ).fetchall():
                    _add_edge(
                        f"city:{row['city_name']}",
                        f"tag:{row['tag_value']}",
                        "景点/特征",
                        int(row["w"]),
                    )

        # Album -> top city / category edges
        for ar in alb_rows:
            cat_row = conn.execute(
                """
                SELECT a.primary_node_id, COUNT(*) AS w
                FROM album_assets aa
                JOIN assets a ON a.id = aa.asset_id AND a.is_missing = 0
                WHERE aa.album_id = ? AND a.primary_node_id IS NOT NULL
                GROUP BY a.primary_node_id
                ORDER BY w DESC
                LIMIT 1
                """,
                (ar["id"],),
            ).fetchone()
            if cat_row:
                cat_kg = node_to_cat_kg.get(cat_row["primary_node_id"])
                if cat_kg:
                    _add_edge(cat_kg, f"album:{ar['id']}", "收录图集", int(cat_row["w"]))

        return {
            "total_assets": total_active,
            "nodes": nodes,
            "edges": edges,
        }
