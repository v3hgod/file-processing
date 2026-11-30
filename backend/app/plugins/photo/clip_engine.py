"""Chinese-CLIP semantic embedding and zero-shot taxonomy classification engine."""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path
from typing import Any

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

import numpy as np
from PIL import Image

from app.plugins.photo.inference_image import inference_image


def _extract_tensor(out: Any) -> Any:
    if hasattr(out, "pooler_output") and out.pooler_output is not None:
        return out.pooler_output
    if hasattr(out, "last_hidden_state") and out.last_hidden_state is not None:
        return out.last_hidden_state[:, 0]
    return out

logger = logging.getLogger(__name__)

DEFAULT_CLIP_MODEL = "OFA-Sys/chinese-clip-vit-base-patch16"

_BUILTIN_PROMPTS: dict[str, str] = {
    "人像/家人": "一家人合影 家庭聚会 亲子家庭照",
    "人像/朋友": "朋友聚会 好友合照 同学聚餐",
    "人像/自拍": "个人自拍照 单人肖像近景特写",
    "人像/多人合影": "多人大合照 团体合影 众人同框聚会或教室会议人群",
    "人像/证件照": "纯色背景证件照 免冠正装标准照",
    "地点/旅行足迹": "旅游景区打卡照 标志性景点 旅游纪念",
    "地点/城市街景": "城市道路 街景 商业区高楼大厦",
    "地点/居家环境": "室内家居环境 客厅沙发 卧室床铺 房间房间日常",
    "地点/工作场所": "室内办公室 会议室 投影仪大屏幕 工位办公桌电脑",
    "风景/山水自然": "户外自然风景 山脉 湖泊 森林草原风光",
    "风景/海滨日落": "海边大海海浪与金色沙滩 海岸线夕阳落日余晖 日落晚霞海景",
    "风景/人文建筑": "古建筑 寺庙 桥梁 特色文化建筑",
    "风景/夜景星空": "城市夜景 灯光璀璨 星空银河",
    "生活/美食": "美味食物 餐桌菜肴 火锅 甜品饮品",
    "生活/宠物": "可爱宠物 猫咪 小狗 动物特写",
    "生活/日常随拍": "日常随手拍 室内穿搭衣物衣服生活物件 生活记录",
    "生活/运动兴趣": "跑步 骑行 健身 游泳 球类运动",
    "生活/截图与票据": "手机电脑屏幕截图 聊天记录 发票订单二维码",
}


class ClipEngine:
    """Lazy-loaded Chinese-CLIP model running on RTX 4060 CUDA when available."""

    def __init__(self, models_dir: Path, model_name: str = DEFAULT_CLIP_MODEL) -> None:
        self._cache_dir = models_dir / "hf"
        self._model_name = model_name
        self._lock = threading.Lock()
        self._model: Any = None
        self._processor: Any = None
        self._device: str = "uninitialized"
        self._last_error: str | None = None
        self._text_cache: dict[str, np.ndarray] = {}

    def status(self) -> dict[str, Any]:
        return {
            "loaded": self._model is not None,
            "model_name": self._model_name,
            "device": self._device,
            "last_error": self._last_error,
            "cache_dir": str(self._cache_dir),
        }

    def ensure_loaded(self) -> bool:
        if self._model is not None:
            return True
        with self._lock:
            if self._model is not None:
                return True
            try:
                import torch
                from transformers import ChineseCLIPModel, ChineseCLIPProcessor

                self._cache_dir.mkdir(parents=True, exist_ok=True)
                device = "cuda" if torch.cuda.is_available() else "cpu"
                processor = ChineseCLIPProcessor.from_pretrained(
                    self._model_name,
                    cache_dir=str(self._cache_dir),
                )
                model = ChineseCLIPModel.from_pretrained(
                    self._model_name,
                    cache_dir=str(self._cache_dir),
                ).to(device)
                model.eval()
                self._processor = processor
                self._model = model
                self._device = device
                self._last_error = None
                return True
            except Exception as exc:
                self._last_error = str(exc)
                logger.warning("Chinese-CLIP unavailable: %s", exc)
                return False

    def encode_image(self, image_path: Path) -> list[float] | None:
        return self.encode_images([image_path])[0]

    def encode_images(self, sources: list[Path | Image.Image]) -> list[list[float] | None]:
        results: list[list[float] | None] = [None] * len(sources)
        if not sources:
            return results
        if not self.ensure_loaded():
            return results
        for offset in range(0, len(sources), 4):
            batch = []
            indices = []
            for index in range(offset, min(offset + 4, len(sources))):
                try:
                    batch.append(inference_image(sources[index], 640))
                    indices.append(index)
                except (OSError, ValueError) as exc:
                    self._last_error = str(exc)
            if not batch:
                continue
            try:
                vectors = self._encode_batch(batch)
            except Exception as exc:
                self._last_error = str(exc)
                vectors = []
            if not vectors and len(batch) > 1:
                for image in batch:
                    try:
                        vectors.append(self._encode_batch([image])[0])
                    except Exception as exc:
                        self._last_error = str(exc)
                        vectors.append(None)
            for index, vector in zip(indices, vectors):
                results[index] = vector
        return results

    def _encode_batch(self, images: list[Image.Image]) -> list[list[float]]:
        import torch

        with self._lock, torch.inference_mode():
            inputs = self._processor(images=images, return_tensors="pt").to(self._device)
            feats = _extract_tensor(self._model.get_image_features(**inputs))
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp_min(1e-12)
            return feats.detach().cpu().float().tolist()

    def encode_text(self, text: str) -> list[float] | None:
        cleaned = text.strip()
        if not cleaned:
            return None
        if cleaned in self._text_cache:
            return [float(v) for v in self._text_cache[cleaned]]
        if not self.ensure_loaded():
            return None
        try:
            import torch

            with self._lock, torch.inference_mode():
                inputs = self._processor(text=[cleaned], padding=True, return_tensors="pt").to(self._device)
                raw_feats = self._model.get_text_features(**inputs)
                feats = _extract_tensor(raw_feats)
                feats = feats / feats.norm(dim=-1, keepdim=True).clamp_min(1e-12)
                vec = feats[0].detach().cpu().numpy().astype(np.float32)
            self._text_cache[cleaned] = vec
            return [float(v) for v in vec]
        except Exception as exc:
            self._last_error = str(exc)
            return None

    def score_taxonomy_prompts(
        self,
        image_embedding: list[float],
        taxonomy_tree: list[dict[str, Any]],
    ) -> dict[str, float]:
        """Compute cosine similarities between an image vector and active taxonomy subcategories."""
        if not self.ensure_loaded():
            return {}

        prompts_map: dict[str, str] = {}
        for root in taxonomy_tree:
            for cat in root.get("children", []):
                cat_name = cat["name"]
                for sub in cat.get("children", []):
                    key = f"{cat_name}/{sub['name']}"
                    prompts_map[key] = _BUILTIN_PROMPTS.get(
                        key, f"一张关于{cat_name}和{sub['name']}的照片"
                    )

        if not prompts_map:
            prompts_map = dict(_BUILTIN_PROMPTS)

        img_vec = np.asarray(image_embedding, dtype=np.float32)
        scores: dict[str, float] = {}
        for key, prompt_text in prompts_map.items():
            txt_vec_list = self.encode_text(prompt_text)
            if txt_vec_list is None:
                continue
            txt_vec = np.asarray(txt_vec_list, dtype=np.float32)
            if txt_vec.shape == img_vec.shape:
                scores[key] = round(float(np.dot(img_vec, txt_vec)), 4)
        return scores
