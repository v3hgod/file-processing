from pathlib import Path

from fastapi.testclient import TestClient

from app.config.settings import Settings
from app.db.fts_sync import sync_asset_fts
from app.db.session import get_db_connection
from app.main import create_app
from app.plugins.photo import vlm_optional


def add_photo(conn, root, asset_id, source, when, city, latitude, longitude, words, fingerprint):
    path = root / f"{asset_id}.jpg"
    conn.execute(
        """
        INSERT INTO assets(id,source_id,media_type,file_name,extension,original_path,current_path,
            file_size,sha256,perceptual_hash,captured_at,file_mtime,blur_score)
        VALUES (?, ?, 'photo', ?, 'jpg', ?, ?, 100, ?, ?, ?, ?, 50)
        """,
        (asset_id, source, path.name, str(path), str(path), asset_id, fingerprint, when, when),
    )
    conn.execute(
        "INSERT INTO photo_details(asset_id,city,latitude,longitude,ocr_text) VALUES (?, ?, ?, ?, ?)",
        (asset_id, city, latitude, longitude, words),
    )
    sync_asset_fts(conn, asset_id)


class CatVectors:
    count = 3

    def search(self, vector, *, top_k, allowed_ids):
        assert vector == [1.0]
        return [(asset, 0.99) for asset in ("locked-cat", "burst-a", "cat") if asset in allowed_ids]


def test_name_search_ranking_filters_and_literal_characters(tmp_path, monkeypatch):
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(custom_settings=settings)
    with TestClient(app) as client:
        app.state.vector_index = CatVectors()

        def unexpected_inference(text):
            raise AssertionError(f"Unexpected semantic search for {text}")

        monkeypatch.setattr(app.state.ai_manager.clip_engine, "encode_text", unexpected_inference)
        with get_db_connection(settings.db_path) as conn, conn:
            for source in ("a", "b"):
                conn.execute("INSERT INTO media_sources(id,path,label) VALUES (?,?,?)", (source, str(tmp_path / source), source))
            for asset, source, when, ocr in (
                ("林小满", "a", "2000", None), ("face", "b", "2001", None),
                ("林小满_100%", "a", "2002", None), ("合影林小满", "a", "2003", None),
                ("note", "a", "2025", "林小满"), ("other", "a", "2026", None),
            ):
                add_photo(conn, tmp_path / "林小满", asset, source, when, None, None, None, ocr, None)
            conn.execute("INSERT INTO people(id,name,display_label) VALUES ('p','林小满','人物1')")
            conn.executemany("""INSERT INTO asset_faces(id,asset_id,person_id,bbox_x,bbox_y,bbox_w,bbox_h,
                det_score,face_area_ratio,embedding_blob) VALUES (?,'face','p',0,0,1,1,1,1,X'00')""",
                [("f1",), ("f2",)])
            # Search also works when an older library's FTS row lacks the person's updated name.
        params = {"q": "林小满", "search_mode": "text", "granularity": "all", "limit": 2}
        ranked = []
        for offset in (0, 2, 4):
            page = client.get("/api/timeline", params={**params, "offset": offset}).json()
            assert page["total"] == 5
            ranked.extend(item["id"] for group in page["groups"] for item in group["items"])
        assert ranked == ["face", "林小满", "林小满_100%", "合影林小满", "note"]
        automatic = {**params, "search_mode": "auto"}
        exact = client.get("/api/timeline", params=automatic).json()
        assert exact["matched_person"] and exact["total"] == 1
        assert [item["id"] for item in exact["groups"][0]["items"]] == ["face"]
        # A source with only OCR or filename matches must stay empty.
        assert client.post("/api/search", json={"query": "林小满", "search_mode": "auto", "source_id": "a"}).json()["total"] == 0
        assert client.post("/api/search", json={"query": "林小满", "search_mode": "auto"}).json()["total"] == 1
        summary = client.get("/api/timeline", params={**automatic, "granularity": "year", "summary": True}).json()
        assert summary["matched_person"] and [(p["key"], p["count"]) for p in summary["summaries"]] == [("2001", 1)]
        filename = client.get("/api/timeline", params={**automatic, "q": "林小满.jpg"}).json()
        assert not filename["matched_person"] and filename["groups"][0]["items"][0]["id"] == "林小满"
        for query, expected in (("林小满", ranked[1:4]), ("_100%", ["林小满_100%"]), ("没有此人", [])):
            result = client.post("/api/search", json={"query": query, "source_id": "a", "search_mode": "name"}).json()
            assert [item["id"] for item in result["items"]] == expected


