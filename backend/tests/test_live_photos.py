import struct
import time
from pathlib import Path
from shutil import copyfile
from uuid import uuid4

import av
import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.config.settings import Settings
from app.db.session import get_db_connection
from app.main import create_app
from app.plugins import video as video_plugin
from app.services.dedup_service import auto_dedup_execute


def write_still(path: Path, identifier: str | None = None) -> None:
    exif = Image.Exif()
    exif[0x010F] = "Apple"
    if identifier:
        value = identifier.upper().encode("ascii") + b"\0"
        header = b"Apple iOS\0\0\1MM"
        maker = header + struct.pack(">HHHIII", 1, 0x11, 2, len(value), 32, 0) + value
        exif[0x8769] = {0x927C: maker}
    Image.new("RGB", (512, 384), (145, 53, 109)).save(path, exif=exif)


def write_video(path: Path, codec: str, identifier: str | None = None) -> None:
    with av.open(str(path), mode="w", options={"movflags": "use_metadata_tags"}) as output:
        if identifier:
            output.metadata["com.apple.quicktime.content.identifier"] = identifier
        stream = output.add_stream(codec, rate=12, options={"threads": "2", "preset": "ultrafast"})
        stream.width, stream.height, stream.pix_fmt = 160, 96, "yuv420p"
        audio = output.add_stream("aac", rate=48000, layout="mono")
        for value in range(12):
            pixels = np.full((96, 160, 3), value * 16, dtype=np.uint8)
            output.mux(stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")))
            sound = av.AudioFrame.from_ndarray(np.full((1, 4000), 0.05, dtype=np.float32), format="fltp", layout="mono")
            sound.sample_rate = 48000
            output.mux(audio.encode(sound))
        output.mux(stream.encode(None))
        output.mux(audio.encode(None))


def scan(client: TestClient) -> None:
    assert client.post("/api/sources/scan").status_code == 202
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        status = client.get("/api/sources/scan/status").json()
        if not status["is_scanning"]:
            assert status["failed"] == 0, status
            return
        time.sleep(0.05)
    raise AssertionError("Scan did not complete")


def test_direct_video_probe_retries_and_reuses_only_the_same_file_version(tmp_path, monkeypatch):
    source = tmp_path / "clip.mp4"
    source.write_bytes(b"first")
    probes = []

    def probe(path):
        probes.append(path)
        if len(probes) == 1:
            return {}
        return {"streams": [{"codec_type": "video", "codec_name": "h264"}]}

    monkeypatch.setattr(video_plugin, "_probe", probe)
    args = (source, tmp_path / "previews", "clip")
    assert video_plugin.playable_video(*args) is None
    for _ in range(5):
        assert video_plugin.playable_video(*args) == (source, "video/mp4")
    assert len(probes) == 2
    source.write_bytes(b"second version")
    assert video_plugin.playable_video(*args) == (source, "video/mp4")
    assert len(probes) == 3


def test_scans_and_streams_live_photo_resources_and_standalone_video(tmp_path):
    source = tmp_path / "camera"
    source.mkdir()
    settings = Settings(data_dir=tmp_path / "data", sidecar_token="test-live-token")
    identifier = str(uuid4())
    still, movie, video, regular_photo = (source / name for name in ("IMG_3020.jpg", "renamed.MOV", "IMG_3020.mp4", "cover.jpg"))
    write_still(still, identifier)
    write_still(regular_photo)
    write_video(movie, "libx265", identifier)
    write_video(video, "libx264", str(uuid4()))
    originals = {path: path.read_bytes() for path in (still, movie, video)}

    with TestClient(create_app(custom_settings=settings), headers={"Authorization": "Bearer test-live-token"}) as client:
        assert client.post("/api/sources", json={"paths": [str(source)]}).status_code in (200, 201)
        scan(client)
        assets = client.get("/api/timeline", params={"granularity": "all"}).json()["groups"][0]["items"]
        assert {asset["file_name"] for asset in assets} == {still.name, video.name, regular_photo.name}
        photos = client.get("/api/timeline", params={"media_kind": "live_photo"}).json()
        assert photos["total"] == 1
        live = photos["groups"][0]["items"][0]
        assert live["live_video"]["file_name"] == movie.name
        video_id = live["live_video"]["id"]
        videos = client.get("/api/timeline", params={"media_kind": "video", "granularity": "all"}).json()
        assert {item["file_name"] for item in videos["groups"][0]["items"]} == {movie.name, video.name}
        for kind, expected in (("still_photo", regular_photo.name), ("standalone_video", video.name)):
            results = client.get("/api/timeline", params={"media_kind": kind, "granularity": "all"}).json()
            assert results["total"] == 1 and [item["file_name"] for item in results["groups"][0]["items"]] == [expected]
        by_year = client.get("/api/timeline", params={"media_kind": "standalone_video", "granularity": "year", "summary": "true"}).json()
        assert [period["count"] for period in by_year["summaries"]] == [1]
        assert client.get("/api/timeline", params={"media_kind": "still_photo", "q": "IMG_3020"}).json()["total"] == 0
        counts = {item["id"]: item["count"] for item in client.get("/api/gallery/facets").json()["media_types"]}
        assert [counts[kind] for kind in ("all", "still_photo", "standalone_video", "live_photo", "video")] == [3, 1, 1, 1, 2]
        standalone_id = next(item["id"] for item in videos["groups"][0]["items"] if item["file_name"] == video.name)
        assert client.get(f"/api/media/{standalone_id}/thumb").headers["content-type"] == "image/webp"
        assert client.get(f"/api/media/{live['id']}/original").content == originals[still]
        assert client.get(f"/api/media/{video_id}/original").content == originals[movie]
        byte_range = client.get(f"/api/media/{standalone_id}/video", headers={"Range": "bytes=0-31"})
        assert byte_range.status_code == 206 and byte_range.content == originals[video][:32]

        preview = client.get(f"/api/media/{video_id}/video")
        assert preview.status_code == 200, preview.text if preview.status_code != 200 else ""
        assert preview.headers["content-type"] == "video/webm"
        compatible = tmp_path / "compatible.webm"
        compatible.write_bytes(preview.content)
        with av.open(str(compatible)) as rendered:
            assert rendered.streams.video[0].codec_context.name == "vp9"
            assert rendered.streams.audio[0].codec_context.name == "opus"
        assert client.get(f"/api/media/{video_id}/video", headers={"Range": "bytes=0-31"}).content == preview.content[:32]

        # A pre-existing locked still can be indexed on rescan without changing its asset row.
        with get_db_connection(settings.db_path) as conn, conn:
            conn.execute("UPDATE assets SET is_locked = 1 WHERE id = ?", (live["id"],))
            conn.execute("DELETE FROM live_photo_components WHERE asset_id = ?", (live["id"],))
        scan(client)
        locked = client.get("/api/timeline", params={"media_kind": "live_photo"}).json()["groups"][0]["items"][0]
        assert locked["is_locked"] and locked["live_video"]["id"] == video_id
        assert all(path.read_bytes() == original for path, original in originals.items())

        copy = source / "extra-copy.mp4"
        copyfile(video, copy)
        scan(client)
        with get_db_connection(settings.db_path) as conn:
            assert auto_dedup_execute(conn)["deleted_count"] == 0
        assert copy.is_file() and video.is_file()
