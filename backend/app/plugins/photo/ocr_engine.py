"""RapidOCR text extraction engine for screenshots, receipts, and signs."""

from __future__ import annotations

import logging
import math
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from app.plugins.photo.inference_image import inference_image

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class OcrLine:
    text: str
    quad: list[tuple[float, float]]
    confidence: float | None


@dataclass(frozen=True, slots=True)
class OcrResult:
    text: str | None
    lines: list[OcrLine]


class OcrEngine:
    """Lazy-loaded RapidOCR wrapper supporting Chinese & English text extraction."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ocr: Any = None
        self._last_error: str | None = None

    def status(self) -> dict[str, Any]:
        return {"loaded": self._ocr is not None, "last_error": self._last_error}

    def ensure_loaded(self) -> bool:
        if self._ocr is not None:
            return True
        with self._lock:
            if self._ocr is not None:
                return True
            try:
                from rapidocr_onnxruntime import RapidOCR

                self._ocr = RapidOCR(intra_op_num_threads=min(2, os.cpu_count() or 1), inter_op_num_threads=1)
                self._last_error = None
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("RapidOCR unavailable: %s", exc)
                return False

    def extract_text(self, image_path: Path) -> str | None:
        try:
            return self.recognize(image_path).text
        except Exception as exc:
            self._last_error = str(exc)
            return None

    def recognize(self, source: Path | Image.Image) -> OcrResult:
        if not self.ensure_loaded():
            raise RuntimeError(self._last_error or "OCR 模型不可用")
        try:
            image = inference_image(source, 1280)
            width, height = image.size
            arr = np.asarray(image, dtype=np.uint8)
            with self._lock:
                result, _ = self._ocr(arr)
            text_parts = []
            lines = []
            for item in result or []:
                text = str(item[1]).strip() if len(item) >= 2 and item[1] else ""
                if not text:
                    continue
                text_parts.append(text)
                points = [(float(x) / width, float(y) / height) for x, y in item[0]]
                if len(points) != 4 or not all(math.isfinite(v) for point in points for v in point):
                    continue
                quad = [(min(1.0, max(0.0, x)), min(1.0, max(0.0, y))) for x, y in points]
                confidence = float(item[2]) if len(item) >= 3 else None
                if confidence is not None and not math.isfinite(confidence):
                    confidence = None
                lines.append(OcrLine(text=text, quad=quad, confidence=confidence))
            self._last_error = None
            return OcrResult(" ".join(text_parts) or None, lines)
        except Exception as exc:
            self._last_error = str(exc)
            raise
