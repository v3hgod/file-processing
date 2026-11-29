"""Offline GPS reverse geocoding (Chinese province/city priority + global fallback)."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

from app.config.settings import APP_ROOT

try:
    import reverse_geocode as _rg
except ImportError:
    _rg = None

_GLOBAL_COUNTRY_ZH: dict[str, str] = {
    "Japan": "日本",
    "South Korea": "韩国",
    "Thailand": "泰国",
    "Singapore": "新加坡",
    "Malaysia": "马来西亚",
    "Vietnam": "越南",
    "Indonesia": "印度尼西亚",
    "United States": "美国",
    "United Kingdom": "英国",
    "France": "法国",
    "Germany": "德国",
    "Italy": "意大利",
    "Spain": "西班牙",
    "Switzerland": "瑞士",
    "Australia": "澳大利亚",
    "New Zealand": "新西兰",
    "Canada": "加拿大",
    "China": "中国",
}

_GLOBAL_CITY_ZH: dict[str, str] = {
    "Tokyo": "东京",
    "Osaka": "大阪",
    "Kyoto": "京都",
    "Sapporo": "札幌",
    "Seoul": "首尔",
    "Busan": "釜山",
    "Jeju": "济州",
    "Bangkok": "曼谷",
    "Chiang Mai": "清迈",
    "Phuket": "普吉",
    "Singapore": "新加坡",
    "Kuala Lumpur": "吉隆坡",
    "London": "伦敦",
    "Paris": "巴黎",
    "Rome": "罗马",
    "Milan": "米兰",
    "Zurich": "苏黎世",
    "New York": "纽约",
    "Los Angeles": "洛杉矶",
    "San Francisco": "旧金山",
    "Sydney": "悉尼",
    "Melbourne": "墨尔本",
    "Toronto": "多伦多",
    "Vancouver": "温哥华",
}


@dataclass(frozen=True, slots=True)
class GeoLocation:
    country: str
    province: str | None
    city: str
    distance_km: float


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in kilometers between two WGS84 coordinates."""
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


@lru_cache(maxsize=1)
def _load_china_cities() -> list[dict[str, Any]]:
    path = APP_ROOT / "config" / "china_cities.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _is_rough_china_bbox(lat: float, lon: float) -> bool:
    return 18.0 <= lat <= 54.0 and 73.0 <= lon <= 135.5


def resolve_gps_offline(lat: float, lon: float) -> GeoLocation | None:
    """Resolve WGS84 (lat, lon) into structured offline location completely locally."""
    if not (-90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
        return None

    china_cities = _load_china_cities()
    best_city: dict[str, Any] | None = None
    best_dist = float("inf")

    if _is_rough_china_bbox(lat, lon):
        for entry in china_cities:
            dist = haversine_km(lat, lon, float(entry["lat"]), float(entry["lon"]))
            if dist < best_dist:
                best_dist = dist
                best_city = entry
        if best_city is not None and best_dist <= 160.0:
            return GeoLocation(
                country=best_city["country"],
                province=best_city["province"],
                city=best_city["city"],
                distance_km=round(best_dist, 2),
            )

    if _rg is not None:
        try:
            res = _rg.get((lat, lon))
            country_en = str(res.get("country") or "")
            city_en = str(res.get("city") or "")
            state_en = str(res.get("state") or "") or None
            if country_en or city_en:
                return GeoLocation(
                    country=_GLOBAL_COUNTRY_ZH.get(country_en, country_en or "未知国家"),
                    province=state_en,
                    city=_GLOBAL_CITY_ZH.get(city_en, city_en or "未知城市"),
                    distance_km=0.0,
                )
        except Exception:
            pass

    if best_city is not None and best_dist <= 320.0:
        return GeoLocation(
            country=best_city["country"],
            province=best_city["province"],
            city=best_city["city"],
            distance_km=round(best_dist, 2),
        )

    return None
