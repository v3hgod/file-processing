"""Abstract plugin contract for multimodal local file analysis.

Phase 1 activates PhotoAnalyzerPlugin; future phases drop in AudioAnalyzerPlugin,
DocumentAnalyzerPlugin, and VideoAnalyzerPlugin against the same pipeline and UI.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from pathlib import Path
from typing import Any


class MediaType(str, Enum):
    """Top-level media domains reserved by the taxonomy and asset engine."""

    PHOTO = "photo"
    AUDIO = "audio"
    DOCUMENT = "document"
    VIDEO = "video"


class DominantSubject(str, Enum):
    """Primary visual/content subject used to resolve physical folder placement conflicts."""

    PORTRAIT = "portrait"
    LOCATION = "location"
    LANDSCAPE = "landscape"
    LIFE = "life"
    JUNK = "junk"


class TriageDisposition(str, Enum):
    """Pre-triage routing before an asset enters the clean main gallery."""

    NORMAL = "normal"
    JUNK_SUSPECTED = "junk_suspected"
    DUPLICATE_SUSPECTED = "duplicate_suspected"


@dataclass(slots=True)
class AssetInput:
    """Immutable descriptor of a discovered local file entering the analysis pipeline."""

    asset_id: str
    source_id: str
    path: Path
    file_name: str
    extension: str
    file_size: int
    file_mtime: datetime
    source_label: str = ""


@dataclass(slots=True)
class TagCandidate:
    """Multi-dimensional search tag preserved regardless of single physical folder path."""

    dimension: str  # portrait | location | landscape | life | system | custom
    value: str
    confidence: float = 1.0
    source: str = "rule"  # exif | clip | vlm | ocr | rule | face | manual


@dataclass(slots=True)
class FaceDetectionResult:
    """Single detected face bounding box and 512-d embedding vector."""

    bbox_x: float  # Normalized [0.0, 1.0]
    bbox_y: float
    bbox_w: float
    bbox_h: float
    det_score: float
    embedding: list[float]

    @property
    def area_ratio(self) -> float:
        return max(0.0, self.bbox_w) * max(0.0, self.bbox_h)


@dataclass(slots=True)
class FastMetadataResult:
    """Stage-1 millisecond-level extraction output (hash, EXIF, pre-triage junk rules)."""

    sha256: str
    perceptual_hash: str | None = None
    blur_score: float | None = None
    width: int | None = None
    height: int | None = None
    duration_ms: int | None = None
    page_count: int | None = None
    captured_at: datetime | None = None
    captured_tz: str | None = None
    triage_disposition: TriageDisposition = TriageDisposition.NORMAL
    junk_reason: str | None = None
    detail_fields: dict[str, Any] = field(default_factory=dict)
    raw_metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class AnalysisOutput:
    """Stage-2 deep AI/semantic analysis result feeding Dry-run proposals and multi-view search."""

    dominant_subject: DominantSubject
    suggested_node_path: tuple[str, ...]  # e.g. ("照片", "人像", "家人")
    classification_reason: str
    classification_confidence: float
    tags: list[TagCandidate] = field(default_factory=list)
    ocr_text: str | None = None
    semantic_embedding: list[float] | None = None
    faces: list[FaceDetectionResult] = field(default_factory=list)
    detail_updates: dict[str, Any] = field(default_factory=dict)
    album_hint: str | None = None  # Optional folder/event title hint


class MediaAnalyzerPlugin(ABC):
    """Base contract implemented by each media domain analyzer."""

    media_type: MediaType
    supported_extensions: frozenset[str]
    plugin_version: str = "0.1.0"

    def can_handle(self, path: Path) -> bool:
        """Return True if this plugin handles the file extension."""
        return path.suffix.lower().lstrip(".") in self.supported_extensions

    @abstractmethod
    def extract_fast_metadata(self, asset: AssetInput) -> FastMetadataResult:
        """Run Stage-1 fast extraction: hashing, basic metadata, dimensions, junk rules."""

    @abstractmethod
    def generate_thumbnail(
        self,
        asset: AssetInput,
        output_dir: Path,
        max_edge: int = 480,
    ) -> Path | None:
        """Generate a cached preview thumbnail (WebP/PNG) for instant UI scrolling."""

    @abstractmethod
    def analyze_deep(
        self,
        asset: AssetInput,
        fast_meta: FastMetadataResult,
        taxonomy_tree: list[dict[str, Any]],
        vlm_config: dict[str, Any] | None = None,
    ) -> AnalysisOutput:
        """Run Stage-2 heavy inference: faces, semantic vectors, OCR, subject weight classification."""

    def encode_search_query(self, query: str) -> list[float] | None:
        """Optional: encode natural-language text into the same vector space for semantic search."""
        return None


class PluginRegistry:
    """Central registry mapping extensions and MediaType domains to active analyzer plugins."""

    def __init__(self) -> None:
        self._by_type: dict[MediaType, MediaAnalyzerPlugin] = {}
        self._by_ext: dict[str, MediaAnalyzerPlugin] = {}

    def register(self, plugin: MediaAnalyzerPlugin) -> None:
        self._by_type[plugin.media_type] = plugin
        for ext in plugin.supported_extensions:
            normalized = ext.lower().lstrip(".")
            self._by_ext[normalized] = plugin

    def get_by_type(self, media_type: MediaType) -> MediaAnalyzerPlugin | None:
        return self._by_type.get(media_type)

    def resolve_for_path(self, path: Path) -> MediaAnalyzerPlugin | None:
        ext = path.suffix.lower().lstrip(".")
        return self._by_ext.get(ext)

    def active_media_types(self) -> list[MediaType]:
        return list(self._by_type.keys())
