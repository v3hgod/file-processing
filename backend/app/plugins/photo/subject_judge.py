"""Dominant-subject conflict resolver balancing portraits, locations, landscapes, and life."""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

from app.config.settings import APP_ROOT
from app.plugins.base import (
    DominantSubject,
    FaceDetectionResult,
    FastMetadataResult,
    TagCandidate,
    TriageDisposition,
)


@dataclass(slots=True)
class SubjectDecision:
    dominant_subject: DominantSubject
    suggested_node_path: tuple[str, ...]
    reason: str
    confidence: float
    tags: list[TagCandidate]
    is_receipt_junk: bool = False


@lru_cache(maxsize=1)
def _load_default_rules() -> dict[str, Any]:
    seed = json.loads((APP_ROOT / "config" / "taxonomy_default.json").read_text(encoding="utf-8"))
    return seed


def receipt_keyword(text: str | None) -> str | None:
    keywords = _load_default_rules().get("junk_triage_rules", {}).get("receipt_ocr_keywords", [])
    return next((str(word) for word in keywords if text and str(word) in text), None)


def resolve_dominant_subject(
    *,
    fast_meta: FastMetadataResult,
    faces: list[FaceDetectionResult],
    clip_scores: dict[str, float],
    ocr_text: str | None,
    matched_people_labels: list[str] | None = None,
    rules_override: dict[str, Any] | None = None,
) -> SubjectDecision:
    """Resolve physical folder destination via subject-weight rules while keeping all search tags."""
    defaults = _load_default_rules()
    conflict_cfg = rules_override or defaults.get("conflict_resolution", {})

    portrait_min_area = float(conflict_cfg.get("portrait_min_area_ratio", 0.045))
    portrait_min_det = float(conflict_cfg.get("portrait_min_det_score", 0.65))
    landscape_max_face = float(conflict_cfg.get("landscape_max_face_area_ratio", 0.025))

    tags: list[TagCandidate] = []
    camera = fast_meta.detail_fields.get("camera_model")
    if camera:
        tags.append(TagCandidate(dimension="system", value=camera, source="exif"))

    province = fast_meta.detail_fields.get("province")
    city = fast_meta.detail_fields.get("city")
    if province:
        tags.append(TagCandidate(dimension="location", value=str(province), source="exif"))
    if city:
        tags.append(TagCandidate(dimension="location", value=str(city), source="exif"))

    if matched_people_labels:
        for label in matched_people_labels:
            if label and not label.startswith("未命名人物"):
                tags.append(TagCandidate(dimension="portrait", value=label, source="face"))

    # Determine overall visual winner before adding secondary cross-dimension CLIP tags
    overall_best_key, overall_best_score = max(
        clip_scores.items(), key=lambda kv: float(kv[1]), default=("", 0.0)
    )
    overall_best_score = float(overall_best_score)
    indoor_or_doc_keys = {
        "地点/工作场所",
        "地点/居家环境",
        "生活/截图与票据",
        "生活/美食",
        "生活/日常随拍",
        "人像/证件照",
    }

    # Add top semantic tags across landscape / life dimensions ONLY when competitively relevant
    # (prevents bright indoor windows/screens from picking up false "海滨日落" tags)
    best_landscape_sub, best_landscape_score = _best_subcategory(
        clip_scores,
        ("风景",),
        default_sub="山水自然",
    )
    best_life_sub, best_life_score = _best_subcategory(
        clip_scores,
        ("生活",),
        default_sub="日常随拍",
    )
    best_location_sub, best_location_score = _best_subcategory(
        clip_scores,
        ("地点",),
        default_sub="旅行足迹",
    )
    best_portrait_sub, best_portrait_score = _best_subcategory(
        clip_scores,
        ("人像",),
        default_sub="自拍",
    )

    is_junk_pre = fast_meta.triage_disposition == TriageDisposition.JUNK_SUSPECTED
    if (
        not is_junk_pre
        and best_landscape_score >= 0.27
        and best_landscape_score >= overall_best_score - 0.02
        and not (
            overall_best_key in indoor_or_doc_keys
            and best_landscape_score < overall_best_score
            and best_landscape_score < 0.36
        )
    ):
        tags.append(
            TagCandidate(
                dimension="landscape",
                value=best_landscape_sub,
                confidence=round(best_landscape_score, 3),
                source="clip",
            )
        )
    if (
        not is_junk_pre
        and best_life_score >= 0.25
        and best_life_score >= overall_best_score - 0.03
    ):
        tags.append(
            TagCandidate(
                dimension="life",
                value=best_life_sub,
                confidence=round(best_life_score, 3),
                source="clip",
            )
        )

    # 1. Pre-triage junk & OCR receipt/order detection
    ocr_hit_kw = receipt_keyword(ocr_text)
    if fast_meta.triage_disposition == TriageDisposition.JUNK_SUSPECTED:
        if fast_meta.junk_reason:
            tags.append(TagCandidate(dimension="life", value=fast_meta.junk_reason, source="rule"))
        return SubjectDecision(
            dominant_subject=DominantSubject.JUNK,
            suggested_node_path=("照片", "生活", "截图与票据"),
            reason=f"命中杂图预分流规则：{fast_meta.junk_reason or '待清理'}",
            confidence=0.86,
            tags=tags,
        )

    if ocr_hit_kw and not faces:
        tags.append(TagCandidate(dimension="life", value="票据截图", source="ocr"))
        return SubjectDecision(
            dominant_subject=DominantSubject.LIFE,
            suggested_node_path=("照片", "生活", "截图与票据"),
            reason=f"OCR 识别到票据/订单关键词「{ocr_hit_kw}」",
            confidence=0.84,
            tags=tags,
            is_receipt_junk=True,
        )

    # 2. Dominant portrait check (clear face area ratio, group total area, or masked close-up portrait CLIP)
    valid_faces = [f for f in faces if f.det_score >= portrait_min_det]
    max_face_area = max((f.area_ratio for f in valid_faces), default=0.0)
    total_face_area = sum(f.area_ratio for f in valid_faces)
    has_clip_portrait = best_portrait_score >= 0.24 and best_portrait_score > max(
        best_landscape_score, best_location_score, best_life_score
    )

    if (
        valid_faces
        and (
            max_face_area >= 0.032
            or total_face_area >= 0.045
            or (len(valid_faces) >= 2 and total_face_area >= 0.024)
            or (best_portrait_score > max(best_landscape_score, best_location_score) + 0.04)
        )
    ) or has_clip_portrait:
        tags.append(TagCandidate(dimension="portrait", value="人像", source="face" if valid_faces else "clip"))
        if len(valid_faces) >= 3:
            sub = "多人合影"
        elif (len(valid_faces) == 1 and max_face_area >= 0.14) or best_portrait_sub == "自拍":
            sub = "自拍"
        elif best_portrait_score >= 0.22:
            sub = best_portrait_sub
        else:
            sub = "多人合影" if len(valid_faces) >= 2 else "自拍"
        tags.append(TagCandidate(dimension="portrait", value=sub, source="clip" if not valid_faces else "face"))

        loc_note = f"（拍摄地：{city or province}）" if (city or province) else ""
        reason_text = (
            f"检测到 {len(valid_faces)} 张清晰人脸，主脸占比 {max_face_area:.1%}{loc_note}"
            if valid_faces
            else f"语义识别以「{sub}」人像主体为主{loc_note}"
        )
        return SubjectDecision(
            dominant_subject=DominantSubject.PORTRAIT,
            suggested_node_path=("照片", "人像", sub),
            reason=reason_text,
            confidence=round(min(0.96, 0.72 + max(max_face_area, best_portrait_score * 0.4)), 3),
            tags=tags,
        )

    # 3. Dominant landscape check (no major face, high scenic CLIP score)
    if max_face_area < landscape_max_face and (
        best_landscape_score >= best_life_score + 0.02
        and best_landscape_score >= best_location_score - 0.02
        and best_landscape_score >= 0.20
    ):
        loc_note = f"（拍摄地：{city or province}）" if (city or province) else ""
        return SubjectDecision(
            dominant_subject=DominantSubject.LANDSCAPE,
            suggested_node_path=("照片", "风景", best_landscape_sub),
            reason=f"语义识别以「{best_landscape_sub}」自然风光为主体{loc_note}",
            confidence=round(min(0.95, 0.55 + best_landscape_score), 3),
            tags=tags,
        )

    # 4. Dominant location/city check (prefecture-level city first: 地级市导向)
    if (
        city
        or province
        or (best_location_score >= 0.23 and best_location_score >= best_life_score)
    ):
        prefecture_city = city or province
        sub = prefecture_city if prefecture_city else (best_location_sub if best_location_score >= 0.23 else "旅行足迹")
        place_desc = f"{province or ''} {city or ''}".strip() or sub
        return SubjectDecision(
            dominant_subject=DominantSubject.LOCATION,
            suggested_node_path=("照片", "地点", sub),
            reason=f"按地级市位置归类：{place_desc}",
            confidence=round(min(0.92, 0.68 + best_location_score * 0.5), 3),
            tags=tags,
        )

    # 5. Default life category (food / pets / daily / sport)
    if best_life_score >= 0.20:
        return SubjectDecision(
            dominant_subject=DominantSubject.LIFE,
            suggested_node_path=("照片", "生活", best_life_sub),
            reason=f"语义识别为生活场景「{best_life_sub}」",
            confidence=round(min(0.90, 0.55 + best_life_score), 3),
            tags=tags,
        )

    return SubjectDecision(
        dominant_subject=DominantSubject.LIFE,
        suggested_node_path=("照片", "生活", "日常随拍"),
        reason="综合特征归入日常随拍",
        confidence=0.58,
        tags=tags,
    )


def _best_subcategory(
    clip_scores: dict[str, float],
    category_names: tuple[str, ...],
    default_sub: str,
) -> tuple[str, float]:
    best_sub = default_sub
    best_val = 0.0
    for key, val in clip_scores.items():
        parts = key.split("/", 1)
        if len(parts) == 2 and parts[0] in category_names and val > best_val:
            best_sub = parts[1]
            best_val = float(val)
    return best_sub, best_val
