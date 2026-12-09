"""SQLite database initialization, WAL configuration, and seed loading."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from app.config.settings import APP_ROOT

SCHEMA_PATH = APP_ROOT / "db" / "schema.sql"
TAXONOMY_SEED_PATH = APP_ROOT / "config" / "taxonomy_default.json"


def create_connection(db_path: Path) -> sqlite3.Connection:
    """Open a configured SQLite connection with WAL mode and FK checks enabled."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 30000;")
    return conn


def _migrate_prefecture_cities(conn: sqlite3.Connection) -> None:
    """Normalize legacy English county/town GPS records to Chinese prefecture-level cities (地级市)."""
    from app.plugins.photo.geo_offline import normalize_place_labels, resolve_gps_offline

    rows = conn.execute(
        """
        SELECT asset_id, latitude, longitude, country, province, city
        FROM photo_details
        WHERE latitude IS NOT NULL AND longitude IS NOT NULL
          AND (
            city IN ('Nanle', 'Nanyang', 'Ci Xian', 'Daming', 'Danjiangkou', 'Xiangyang', 'Qingyang', 'Fangcheng Chengguanzhen', 'Kópavogur')
            OR province IN ('Henan', 'Hebei', 'Hubei', 'Shanxi', 'Shandong', 'Capital Region')
            OR (country = '中国' AND city NOT LIKE '%市' AND city NOT LIKE '%州' AND city NOT LIKE '%地区' AND city NOT IN ('香港', '澳门', '西双版纳'))
          )
        """
    ).fetchall()
    if not rows:
        return
    for r in rows:
        geo = resolve_gps_offline(float(r["latitude"]), float(r["longitude"]))
        if geo:
            c, p, ct = normalize_place_labels(geo.country, geo.province, geo.city)
        else:
            c, p, ct = normalize_place_labels(r["country"], r["province"], r["city"])
        conn.execute(
            "UPDATE photo_details SET country = ?, province = ?, city = ? WHERE asset_id = ?",
            (c, p, ct, r["asset_id"]),
        )
        if ct:
            conn.execute(
                "DELETE FROM asset_tags WHERE asset_id = ? AND dimension = 'location' AND source = 'exif'",
                (r["asset_id"],),
            )
            if p:
                conn.execute(
                    "INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, source) VALUES (?, ?, 'location', ?, 'exif')",
                    (f"locp_{r['asset_id'][:12]}", r["asset_id"], p),
                )
            conn.execute(
                "INSERT OR IGNORE INTO asset_tags (id, asset_id, dimension, tag_value, source) VALUES (?, ?, 'location', ?, 'exif')",
                (f"locc_{r['asset_id'][:12]}", r["asset_id"], ct),
            )


def init_database(db_path: Path) -> None:
    """Apply DDL schema and idempotently seed the default taxonomy tree."""
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    seed_data = json.loads(TAXONOMY_SEED_PATH.read_text(encoding="utf-8"))

    conn = create_connection(db_path)
    try:
        conn.executescript(schema_sql)
        _migrate_execution_constraints_if_needed(conn)
        _migrate_v030_locks_tags_themes(conn)
        _seed_taxonomy(conn, seed_data)
        _seed_default_settings(conn, seed_data)
        _seed_tag_and_theme_catalog(conn)
        _migrate_prefecture_cities(conn)
        _cleanup_false_clip_tags_v032(conn)
        if not conn.execute("SELECT 1 FROM app_settings WHERE key='indexed_screenshot_tags_v1'").fetchone():
            from app.db.fts_sync import sync_asset_fts
            for row in conn.execute("SELECT asset_id FROM screenshot_photos"):
                sync_asset_fts(conn, row["asset_id"])
            conn.execute("INSERT INTO app_settings(key,value_json) VALUES ('indexed_screenshot_tags_v1','true')")
        conn.commit()
    finally:
        conn.close()