def test_shared_gallery_search_map_and_burst_album(tmp_path: Path, monkeypatch) -> None:
    settings = Settings(data_dir=tmp_path / "data")
    app = create_app(custom_settings=settings)
    with TestClient(app) as client:
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("INSERT INTO media_sources(id,path,label) VALUES ('first', ?, '内置盘')", (str(tmp_path / "first"),))
            conn.execute("INSERT INTO media_sources(id,path,label,is_locked) VALUES ('second', ?, '移动盘',1)", (str(tmp_path / "second"),))
            add_photo(conn, tmp_path, "burst-a", "first", "2026-10-05T10:00:00", "杭州", 30.25, 120.15, "西湖 发票", "0000000000000000")
            add_photo(conn, tmp_path, "burst-b", "second", "2026-10-05T10:00:01", "杭州", 30.26, 120.16, "西湖", "0000000000000001")
            add_photo(conn, tmp_path, "cat", "first", "2026-04-07T10:00:00", None, None, None, None, "ffffffffffffffff")
            add_photo(conn, tmp_path, "locked-cat", "second", "2025-04-08T10:00:00", "上海", 31.22, 121.45, None, "9999999999999999")
            conn.execute("INSERT INTO asset_tags(id,asset_id,dimension,tag_value,source) VALUES ('cat-tag','cat','life','宠物','manual')")
            sync_asset_fts(conn, "cat")

        app.state.vector_index = CatVectors()
        monkeypatch.setattr(app.state.ai_manager.clip_engine, "encode_text", lambda text: [1.0] if text == "小猫" else None)
        years = client.get("/api/timeline", params={"granularity": "year", "summary": "true"}).json()
        assert [s["count"] for s in years["summaries"]] == [3, 1]
        assert years["summaries"][0]["cover_id"] == "burst-b"
        months = client.get("/api/timeline", params={"granularity": "month", "summary": "true", "year": "2026"}).json()
        assert [s["key"] for s in months["summaries"]] == ["2026-10", "2026-04"]
        assert [s["cover_ids"] for s in months["summaries"]] == [["burst-b", "burst-a"], ["cat"]]
        day = client.get("/api/timeline", params={"granularity": "all", "day": "2026-10-05"}).json()
        assert [item["id"] for item in day["groups"][0]["items"]] == ["burst-b", "burst-a"]
        assert client.post("/api/search", json={"query": "杭州 西湖"}).json()["total"] == 2
        assert client.post("/api/search", json={"query": "发票"}).json()["items"][0]["id"] == "burst-a"
        cat = client.post("/api/search", json={
            "query": "小猫", "source_id": "first", "year": "2026", "tags": ["宠物"], "locked_only": False,
        }).json()
        assert [item["id"] for item in cat["items"]] == ["cat"]
        assert cat["items"][0]["semantic_score"] == 0.99
        filtered = client.get("/api/timeline", params={"q": "小猫", "source_id": "first", "tags": "宠物"}).json()
        assert filtered["total"] == 1

        map_response = client.get("/api/places/map", params={"step": 1, "city": "杭州"})
        assert map_response.status_code == 200
        cell = map_response.json()["clusters"][0]
        assert cell["count"] == 2
        assert cell["label"] == "杭州" and cell["cover_id"] == "burst-b"
        assert client.get("/api/places/map", params={"q": "上海"}).json()["clusters"][0]["cover_id"] == "locked-cat"
        place = next(place for place in client.get("/api/places/stats").json()["places"] if place["city"] == "杭州")
        assert place["bounds"] == {"south": 30.25, "north": 30.26, "west": 120.15, "east": 120.16}
        whole_city = client.get("/api/places/map/photos", params={"city": "杭州"}).json()
        assert [item["id"] for item in whole_city["items"]] == ["burst-b", "burst-a"]
        photos = client.get("/api/places/map/photos", params={
            "row": int(cell["row"]), "column": int(cell["column"]), "step": 1, "city": "杭州", "limit": 1, "offset": 1,
        }).json()
        assert photos["total"] == 2 and photos["items"][0]["id"] == "burst-a"

        group = next(group for group in client.get("/api/dedup/groups").json()["similar_groups"]
                     if group["similarity_level"] == "high_burst")
        body = {"group_id": group["group_id"], "asset_ids": ["burst-a", "burst-b"], "cover_id": "burst-a"}
        created = client.post("/api/dedup/burst-album", json=body).json()
        assert created["created"] is True
        assert client.post("/api/dedup/burst-album", json=body).json()["created"] is False
        albums = client.get("/api/albums").json()["items"]
        album = next(album for album in albums if album["id"] == created["album_id"])
        assert (album["cover_asset_id"], album["asset_count"]) == ("burst-a", 2)
        assert client.get("/api/assets", params={"album_id": created["album_id"]}).json()["total"] == 2


