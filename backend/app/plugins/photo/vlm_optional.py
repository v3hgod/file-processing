"""Optional local Ollama or OpenAI-compatible Vision LLM refinement adapter."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageOps


def _encode_image_b64(image_path: Path, max_edge: int = 768) -> str:
    with Image.open(image_path) as raw:
        img = ImageOps.exif_transpose(raw)
        if img.mode != "RGB":
            img = img.convert("RGB")
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=80)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def refine_with_vlm(
    *,
    image_path: Path,
    vlm_config: dict[str, Any] | None,
    candidate_categories: list[str],
) -> dict[str, Any] | None:
    """Optionally call Ollama or OpenAI-compatible VLM for complex photo understanding."""
    if not vlm_config or not vlm_config.get("enabled"):
        return None

    provider = str(vlm_config.get("provider") or "ollama")
    base_url = str(vlm_config.get("base_url") or "http://127.0.0.1:11434").rstrip("/")
    model = str(vlm_config.get("model") or "qwen2.5vl:7b")
    api_key = str(vlm_config.get("api_key") or "")
    timeout = float(vlm_config.get("timeout_sec") or 20.0)

    b64_img = _encode_image_b64(image_path)
    prompt = (
        "请分析这张照片并严格返回 JSON（不要 Markdown 代码块）："
        '{"category":"一级大类","subcategory":"二级小类","tags":["标签1","标签2"],"reason":"简短中文理由"}。'
        f"可选分类路径参考：{', '.join(candidate_categories[:20])}。"
    )

    try:
        if provider == "ollama":
            resp = httpx.post(
                f"{base_url}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "format": "json",
                    "messages": [{"role": "user", "content": prompt, "images": [b64_img]}],
                },
                timeout=timeout,
            )
            resp.raise_for_status()
            content = resp.json().get("message", {}).get("content", "")
        else:
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            resp = httpx.post(
                f"{base_url}/chat/completions",
                headers=headers,
                json={
                    "model": model,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": prompt},
                                {
                                    "type": "image_url",
                                    "image_url": {"url": f"data:image/jpeg;base64,{b64_img}"},
                                },
                            ],
                        }
                    ],
                },
                timeout=timeout,
            )
            resp.raise_for_status()
            choices = resp.json().get("choices", [])
            content = choices[0]["message"]["content"] if choices else ""

        parsed = json.loads(content)
        if isinstance(parsed, dict) and parsed.get("category"):
            return parsed
    except Exception:
        return None
    return None
