"""Step-4 tests: InsightFace clustering, CLIP vector search, RapidOCR, subject judge, VLM config, and Watchdog."""

from __future__ import annotations

import time
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.config.settings import Settings
from app.main import create_app
from app.plugins.base import FaceDetectionResult
from app.plugins.photo.ocr_engine import OcrEngine


def _norm(vals: list[float]) -> list[float]:
    arr = np.asarray(vals, dtype=np.float32)
    n = float(np.linalg.norm(arr))
    return [float(x) for x in (arr / n if n > 0 else arr)]


class _FakeFaceEngine:
    def __init__(self, faces_dir: Path) -> None:
        self._faces_dir = faces_dir

    def status(self) -> dict:
        return {"loaded": True, "provider": "CUDAExecutionProvider", "last_error": None}

    def detect_and_embed(self, image_path: Path) -> list[FaceDetectionResult]:
        name = image_path.name.lower()
        if "portrait_a" in name:
            return [FaceDetectionResult(0.25, 0.2, 0.35, 0.4, 0.94, _norm([1.0, 0.1, 0.0, 0.0]))]
        if "portrait_b" in name:
            return [FaceDetectionResult(0.2, 0.2, 0.32, 0.38, 0.91, _norm([0.98, 0.15, 0.0, 0.0]))]
        return []

    def save_face_crop(self, image_path: Path, face: FaceDetectionResult, face_id: str) -> Path | None:
        self._faces_dir.mkdir(parents=True, exist_ok=True)
        out = self._faces_dir / f"{face_id}.webp"
        Image.new("RGB", (96, 96), color=(210, 180, 160)).save(out, format="WEBP")
        return out


class _FakeClipEngine:
    def status(self) -> dict:
        return {"loaded": True, "model_name": "chinese-clip-test", "device": "cpu", "last_error": None}

    def encode_image(self, image_path: Path) -> list[float] | None:
        name = image_path.name.lower()
        if "sunset" in name:
            return _norm([0.0, 0.0, 1.0, 0.0])
        if "portrait" in name:
            return _norm([1.0, 0.0, 0.0, 0.0])
        return _norm([0.0, 1.0, 0.0, 0.0])

    def encode_text(self, text: str) -> list[float] | None:
        if "海边" in text or "日落" in text or "夕阳" in text:
            return _norm([0.0, 0.0, 1.0, 0.0])
        return _norm([0.0, 0.0, 0.0, 1.0])

    def score_taxonomy_prompts(self, image_embedding: list[float], taxonomy_tree: list[dict]) -> dict[str, float]:
        # Dimension 2 high -> sunset landscape
        if image_embedding[2] > 0.8:
            return {"风景/海滨日落": 0.42, "生活/日常随拍": 0.15}
        if image_embedding[0] > 0.8:
            return {"人像/自拍": 0.35, "风景/山水自然": 0.12}
        return {"生活/美食": 0.31, "风景/山水自然": 0.11}


class _FakeOcrEngine:
    def status(self) -> dict:
        return {"loaded": True, "last_error": None}

    def extract_text(self, image_path: Path) -> str | None:
        if "receipt" in image_path.name.lower():
            return "电子发票 订单号 88123 金额 198.00"
        return None


def _save_textured_photo(path: Path, color: tuple[int, int, int], with_exif: bool = True) -> None:
    img = Image.new("RGB", (800, 600), color=(240, 240, 240))
    draw = ImageDraw.Draw(img)
    for x in range(20, 780, 40):
        draw.rectangle([x, 40, x + 20, 560], fill=color)
    if with_exif:
        exif = Image.Exif()
        exif[0x010F] = "TestCam"
        exif[0x0110] = "Pro-1"
        exif[0x0132] = "2026:10:05 15:00:00"
        img.save(path, format="JPEG", exif=exif.tobytes())
    else:
        img.save(path, format="JPEG")


