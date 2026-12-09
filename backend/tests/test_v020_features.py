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


def test_v020_mainstream_ai_presets_test_and_dynamic_node(tmp_path: Path) -> None:
    from app.db.session import get_db_connection
    from app.plugins.photo.vlm_optional import _extract_json_object, build_classification_prompt
    from app.services.taxonomy_service import ensure_node_by_path

    data_dir = tmp_path / "ai_data"

    # Mock OpenAI-compatible chat/completions endpoint
    class _AiHandler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.headers.get("Authorization") != "Bearer sk-valid-key":
                self.send_response(401)
                self.end_headers()
                return
            resp_json = json.dumps(
                {
                    "choices": [
                        {
                            "message": {
                                "content": '{"category":"生活","subcategory":"演唱会现场","scene_tag":"演唱会","tags":["舞台","夜景"],"is_junk":false,"reason":"舞台灯光与人群"}'
                            }
                        }
                    ]
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(resp_json)

        def log_message(self, format, *args):  # noqa: A002
            return

    httpd = HTTPServer(("127.0.0.1", 0), _AiHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    try:
        settings = Settings(data_dir=data_dir, sidecar_token="ai-tok")
        app = create_app(custom_settings=settings)
        headers = {"Authorization": "Bearer ai-tok"}
        with TestClient(app) as client:
            presets_res = client.get("/api/ai/vlm-presets", headers=headers).json()
            ids = {p["id"] for p in presets_res["presets"]}
            assert {"qwen", "zhipu", "doubao", "siliconflow", "moonshot", "openai", "gemini", "claude", "ollama"} <= ids
            assert "人像" in presets_res["default_prompt"]

            # Save masked & valid key and test connection
            put_res = client.put(
                "/api/ai/vlm-config",
                json={
                    "enabled": True,
                    "preset_id": "qwen",
                    "provider": "openai_compat",
                    "base_url": f"http://127.0.0.1:{httpd.server_port}/v1",
                    "model": "qwen-vl-plus-latest",
                    "api_key": "sk-valid-key",
                    "custom_prompt": "",
                },
                headers=headers,
            )
            assert put_res.status_code == 200 and put_res.json()["has_api_key"] is True

            ok_test = client.post(
                "/api/ai/vlm-test",
                json={
                    "enabled": True,
                    "preset_id": "qwen",
                    "provider": "openai_compat",
                    "base_url": f"http://127.0.0.1:{httpd.server_port}/v1",
                    "model": "qwen-vl-plus-latest",
                    "api_key": "***",
                },
                headers=headers,
            ).json()
            assert ok_test["ok"] is True

            bad_test = client.post(
                "/api/ai/vlm-test",
                json={
                    "enabled": True,
                    "preset_id": "qwen",
                    "provider": "openai_compat",
                    "base_url": f"http://127.0.0.1:{httpd.server_port}/v1",
                    "model": "qwen-vl-plus-latest",
                    "api_key": "sk-wrong",
                },
                headers=headers,
            ).json()
            assert bad_test["ok"] is False
            assert "401" in bad_test["message"]

        # Verify fenced JSON extraction & dynamic node creation
        parsed = _extract_json_object('```json\n{"category":"生活","subcategory":"雪景"}\n```')
        assert parsed and parsed["subcategory"] == "雪景"
        assert "人像" in build_classification_prompt(["人像/自拍"])

        with get_db_connection(settings.db_path) as conn:
            new_id = ensure_node_by_path(conn, ("照片", "生活", "演唱会现场"))
            conn.commit()
            assert new_id is not None
            row = conn.execute("SELECT name, is_system FROM taxonomy_nodes WHERE id = ?", (new_id,)).fetchone()
            assert row["name"] == "演唱会现场" and row["is_system"] == 0
    finally:
        httpd.shutdown()


def test_v021_quark_apple_gallery_facets_and_timeline_filters(tmp_path: Path) -> None:
    from PIL import Image

    src_dir = tmp_path / "gallery_src"
    src_dir.mkdir()
    img_path = src_dir / "scenery_hangzhou.jpg"
    Image.new("RGB", (800, 600), color=(30, 140, 90)).save(img_path)
    long_path = src_dir / "chat_long.png"
    Image.new("RGB", (400, 1200), color=(240, 240, 240)).save(long_path)

    settings = Settings(data_dir=tmp_path / "gal_data", sidecar_token="gal-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer gal-tok"}
    with TestClient(app) as client:
        client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers)
        client.post("/api/sources/scan", json={}, headers=headers)
        for _ in range(30):
            if not client.get("/api/sources/scan/status", headers=headers).json()["is_scanning"]:
                break
            time.sleep(0.1)

        facets = client.get("/api/gallery/facets", headers=headers).json()
        assert facets["sources"][0]["count"] == 2
        assert any(mt["id"] == "long" and mt["count"] >= 1 for mt in facets["media_types"])
        assert len(facets["years"]) >= 1

        tl_day = client.get(
            "/api/timeline?triage_status=all&granularity=day&media_kind=long",
            headers=headers,
        ).json()
        assert tl_day["total"] == 1
        assert len(tl_day["groups"]) == 1
        assert tl_day["groups"][0]["items"][0]["file_name"] == "chat_long.png"


def test_v021_prefecture_city_normalization_and_clip_tensor() -> None:
    import types
    import numpy as np
    from app.plugins.photo.clip_engine import _extract_tensor
    from app.plugins.photo.geo_offline import normalize_place_labels

    # Prefecture city normalization for county/Pinyin variants
    assert normalize_place_labels("China", "Henan", "Nanle") == ("中国", "河南省", "濮阳市")
    assert normalize_place_labels("China", "Henan", "Nanyang") == ("中国", "河南省", "南阳市")
    assert normalize_place_labels("China", "Hebei", "Daming") == ("中国", "河北省", "邯郸市")
    assert normalize_place_labels("China", "Hubei", "Danjiangkou") == ("中国", "湖北省", "十堰市")
    assert normalize_place_labels("China", "Hubei", "Xiangyang") == ("中国", "湖北省", "襄阳市")
    assert normalize_place_labels("中国", "浙江", "杭州") == ("中国", "浙江省", "杭州市")

    # CLIPBaseModelOutputWithPooling extraction compatibility (transformers>=5.x)
    class _FakeTensor:
        def __init__(self, arr):
            self._arr = arr
            self.shape = arr.shape

        def cpu(self):
            return self

        def numpy(self):
            return self._arr

    wrapped = types.SimpleNamespace(pooler_output=_FakeTensor(np.ones((1, 4), dtype=np.float32)))
    out = _extract_tensor(wrapped)
    assert out.shape == (1, 4)


def test_v021_quick_organize_and_trash_junk(tmp_path: Path, monkeypatch) -> None:
    from PIL import Image

    src_dir = tmp_path / "src_quick"
    out_dir = tmp_path / "out_quick"
    src_dir.mkdir()
    good_img = src_dir / "IMG_20261001_001.jpg"
    junk_img = src_dir / "Screenshot_20261001_002.png"
    Image.new("RGB", (800, 600), color=(40, 110, 180)).save(good_img)
    Image.new("RGB", (600, 1200), color=(250, 250, 250)).save(junk_img)

    # Avoid moving files into real OS Recycle Bin during unit test
    trashed: list[str] = []
    monkeypatch.setattr("app.services.dedup_service.send2trash", lambda p: trashed.append(p) or Path(p).unlink(missing_ok=True))

    settings = Settings(data_dir=tmp_path / "quick_data", sidecar_token="q-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer q-tok"}
    with TestClient(app) as client:
        client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers)
        client.post("/api/sources/scan", json={}, headers=headers)
        for _ in range(30):
            if not client.get("/api/sources/scan/status", headers=headers).json()["is_scanning"]:
                break
            time.sleep(0.1)

        # Find junk asset ID and trash it safely
        junk_list = client.get("/api/timeline?triage_status=junk_suspected", headers=headers).json()
        assert junk_list["total"] >= 1
        junk_id = junk_list["groups"][0]["items"][0]["id"]
        tr_res = client.post("/api/dedup/trash-junk", json={"asset_ids": [junk_id], "delete_mode": "trash"}, headers=headers)
        assert tr_res.status_code == 200
        assert tr_res.json()["deleted_count"] == 1
        assert len(trashed) == 1

        # One-click organize remaining assets via copy mode
        qk_res = client.post(
            "/api/organize/quick-execute",
            json={"target_root": str(out_dir), "mode": "copy", "materialize_event_albums": False},
            headers=headers,
        )
        assert qk_res.status_code == 200
        data = qk_res.json()
        assert data["batch"]["success_count"] >= 1
        assert len(list(out_dir.rglob("IMG_20261001_001.jpg"))) == 1
        assert good_img.exists()

        # Recluster should also succeed cleanly
        rc_res = client.post("/api/albums/recluster", headers=headers)
        assert rc_res.status_code == 200
        assert "albums_created" in rc_res.json()


def test_v021_minimax_people_recluster_unhide_and_dedup_restore(tmp_path: Path) -> None:
    import numpy as np
    from PIL import Image
    from app.db.session import get_db_connection

    src_dir = tmp_path / "ppl_src"
    src_dir.mkdir()
    img1 = src_dir / "p1.jpg"
    img2 = src_dir / "p2.jpg"
    rng = np.random.default_rng(42)
    Image.fromarray(rng.integers(0, 255, (600, 600, 3), dtype=np.uint8)).save(img1, quality=92)
    Image.fromarray(rng.integers(0, 255, (600, 600, 3), dtype=np.uint8)).save(img2, quality=92)

    settings = Settings(data_dir=tmp_path / "ppl_data", sidecar_token="p-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer p-tok"}

    with TestClient(app) as client:
        # 1. Verify MiniMax M-series preset present
        presets_res = client.get("/api/ai/vlm-presets", headers=headers).json()
        mm = next((p for p in presets_res["presets"] if p["id"] == "minimax"), None)
        assert mm is not None
        m_ids = {m["id"] for m in mm["models"]}
        assert {"MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.5", "MiniMax-M2"} <= m_ids

        # 2. Scan two photos & test dedup/junk recovery flow
        client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers)
        client.post("/api/sources/scan", json={}, headers=headers)
        for _ in range(30):
            if not client.get("/api/sources/scan/status", headers=headers).json()["is_scanning"]:
                break
            time.sleep(0.08)
        assets = client.get("/api/assets", headers=headers).json()["items"]
        a1, a2 = assets[0]["id"], assets[1]["id"]

        client.post("/api/dedup/triage", json={"asset_ids": [a2], "triage_status": "junk_confirmed", "junk_reason": "duplicate"}, headers=headers)
        rec = client.get("/api/dedup/recoverable", headers=headers).json()
        assert rec["total"] == 1 and rec["items"][0]["id"] == a2
        # junk_confirmed also appears in 杂图预审 query for recovery
        tl_junk = client.get("/api/timeline?triage_status=junk_suspected", headers=headers).json()
        assert tl_junk["total"] == 1
        # Restore back to normal
        client.post("/api/dedup/triage", json={"asset_ids": [a2], "triage_status": "normal"}, headers=headers)
        assert client.get("/api/dedup/recoverable", headers=headers).json()["total"] == 0

        # 3. Simulate split person clusters (#27 & #33 cosine ~0.78) + hidden person recovery
        v_base = np.zeros(512, dtype=np.float32)
        v_base[0] = 0.85
        v_base[1] = 0.52
        v_split = np.zeros(512, dtype=np.float32)
        v_split[0] = 0.65
        v_split[1] = 0.76
        v_base /= np.linalg.norm(v_base)
        v_split /= np.linalg.norm(v_split)

        with get_db_connection(settings.db_path) as conn:
            conn.execute("INSERT INTO people (id, name, display_label, cover_face_id, is_hidden) VALUES ('p_27', NULL, '未命名人物 #27', 'f1', 0)")
            conn.execute("INSERT INTO people (id, name, display_label, cover_face_id, is_hidden) VALUES ('p_33', NULL, '未命名人物 #33', 'f2', 1)")
            conn.execute(
                "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob, cluster_confidence) VALUES ('f1', ?, 'p_27', 0.2, 0.2, 0.3, 0.3, 0.9, 0.09, ?, 1.0)",
                (a1, v_base.tobytes()),
            )
            conn.execute(
                "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob, cluster_confidence) VALUES ('f2', ?, 'p_33', 0.2, 0.2, 0.3, 0.3, 0.8, 0.09, ?, 1.0)",
                (a2, v_split.tobytes()),
            )
            conn.commit()

        ppl_vis = client.get("/api/people", headers=headers).json()
        assert ppl_vis["hidden_count"] == 1 and len(ppl_vis["items"]) == 1
        ppl_all = client.get("/api/people?include_hidden=true", headers=headers).json()
        assert len(ppl_all["items"]) == 2
        # Unhide #33 manually, then run auto recluster -> should merge into #27 cleanly
        client.patch("/api/people/p_33/hide", json={"is_hidden": False}, headers=headers)
        assert client.get("/api/people", headers=headers).json()["hidden_count"] == 0
        rc = client.post("/api/people/recluster", headers=headers).json()
        assert rc["merged_clusters"] == 1
        assert rc["total_people"] == 1


