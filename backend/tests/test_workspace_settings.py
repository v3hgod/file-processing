from fastapi.testclient import TestClient
from PIL import Image

from app.config.settings import Settings
from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.main import create_app
from app.services.events import EventBus
from test_live_photos import scan


def test_settings_catalogs_and_removing_a_source(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    original = source / "sample.jpg"
    Image.new("RGB", (64, 64), "blue").save(original)
    contents = original.read_bytes()
    settings = Settings(data_dir=tmp_path / "data", sidecar_token="test-workspace")
    with TestClient(create_app(custom_settings=settings), headers={"Authorization": "Bearer test-workspace"}) as client:
        version = client.get("/api/system/version").json()
        assert version["platform"] == "win_x64" and version["version"]
        assert client.get("/api/rename/presets").json()["presets"]
        assert "target_root" in client.get("/api/organize/settings").json()
        prefs = client.get("/api/dedup/settings").json()
        prefs.update(auto_scope="exact_and_high_burst", delete_mode="trash")
        assert client.put("/api/dedup/settings", json=prefs).is_success
        assert client.get("/api/dedup/settings").json()["auto_scope"] == "exact_and_high_burst"

        for catalog in ("/api/tags/catalog", "/api/album-themes"):
            created = client.post(catalog, json={"name": "临时测试"}).json()["id"]
            assert client.delete(f"{catalog}/{created}").json()["deleted"] == created
            assert created not in {item["id"] for item in client.get(catalog).json()["items"]}

        source_id = client.post("/api/sources", json={"paths": [str(source)]}).json()["sources"][0]["id"]
        scan(client)
        assets = client.get("/api/assets", params={"source_id": source_id}).json()["items"]
        ids = [asset["id"] for asset in assets]
        assert len(ids) == 1
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("UPDATE photo_details SET ocr_text = 'INVOICE4567812' WHERE asset_id = ?", (ids[0],))
            sync_asset_fts(conn, ids[0])
        for needle, expected in (("45678", ids), ("98765", [])):
            hits = client.get("/api/assets", params={"q": needle, "source_id": source_id}).json()["items"]
            assert [item["id"] for item in hits] == expected
        for lock in (True, False):
            result = client.post("/api/assets/batch-lock", json={"asset_ids": ids, "is_locked": lock})
            assert result.json() == {"updated": 1, "is_locked": lock}
            assert client.get("/api/assets").json()["items"][0]["is_locked"] == lock
        assert client.delete(f"/api/sources/{source_id}").json()["deleted"] == source_id
        assert client.get("/api/sources").json() == []
        assert original.read_bytes() == contents


def test_slow_event_subscriber_receives_resync_then_new_events():
    bus = EventBus()
    slow = bus.subscribe()
    fast = bus.subscribe()
    for index in range(slow.maxsize + 1):
        bus.publish_sync("scan.progress", {"index": index})
        assert fast.get_nowait().data == {"index": index}
    assert slow.get_nowait().event == "system.resync"
    assert slow.get_nowait().data == {"index": slow.maxsize}
    bus.publish_sync("scan.completed", {})
    assert slow.get_nowait().event == "scan.completed"