def test_step4_ai_pipeline_faces_clip_ocr_search_and_watchdog(tmp_path: Path) -> None:
    src_dir = tmp_path / "photos"
    src_dir.mkdir()
    data_dir = tmp_path / "data"

    _save_textured_photo(src_dir / "portrait_a.jpg", (180, 90, 90))
    _save_textured_photo(src_dir / "portrait_b.jpg", (190, 100, 90))
    _save_textured_photo(src_dir / "beach_sunset.jpg", (240, 150, 40))
    _save_textured_photo(src_dir / "order_receipt.jpg", (80, 80, 80))

    settings = Settings(data_dir=data_dir, sidecar_token="step4-tok")
    app = create_app(
        custom_settings=settings,
        face_engine=_FakeFaceEngine(settings.faces_dir),  # type: ignore[arg-type]
        clip_engine=_FakeClipEngine(),  # type: ignore[arg-type]
        ocr_engine=_FakeOcrEngine(),  # type: ignore[arg-type]
    )
    headers = {"Authorization": "Bearer step4-tok"}

    with TestClient(app) as client:
        assert client.post("/api/sources", json={"paths": [str(src_dir)]}, headers=headers).status_code == 200
        assert client.post("/api/sources/scan", headers=headers).status_code == 202
        for _ in range(50):
            if not client.get("/api/sources/scan/status", headers=headers).json()["is_scanning"]:
                break
            time.sleep(0.1)

        # Trigger Stage-2 AI analysis
        assert client.post("/api/ai/analyze-pending", headers=headers).status_code == 202
        for _ in range(60):
            st = client.get("/api/ai/status", headers=headers).json()
            if not st["progress"]["is_running"] and st["counts"]["done_stage2"] == 4:
                break
            time.sleep(0.1)

        ai_st = client.get("/api/ai/status", headers=headers).json()
        assert ai_st["counts"]["done_stage2"] == 4
        assert ai_st["counts"]["indexed_vectors"] == 4

        # 1. Verify subject judge classification results
        assets = client.get("/api/assets?triage_status=all", headers=headers).json()["items"]
        by_name = {a["file_name"]: a for a in assets}
        assert by_name["portrait_a.jpg"]["dominant_subject"] == "portrait"
        assert by_name["beach_sunset.jpg"]["dominant_subject"] == "landscape"
        assert by_name["beach_sunset.jpg"]["node_name"] == "海滨日落"
        assert by_name["order_receipt.jpg"]["triage_status"] == "junk_suspected"
        assert by_name["order_receipt.jpg"]["junk_reason"] == "receipt"
        assert "88123" in (by_name["order_receipt.jpg"]["ocr_text"] or "")

        # 2. Verify face clustering + rename + FTS search by person's name + face thumb crop
        people = client.get("/api/people", headers=headers).json()["items"]
        assert len(people) == 1
        assert people[0]["asset_count"] == 2
        pid = people[0]["id"]
        face_id = people[0]["cover_face_id"]
        assert client.get(f"/api/faces/{face_id}/thumb?token=step4-tok").status_code == 200

        assert client.patch(f"/api/people/{pid}", json={"name": "妈妈"}, headers=headers).status_code == 200
        mom_hits = client.post("/api/search", json={"query": "妈妈"}, headers=headers).json()
        assert mom_hits["total"] == 2

        # 3. Verify OCR search + Semantic CLIP vector search
        ocr_hits = client.post("/api/search", json={"query": "88123"}, headers=headers).json()
        assert ocr_hits["total"] == 1
        assert ocr_hits["items"][0]["file_name"] == "order_receipt.jpg"

        vec_hits = client.post("/api/search", json={"query": "海边夕阳"}, headers=headers).json()
        assert vec_hits["total"] >= 1
        assert vec_hits["items"][0]["file_name"] == "beach_sunset.jpg"
        assert vec_hits["items"][0]["semantic_score"] > 0.9

        # 4. Verify VLM config save & secret masking
        assert client.put(
            "/api/ai/vlm-config",
            json={
                "enabled": True,
                "provider": "openai_compat",
                "base_url": "https://api.example.com/v1",
                "model": "gpt-4o-mini",
                "api_key": "sk-secret-1234",
            },
            headers=headers,
        ).status_code == 200
        vlm_get = client.get("/api/ai/vlm-config", headers=headers).json()
        assert vlm_get["enabled"] is True
        assert vlm_get["api_key"] == "***"

        # 5. Verify Watchdog incremental folder monitoring detects newly dropped file
        src_id = client.get("/api/sources", headers=headers).json()[0]["id"]
        assert client.patch(
            f"/api/sources/{src_id}/watch",
            json={"watch_enabled": True},
            headers=headers,
        ).status_code == 200

        _save_textured_photo(src_dir / "watchdog_new_arrival.jpg", (10, 180, 120))
        found_new = False
        for _ in range(50):
            cur_assets = client.get("/api/assets?triage_status=all", headers=headers).json()["items"]
            if any(a["file_name"] == "watchdog_new_arrival.jpg" for a in cur_assets):
                found_new = True
                break
            time.sleep(0.15)
        assert found_new is True


def test_step4_real_rapidocr_engine_smoke(tmp_path: Path) -> None:
    img = Image.new("RGB", (480, 140), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    draw.text((30, 50), "INVOICE 20261005", fill=(0, 0, 0))
    img_path = tmp_path / "ocr_sample.png"
    img.save(img_path, format="PNG")

    ocr = OcrEngine()
    text = ocr.extract_text(img_path)
    assert ocr.status()["loaded"] is True
    assert text is None or isinstance(text, str)
