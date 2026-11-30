"""Mainstream Vision LLM adapters (OpenAI-compat, Anthropic Claude, local Ollama) with presets and prompt tuning."""

from __future__ import annotations

import base64
import io
import json
import re
import time
from pathlib import Path
from typing import Any

import httpx
from urllib.parse import urlsplit
from PIL import Image, ImageOps

DEFAULT_VLM_SYSTEM_PROMPT = (
    "你是参照苹果官网审美与苹果相册（Apple Photos）、夸克智能图库标准打造的私人影像视觉归档专家。"
    "你擅长精准区分人像特写/多人合影、地级市地标/城市街景、自然风光与生活随拍（如美食、宠物、露营、登山、聚餐、婚礼、生日、毕业），"
    "严格识别手机截屏、聊天记录、收付款/快递凭证、表情包与严重糊片等杂图，不误杀任何值得珍藏的人像、合影与旅拍大片。"
)

DEFAULT_VLM_PROMPT_TEMPLATE = (
    "请精准分析这张照片的主体、场景、地级市地标与保存价值，严格只返回单个合法 JSON 对象（严禁 Markdown 代码块或任何多余解释）：\n"
    "{\n"
    '  "category": "只能从 人像 / 地点 / 风景 / 生活 中择一",\n'
    '  "subcategory": "2到6字简洁中文子类（优先复用候选目录；地点类务必精确到地级市名称如 南京市 / 杭州市；高频主题如 聚餐 / 露营 / 婚礼 / 生日 / 毕业 / 宠物 / 海滨 可直接命名）",\n'
    '  "scene_tag": "2到4字精炼命名词（供按规则批量重命名直接拼接，如 总统府风光 / 西湖日落 / 双人合影 / 微信账单）",\n'
    '  "tags": ["2到5个中文高辨识度标签，可包含：风景、景观、露营、登山徒步、聚餐、婚礼、生日、毕业、食物、动物、自拍、夜景、海滨、建筑、截图"],\n'
    '  "is_junk": false,\n'
    '  "reason": "不超过25字的简洁中文理由"\n'
    "}\n"
    "判定铁律：\n"
    "1. 主体优先：含清晰正脸/自拍/合照（含戴口罩特写与远景团体照）优先归「人像」，事件词记入 tags；城市地标/旅行街景归「地点」并尽量标注对应地级市；自然山水/海滨/日落/建筑风光归「风景」。\n"
    "2. 杂图预审从严去伪：仅当图片属于“无长期收藏价值的手机系统截屏、聊天窗、外卖/打车订单二维码、表情包贴纸或严重失焦废片”时置 is_junk=true 并归「生活/截图与票据」；人像、美食、风景、合影一律 is_junk=false。\n"
    "3. 已有分类路径参考：{candidates}。"
)

