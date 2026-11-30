"""Taxonomy tree queries, recursive counts, and node path resolution."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from typing import Any


def slugify_segment(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff_-]+", "-", name.strip()).strip("-")
    return cleaned.lower() or f"node-{uuid.uuid4().hex[:6]}"


def sanitize_folder_name(name: str) -> str:
    sanitized = re.sub(r'[<>:"/\\|?*]+', "_", name.strip()).strip(". ")
    return sanitized or "未命名分类"


def get_descendant_ids(conn: sqlite3.Connection, node_id: str) -> list[str]:
    """Return `node_id` plus all recursive child node IDs via SQLite CTE."""
    rows = conn.execute(
        """
        WITH RECURSIVE tree(id) AS (
            SELECT id FROM taxonomy_nodes WHERE id = ?
            UNION ALL
            SELECT tn.id FROM taxonomy_nodes tn
            JOIN tree ON tn.parent_id = tree.id
        )
        SELECT id FROM tree
        """,
        (node_id,),
    ).fetchall()
    return [row["id"] for row in rows]


def resolve_node_by_path(
    conn: sqlite3.Connection,
    path_segments: tuple[str, ...],
) -> str | None:
    """Resolve a human path such as ('照片', '生活', '日常随拍') to a node ID."""
    parent_id: str | None = None
    current_id: str | None = None
    for segment in path_segments:
        if parent_id is None:
            row = conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE parent_id IS NULL AND name = ?",
                (segment,),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE parent_id = ? AND name = ?",
                (parent_id, segment),
            ).fetchone()
        if row is None:
            return current_id
        current_id = row["id"]
        parent_id = current_id
    return current_id


def ensure_node_by_path(
    conn: sqlite3.Connection,
    path_segments: tuple[str, ...],
) -> str | None:
    """Resolve an existing taxonomy path or dynamically create new leaf subcategory on demand."""
    if not path_segments:
        return None
    root_name = path_segments[0]
    root_row = conn.execute(
        "SELECT id FROM taxonomy_nodes WHERE parent_id IS NULL AND name = ?",
        (root_name,),
    ).fetchone()
    if root_row is None:
        return resolve_node_by_path(conn, path_segments)

    parent_id: str = root_row["id"]
    for idx, raw_segment in enumerate(path_segments[1:], start=1):
        segment = raw_segment.strip()[:24]
        if not segment:
            continue
        row = conn.execute(
            "SELECT id FROM taxonomy_nodes WHERE parent_id = ? AND name = ?",
            (parent_id, segment),
        ).fetchone()
        if row is not None:
            parent_id = row["id"]
            continue

        # Dynamically create new AI-discovered subcategory under valid level-1 category
        node_id = f"node_{uuid.uuid4().hex[:10]}"
        base_slug = f"{slugify_segment(segment)}-{uuid.uuid4().hex[:4]}"
        folder_name = sanitize_folder_name(segment)
        node_kind = "category" if idx == 1 else "subcategory"
        conn.execute(
            """
            INSERT INTO taxonomy_nodes (
                id, parent_id, media_type, name, slug, level, node_kind,
                folder_name, sort_order, is_enabled, is_system
            ) VALUES (?, ?, 'photo', ?, ?, ?, ?, ?, 90, 1, 0)
            """,
            (node_id, parent_id, segment, base_slug, idx, node_kind, folder_name),
        )
        parent_id = node_id

    return parent_id


def build_taxonomy_tree(
    conn: sqlite3.Connection,
    media_type: str | None = None,
    include_disabled: bool = False,
) -> list[dict[str, Any]]:
    """Build nested taxonomy tree with recursive asset counts and up to 4 cover thumbnails."""
    where_clauses: list[str] = []
    params: list[Any] = []
    if media_type:
        where_clauses.append("media_type = ?")
        params.append(media_type)
    if not include_disabled:
        where_clauses.append("is_enabled = 1")

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
    nodes = conn.execute(
        f"""
        SELECT id, parent_id, media_type, name, slug, level, node_kind,
               folder_name, sort_order, is_enabled, is_system, cover_asset_id, rules_json
        FROM taxonomy_nodes
        {where_sql}
        ORDER BY level ASC, sort_order ASC, name ASC
        """,
        params,
    ).fetchall()

    direct_counts: dict[str, int] = {}
    for row in conn.execute(
        """
        SELECT primary_node_id, COUNT(*) AS cnt
        FROM assets
        WHERE primary_node_id IS NOT NULL AND is_missing = 0
        GROUP BY primary_node_id
        """
    ).fetchall():
        direct_counts[row["primary_node_id"]] = row["cnt"]

    direct_covers: dict[str, list[str]] = {}
    for row in conn.execute(
        """
        SELECT id, primary_node_id
        FROM (
            SELECT id, primary_node_id,
                   ROW_NUMBER() OVER (PARTITION BY primary_node_id ORDER BY captured_at DESC, created_at DESC) AS rn
            FROM assets
            WHERE primary_node_id IS NOT NULL AND is_missing = 0 AND preview_status = 'ready'
        )
        WHERE rn <= 4
        """
    ).fetchall():
        direct_covers.setdefault(row["primary_node_id"], []).append(row["id"])

    by_id: dict[str, dict[str, Any]] = {}
    roots: list[dict[str, Any]] = []

    for row in nodes:
        node_dict: dict[str, Any] = {
            "id": row["id"],
            "parent_id": row["parent_id"],
            "media_type": row["media_type"],
            "name": row["name"],
            "slug": row["slug"],
            "level": row["level"],
            "node_kind": row["node_kind"],
            "folder_name": row["folder_name"],
            "sort_order": row["sort_order"],
            "is_enabled": bool(row["is_enabled"]),
            "is_system": bool(row["is_system"]),
            "cover_asset_id": row["cover_asset_id"],
            "rules": json.loads(row["rules_json"] or "{}"),
            "direct_count": direct_counts.get(row["id"], 0),
            "asset_count": 0,
            "cover_asset_ids": list(direct_covers.get(row["id"], [])),
            "children": [],
        }
        by_id[row["id"]] = node_dict

    for node in by_id.values():
        parent_id = node["parent_id"]
        if parent_id and parent_id in by_id:
            by_id[parent_id]["children"].append(node)
        elif parent_id is None:
            roots.append(node)

    def aggregate(node: dict[str, Any]) -> tuple[int, list[str]]:
        total = node["direct_count"]
        covers = list(node["cover_asset_ids"])
        for child in node["children"]:
            child_total, child_covers = aggregate(child)
            total += child_total
            for cid in child_covers:
                if cid not in covers and len(covers) < 4:
                    covers.append(cid)
        node["asset_count"] = total
        node["cover_asset_ids"] = covers[:4]
        return total, node["cover_asset_ids"]

    for root in roots:
        aggregate(root)

    return roots
