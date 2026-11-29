"""Step-3 end-to-end integration tests: offline GPS, blur/dedup, event clustering, dry-run, collision-safe move/copy, and batch rollback."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter
from PIL.TiffImagePlugin import IFDRational

from app.config.settings import Settings
from app.main import create_app


def _make_sharp_camera_jpeg(
    path: Path,
    *,
    dt_str: str,
    lat_dms: tuple[int, int, int] | None = None,
    lon_dms: tuple[int, int, int] | None = None,
    seed_offset: int = 0,
    blur: bool = False,
) -> None:
    img = Image.new("RGB", (640, 480), color=(240, 245, 250))
    draw = ImageDraw.Draw(img)
    for x in range(20, 620, 40):
        draw.rectangle(
            [x, 40 + (seed_offset % 30), x + 18, 420],
            fill=((x * 3 + seed_offset) % 255, 90, 160),
        )
    if blur:
        img = img.filter(ImageFilter.GaussianBlur(radius=14))

    exif = Image.Exif()
    exif[0x010F] = "TestCam"
    exif[0x0110] = "Pro-1"
    exif[0x0132] = dt_str
    if lat_dms and lon_dms:
        exif[0x8825] = {
            1: "N",
            2: tuple(IFDRational(v, 1) for v in lat_dms),
            3: "E",
            4: tuple(IFDRational(v, 1) for v in lon_dms),
        }
    img.save(path, format="JPEG", exif=exif.tobytes())


def _wait_scan(client: TestClient, headers: dict[str, str]) -> dict:
    for _ in range(60):
        st = client.get("/api/sources/scan/status", headers=headers).json()
        if not st["is_scanning"]:
            return st
        time.sleep(0.1)
    raise AssertionError("Scan did not finish in time")


def test_step3_offline_geo_clustering_dryrun_execute_and_rollback(tmp_path: Path) -> None:
    src_dir = tmp_path / "messy_photos"
    src_dir.mkdir()
    target_root = tmp_path / "organized_library"
    data_dir = tmp_path / "app_data"

    # 4 contiguous sharp photos in Hangzhou (triggers offline geo + event_auto album!)
    for idx in range(1, 5):
        _make_sharp_camera_jpeg(
            src_dir / f"hz_{idx}.jpg",
            dt_str=f"2026:10:05 1{idx}:00:00",
            lat_dms=(30, 15, 0),
            lon_dms=(120, 9, 0),
            seed_offset=idx * 25,
        )

    # Exact duplicate of hz_1.jpg with different filename
    (src_dir / "hz_1_copy.jpg").write_bytes((src_dir / "hz_1.jpg").read_bytes())

    # Blurry photo with camera EXIF (flagged junk_suspected = blurry)
    _make_sharp_camera_jpeg(
        src_dir / "blurry_shot.jpg",
        dt_str="2026:10:08 09:00:00",
        seed_offset=5,
        blur=True,
    )

    # Screenshot (flagged junk_suspected = screenshot)
    Image.new("RGB", (800, 600), color=(220, 220, 220)).save(
        src_dir / "Screenshot_20261008.png", format="PNG"
    )

    # Pre-seed a collision file at target_root so collision renaming is exercised
    collision_dir = target_root / "照片" / "地点" / "旅行足迹" / "2026-10 杭州市之旅"
    collision_dir.mkdir(parents=True)
    (collision_dir / "hz_1.jpg").write_bytes(b"existing-unrelated-file")

    settings = Settings(data_dir=data_dir, sidecar_token="step3-token")
    app = create_app(custom_settings=settings)
    headers = {"Authorization": "Bearer step3-token"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        st = _wait_scan(client, headers)
        assert st["discovered"] == 7
        assert st["failed"] == 0

        # 1. Offline GPS reverse geocoding resolved Hangzhou (浙江省 · 杭州市)
        places = client.get("/api/places/stats", headers=headers).json()
        assert places["gps_total"] >= 4
        assert any("杭州市" in p["label"] for p in places["places"])

        # 2. Event auto album clustered the Hangzhou trip (>= 4 normal photos)
        albums = client.get("/api/albums", headers=headers).json()["items"]
        hz_album = next((a for a in albums if a["album_type"] == "event_auto" and "杭州市" in a["title"]), None)
        assert hz_album is not None
        assert hz_album["asset_count"] >= 4

        # 3. Dedup groups detect exact duplicate (hz_1 & hz_1_copy) and blurry shot flagged
        dedup = client.get("/api/dedup/groups", headers=headers).json()
        assert dedup["exact_count"] == 1
        assert dedup["exact_groups"][0]["count"] == 2

        assets = client.get("/api/assets?triage_status=all", headers=headers).json()["items"]
        blurry_item = next(a for a in assets if a["file_name"] == "blurry_shot.jpg")
        assert blurry_item["triage_status"] == "junk_suspected"
        assert blurry_item["junk_reason"] == "blurry"

        # 4. Generate Dry-run proposals (no files moved yet!)
        gen = client.post(
            "/api/proposals/generate",
            json={
                "target_root": str(target_root),
                "mode": "move",
                "materialize_event_albums": True,
                "junk_strategy": "quarantine",
            },
            headers=headers,
        ).json()
        assert gen["created"] == 7
        assert (src_dir / "hz_1.jpg").exists()

        props = client.get("/api/proposals", headers=headers).json()["items"]
        assert len(props) == 7

        # Override one photo proposal to 风景/山水自然 before approving all
        hz2_prop = next(p for p in props if p["file_name"] == "hz_2.jpg")
        patch_res = client.patch(
            f"/api/proposals/{hz2_prop['id']}",
            json={"proposed_node_id": "sub_landscape_nature"},
            headers=headers,
        ).json()
        assert "山水自然" in patch_res["proposed_target_path"]

        # Approve all & Execute move batch
        approved = client.post(
            "/api/proposals/batch-action",
            json={"action": "approve_all"},
            headers=headers,
        ).json()
        assert approved["updated"] == 7

        batch = client.post("/api/batches/execute", json={"mode": "move"}, headers=headers).json()
        assert batch["success_count"] == 7
        assert batch["failed_count"] == 0
        assert batch["status"] == "completed"

        # Verify real files moved safely & pre-existing collision file untouched + renamed to hz_1_1.jpg
        assert not (src_dir / "hz_1.jpg").exists()
        assert (collision_dir / "hz_1.jpg").read_bytes() == b"existing-unrelated-file"
        assert (collision_dir / "hz_1_1.jpg").exists()
        assert (target_root / "_待清理杂图" / "screenshot" / "Screenshot_20261008.png").exists()
        assert (target_root / "_待清理杂图" / "blurry" / "blurry_shot.jpg").exists()

        # 5. One-click rollback restores ALL 7 files back to src_dir cleanly!
        rb = client.post(f"/api/batches/{batch['batch_id']}/rollback", headers=headers).json()
        assert rb["status"] == "rolled_back"
        assert rb["reverted_count"] == 7
        assert rb["errors"] == []

        assert (src_dir / "hz_1.jpg").exists()
        assert (src_dir / "Screenshot_20261008.png").exists()
        assert (src_dir / "blurry_shot.jpg").exists()
        assert not (collision_dir / "hz_1_1.jpg").exists()
        assert (collision_dir / "hz_1.jpg").read_bytes() == b"existing-unrelated-file"