def _migrate_execution_constraints_if_needed(conn: sqlite3.Connection) -> None:
    """Safely upgrade v0.1.0 execution_batches/items CHECK constraints to include rename & dedup."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='execution_batches'"
    ).fetchone()
    if row and row["sql"] and "'rename'" not in row["sql"]:
        conn.execute("PRAGMA foreign_keys = OFF;")
        conn.executescript(
            """
            ALTER TABLE execution_items RENAME TO _old_execution_items;
            ALTER TABLE execution_batches RENAME TO _old_execution_batches;

            CREATE TABLE execution_batches (
                id TEXT PRIMARY KEY,
                mode TEXT NOT NULL CHECK (mode IN ('move', 'copy', 'rename', 'dedup')),
                target_root TEXT NOT NULL,
                total_count INTEGER NOT NULL DEFAULT 0,
                success_count INTEGER NOT NULL DEFAULT 0,
                failed_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'partial_failed', 'rolled_back')),
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                completed_at TEXT,
                rolled_back_at TEXT
            );

            CREATE TABLE execution_items (
                id TEXT PRIMARY KEY,
                batch_id TEXT NOT NULL REFERENCES execution_batches(id) ON DELETE CASCADE,
                asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
                proposal_id TEXT REFERENCES organization_proposals(id) ON DELETE SET NULL,
                action TEXT NOT NULL CHECK (action IN ('move', 'copy', 'rename_on_conflict', 'quarantine', 'rename', 'dedup_trash', 'dedup_delete')),
                src_path TEXT NOT NULL,
                dst_path TEXT NOT NULL,
                src_node_id TEXT,
                dst_node_id TEXT,
                src_album_id TEXT,
                dst_album_id TEXT,
                status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped', 'rolled_back')),
                error_message TEXT,
                executed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                rolled_back_at TEXT
            );

            INSERT INTO execution_batches SELECT * FROM _old_execution_batches;
            INSERT INTO execution_items SELECT * FROM _old_execution_items;
            DROP TABLE _old_execution_items;
            DROP TABLE _old_execution_batches;
            CREATE INDEX IF NOT EXISTS idx_exec_items_batch ON execution_items(batch_id, status);
            """
        )
        conn.execute("PRAGMA foreign_keys = ON;")


def _seed_taxonomy(conn: sqlite3.Connection, seed_data: dict[str, Any]) -> None:
    """Insert built-in domains, categories, and subcategories without overwriting user edits."""

    def insert_recursive(
        node: dict[str, Any],
        parent_id: str | None,
        media_type: str,
        level: int,
    ) -> None:
        node_kind = node.get("node_kind") or (
            "domain" if level == 0 else "category" if level == 1 else "subcategory"
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO taxonomy_nodes (
                id, parent_id, media_type, name, slug, level, node_kind,
                folder_name, sort_order, is_enabled, is_system, rules_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                node["id"],
                parent_id,
                media_type,
                node["name"],
                node["slug"],
                level,
                node_kind,
                node["folder_name"],
                node.get("sort_order", 0),
                1 if node.get("is_enabled", True) else 0,
                1 if node.get("is_system", True) else 0,
                json.dumps(node.get("rules", {}), ensure_ascii=False),
            ),
        )
        for child in node.get("children", []):
            insert_recursive(child, node["id"], media_type, level + 1)

    for domain in seed_data.get("domains", []):
        insert_recursive(domain, None, domain["media_type"], 0)


def _has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    cols = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return any(r["name"] == column for r in cols)


def _migrate_v030_locks_tags_themes(conn: sqlite3.Connection) -> None:
    """Safely add v0.3.0 lock flags, album theme categories, and tag catalog tables on existing DBs."""
    if not _has_column(conn, "media_sources", "is_locked"):
        conn.execute("ALTER TABLE media_sources ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0")
    if not _has_column(conn, "assets", "is_locked"):
        conn.execute("ALTER TABLE assets ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0")
    if not _has_column(conn, "albums", "theme_category"):
        conn.execute("ALTER TABLE albums ADD COLUMN theme_category TEXT NOT NULL DEFAULT '事件主题'")
    if not _has_column(conn, "people", "cover_asset_id"):
        conn.execute("ALTER TABLE people ADD COLUMN cover_asset_id TEXT")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS album_themes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            icon TEXT NOT NULL DEFAULT '📁',
            sort_order INTEGER NOT NULL DEFAULT 0,
            is_system INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS tag_definitions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            category TEXT NOT NULL DEFAULT '自定义',
            emoji TEXT NOT NULL DEFAULT '🏷️',
            color TEXT NOT NULL DEFAULT '#0071e3',
            is_system INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
        """
    )