MAINSTREAM_AI_PRESETS: list[dict[str, Any]] = [
    {
        "id": "qwen",
        "name": "通义千问视觉",
        "vendor": "阿里云百炼",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "default_model": "qwen-vl-plus-latest",
        "models": [
            {"id": "qwen-vl-plus-latest", "label": "Qwen-VL-Plus（性价比推荐）"},
            {"id": "qwen-vl-max-latest", "label": "Qwen-VL-Max（旗舰高精度）"},
            {"id": "qwen2.5-vl-72b-instruct", "label": "Qwen2.5-VL-72B（开源旗舰）"},
            {"id": "qwen2.5-vl-7b-instruct", "label": "Qwen2.5-VL-7B（轻量快速）"},
        ],
        "key_placeholder": "输入阿里云百炼 API Key（sk-...）",
        "key_hint": "前往阿里云百炼控制台获取 DashScope API Key",
        "needs_key": True,
    },
    {
        "id": "zhipu",
        "name": "智谱清言 GLM-4V",
        "vendor": "智谱 AI",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://open.bigmodel.cn/api/paas/v4",
        "default_model": "glm-4v-flash",
        "models": [
            {"id": "glm-4v-flash", "label": "GLM-4V-Flash（高速/免费额度友好）"},
            {"id": "glm-4v-plus-0111", "label": "GLM-4V-Plus（高精度视觉）"},
        ],
        "key_placeholder": "输入智谱 AI 开放平台 API Key",
        "key_hint": "支持 GLM-4V-Flash 免费视觉模型",
        "needs_key": True,
    },
    {
        "id": "doubao",
        "name": "豆包视觉模型",
        "vendor": "火山引擎方舟",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "default_model": "doubao-1-5-vision-pro-32k-250115",
        "models": [
            {"id": "doubao-1-5-vision-pro-32k-250115", "label": "豆包 1.5 Vision Pro"},
            {"id": "doubao-vision-lite-32k", "label": "豆包 Vision Lite（若用自定义接入点请填 Endpoint ID）"},
        ],
        "key_placeholder": "输入火山方舟 API Key",
        "key_hint": "支持填写官方模型名或火山方舟接入点 ID（ep-...）",
        "needs_key": True,
    },
    {
        "id": "siliconflow",
        "name": "硅基流动 SiliconFlow",
        "vendor": "国内聚合镜像",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://api.siliconflow.cn/v1",
        "default_model": "Qwen/Qwen2.5-VL-7B-Instruct",
        "models": [
            {"id": "Qwen/Qwen2.5-VL-7B-Instruct", "label": "Qwen2.5-VL-7B（低成本高速）"},
            {"id": "Qwen/Qwen2.5-VL-72B-Instruct", "label": "Qwen2.5-VL-72B（高精度）"},
            {"id": "Pro/Qwen/Qwen2-VL-7B-Instruct", "label": "Pro/Qwen2-VL-7B"},
        ],
        "key_placeholder": "输入硅基流动 API Key（sk-...）",
        "key_hint": "一个 Key 可调用通义、GLM 等多种开源视觉大模型",
        "needs_key": True,
    },
    {
        "id": "moonshot",
        "name": "Kimi 视觉模型",
        "vendor": "月之暗面",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://api.moonshot.cn/v1",
        "default_model": "moonshot-v1-8k-vision-preview",
        "models": [
            {"id": "moonshot-v1-8k-vision-preview", "label": "Moonshot Vision 8K"},
            {"id": "moonshot-v1-32k-vision-preview", "label": "Moonshot Vision 32K"},
        ],
        "key_placeholder": "输入 Moonshot API Key（sk-...）",
        "key_hint": "月之暗面开放平台标准 API Key",
        "needs_key": True,
    },
    {
        "id": "minimax",
        "name": "MiniMax M 系列",
        "vendor": "MiniMax 开放平台",
        "region": "国内高速",
        "protocol": "openai_compat",
        "default_base_url": "https://api.minimaxi.com/v1",
        "default_model": "MiniMax-M3.1-Flash",
        "models": [
            {"id": "MiniMax-M3.1-Flash", "label": "MiniMax-M3.1-Flash（M3多模态高速推荐）"},
            {"id": "MiniMax-M3", "label": "MiniMax-M3（M3多模态旗舰）"},
            {"id": "MiniMax-M2.7", "label": "MiniMax-M2.7（M2.7推理旗舰）"},
            {"id": "MiniMax-M2.5", "label": "MiniMax-M2.5（M2.5高效推理）"},
            {"id": "MiniMax-M2.1", "label": "MiniMax-M2.1"},
            {"id": "MiniMax-M2", "label": "MiniMax-M2"},
        ],
        "key_placeholder": "输入 MiniMax 开放平台 API Key",
        "key_hint": "支持国内版 api.minimaxi.com/v1；若使用海外版 Key 可在高级设置将地址改为 https://api.minimax.io/v1",
        "needs_key": True,
    },
    {
        "id": "openai",
        "name": "OpenAI GPT-4o",
        "vendor": "OpenAI",
        "region": "海外接口",
        "protocol": "openai_compat",
        "default_base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "models": [
            {"id": "gpt-4o-mini", "label": "GPT-4o mini（快速低耗推荐）"},
            {"id": "gpt-4o", "label": "GPT-4o（旗舰识别）"},
            {"id": "gpt-4.1-mini", "label": "GPT-4.1 mini"},
        ],
        "key_placeholder": "输入 OpenAI API Key（sk-...）",
        "key_hint": "支持官方或国内中转 Base URL（在高级设置修改地址）",
        "needs_key": True,
    },
    {
        "id": "gemini",
        "name": "Google Gemini",
        "vendor": "Google AI",
        "region": "海外接口",
        "protocol": "openai_compat",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "default_model": "gemini-2.5-flash",
        "models": [
            {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash（均衡推荐）"},
            {"id": "gemini-2.0-flash", "label": "Gemini 2.0 Flash"},
        ],
        "key_placeholder": "输入 Gemini API Key（AIza...）",
        "key_hint": "通过 Gemini OpenAI 兼容接口直接调用",
        "needs_key": True,
    },
    {
        "id": "claude",
        "name": "Anthropic Claude",
        "vendor": "Anthropic",
        "region": "海外接口",
        "protocol": "anthropic",
        "default_base_url": "https://api.anthropic.com",
        "default_model": "claude-3-5-haiku-latest",
        "models": [
            {"id": "claude-3-5-haiku-latest", "label": "Claude 3.5 Haiku（快速经济）"},
            {"id": "claude-3-7-sonnet-latest", "label": "Claude 3.7 Sonnet（旗舰理解）"},
        ],
        "key_placeholder": "输入 Anthropic API Key（sk-ant-...）",
        "key_hint": "原生 Anthropic Messages 多模态接口",
        "needs_key": True,
    },
    {
        "id": "ollama",
        "name": "本地 Ollama",
        "vendor": "本机离线运行",
        "region": "无需 Key",
        "protocol": "ollama",
        "default_base_url": "http://127.0.0.1:11434",
        "default_model": "qwen2.5vl:7b",
        "models": [
            {"id": "qwen2.5vl:7b", "label": "qwen2.5vl:7b（中文最强离线推荐）"},
            {"id": "qwen2.5vl:3b", "label": "qwen2.5vl:3b（轻薄本/低显存推荐）"},
            {"id": "minicpm-v:latest", "label": "minicpm-v（端侧高清图文识别）"},
            {"id": "llama3.2-vision:11b", "label": "llama3.2-vision:11b"},
        ],
        "key_placeholder": "本地运行无需 API Key（可直接一键测试）",
        "key_hint": "需本机已启动 Ollama 并拉取对应视觉模型",
        "needs_key": False,
    },
    {
        "id": "custom",
        "name": "自定义兼容接口",
        "vendor": "OneAPI / vLLM",
        "region": "自定义端口",
        "protocol": "openai_compat",
        "default_base_url": "http://127.0.0.1:1234/v1",
        "default_model": "qwen2.5-vl",
        "models": [
            {"id": "qwen2.5-vl", "label": "自定义模型 ID（可展开高级设置修改）"},
        ],
        "key_placeholder": "输入兼容接口 API Key（本地部署如 LM Studio 可留空）",
        "key_hint": "支持任何 OpenAI /v1/chat/completions 规范的服务",
        "needs_key": False,
    },
]


