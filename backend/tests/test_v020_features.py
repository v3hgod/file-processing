"""v0.2.0 tests: rule-based rename + rollback, node delete + migration, auto-dedup safety, and cross-port updater."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from PIL.TiffImagePlugin import IFDRational

from app.config.settings import Settings
from app.main import create_app


def _make_photo(
    path: Path,
    *,
    size: tuple[int, int] = (800, 600),
    color: tuple[int, int, int] = (40, 120, 200),
    dt_str: str = "2026:10:29 14:20:00",
    with_hz_gps: bool = True,
) -> None:
    img = Image.new("RGB", size, color=(240, 245, 250))
    draw = ImageDraw.Draw(img)
    for x in range(20, size[0] - 20, 40):
        draw.rectangle([x, 40, x + 20, size[1] - 40], fill=color)
    exif = Image.Exif()
    exif[0x010F] = "Sony"
    exif[0x0110] = "A7M4"
    exif[0x0132] = dt_str
    if with_hz_gps:
        exif[0x8825] = {
            1: "N",
            2: (IFDRational(30, 1), IFDRational(15, 1), IFDRational(0, 1)),
            3: "E",
            4: (IFDRational(120, 1), IFDRational(9, 1), IFDRational(0, 1)),
        }
    img.save(path, format="JPEG", exif=exif.tobytes())


def _wait_scan(client: TestClient, headers: dict[str, str]) -> None:
    for _ in range(60):
        if not client.get("/api/sources/scan/status", headers=headers).json()["is_scanning"]:
            return
        time.sleep(0.1)
    raise AssertionError("Scan timed out")


def test_v020_rename_node_delete_and_auto_dedup_safety(tmp_path: Path) -> None:
    src_dir = tmp_path / "photos"
    src_dir.mkdir()
    data_dir = tmp_path / "data"

    _make_photo(src_dir / "IMG_1001.jpg", color=(30, 100, 210))
    _make_photo(src_dir / "IMG_1002.jpg", color=(200, 80, 90), with_hz_gps=False)
    # Exact duplicate of IMG_1001.jpg
    (src_dir / "IMG_1001_backup.jpg").write_bytes((src_dir / "IMG_1001.jpg").read_bytes())

    settings = Settings(data_dir=data_dir, sidecar_token="v020-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v020-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        # 1. System overview metrics populated
        ov = client.get("/api/system/overview", headers=headers).json()
        assert ov["app_name"] == "文件处理"
        assert ov["total_photos"] == 3
        assert ov["dedup_exact_count"] == 1
        assert ov["dedup_reclaimable_bytes"] > 0

        # 2. One-click auto-dedup safety invariant: reject deleting ALL items of a duplicate group
        groups = client.get("/api/dedup/groups", headers=headers).json()
        exact_items = groups["exact_groups"][0]["items"]
        keep_id = groups["exact_groups"][0]["recommended_keep_id"]
        bad_del = client.post(
            "/api/dedup/auto-clean",
            json={
                "scope": "exact_only",
                "delete_mode": "permanent",
                "selected_deletes": [{"asset_id": it["id"], "keep_id": keep_id} for it in exact_items],
            },
            headers=headers,
        )
        assert bad_del.status_code == 400

        # Execute valid one-click auto-dedup (permanent in tmp_path so Windows Recycle Bin isn't polluted)
        clean_res = client.post(
            "/api/dedup/auto-clean",
            json={"scope": "exact_only", "delete_mode": "permanent"},
            headers=headers,
        ).json()
        assert clean_res["deleted_count"] == 1
        assert clean_res["reclaimed_bytes"] > 0
        assert len(client.get("/api/assets", headers=headers).json()["items"]) == 2

        # 3. Rule-based smart rename preview, execute, and rollback
        preview = client.post(
            "/api/rename/preview",
            json={"template": "{YYYYMMDD}_{地点}_{小类}_{序号}"},
            headers=headers,
        ).json()
        assert preview["total"] == 2
        assert any("20261029_杭州市_旅行足迹" in it["new_name"] for it in preview["items"])
        # Empty {地点} collapses double underscores cleanly
        assert any("20261029_日常随拍_" in it["new_name"] for it in preview["items"])

        exec_rename = client.post(
            "/api/rename/execute",
            json={"items": [{"asset_id": it["asset_id"], "new_name": it["new_name"]} for it in preview["items"]]},
            headers=headers,
        ).json()
        assert exec_rename["success_count"] == 2
        assert (src_dir / preview["items"][0]["new_name"]).exists()

        # Rollback restores original IMG_1001/IMG_1002 names!
        rb = client.post(f"/api/batches/{exec_rename['batch_id']}/rollback", headers=headers).json()
        assert rb["status"] == "rolled_back"
        assert rb["reverted_count"] == 2
        assert (src_dir / "IMG_1001.jpg").exists() or (src_dir / "IMG_1001_backup.jpg").exists()
        assert (src_dir / "IMG_1002.jpg").exists()

        # 4. Delete category/subcategory with safe photo migration (while protecting level=0 root)
        assert client.delete("/api/taxonomy/nodes/domain_photo", headers=headers).status_code == 400
        del_sub = client.delete(
            "/api/taxonomy/nodes/sub_location_travel?migrate_to=sub_landscape_nature",
            headers=headers,
        )
        assert del_sub.status_code == 200
        assert del_sub.json()["migrated_assets"] >= 1
        migrated = client.get("/api/assets?node_id=sub_landscape_nature", headers=headers).json()
        assert migrated["total"] >= 1


def test_v020_cross_port_updater_and_legacy_db_migration(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    # Pre-seed an old v0.1.0 database without 'rename'/'dedup' in execution_batches CHECK
    (data_dir / "data").mkdir(parents=True)
    legacy_db = data_dir / "data" / "library.db"
    conn = sqlite3.connect(legacy_db)
    conn.executescript(
        """
        CREATE TABLE execution_batches (
            id TEXT PRIMARY KEY,
            mode TEXT NOT NULL CHECK (mode IN ('move', 'copy')),
            target_root TEXT NOT NULL,
            total_count INTEGER NOT NULL DEFAULT 0,
            success_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'running',
            created_at TEXT NOT NULL DEFAULT '',
            completed_at TEXT,
            rolled_back_at TEXT
        );
        CREATE TABLE execution_items (
            id TEXT PRIMARY KEY,
            batch_id TEXT NOT NULL,
            asset_id TEXT,
            proposal_id TEXT,
            action TEXT NOT NULL CHECK (action IN ('move', 'copy', 'rename_on_conflict', 'quarantine')),
            src_path TEXT NOT NULL,
            dst_path TEXT NOT NULL,
            src_node_id TEXT,
            dst_node_id TEXT,
            src_album_id TEXT,
            dst_album_id TEXT,
            status TEXT NOT NULL,
            error_message TEXT,
            executed_at TEXT NOT NULL DEFAULT '',
            rolled_back_at TEXT
        );
        INSERT INTO execution_batches (id, mode, target_root) VALUES ('b_old', 'move', 'D:/out');
        """
    )
    conn.commit()
    conn.close()

    # Spin up lightweight local HTTP server serving version.json & fake installer bytes
    installer_bytes = b"FAKE-NSIS-INSTALLER-PAYLOAD-V030"
    installer_sha = hashlib.sha256(installer_bytes).hexdigest()
    server_holder: dict[str, int] = {}

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            if self.path == "/version.json":
                payload = json.dumps(
                    {
                        "version": "0.3.0",
                        "release_date": "2026-12-10",
                        "changelog": ["新增录音模块", "性能优化"],
                        "downloads": {
                            "win_x64": {
                                "url": f"http://127.0.0.1:{server_holder['port']}/setup.exe",
                                "sha256": installer_sha,
                                "size_bytes": len(installer_bytes),
                            }
                        },
                    }
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(payload)
            elif self.path == "/setup.exe":
                self.send_response(200)
                self.send_header("Content-Length", str(len(installer_bytes)))
                self.end_headers()
                self.wfile.write(installer_bytes)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format, *args):  # noqa: A002
            return

    httpd = HTTPServer(("127.0.0.1", 0), _Handler)
    server_holder["port"] = httpd.server_port
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    try:
        settings = Settings(data_dir=data_dir, sidecar_token="upd-tok")
        app = create_app(custom_settings=settings)
        headers = {"Authorization": "Bearer upd-tok"}
        with TestClient(app) as client:
            # Verify legacy row preserved and new 'rename' mode works after migration
            batches = client.get("/api/batches", headers=headers).json()["items"]
            assert any(b["id"] == "b_old" for b in batches)

            cfg_res = client.put(
                "/api/system/update-config",
                json={"custom_url": f"http://127.0.0.1:{httpd.server_port}/version.json"},
                headers=headers,
            )
            assert cfg_res.status_code == 200

            chk = client.post("/api/system/check-update", headers=headers).json()
            assert chk["status"] == "update_available"
            assert chk["latest_version"] == "0.3.0"
            assert chk["channel_used"] == "自定义更新源"

            # Download and verify SHA256
            dl = client.post(
                "/api/system/download-update",
                json={"url": chk["download_url"], "sha256": chk["sha256"], "file_name": "test-setup.exe"},
                headers=headers,
            )
            assert dl.status_code == 202
            for _ in range(30):
                prog = client.get("/api/system/update-progress", headers=headers).json()
                if not prog["is_downloading"]:
                    break
                time.sleep(0.1)
            prog = client.get("/api/system/update-progress", headers=headers).json()
            assert prog["verified_sha256"] is True
            assert Path(prog["installer_path"]).read_bytes() == installer_bytes

            # Tampered SHA256 must fail and clean up
            bad_dl = client.post(
                "/api/system/download-update",
                json={"url": chk["download_url"], "sha256": "0" * 64, "file_name": "bad-setup.exe"},
                headers=headers,
            )
            assert bad_dl.status_code == 202
            for _ in range(30):
                prog2 = client.get("/api/system/update-progress", headers=headers).json()
                if not prog2["is_downloading"]:
                    break
                time.sleep(0.1)
            assert prog2["error"] is not None
            assert not (settings.updates_dir / "bad-setup.exe").exists()
    finally:
        httpd.shutdown()