def test_v030_locks_tags_themes_and_scoped_organize(tmp_path: Path) -> None:
    """Verify v0.3.0: lock protection (asset + source), tag taxonomy (incl. 0-count), album themes, smart-curate, & scoped organize."""
    src_a = tmp_path / "lib_a"
    src_b = tmp_path / "lib_b"
    src_a.mkdir()
    src_b.mkdir()
    data_dir = tmp_path / "data"

    _make_photo(src_a / "日常风景_西湖.jpg", color=(30, 110, 210), dt_str="2026:10:29 09:00:00")
    _make_photo(src_a / "姥姥葬礼追思会.jpg", color=(60, 60, 70), dt_str="2026:10:30 10:30:00", with_hz_gps=False)
    _make_photo(src_b / "家庭聚餐.jpg", color=(200, 120, 40), dt_str="2026:11:01 18:30:00")
    _make_photo(src_b / "春节团圆.jpg", color=(210, 50, 50), dt_str="2026:02:10 12:00:00")

    settings = Settings(data_dir=data_dir, sidecar_token="v030-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v030-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_a), str(src_b)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        sources = client.get("/api/sources", headers=headers).json()
        src_map = {Path(s["path"]).resolve(): s for s in sources}
        src_b_id = src_map[src_b.resolve()]["id"]

        all_assets = client.get("/api/assets?triage_status=all&limit=50", headers=headers).json()["items"]
        assert len(all_assets) == 4
        by_name = {a["file_name"]: a for a in all_assets}
        a_scenery = by_name["日常风景_西湖.jpg"]
        a_funeral = by_name["姥姥葬礼追思会.jpg"]

        # 1. Preset tag catalog includes unpopulated tags (count=0) such as 葬礼追思
        catalog = client.get("/api/tags/catalog", headers=headers).json()["items"]
        funeral_tag = next((t for t in catalog if t["name"] == "葬礼追思"), None)
        assert funeral_tag is not None
        assert funeral_tag["asset_count"] == 0

        # Create custom tag & apply to both src_a assets
        created_tag = client.post(
            "/api/tags/catalog",
            json={"name": "家族合影", "category": "人物与关系", "emoji": "👨‍👩‍👧‍👦", "color": "#0071e3"},
            headers=headers,
        )
        assert created_tag.status_code == 201
        custom_tag_id = created_tag.json()["id"]

        r_tag = client.post(
            "/api/assets/batch-tags",
            json={"asset_ids": [a_scenery["id"], a_funeral["id"]], "add_tags": ["家族合影"]},
            headers=headers,
        )
        assert r_tag.status_code == 200
        assert r_tag.json()["updated_assets"] == 2

        # 2. Lock individual asset & lock whole source lib_b
        assert client.patch(
            f"/api/assets/{a_scenery['id']}/lock",
            json={"is_locked": True},
            headers=headers,
        ).status_code == 200
        assert client.patch(
            f"/api/sources/{src_b_id}/lock",
            json={"is_locked": True},
            headers=headers,
        ).status_code == 200

        # Rename custom tag -> skips locked asset a_scenery, updates unlocked a_funeral
        renamed_tag = client.patch(
            f"/api/tags/catalog/{custom_tag_id}",
            json={"name": "宗亲留念"},
            headers=headers,
        )
        assert renamed_tag.status_code == 200
        assert renamed_tag.json()["skipped_locked"] == 1

        scenery_tags = [t["tag_value"] for t in client.get(f"/api/assets/{a_scenery['id']}/tags", headers=headers).json()["items"]]
        funeral_tags = [t["tag_value"] for t in client.get(f"/api/assets/{a_funeral['id']}/tags", headers=headers).json()["items"]]
        assert "家族合影" in scenery_tags
        assert "宗亲留念" in funeral_tags

        # Single node assign on locked asset must be rejected with 409
        tree_roots = client.get("/api/taxonomy/tree", headers=headers).json()["roots"]

        def _find_leaf(nodes_list: list[dict]) -> str:
            for node in nodes_list:
                children = node.get("children") or []
                if children:
                    return _find_leaf(children)
                return node["id"]
            raise AssertionError("No taxonomy nodes found")

        target_node_id = _find_leaf(tree_roots)
        assert client.patch(
            f"/api/assets/{a_scenery['id']}/assign-node",
            json={"node_id": target_node_id},
            headers=headers,
        ).status_code == 409

        # Batch tags & batch node assign across all 4 assets skip the 3 locked ones (1 asset lock + 2 source lock)
        all_ids = [a["id"] for a in all_assets]
        batch_tag_res = client.post(
            "/api/assets/batch-tags",
            json={"asset_ids": all_ids, "add_tags": ["周年纪念"]},
            headers=headers,
        ).json()
        assert batch_tag_res["skipped_locked"] == 3
        assert batch_tag_res["updated_assets"] == 1

        batch_node_res = client.post(
            "/api/assets/batch-assign-node",
            json={"asset_ids": all_ids, "node_id": target_node_id},
            headers=headers,
        ).json()
        assert batch_node_res["skipped_locked"] == 3
        assert batch_node_res["updated_count"] == 1

        # 3. Album themes & smart-curate for 「姥姥的葬礼」
        themes = client.get("/api/album-themes", headers=headers).json()["items"]
        assert any(t["name"] == "事件主题" for t in themes)
        assert client.post(
            "/api/album-themes",
            json={"name": "家族仪式", "icon": "🕯️"},
            headers=headers,
        ).status_code in (200, 201)

        preview = client.post(
            "/api/albums/smart-curate",
            json={"prompt_keywords": "姥姥 葬礼", "dry_run": True},
            headers=headers,
        ).json()
        assert preview["dry_run"] is True
        assert any(it["id"] == a_funeral["id"] for it in preview["items"])

        curated = client.post(
            "/api/albums/smart-curate",
            json={
                "prompt_keywords": "姥姥 葬礼",
                "title": "姥姥的葬礼",
                "theme_category": "家族仪式",
                "tag_name": "葬礼追思",
                "dry_run": False,
            },
            headers=headers,
        ).json()
        assert curated["added"] >= 1
        funeral_album_id = curated["album_id"]

        # Verify manual add & remove inside album detail
        assert client.post(
            f"/api/albums/{funeral_album_id}/assets",
            json={"asset_ids": [a_scenery["id"]]},
            headers=headers,
        ).status_code == 200
        album_detail = client.get(
            f"/api/assets?album_id={funeral_album_id}&triage_status=all",
            headers=headers,
        ).json()
        assert len(album_detail["items"]) == 2

        # Locked album only allows adding photos (rejects remove/delete/attr edit until unlocked)
        assert client.post(
            f"/api/albums/{funeral_album_id}/assets/remove",
            json={"asset_ids": [a_scenery["id"]]},
            headers=headers,
        ).status_code == 409
        assert client.delete(f"/api/albums/{funeral_album_id}", headers=headers).status_code == 409
        assert client.patch(
            f"/api/albums/{funeral_album_id}",
            json={"title": "改名测试"},
            headers=headers,
        ).status_code == 409

        # Unlock album; locked photo still cannot be removed (`skipped_locked == 1`), unlock photo to remove then relock
        assert client.patch(
            f"/api/albums/{funeral_album_id}",
            json={"is_locked": False},
            headers=headers,
        ).status_code == 200
        locked_rem = client.post(
            f"/api/albums/{funeral_album_id}/assets/remove",
            json={"asset_ids": [a_scenery["id"]]},
            headers=headers,
        ).json()
        assert locked_rem["removed"] == 0 and locked_rem["skipped_locked"] == 1
        assert client.patch(f"/api/assets/{a_scenery['id']}/lock", json={"is_locked": False}, headers=headers).status_code == 200
        assert client.post(
            f"/api/albums/{funeral_album_id}/assets/remove",
            json={"asset_ids": [a_scenery["id"]]},
            headers=headers,
        ).json()["removed"] == 1
        assert client.patch(f"/api/assets/{a_scenery['id']}/lock", json={"is_locked": True}, headers=headers).status_code == 200

        # 4. Global quick-execute skips locked photos/sources; album-scoped quick-execute places under 家族仪式/姥姥的葬礼
        out_all = tmp_path / "organized_all"
        q_all = client.post(
            "/api/organize/quick-execute",
            json={
                "target_root": str(out_all),
                "mode": "copy",
                "scope_type": "all",
            },
            headers=headers,
        ).json()
        assert q_all["generated"]["skipped_locked"] == 3
        assert q_all["batch"]["success_count"] == 1

        out_album = tmp_path / "organized_album"
        q_album = client.post(
            "/api/organize/quick-execute",
            json={
                "target_root": str(out_album),
                "mode": "copy",
                "scope_type": "album",
                "scope_id": funeral_album_id,
            },
            headers=headers,
        ).json()
        assert q_album["batch"]["success_count"] == 1
        assert (out_album / "家族仪式" / "姥姥的葬礼" / "姥姥葬礼追思会.jpg").exists()

        # 5. Unified filters (locked_only, year_month, day, tags)
        locked_hits = client.get("/api/assets?locked_only=true&triage_status=all", headers=headers).json()["items"]
        assert {it["id"] for it in locked_hits} == {
            a_scenery["id"],
            by_name["家庭聚餐.jpg"]["id"],
            by_name["春节团圆.jpg"]["id"],
        }
        day_hits = client.get("/api/assets?day=2026-10-30&triage_status=all", headers=headers).json()["items"]
        assert [it["id"] for it in day_hits] == [a_funeral["id"]]
        tag_hits = client.get("/api/assets?tags=葬礼追思&triage_status=all", headers=headers).json()["items"]
        assert [it["id"] for it in tag_hits] == [a_funeral["id"]]


def test_v031_heic_preview_person_rename_batch_categories_and_preferences(tmp_path: Path) -> None:
    """Verify v0.3.1: HEIC-as-JPG preview transcode, person-scoped rename, batch category filtering, & preferences DIY."""
    import pillow_heif

    pillow_heif.register_heif_opener()

    src_dir = tmp_path / "photos"
    src_dir.mkdir()
    data_dir = tmp_path / "data"

    # Real HEIC payload intentionally named .jpg (reproducing disguised iPhone/WeChat photo)
    heic_img = Image.new("RGB", (640, 480), color=(35, 110, 195))
    draw = ImageDraw.Draw(heic_img)
    for x in range(20, 620, 40):
        draw.rectangle([x, 40, x + 20, 440], fill=(220, 90, 60))
    heif_file = pillow_heif.from_pillow(heic_img)
    heif_file.save(src_dir / "多人合影_伪装jpg.jpg")

    _make_photo(src_dir / "风景原图.jpg", color=(40, 170, 90), dt_str="2026:11:02 10:00:00")

    settings = Settings(data_dir=data_dir, sidecar_token="v031-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v031-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        assets = client.get("/api/assets?triage_status=all&limit=20", headers=headers).json()["items"]
        by_name = {a["file_name"]: a for a in assets}
        a_heic = by_name["多人合影_伪装jpg.jpg"]
        a_land = by_name["风景原图.jpg"]

        # 1. HEIC-disguised-.jpg preview auto-transcodes to browser-ready WebP
        prev_resp = client.get(f"/api/media/{a_heic['id']}/preview", headers=headers)
        assert prev_resp.status_code == 200
        assert prev_resp.headers["content-type"].startswith("image/webp")
        assert prev_resp.content[:4] == b"RIFF"

        norm_resp = client.get(f"/api/media/{a_land['id']}/preview", headers=headers)
        assert norm_resp.status_code == 200
        assert norm_resp.headers["content-type"].startswith(("image/jpeg", "image/webp"))

        # 2. Person-scoped rename must NOT touch unrelated library photos
        db_conn = sqlite3.connect(settings.db_path)
        db_conn.execute(
            "INSERT INTO people (id, name, display_label, is_hidden) VALUES ('p_alice', '爱丽丝', '爱丽丝', 0)"
        )
        db_conn.execute(
            "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob) VALUES ('f_alice_1', ?, 'p_alice', 0.1, 0.1, 0.4, 0.4, 0.95, 0.16, X'0000803F')",
            (a_heic["id"],),
        )
        db_conn.commit()
        db_conn.close()

        rn_prev = client.post(
            "/api/rename/preview",
            json={"template": "{人物}_{序号}", "person_id": "p_alice"},
            headers=headers,
        ).json()
        assert rn_prev["total"] == 1
        assert rn_prev["items"][0]["asset_id"] == a_heic["id"]
        assert "爱丽丝_001" in rn_prev["items"][0]["new_name"]

        rn_exec = client.post(
            "/api/rename/execute",
            json={
                "items": [{"asset_id": rn_prev["items"][0]["asset_id"], "new_name": rn_prev["items"][0]["new_name"]}],
                "scope_label": "规则重命名 · 人像「爱丽丝」",
            },
            headers=headers,
        ).json()
        assert rn_exec["success_count"] == 1

        # 3. Copy quick-organize creates second batch type; verify GET /api/batches classification & filtering
        out_copy = tmp_path / "copy_out"
        assert client.post(
            "/api/organize/quick-execute",
            json={"target_root": str(out_copy), "mode": "copy"},
            headers=headers,
        ).status_code == 200

        batches_all = client.get("/api/batches", headers=headers).json()
        assert batches_all["counts"]["all"] == 2
        assert batches_all["counts"]["rename"] == 1
        assert batches_all["counts"]["copy"] == 1
        assert batches_all["summary"]["rollback_ready_count"] == 2

        rename_only = client.get("/api/batches?category=rename", headers=headers).json()["items"]
        assert len(rename_only) == 1
        assert rename_only[0]["category_label"] == "规则重命名"
        assert rename_only[0]["can_rollback"] is True
        assert "爱丽丝" in rename_only[0]["target_root"]
        assert len(rename_only[0]["sample_items"]) == 1

        copy_only = client.get("/api/batches?category=copy", headers=headers).json()["items"]
        assert len(copy_only) == 1
        assert copy_only[0]["category_label"] == "复制归档"

        # 4. DIY Preferences API persistence
        pref_get = client.get("/api/system/preferences", headers=headers).json()["preferences"]
        assert pref_get["accent_color"] == "#0066ff"
        pref_put = client.put(
            "/api/system/preferences",
            json={
                "accent_color": "#059669",
                "density": "compact",
                "cluster_custom_enabled": True,
                "cluster_min_assets": 2,
                "custom_rename_presets": [{"id": "c1", "name": "宝宝", "template": "{YYYYMMDD}_{人物}"}],
            },
            headers=headers,
        ).json()["preferences"]
        assert pref_put["accent_color"] == "#059669"
        assert pref_put["density"] == "compact"
        assert client.get("/api/system/preferences", headers=headers).json()["preferences"]["custom_rename_presets"][0]["name"] == "宝宝"


def test_v032_clip_filter_inplace_organize_and_knowledge_graph(tmp_path: Path) -> None:
    """Verify v0.3.2: false sunset tag guard, DB cleanup, in-place organize+rollback, & knowledge graph API."""
    from app.db.session import _cleanup_false_clip_tags_v032
    from app.plugins.base import FastMetadataResult
    from app.plugins.photo.subject_judge import resolve_dominant_subject

    # 1. Cross-dimension CLIP gating prevents false "海滨日落" on indoor/office clothing shots
    indoor_decision = resolve_dominant_subject(
        fast_meta=FastMetadataResult(sha256="indoor-clothing-04"),
        faces=[],
        clip_scores={"地点/工作场所": 0.34, "风景/海滨日落": 0.303},
        ocr_text=None,
    )
    assert "海滨日落" not in [t.value for t in indoor_decision.tags]

    sunset_decision = resolve_dominant_subject(
        fast_meta=FastMetadataResult(sha256="real-sunset"),
        faces=[],
        clip_scores={"风景/海滨日落": 0.42, "地点/工作场所": 0.20},
        ocr_text=None,
    )
    assert "海滨日落" in [t.value for t in sunset_decision.tags]

    # 2. In-place organize without output root + rollback + Knowledge Graph + DB tag cleanup
    src_dir = tmp_path / "inplace_photos"
    src_dir.mkdir()
    _make_photo(src_dir / "衣物随拍-04.jpg", color=(60, 75, 110), dt_str="2026:11:12 09:30:00", with_hz_gps=True)
    _make_photo(src_dir / "海滨落日.jpg", color=(235, 130, 50), dt_str="2026:11:12 17:45:00", with_hz_gps=True)

    settings = Settings(data_dir=tmp_path / "data", sidecar_token="v032-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v032-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        assets = client.get("/api/assets?triage_status=all&limit=20", headers=headers).json()["items"]
        by_name = {a["file_name"]: a for a in assets}
        a_cloth = by_name["衣物随拍-04.jpg"]
        a_sunset = by_name["海滨落日.jpg"]

        # Seed nodes/tags/city/album for cleanup + knowledge graph + in-place organize assertions
        with sqlite3.connect(settings.db_path) as db_conn:
            db_conn.row_factory = sqlite3.Row
            work_node = db_conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE name = '工作场所' LIMIT 1"
            ).fetchone()
            sunset_node = db_conn.execute(
                "SELECT id FROM taxonomy_nodes WHERE name = '海滨日落' LIMIT 1"
            ).fetchone()
            assert work_node is not None and sunset_node is not None
            db_conn.execute(
                "UPDATE assets SET primary_node_id = ? WHERE id = ?",
                (work_node["id"], a_cloth["id"]),
            )
            db_conn.execute(
                "UPDATE assets SET primary_node_id = ? WHERE id = ?",
                (sunset_node["id"], a_sunset["id"]),
            )
            db_conn.execute(
                "INSERT INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source) VALUES ('t_false_sunset', ?, 'landscape', '海滨日落', 0.303, 'clip')",
                (a_cloth["id"],),
            )
            db_conn.execute(
                "INSERT INTO asset_tags (id, asset_id, dimension, tag_value, confidence, source) VALUES ('t_real_sunset', ?, 'landscape', '海滨日落', 0.43, 'clip')",
                (a_sunset["id"],),
            )
            db_conn.execute(
                "DELETE FROM app_settings WHERE key = 'mig_cleanup_clip_tags_v032'"
            )
            _cleanup_false_clip_tags_v032(db_conn)
            remaining = db_conn.execute(
                "SELECT asset_id FROM asset_tags WHERE tag_value = '海滨日落' AND source = 'clip'"
            ).fetchall()
            assert [r["asset_id"] for r in remaining] == [a_sunset["id"]]

        # Create manual album linking a_sunset so Knowledge Graph includes album edges too
        alb_resp = client.post(
            "/api/albums",
            json={"title": "秋日采风", "theme": "自然风景", "asset_ids": [a_sunset["id"]]},
            headers=headers,
        )
        assert alb_resp.status_code in (200, 201)

        # Knowledge Graph API verification
        kg = client.get("/api/taxonomy/knowledge-graph?max_per_kind=8", headers=headers).json()
        kinds = {n["kind"] for n in kg["nodes"]}
        assert "hub" in kinds
        assert "category" in kinds
        assert "album" in kinds
        assert "tag" in kinds
        assert len(kg["edges"]) >= 2

        # Quick-organize strictly in-place (in_place=True, target_root="")
        org_resp = client.post(
            "/api/organize/quick-execute",
            json={"target_root": "", "in_place": True, "mode": "move", "scope_type": "all"},
            headers=headers,
        )
        assert org_resp.status_code == 200
        org_data = org_resp.json()
        assert org_data["in_place"] is True
        assert org_data["mode"] == "move"
        batch_id = org_data["batch"]["batch_id"]
        assert org_data["batch"]["success_count"] == 2

        # Source files are now organized directly inside src_dir (not in any external root)
        assert not (src_dir / "衣物随拍-04.jpg").exists()
        assert not (src_dir / "海滨落日.jpg").exists()
        organized_cloth = list(src_dir.rglob("衣物随拍-04.jpg"))
        organized_sunset = list(src_dir.rglob("海滨落日.jpg"))
        assert len(organized_cloth) == 1 and organized_cloth[0] != (src_dir / "衣物随拍-04.jpg")
        assert len(organized_sunset) == 1 and organized_sunset[0] != (src_dir / "海滨落日.jpg")

        # Rollback restores files cleanly back to src_dir root
        rb_resp = client.post(f"/api/batches/{batch_id}/rollback", headers=headers)
        assert rb_resp.status_code == 200
        assert rb_resp.json()["reverted_count"] == 2
        assert (src_dir / "衣物随拍-04.jpg").exists()
        assert (src_dir / "海滨落日.jpg").exists()


def test_v033_locks_append_only_face_thumb_fallback_album_delete_and_pagination(tmp_path: Path) -> None:
    """Verify v0.3.3: lock append-only rules, face thumb orphan fallback, album delete, & timeline pagination."""
    src_dir = tmp_path / "lib"
    src_dir.mkdir()
    _make_photo(src_dir / "p1.jpg", color=(90, 120, 180), dt_str="2026:11:15 10:00:00", with_hz_gps=True)
    _make_photo(src_dir / "p2.jpg", color=(120, 150, 90), dt_str="2026:11:15 11:00:00", with_hz_gps=True)
    _make_photo(src_dir / "p3.jpg", color=(180, 90, 110), dt_str="2026:11:15 12:00:00", with_hz_gps=True)

    settings = Settings(data_dir=tmp_path / "data", sidecar_token="v033-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v033-tok"}

    with TestClient(app) as client:
        src_resp = client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers)
        assert src_resp.status_code == 200
        source_id = src_resp.json()["sources"][0]["id"]
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        items = client.get("/api/assets?triage_status=all&limit=20", headers=headers).json()["items"]
        by_name = {it["file_name"]: it for it in items}
        p1, p2, p3 = by_name["p1.jpg"], by_name["p2.jpg"], by_name["p3.jpg"]

        # 1. Locked photo: allows append-only tagging (`allow_locked_append=True`), blocks remove/source delete, allows new file scan
        assert client.patch(f"/api/assets/{p1['id']}/lock", json={"is_locked": True}, headers=headers).status_code == 200
        app_res = client.post(
            "/api/assets/batch-tags",
            json={"asset_ids": [p1["id"]], "add_tags": ["重要记忆"], "allow_locked_append": True},
            headers=headers,
        ).json()
        assert app_res["updated_assets"] == 1
        rem_res = client.post(
            "/api/assets/batch-tags",
            json={"asset_ids": [p1["id"]], "remove_tags": ["重要记忆"], "allow_locked_append": True},
            headers=headers,
        ).json()
        assert rem_res["skipped_locked"] == 1
        cur_tags = [t["tag_value"] for t in client.get(f"/api/assets/{p1['id']}/tags", headers=headers).json()["items"]]
        assert "重要记忆" in cur_tags

        # Lock source, add p4.jpg and rescan: existing locked p1 untouched, new p4 scanned cleanly, DELETE source blocked (409)
        assert client.patch(f"/api/sources/{source_id}/lock", json={"is_locked": True}, headers=headers).status_code == 200
        assert client.delete(f"/api/sources/{source_id}", headers=headers).status_code == 409
        _make_photo(src_dir / "p4.jpg", color=(60, 170, 160), dt_str="2026:11:15 13:00:00", with_hz_gps=True)
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)
        assert client.get("/api/assets?triage_status=all&limit=20", headers=headers).json()["total"] == 4

        # 2. Album lock (append-only) + delete button backend endpoint
        alb = client.post(
            "/api/albums",
            json={"title": "锁定精选", "theme_category": "事件主题", "asset_ids": [p1["id"]]},
            headers=headers,
        ).json()
        album_id = alb["id"]
        assert client.post(f"/api/albums/{album_id}/assets", json={"asset_ids": [p2["id"]]}, headers=headers).status_code == 200
        assert client.post(f"/api/albums/{album_id}/assets/remove", json={"asset_ids": [p2["id"]]}, headers=headers).status_code == 409
        assert client.delete(f"/api/albums/{album_id}", headers=headers).status_code == 409
        assert client.patch(f"/api/albums/{album_id}", json={"is_locked": False}, headers=headers).status_code == 200
        assert client.delete(f"/api/albums/{album_id}", headers=headers).status_code == 200
        assert not any(a["id"] == album_id for a in client.get("/api/albums", headers=headers).json()["items"])

        # 3. Face thumbnail fallback when cover_face_id was orphaned in asset_faces but cached .webp remains
        settings.faces_dir.mkdir(parents=True, exist_ok=True)
        orphan_face_id = "orphan_face_cover_01"
        orphan_crop = settings.faces_dir / f"{orphan_face_id}.webp"
        Image.new("RGB", (96, 96), color=(210, 160, 140)).save(orphan_crop, format="WEBP")
        with sqlite3.connect(settings.db_path) as db_conn:
            db_conn.execute(
                "INSERT INTO people (id, name, display_label, cover_face_id, is_hidden) VALUES ('p_orphan', '阿皓', '未命名人物 #1', ?, 0)",
                (orphan_face_id,),
            )
            db_conn.execute(
                "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob, thumb_crop_path) VALUES ('live_face_02', ?, 'p_orphan', 0.2, 0.2, 0.3, 0.3, 0.92, 0.09, X'0000803F', '')",
                (p3["id"],),
            )
            db_conn.commit()
        thumb_resp = client.get(f"/api/faces/{orphan_face_id}/thumb", headers=headers)
        assert thumb_resp.status_code == 200
        assert thumb_resp.content[:4] == b"RIFF"
        people_res = client.get("/api/people", headers=headers).json()["items"]
        p_entry = next(p for p in people_res if p["id"] == "p_orphan")
        assert p_entry["cover_face_id"] == "live_face_02"
        live_resp = client.get(f"/api/faces/{p_entry['cover_face_id']}/thumb", headers=headers)
        assert live_resp.status_code == 200

        # 4. Timeline pagination covers full library cleanly across slices
        pg1 = client.get("/api/timeline?triage_status=all&granularity=month&limit=2&offset=0", headers=headers).json()
        pg2 = client.get("/api/timeline?triage_status=all&granularity=month&limit=2&offset=2", headers=headers).json()
        assert pg1["total"] == 4 and pg2["total"] == 4
        ids1 = {it["id"] for g in pg1["groups"] for it in g["items"]}
        ids2 = {it["id"] for g in pg2["groups"] for it in g["items"]}
        assert len(ids1) == 2 and len(ids2) == 2 and ids1.isdisjoint(ids2)