def _encode_image_b64(image_path: Path, max_edge: int = 768) -> str:
    with Image.open(image_path) as raw:
        img = ImageOps.exif_transpose(raw)
        if img.mode != "RGB":
            img = img.convert("RGB")
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=82)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    text = (raw_text or "").strip()
    if not text:
        return None
    # Strip markdown ```json ... ``` wrappers cleanly
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{[\s\S]*\}", text)
    if match:
        try:
            obj = json.loads(match.group(0))
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            return None
    return None


def build_classification_prompt(
    candidate_categories: list[str],
    custom_prompt: str = "",
) -> str:
    tpl = (custom_prompt or "").strip() or DEFAULT_VLM_PROMPT_TEMPLATE
    candidates_str = ", ".join(candidate_categories[:28]) or "人像/朋友, 地点/旅行足迹, 风景/山水自然, 生活/日常随拍"
    if "{candidates}" in tpl:
        return tpl.replace("{candidates}", candidates_str)
    return f"{tpl}\n\n可选参考分类路径：{candidates_str}。请严格返回单个合法 JSON 对象。"


def _translate_http_error(exc: Exception) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        body_snippet = ""
        try:
            body_snippet = exc.response.text[:160]
        except Exception:
            pass
        if code in {401, 403}:
            return f"鉴权失败（HTTP {code}）：请核对 API Key 是否正确或账号是否开通该模型权限"
        if code == 404:
            return f"地址或模型名称不存在（HTTP 404）：请确认接口地址（Base URL）与模型名称拼写。详情：{body_snippet}"
        if code == 429:
            return "请求被限流或账号额度不足（HTTP 429），请稍后重试或检查账户余额"
        return f"接口返回异常（HTTP {code}）：{body_snippet or str(exc)}"
    if isinstance(exc, (httpx.ConnectError, httpx.TimeoutException)):
        return "无法连接到模型服务或超时，请检查本机网络、代理或本地 Ollama 是否已启动"
    return f"调用失败：{exc}"


