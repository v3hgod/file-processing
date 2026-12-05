"""Stage-1 fast metadata extractor, thumbnailer, and Step-2 baseline photo analyzer."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import ExifTags, Image, ImageOps
import numpy as np

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except ImportError:
    pass

from app.config.settings import APP_ROOT
from app.plugins.base import (
    AnalysisOutput,
    AssetInput,
    DominantSubject,
    FastMetadataResult,
    MediaAnalyzerPlugin,
    MediaType,
    TagCandidate,
    TriageDisposition,
)
from app.plugins.photo.geo_offline import resolve_gps_offline
from app.services.live_photos import STILL_EXTENSIONS, still_content_identifier

_EXIF_TAG_NAMES: dict[int, str] = ExifTags.TAGS
_GPS_TAG_NAMES: dict[int, str] = ExifTags.GPSTAGS


def _load_rules() -> dict[str, Any]:
    seed_path = APP_ROOT / "config" / "taxonomy_default.json"
    return json.loads(seed_path.read_text(encoding="utf-8"))


def _compute_sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(65536):
            hasher.update(chunk)
    return hasher.hexdigest()


def _compute_dhash(img: Image.Image) -> str:
    """Compute 64-bit difference hash (16-char hex) for near-duplicate detection."""
    gray = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    pixels = list(gray.get_flattened_data() if hasattr(gray, "get_flattened_data") else gray.getdata())
    bits = 0
    for row in range(8):
        row_offset = row * 9
        for col in range(8):
            left = pixels[row_offset + col]
            right = pixels[row_offset + col + 1]
            bits = (bits << 1) | (1 if left > right else 0)
    return f"{bits:016x}"


def _compute_blur_score(img: Image.Image) -> float:
    """Compute discrete 2D Laplacian variance as sharpness metric (higher = sharper)."""
    preview = img.convert("L")
    preview.thumbnail((512, 512), Image.Resampling.BILINEAR)
    arr = np.asarray(preview, dtype=np.float32)
    if arr.shape[0] < 3 or arr.shape[1] < 3:
        return 0.0
    lap = (
        arr[:-2, 1:-1]
        + arr[2:, 1:-1]
        + arr[1:-1, :-2]
        + arr[1:-1, 2:]
        - 4.0 * arr[1:-1, 1:-1]
    )
    return round(float(np.var(lap)), 2)


def _rational_to_float(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, tuple) and len(value) == 2 and value[1]:
        return float(value[0]) / float(value[1])
    try:
        return float(value)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def _dms_to_decimal(dms: Any, ref: str | None) -> float | None:
    if not isinstance(dms, (tuple, list)) or len(dms) != 3:
        return None
    deg = _rational_to_float(dms[0])
    minutes = _rational_to_float(dms[1])
    seconds = _rational_to_float(dms[2])
    if deg is None or minutes is None or seconds is None:
        return None
    decimal = deg + minutes / 60.0 + seconds / 3600.0
    if ref and str(ref).upper() in {"S", "W"}:
        decimal = -decimal
    return round(decimal, 7)


def _parse_exif_datetime(raw: Any) -> datetime | None:
    if not raw:
        return None
    text = str(raw).strip().rstrip("\x00")
    for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y:%m:%d %H:%M:%S%z"):
        try:
            dt = datetime.strptime(text, fmt)
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


class PhotoAnalyzerPlugin(MediaAnalyzerPlugin):
    """Photo domain analyzer supporting EXIF, dHash, thumbnails, and junk triage."""

    media_type = MediaType.PHOTO
    supported_extensions = frozenset(
        {"jpg", "jpeg", "png", "webp", "heic", "heif", "bmp", "gif", "tif", "tiff"}
    )
    plugin_version = "0.2.0"

    def __init__(self) -> None:
        rules = _load_rules()
        self._junk_rules = rules.get("junk_triage_rules", {})

    def extract_fast_metadata(self, asset: AssetInput) -> FastMetadataResult:
        sha256 = _compute_sha256(asset.path)
        width: int | None = None
        height: int | None = None
        dhash: str | None = None
        captured_at: datetime | None = None
        detail_fields: dict[str, Any] = {}
        raw_meta: dict[str, Any] = {}

        with Image.open(asset.path) as raw_img:
            exif = raw_img.getexif()
            exif_dict: dict[str, Any] = {}
            if exif:
                for tag_id, val in exif.items():
                    tag_name = _EXIF_TAG_NAMES.get(tag_id, str(tag_id))
                    exif_dict[tag_name] = val

                # IFD 0x8769 holds ExifOffset (DateTimeOriginal, Lens, ISO, etc.)
                try:
                    exif_ifd = exif.get_ifd(0x8769)
                    for tag_id, val in exif_ifd.items():
                        tag_name = _EXIF_TAG_NAMES.get(tag_id, str(tag_id))
                        exif_dict[tag_name] = val
                except Exception:
                    pass

                # IFD 0x8825 holds GPSInfo
                try:
                    gps_ifd = exif.get_ifd(0x8825)
                    gps_parsed: dict[str, Any] = {}
                    for tag_id, val in gps_ifd.items():
                        gps_name = _GPS_TAG_NAMES.get(tag_id, str(tag_id))
                        gps_parsed[gps_name] = val
                    lat = _dms_to_decimal(
                        gps_parsed.get("GPSLatitude"),
                        gps_parsed.get("GPSLatitudeRef"),
                    )
                    lon = _dms_to_decimal(
                        gps_parsed.get("GPSLongitude"),
                        gps_parsed.get("GPSLongitudeRef"),
                    )
                    alt = _rational_to_float(gps_parsed.get("GPSAltitude"))
                    if lat is not None and lon is not None:
                        detail_fields["latitude"] = lat
                        detail_fields["longitude"] = lon
                        detail_fields["altitude"] = alt
                        detail_fields["location_source"] = "exif_gps"
                        geo = resolve_gps_offline(lat, lon)
                        if geo is not None:
                            detail_fields["country"] = geo.country
                            detail_fields["province"] = geo.province
                            detail_fields["city"] = geo.city
                except Exception:
                    pass

            transposed = ImageOps.exif_transpose(raw_img)
            width, height = transposed.size
            dhash = _compute_dhash(transposed)
            blur_score = _compute_blur_score(transposed)

            captured_at = (
                _parse_exif_datetime(exif_dict.get("DateTimeOriginal"))
                or _parse_exif_datetime(exif_dict.get("DateTimeDigitized"))
                or _parse_exif_datetime(exif_dict.get("DateTime"))
            )

            detail_fields["camera_make"] = _clean_str(exif_dict.get("Make"))
            detail_fields["camera_model"] = _clean_str(exif_dict.get("Model"))
            detail_fields["lens_model"] = _clean_str(exif_dict.get("LensModel"))
            iso_val = exif_dict.get("ISOSpeedRatings") or exif_dict.get("PhotographicSensitivity")
            if isinstance(iso_val, (tuple, list)) and iso_val:
                iso_val = iso_val[0]
            detail_fields["iso"] = int(iso_val) if isinstance(iso_val, (int, float)) else None
            detail_fields["f_number"] = _rational_to_float(exif_dict.get("FNumber"))
            exp = exif_dict.get("ExposureTime")
            detail_fields["exposure_time"] = str(exp) if exp is not None else None
            detail_fields["focal_length"] = _rational_to_float(exif_dict.get("FocalLength"))

            raw_meta = {
                "format": raw_img.format,
                "mode": raw_img.mode,
                "has_exif": bool(exif_dict),
            }
            if asset.extension in STILL_EXTENSIONS:
                raw_meta["live_content_identifier"] = still_content_identifier(exif)

        triage, junk_reason = self._evaluate_fast_junk(
            asset=asset,
            width=width,
            height=height,
            blur_score=blur_score,
            has_camera_exif=bool(detail_fields.get("camera_make") or detail_fields.get("camera_model")),
        )
        detail_fields["is_screenshot"] = 1 if junk_reason == "screenshot" else 0

        return FastMetadataResult(
            sha256=sha256,
            perceptual_hash=dhash,
            blur_score=blur_score,
            width=width,
            height=height,
            captured_at=captured_at or asset.file_mtime,
            triage_disposition=triage,
            junk_reason=junk_reason,
            detail_fields=detail_fields,
            raw_metadata=raw_meta,
        )

    def generate_thumbnail(
        self,
        asset: AssetInput,
        output_dir: Path,
        max_edge: int = 480,
    ) -> Path | None:
        output_dir.mkdir(parents=True, exist_ok=True)
        out_path = output_dir / f"{asset.asset_id}.webp"
        if out_path.exists():
            return out_path

        with Image.open(asset.path) as raw_img:
            img = ImageOps.exif_transpose(raw_img)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGB")
            img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
            img.save(out_path, format="WEBP", quality=82, method=4)
        return out_path

    def analyze_deep(
        self,
        asset: AssetInput,
        fast_meta: FastMetadataResult,
        taxonomy_tree: list[dict[str, Any]],
        vlm_config: dict[str, Any] | None = None,
    ) -> AnalysisOutput:
        """Step-2 metadata-driven baseline classification before Step-4 AI engines land."""
        tags: list[TagCandidate] = []
        camera = fast_meta.detail_fields.get("camera_model")
        if camera:
            tags.append(TagCandidate(dimension="system", value=camera, source="exif"))

        if fast_meta.triage_disposition == TriageDisposition.JUNK_SUSPECTED:
            if fast_meta.junk_reason:
                tags.append(
                    TagCandidate(dimension="life", value=fast_meta.junk_reason, source="rule")
                )
            return AnalysisOutput(
                dominant_subject=DominantSubject.JUNK,
                suggested_node_path=("照片", "生活", "截图与票据"),
                classification_reason=f"命中规则预分流：{fast_meta.junk_reason or '杂图'}",
                classification_confidence=0.82,
                tags=tags,
            )

        if fast_meta.detail_fields.get("latitude") is not None:
            city = fast_meta.detail_fields.get("city")
            province = fast_meta.detail_fields.get("province")
            if province:
                tags.append(TagCandidate(dimension="location", value=province, source="exif"))
            if city:
                tags.append(TagCandidate(dimension="location", value=city, source="exif"))
            else:
                tags.append(TagCandidate(dimension="location", value="含GPS定位", source="exif"))
            place_desc = f"{province or ''} {city or ''}".strip() or "EXIF GPS 地理坐标"
            return AnalysisOutput(
                dominant_subject=DominantSubject.LOCATION,
                suggested_node_path=("照片", "地点", "旅行足迹"),
                classification_reason=f"离线识别拍摄地点：{place_desc}",
                classification_confidence=0.78 if city else 0.72,
                tags=tags,
            )

        return AnalysisOutput(
            dominant_subject=DominantSubject.LIFE,
            suggested_node_path=("照片", "生活", "日常随拍"),
            classification_reason="默认归入日常随拍（待 Step 4 AI 模型细化识别）",
            classification_confidence=0.55,
            tags=tags,
        )

    def _evaluate_fast_junk(
        self,
        asset: AssetInput,
        width: int | None,
        height: int | None,
        blur_score: float | None,
        has_camera_exif: bool,
    ) -> tuple[TriageDisposition, str | None]:
        lower_name = asset.file_name.lower()
        lower_path = str(asset.path).lower()

        prefixes = self._junk_rules.get("screenshot_filename_prefixes", [])
        if any(lower_name.startswith(str(p).lower()) for p in prefixes):
            return TriageDisposition.JUNK_SUSPECTED, "screenshot"

        wechat_kws = self._junk_rules.get("wechat_cache_path_keywords", [])
        if any(str(kw).lower() in lower_path for kw in wechat_kws):
            return TriageDisposition.JUNK_SUSPECTED, "wechat_cache"

        min_bytes = int(self._junk_rules.get("min_valid_photo_bytes", 51200))
        min_edge = int(self._junk_rules.get("min_valid_photo_edge_px", 320))
        if not has_camera_exif:
            if asset.file_size < min_bytes:
                return TriageDisposition.JUNK_SUSPECTED, "sticker"
            if width is not None and height is not None and min(width, height) < min_edge:
                return TriageDisposition.JUNK_SUSPECTED, "sticker"

        blur_threshold = float(self._junk_rules.get("blur_laplacian_threshold", 45.0))
        if has_camera_exif and blur_score is not None and 0.1 < blur_score < blur_threshold:
            return TriageDisposition.JUNK_SUSPECTED, "blurry"

        return TriageDisposition.NORMAL, None


def _clean_str(val: Any) -> str | None:
    if val is None:
        return None
    text = str(val).strip().rstrip("\x00")
    return text or None
