"""Dominant-subject conflict resolver balancing portraits, locations, landscapes, and life."""

from __future__ import annotations

import json
from dataclasses import dataclass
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


def _load_default_rules() -> dict[str, Any]:
    seed = json.loads((APP_ROOT / "config" / "taxonomy_default.json").read_text(encoding="utf-8"))
    return seed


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
    junk_cfg = defaults.get("junk_triage_rules", {})

    portrait_min_area = float(conflict_cfg.get("portrait_min_area_ratio", 0.045))
    portrait_min_det = float(conflict_cfg.get("portrait_min_det_score", 0.65))
    landscape_max_face = float(conflict_cfg.get("landscape_max_face_area_ratio", 0.025))
    receipt_keywords = [str(k) for k in junk_cfg.get("receipt_ocr_keywords", [])]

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

    # Add top semantic tags across landscape / life / location dimensions regardless of physical path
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

    if best_landscape_score >= 0.22:
        tags.append(
            TagCandidate(
                dimension="landscape",
                value=best_landscape_sub,
                confidence=round(best_landscape_score, 3),
                source="clip",
            )
        )
    if best_life_score >= 0.22:
        tags.append(
            TagCandidate(
                dimension="life",
                value=best_life_sub,
                confidence=round(best_life_score, 3),
                source="clip",
            )
        )

    # 1. Pre-triage junk & OCR receipt/order detection
    ocr_hit_kw = next((kw for kw in receipt_keywords if ocr_text and kw in ocr_text), None)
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

    # 2. Dominant portrait check (clear face area ratio OR multi-face group)
    valid_faces = [f for f in faces if f.det_score >= portrait_min_det]
    max_face_area = max((f.area_ratio for f in valid_faces), default=0.0)

    if valid_faces and (
        max_face_area >= portrait_min_area
        or (len(valid_faces) >= 2 and max_face_area >= landscape_max_face)
        or (best_portrait_score > max(best_landscape_score, best_location_score) + 0.05)
    ):
        tags.append(TagCandidate(dimension="portrait", value="人像", source="face"))
        if len(valid_faces) >= 3:
            sub = "多人合影"
        elif len(valid_faces) == 1 and max_face_area >= 0.16:
            sub = "自拍"
        elif best_portrait_score >= 0.24:
            sub = best_portrait_sub
        else:
            sub = "多人合影" if len(valid_faces) >= 2 else "自拍"

        loc_note = f"（拍摄地：{city or province}）" if (city or province) else ""
        return SubjectDecision(
            dominant_subject=DominantSubject.PORTRAIT,
            suggested_node_path=("照片", "人像", sub),
            reason=f"检测到 {len(valid_faces)} 张清晰人脸，主脸占比 {max_face_area:.1%}{loc_note}",
            confidence=round(min(0.96, 0.72 + max_face_area), 3),
            tags=tags,
        )

    # 3. Dominant landscape check (no major face, high scenic CLIP score)
    if max_face_area < landscape_max_face and (
        best_landscape_score >= best_life_score + 0.03
        and best_landscape_score >= best_location_score
        and best_landscape_score >= 0.22
    ):
        loc_note = f"（拍摄地：{city or province}）" if (city or province) else ""
        return SubjectDecision(
            dominant_subject=DominantSubject.LANDSCAPE,
            suggested_node_path=("照片", "风景", best_landscape_sub),
            reason=f"语义识别以「{best_landscape_sub}」自然风光为主体{loc_note}",
            confidence=round(min(0.95, 0.55 + best_landscape_score), 3),
            tags=tags,
        )

    # 4. Dominant location/landmark check (city street / travel check-in / GPS)
    if (
        city
        or province
        or (best_location_score >= 0.24 and best_location_score >= best_life_score)
    ):
        sub = best_location_sub if best_location_score >= 0.24 else "旅行足迹"
        place_desc = f"{province or ''} {city or ''}".strip() or sub
        return SubjectDecision(
            dominant_subject=DominantSubject.LOCATION,
            suggested_node_path=("照片", "地点", sub),
            reason=f"地理定位与地标特征显著：{place_desc}",
            confidence=round(min(0.92, 0.65 + best_location_score * 0.5), 3),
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