def _seed_tag_and_theme_catalog(conn: sqlite3.Connection) -> None:
    """Seed comprehensive album themes & structured photo tag catalog (including unpopulated tags)."""
    theme_seeds = [
        ("theme_event", "事件主题", "🕯️", 1),
        ("theme_travel", "旅行主题", "✈️", 2),
        ("theme_portrait", "人像主题", "👨‍👩‍👧‍👦", 3),
        ("theme_daily", "日常与兴趣", "📷", 4),
        ("theme_folder", "原文件夹", "📂", 5),
    ]
    for tid, name, icon, order in theme_seeds:
        conn.execute(
            "INSERT OR IGNORE INTO album_themes (id, name, icon, sort_order, is_system) VALUES (?, ?, ?, ?, 1)",
            (tid, name, icon, order),
        )

    # Normalize older default event albums without breaking user edits
    conn.execute(
        "UPDATE albums SET theme_category = '旅行主题' WHERE album_type = 'event_auto' AND location_summary IS NOT NULL AND theme_category = '事件主题'"
    )
    conn.execute(
        "UPDATE albums SET theme_category = '原文件夹' WHERE album_type = 'folder_inherited' AND theme_category = '事件主题'"
    )

    tag_seeds = [
        # 人物与关系
        ("tag_family", "家人", "人物与关系", "🏠", "#e11d48", 10),
        ("tag_parents", "父母", "人物与关系", "👨‍👩", "#e11d48", 11),
        ("tag_elders", "长辈", "人物与关系", "🤍", "#e11d48", 12),
        ("tag_friends", "朋友", "人物与关系", "🤝", "#e11d48", 13),
        ("tag_colleagues", "同事", "人物与关系", "💼", "#e11d48", 14),
        ("tag_children", "宝宝儿童", "人物与关系", "🧒", "#e11d48", 15),
        ("tag_selfie", "自拍", "人物与关系", "🤳", "#e11d48", 16),
        ("tag_group", "多人合影", "人物与关系", "👥", "#e11d48", 17),
        # 人生大事与仪式 (包含尚未出现但预置的重要事件标签)
        ("tag_memorial", "葬礼追思", "人生大事与仪式", "🕯️", "#475569", 20),
        ("tag_wedding", "婚礼", "人生大事与仪式", "💒", "#db2777", 21),
        ("tag_birthday", "生日", "人生大事与仪式", "🎂", "#d97706", 22),
        ("tag_graduation", "毕业", "人生大事与仪式", "🎓", "#2563eb", 23),
        ("tag_anniversary", "周年纪念", "人生大事与仪式", "💐", "#e11d48", 24),
        ("tag_festival", "节日庆典", "人生大事与仪式", "🏮", "#dc2626", 25),
        ("tag_housewarming", "乔迁", "人生大事与仪式", "🔑", "#059669", 26),
        # 旅行与地理
        ("tag_travel", "旅行足迹", "旅行与地理", "🧳", "#0284c7", 30),
        ("tag_citywalk", "城市街景", "旅行与地理", "🏙️", "#0284c7", 31),
        ("tag_ancient_town", "古镇村落", "旅行与地理", "🏮", "#0284c7", 32),
        ("tag_beach", "海滨海岛", "旅行与地理", "🏝️", "#0284c7", 33),
        ("tag_mountain", "山川湖泊", "旅行与地理", "🏔️", "#059669", 34),
        ("tag_park", "公园绿地", "旅行与地理", "🌿", "#059669", 35),
        ("tag_museum", "博物馆展览", "旅行与地理", "🏛️", "#7c3aed", 36),
        # 生活与兴趣
        ("tag_food", "聚餐美食", "生活与兴趣", "🍲", "#ea580c", 40),
        ("tag_camping", "露营", "生活与兴趣", "⛺", "#059669", 41),
        ("tag_hiking", "登山徒步", "生活与兴趣", "🥾", "#059669", 42),
        ("tag_concert", "演唱会", "生活与兴趣", "🎤", "#7c3aed", 43),
        ("tag_pet", "宠物动物", "生活与兴趣", "🐱", "#d97706", 44),
        ("tag_sport", "运动健身", "生活与兴趣", "⚽", "#2563eb", 45),
        ("tag_flower", "花卉植物", "生活与兴趣", "🌸", "#db2777", 46),
        # 影像属性与凭证
        ("tag_sunset", "日落晚霞", "影像属性与凭证", "🌅", "#f59e0b", 50),
        ("tag_night", "夜景星空", "影像属性与凭证", "🌃", "#334155", 51),
        ("tag_arch", "人文建筑", "影像属性与凭证", "🏛️", "#64748b", 52),
        ("tag_idphoto", "证件照", "影像属性与凭证", "🪪", "#0071e3", 53),
        ("tag_receipt", "票据凭证", "影像属性与凭证", "🧾", "#64748b", 54),
        ("tag_screen_capture", "截图", "影像属性与凭证", "▣", "#475569", 1),
        ("tag_screenshot", "聊天截图", "影像属性与凭证", "📱", "#64748b", 55),
    ]
    for tid, name, cat, emoji, color, order in tag_seeds:
        conn.execute(
            """
            INSERT OR IGNORE INTO tag_definitions (id, name, category, emoji, color, is_system, sort_order)
            VALUES (?, ?, ?, ?, ?, 1, ?)
            """,
            (tid, name, cat, emoji, color, order),
        )