def _send_multimodal_request(
    *,
    provider: str,
    base_url: str,
    model: str,
    api_key: str,
    prompt: str,
    b64_img: str | None,
    timeout: float,
    expect_json: bool = True,
) -> str:
    clean_base = base_url.rstrip("/")

    if provider == "ollama":
        msg: dict[str, Any] = {"role": "user", "content": prompt}
        if b64_img:
            msg["images"] = [b64_img]
        payload: dict[str, Any] = {
            "model": model,
            "stream": False,
            "messages": [
                {"role": "system", "content": DEFAULT_VLM_SYSTEM_PROMPT},
                msg,
            ],
        }
        if expect_json:
            payload["format"] = "json"
        resp = httpx.post(f"{clean_base}/api/chat", json=payload, timeout=timeout)
        resp.raise_for_status()
        return str(resp.json().get("message", {}).get("content") or "")

    if provider == "anthropic":
        anth_base = clean_base[:-3] if clean_base.endswith("/v1") else clean_base
        headers = {
            "Content-Type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
        content_blocks: list[dict[str, Any]] = []
        if b64_img:
            content_blocks.append(
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": "image/jpeg", "data": b64_img},
                }
            )
        content_blocks.append({"type": "text", "text": prompt})
        resp = httpx.post(
            f"{anth_base}/v1/messages",
            headers=headers,
            json={
                "model": model,
                "max_tokens": 512,
                "system": DEFAULT_VLM_SYSTEM_PROMPT,
                "messages": [{"role": "user", "content": content_blocks}],
            },
            timeout=timeout,
        )
        resp.raise_for_status()
        blocks = resp.json().get("content", [])
        return "".join(str(b.get("text", "")) for b in blocks if isinstance(b, dict))

    # Standard OpenAI-compatible (/chat/completions)
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    if b64_img:
        user_content: Any = [
            {"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64_img}"}},
        ]
    else:
        user_content = prompt

    req_body: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": DEFAULT_VLM_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
    }
    if expect_json:
        req_body["response_format"] = {"type": "json_object"}

    chat_url = clean_base if clean_base.endswith("/chat/completions") else f"{clean_base}/chat/completions"
    resp = httpx.post(chat_url, headers=headers, json=req_body, timeout=timeout)
    if resp.status_code == 400 and expect_json:
        # Some compatible gateways reject response_format; retry once cleanly without it
        req_body.pop("response_format", None)
        resp = httpx.post(chat_url, headers=headers, json=req_body, timeout=timeout)
    resp.raise_for_status()
    choices = resp.json().get("choices", [])
    return str(choices[0]["message"]["content"]) if choices else ""


def test_vlm_connection(vlm_config: dict[str, Any]) -> dict[str, Any]:
    """Perform a live tiny probe against the configured AI endpoint and report Chinese diagnostics."""
    provider = str(vlm_config.get("provider") or "ollama")
    base_url = str(vlm_config.get("base_url") or "http://127.0.0.1:11434").strip()
    model = str(vlm_config.get("model") or "qwen2.5vl:7b").strip()
    api_key = str(vlm_config.get("api_key") or "").strip()

    if not base_url or not model:
        return {"ok": False, "latency_ms": 0, "message": "请填写完整的接口地址和模型名称"}

    started = time.perf_counter()
    try:
        reply = _send_multimodal_request(
            provider=provider,
            base_url=base_url,
            model=model,
            api_key=api_key,
            prompt="连通性测试：请简短回复“连接正常”两个字。",
            b64_img=None,
            timeout=15.0,
            expect_json=False,
        )
        latency_ms = int((time.perf_counter() - started) * 1000)
        return {
            "ok": True,
            "latency_ms": latency_ms,
            "reply": reply.strip()[:120],
            "message": f"接入成功！模型 {model} 响应正常（耗时 {latency_ms} ms）",
        }
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "reply": "",
            "message": _translate_http_error(exc),
        }


def is_local_vlm_url(base_url: str) -> bool:
    try:
        endpoint = urlsplit(base_url)
        return endpoint.scheme in {"http", "https"} and endpoint.hostname in {"localhost", "127.0.0.1", "::1"}
    except ValueError:
        return False


def refine_with_vlm(
    *,
    image_path: Path,
    vlm_config: dict[str, Any] | None,
    candidate_categories: list[str],
) -> dict[str, Any] | None:
    """Optionally call mainstream VLM (OpenAI-compat / Claude / Ollama) for photo understanding."""
    if not vlm_config or not vlm_config.get("enabled"):
        return None

    provider = str(vlm_config.get("provider") or "ollama")
    base_url = str(vlm_config.get("base_url") or "http://127.0.0.1:11434").rstrip("/")
    if not is_local_vlm_url(base_url) and vlm_config.get("allow_cloud") is not True:
        return None
    model = str(vlm_config.get("model") or "qwen2.5vl:7b")
    api_key = str(vlm_config.get("api_key") or "")
    timeout = float(vlm_config.get("timeout_sec") or 24.0)
    custom_prompt = str(vlm_config.get("custom_prompt") or "")

    b64_img = _encode_image_b64(image_path)
    prompt = build_classification_prompt(candidate_categories, custom_prompt=custom_prompt)

    try:
        content = _send_multimodal_request(
            provider=provider,
            base_url=base_url,
            model=model,
            api_key=api_key,
            prompt=prompt,
            b64_img=b64_img,
            timeout=timeout,
            expect_json=True,
        )
        parsed = _extract_json_object(content)
        if isinstance(parsed, dict) and parsed.get("category"):
            return parsed
    except Exception:
        return None
    return None