def test_place_countries_are_ranked_and_same_named_cities_stay_separate(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data")
    with TestClient(create_app(custom_settings=settings)) as client:
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("INSERT INTO media_sources(id,path,label) VALUES ('first', ?, '照片')", (str(tmp_path),))
            for asset_id, country, city, latitude, longitude in (
                ("ca-1", " 加拿大 ", "伦敦", 42.98, -81.24),
                ("ca-2", "加拿大", "多伦多", 43.66, -79.38),
                ("uk-1", "英国", "伦敦", 51.51, -0.12),
                ("unknown", None, "未解析定位", 0.1, 0.1),
            ):
                add_photo(conn, tmp_path, asset_id, "first", "2026-07-12T14:00:00", city, latitude, longitude, None, None)
                conn.execute("UPDATE photo_details SET country = ? WHERE asset_id = ?", (country, asset_id))

        stats = client.get("/api/places/stats").json()
        assert stats["gps_total"] == 4
        assert [(country["label"], country["asset_count"]) for country in stats["countries"]] == [("加拿大", 2), ("英国", 1)]
        assert stats["countries"][0]["bounds"] == {"south": 42.98, "north": 43.66, "west": -81.24, "east": -79.38}
        assert {place["country"] for place in stats["places"] if place["city"] == "伦敦"} == {"加拿大", "英国"}
        assert client.get("/api/places/map", params={"country": "英国"}).json()["clusters"][0]["cover_id"] == "uk-1"
        photos = client.get("/api/places/map/photos", params={"country": "加拿大"}).json()
        assert {item["id"] for item in photos["items"]} == {"ca-1", "ca-2"}
        london = client.get("/api/places/map/photos", params={"country": "加拿大", "city": "伦敦"}).json()
        assert [item["id"] for item in london["items"]] == ["ca-1"]


def test_vlm_requires_authorization_for_remote_photo_transfer(tmp_path: Path, monkeypatch) -> None:
    photo = tmp_path / "sample.jpg"
    sent = []
    monkeypatch.setattr(vlm_optional, "_encode_image_b64", lambda path: "synthetic-image")

    def fake_send(**kwargs):
        sent.append(kwargs["base_url"])
        return '{"category":"生活","subcategory":"宠物","tags":["小猫"]}'

    monkeypatch.setattr(vlm_optional, "_send_multimodal_request", fake_send)
    remote = {"enabled": True, "base_url": "https://example.invalid/v1"}
    assert vlm_optional.refine_with_vlm(image_path=photo, vlm_config=remote, candidate_categories=[]) is None
    assert not sent
    local = {**remote, "base_url": "http://127.0.0.1:11434"}
    assert vlm_optional.refine_with_vlm(image_path=photo, vlm_config=local, candidate_categories=[])["tags"] == ["小猫"]
    assert vlm_optional.refine_with_vlm(image_path=photo, vlm_config={**remote, "allow_cloud": True},
                                        candidate_categories=[])["tags"] == ["小猫"]
    assert sent == [local["base_url"], remote["base_url"]]

def test_screenshot_album_and_tags_follow_existing_new_and_corrected_photos(tmp_path):
    from app.db.session import init_database

    settings = Settings(data_dir=tmp_path / "data")
    with TestClient(create_app(custom_settings=settings)) as client:
        def album():
            facets = client.get("/api/gallery/facets").json()
            return next(c for c in facets["smart_collections"] if c["id"] == "sc_capture_album")

        def matches(**filters):
            response = client.get("/api/timeline", params={"granularity": "all", "triage_status": "all", **filters})
            return {item["id"] for group in response.json()["groups"] for item in group["items"]}

        assert album()["asset_count"] == 0
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("INSERT INTO media_sources(id,path,label) VALUES ('src',?,'测试')", (str(tmp_path),))
            for key in ("locked", "屏幕截图 1", "receipt", "manual", "missing", "video"):
                add_photo(conn, tmp_path, key, "src", "2025-01-02", None, None, None, "", None)
            conn.execute("UPDATE photo_details SET is_screenshot=1 WHERE asset_id IN ('missing','locked','video')")
            conn.execute("UPDATE assets SET is_locked=1 WHERE id='locked'")
            conn.execute("UPDATE assets SET is_missing=1 WHERE id='missing'")
            conn.execute("UPDATE assets SET media_type='video' WHERE id='video'")
            conn.execute("UPDATE assets SET primary_node_id='sub_life_receipts' WHERE id='receipt'")
            conn.execute("DELETE FROM app_settings WHERE key='indexed_screenshot_tags_v1'")
        init_database(settings.db_path)
        for _ in range(2):
            assert matches(media_kind="screenshot") == matches(tags="截图") == {"locked", "屏幕截图 1"}
            assert album()["asset_count"] == 2
            init_database(settings.db_path)
        assert matches(q="截图", search_mode="text") >= {"locked", "屏幕截图 1"}
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("INSERT INTO asset_tags(id,asset_id,dimension,tag_value,source) VALUES ('chat','manual','life','聊天截图','clip')")
            conn.execute("INSERT INTO asset_tags(id,asset_id,dimension,tag_value,source) VALUES ('bill','receipt','life','截图与票据','clip')")
        assert matches(media_kind="screenshot") == {"locked", "屏幕截图 1", "manual"}

        def tag(aid, add):
            return client.post("/api/assets/batch-tags", json={
                "asset_ids": [aid], "add_tags" if add else "remove_tags": ["截图"]
            }).json()
        assert tag("locked", False)["skipped_locked"] == 1
        assert tag("manual", True)["updated_assets"] == 1
        assert tag("屏幕截图 1", False)["updated_assets"] == 1
        assert matches(media_kind="screenshot") == matches(tags="截图") == {"locked", "manual"}
        assert tag("屏幕截图 1", True)["updated_assets"] == 1
        assert album()["asset_count"] == 3
        assert next(t for t in client.get("/api/tags/catalog").json()["items"] if t["name"] == "截图")["asset_count"] == 3