def _cleanup_false_clip_tags_v032(conn: sqlite3.Connection) -> None:
    """Clean up false secondary CLIP landscape tags (e.g. 海滨日落 on indoor/office/clothing shots) once."""
    flag = conn.execute(
        "SELECT value_json FROM app_settings WHERE key = 'mig_cleanup_clip_tags_v032'"
    ).fetchone()
    if flag is not None:
        return

    from app.db.fts_sync import sync_asset_fts

    stale_rows = conn.execute(
        """
        SELECT atag.id, atag.asset_id
        FROM asset_tags atag
        JOIN assets a ON a.id = atag.asset_id
        LEFT JOIN taxonomy_nodes tn ON tn.id = a.primary_node_id
        WHERE atag.source = 'clip'
          AND atag.dimension = 'landscape'
          AND atag.tag_value IN ('海滨日落', '山水自然', '人文建筑', '夜景星空')
          AND atag.confidence < 0.38
          AND COALESCE(tn.parent_id, '') != 'cat_landscape'
          AND COALESCE(a.file_name, '') NOT LIKE '%海%'
          AND COALESCE(a.file_name, '') NOT LIKE '%日落%'
          AND COALESCE(a.file_name, '') NOT LIKE '%夕阳%'
        """
    ).fetchall()
    touched_assets: set[str] = set()
    for r in stale_rows:
        conn.execute("DELETE FROM asset_tags WHERE id = ?", (r["id"],))
        touched_assets.add(r["asset_id"])
    for aid in touched_assets:
        sync_asset_fts(conn, aid)

    conn.execute(
        """
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES ('mig_cleanup_clip_tags_v032', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        """,
        (json.dumps({"cleaned_tags": len(stale_rows), "assets": len(touched_assets)}),),
    )


def _seed_default_settings(conn: sqlite3.Connection, seed_data: dict[str, Any]) -> None:
    defaults = {
        "conflict_resolution": seed_data.get("conflict_resolution", {}),
        "junk_triage_rules": seed_data.get("junk_triage_rules", {}),
        "album_clustering": seed_data.get("album_clustering", {}),
        "execution_mode": {"mode": "move", "target_root": ""},
    }
    for key, value in defaults.items():
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value_json) VALUES (?, ?)",
            (key, json.dumps(value, ensure_ascii=False)),
        )


@contextmanager
def get_db_connection(db_path: Path) -> Iterator[sqlite3.Connection]:
    """Yield a short-lived connection and close it cleanly."""
    conn = create_connection(db_path)
    try:
        yield conn
    finally:
        conn.close()
