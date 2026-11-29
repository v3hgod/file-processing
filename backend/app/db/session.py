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
    conn = sqlite3.connect(str(db_path), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def init_database(db_path: Path) -> None:
    """Apply DDL schema and idempotently seed the default taxonomy tree."""
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    seed_data = json.loads(TAXONOMY_SEED_PATH.read_text(encoding="utf-8"))

    conn = create_connection(db_path)
    try:
        conn.executescript(schema_sql)
        _migrate_execution_constraints_if_needed(conn)
        _seed_taxonomy(conn, seed_data)
        _seed_default_settings(conn, seed_data)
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