def test_v034_move_between_people_albums_and_set_covers(tmp_path: Path) -> None:
    """Verify v0.3.4: moving photos across people/albums & setting custom album/person covers."""
    src_dir = tmp_path / "photos"
    src_dir.mkdir()
    _make_photo(src_dir / "a1.jpg", color=(60, 120, 200), dt_str="2026:11:20 09:00:00", with_hz_gps=True)
    _make_photo(src_dir / "a2.jpg", color=(190, 90, 80), dt_str="2026:11:20 10:00:00", with_hz_gps=True)
    _make_photo(src_dir / "a3.jpg", color=(90, 180, 110), dt_str="2026:11:20 11:00:00", with_hz_gps=True)

    settings = Settings(data_dir=tmp_path / "data", sidecar_token="v034-tok")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer v034-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        _wait_scan(client, headers)

        by_name = {it["file_name"]: it for it in client.get("/api/assets?triage_status=all&limit=20", headers=headers).json()["items"]}
        a1, a2, a3 = by_name["a1.jpg"], by_name["a2.jpg"], by_name["a3.jpg"]

        # Seed two people (p_src with face f_src on a1; p_dst with face f_dst_crop on a2 + cached webp)
        settings.faces_dir.mkdir(parents=True, exist_ok=True)
        dst_crop = settings.faces_dir / "f_dst_a2.webp"
        Image.new("RGB", (96, 96), color=(200, 150, 120)).save(dst_crop, format="WEBP")
        with sqlite3.connect(settings.db_path) as db_conn:
            db_conn.execute("INSERT INTO people (id, name, display_label, cover_face_id, is_hidden) VALUES ('p_src', NULL, '未命名人物 #1', 'f_src_a1', 0)")
            db_conn.execute("INSERT INTO people (id, name, display_label, cover_face_id, is_hidden) VALUES ('p_dst', '乙同学', '未命名人物 #2', NULL, 0)")
            db_conn.execute(
                "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob, thumb_crop_path) VALUES ('f_src_a1', ?, 'p_src', 0.2, 0.2, 0.3, 0.3, 0.95, 0.09, X'0000803F', '')",
                (a1["id"],),
            )
            db_conn.execute(
                "INSERT INTO asset_faces (id, asset_id, person_id, bbox_x, bbox_y, bbox_w, bbox_h, det_score, face_area_ratio, embedding_blob, thumb_crop_path) VALUES ('f_dst_a2', ?, 'p_dst', 0.2, 0.2, 0.3, 0.3, 0.90, 0.09, X'0000803F', ?)",
                (a2["id"], str(dst_crop)),
            )
            db_conn.commit()

        # 1. Move a1 from p_src -> p_dst, and also assign unlinked a3 -> p_dst
        suggestions = client.get("/api/people/merge-suggestions", headers=headers).json()["items"]
        assert suggestions
        dismissal = {"person_a": "p_dst", "person_b": "p_src"}
        assert client.post("/api/people/dismiss-merge", json=dismissal, headers=headers).is_success
        assert client.get("/api/people/merge-suggestions", headers=headers).json()["items"] == []
        mv = client.post(
            "/api/people/move-assets",
            json={"asset_ids": [a1["id"], a3["id"]], "target_person_id": "p_dst", "source_person_id": "p_src"},
            headers=headers,
        )
        assert mv.status_code == 200
        mv_data = mv.json()
        assert mv_data["moved"] == 1 and mv_data["added"] == 1

        dst_assets = client.get("/api/assets?person_id=p_dst&triage_status=all", headers=headers).json()["items"]
        src_assets = client.get("/api/assets?person_id=p_src&triage_status=all", headers=headers).json()["items"]
        assert {it["id"] for it in dst_assets} == {a1["id"], a2["id"], a3["id"]}
        assert len(src_assets) == 0

        # Locked photo skips source_person_id move
        assert client.patch(f"/api/assets/{a1['id']}/lock", json={"is_locked": True}, headers=headers).status_code == 200
        mv_lk = client.post(
            "/api/people/move-assets",
            json={"asset_ids": [a1["id"]], "target_person_id": "p_src", "source_person_id": "p_dst"},
            headers=headers,
        ).json()
        assert mv_lk["skipped_locked"] == 1 and mv_lk["moved"] == 0

        # 2. Set person cover: first via a2 (has real face crop f_dst_a2 -> cover_face_id), then via a3 (manual -> cover_asset_id)
        cov_face = client.patch(
            "/api/people/p_dst/cover",
            json={"asset_id": a2["id"]},
            headers=headers,
        ).json()
        assert cov_face["cover_face_id"] == "f_dst_a2" and cov_face["cover_asset_id"] is None

        cov_photo = client.patch(
            "/api/people/p_dst/cover",
            json={"asset_id": a3["id"]},
            headers=headers,
        ).json()
        assert cov_photo["cover_asset_id"] == a3["id"]
        ppl = {p["id"]: p for p in client.get("/api/people", headers=headers).json()["items"]}
        assert ppl["p_dst"]["cover_asset_id"] == a3["id"]

        # 3. Set album cover (even on locked album while title/theme stay protected)
        alb = client.post(
            "/api/albums",
            json={"title": "校园集", "theme_category": "事件主题", "asset_ids": [a1["id"], a2["id"]]},
            headers=headers,
        ).json()
        assert alb["is_locked"] is True
        upd_cov = client.patch(
            f"/api/albums/{alb['id']}",
            json={"cover_asset_id": a2["id"]},
            headers=headers,
        )
        assert upd_cov.status_code == 200 and upd_cov.json()["cover_asset_id"] == a2["id"]
        albs = {it["id"]: it for it in client.get("/api/albums", headers=headers).json()["items"]}
        assert albs[alb["id"]]["cover_asset_id"] == a2["id"]

        merge = {"source_ids": ["p_src", "p_src", "absent"], "target_id": "p_dst"}
        assert client.post("/api/people/merge", json=merge, headers=headers).json()["merged"] == 1
        assert client.post("/api/people/merge", json=merge, headers=headers).json()["merged"] == 0
        reverse = {"source_ids": ["p_dst"], "target_id": "p_src"}
        assert client.post("/api/people/merge", json=reverse, headers=headers).status_code == 404



