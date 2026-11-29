"""Step-2 end-to-end integration tests for FastAPI sidecar, scanner, taxonomy, and search."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image
from PIL.TiffImagePlugin import IFDRational

from app.config.settings import Settings
from app.main import create_app


def _make_jpeg_with_exif(path: Path, color: tuple[int, int, int], with_gps: bool = False) -> None:
    img = Image.new("RGB", (640, 480), color=color)
    exif = Image.Exif()
    # 0x010F Make, 0x0110 Model, 0x9003 DateTimeOriginal (inside ExifIFD or root for simple Pillow test)
    exif[0x010F] = "TestCam"
    exif[0x0110] = "Model-X"
    exif[0x0132] = "2026:10:05 14:30:00"
    if with_gps:
        # Store GPS IFD (0x8825)
        exif[0x8825] = {
            1: "N",
            2: (IFDRational(30, 1), IFDRational(15, 1), IFDRational(0, 1)),
            3: "E",
            4: (IFDRational(120, 1), IFDRational(9, 1), IFDRational(0, 1)),
        }
    img.save(path, format="JPEG", exif=exif.tobytes())


def test_step2_scan_taxonomy_timeline_search_flow(tmp_path: Path) -> None:
    data_dir = tmp_path / "app_data"
    photos_dir = tmp_path / "sample_photos"
    trip_dir = photos_dir / "杭州西湖秋游"
    trip_dir.mkdir(parents=True)

    _make_jpeg_with_exif(trip_dir / "lake_01.jpg", (40, 120, 200), with_gps=True)
    _make_jpeg_with_exif(trip_dir / "lake_02.jpg", (50, 160, 110), with_gps=False)
    # Large screenshot PNG (should be marked junk_suspected = screenshot)
    Image.new("RGB", (800, 600), color=(230, 230, 230)).save(
        photos_dir / "Screenshot_20261005.png", format="PNG"
    )

    settings = Settings(
        data_dir=data_dir,
        sidecar_token="test-secret-token",
    )
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer test-secret-token"}

    with TestClient(app) as client:
        # 1. Healthz unauthenticated, CORS preflight allowed, API routes require token
        assert client.get("/healthz").status_code == 200
        preflight = client.options(
            "/api/sources",
            headers={
                "Origin": "http://127.0.0.1:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == "*"
        assert client.get("/api/sources").status_code == 401

        # 2. Add source folder & trigger background scan
        res = client.post("/api/sources", json={"paths": [str(photos_dir)]}, headers=headers)
        assert res.status_code == 200
        assert len(res.json()["sources"]) == 1

        scan_res = client.post("/api/sources/scan", headers=headers)
        assert scan_res.status_code == 202

        for _ in range(40):
            status_res = client.get("/api/sources/scan/status", headers=headers).json()
            if not status_res["is_scanning"] and status_res["processed"] + status_res["skipped"] >= 3:
                break
            time.sleep(0.1)

        final_status = client.get("/api/sources/scan/status", headers=headers).json()
        assert final_status["is_scanning"] is False
        assert final_status["discovered"] == 3
        assert final_status["processed"] == 3
        assert final_status["failed"] == 0

        # 3. Taxonomy tree counts & custom subcategory creation
        tree = client.get("/api/taxonomy/tree", headers=headers).json()
        photo_root = tree["roots"][0]
        assert photo_root["name"] == "照片"
        assert photo_root["asset_count"] == 3

        create_node = client.post(
            "/api/taxonomy/nodes",
            json={"parent_id": "cat_photo_landscape", "name": "湖泊湿地"},
            headers=headers,
        )
        assert create_node.status_code == 201
        custom_node_id = create_node.json()["id"]

        # 4. Timeline & Assets listing
        timeline = client.get("/api/timeline?triage_status=all", headers=headers).json()
        assert timeline["total"] == 3
        assert len(timeline["groups"]) >= 1

        assets = client.get("/api/assets", headers=headers).json()
        lake_01 = next(item for item in assets["items"] if item["file_name"] == "lake_01.jpg")
        screenshot = next(item for item in assets["items"] if item["file_name"] == "Screenshot_20261005.png")
        assert lake_01["latitude"] is not None
        assert screenshot["triage_status"] == "junk_suspected"
        assert screenshot["junk_reason"] == "screenshot"

        # 5. Thumbnail streaming works with query token
        thumb_res = client.get(f"/api/media/{lake_01['id']}/thumb?token=test-secret-token")
        assert thumb_res.status_code == 200
        assert thumb_res.headers["content-type"] == "image/webp"

        # 6. Drag/assign asset to new custom node & verify recursive count updates
        assign_res = client.patch(
            f"/api/assets/{lake_01['id']}/assign-node",
            json={"node_id": custom_node_id},
            headers=headers,
        )
        assert assign_res.status_code == 200

        filtered = client.get(f"/api/assets?node_id=cat_photo_landscape", headers=headers).json()
        assert filtered["total"] == 1
        assert filtered["items"][0]["id"] == lake_01["id"]

        # 7. Inherited folder album + Places stats + FTS5 Chinese search
        albums = client.get("/api/albums", headers=headers).json()
        assert any(a["title"] == "杭州西湖秋游" and a["asset_count"] == 2 for a in albums["items"])

        places = client.get("/api/places/stats", headers=headers).json()
        assert places["gps_total"] == 1

        search = client.post("/api/search", json={"query": "西湖"}, headers=headers).json()
        assert search["total"] == 2

        # 8. Custom node rename + delete moves assets safely back to parent
        rename_res = client.patch(
            f"/api/taxonomy/nodes/{custom_node_id}",
            json={"name": "西湖湿地"},
            headers=headers,
        )
        assert rename_res.status_code == 200
        assert rename_res.json()["name"] == "西湖湿地"

        del_sys = client.delete("/api/taxonomy/nodes/domain_photo", headers=headers)
        assert del_sys.status_code == 400

        del_custom = client.delete(f"/api/taxonomy/nodes/{custom_node_id}", headers=headers)
        assert del_custom.status_code == 200

        reverted = client.get("/api/assets?node_id=cat_photo_landscape", headers=headers).json()
        assert reverted["total"] == 1

        # 9. Incremental re-scan skips already indexed unchanged files
        rescan = client.post("/api/sources/scan", headers=headers)
        assert rescan.status_code == 202
        for _ in range(40):
            st = client.get("/api/sources/scan/status", headers=headers).json()
            if not st["is_scanning"] and st["skipped"] >= 3:
                break
            time.sleep(0.1)
        final_rescan = client.get("/api/sources/scan/status", headers=headers).json()
        assert final_rescan["is_scanning"] is False
        assert final_rescan["skipped"] == 3
        assert final_rescan["processed"] == 0
