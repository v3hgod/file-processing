"""RapidOCR text extraction engine for screenshots, receipts, and signs."""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

logger = logging.getLogger(__name__)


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

                self._ocr = RapidOCR()
                self._last_error = None
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("RapidOCR unavailable: %s", exc)
                return False

    def extract_text(self, image_path: Path) -> str | None:
        if not self.ensure_loaded():
            return None
        try:
            with Image.open(image_path) as raw:
                img = ImageOps.exif_transpose(raw)
                if img.mode != "RGB":
                    img = img.convert("RGB")
                img.thumbnail((1280, 1280), Image.Resampling.BILINEAR)
                arr = np.asarray(img, dtype=np.uint8)
            result, _ = self._ocr(arr)
            if not result:
                return None
            lines = [str(item[1]).strip() for item in result if len(item) >= 2 and item[1]]
            joined = " ".join(line for line in lines if line)
            return joined or None
        except Exception as exc:
            self._last_error = str(exc)
            return None
