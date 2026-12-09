"""Index local video and prepare browser previews using standalone media tools."""

from datetime import datetime
from functools import lru_cache
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
from threading import BoundedSemaphore

from app.config.settings import APP_ROOT
from app.plugins.base import AnalysisOutput, AssetInput, DominantSubject, FastMetadataResult, MediaAnalyzerPlugin, MediaType
from app.plugins.photo.fast_meta import _compute_sha256
from app.services.live_photos import normalize_identifier

_MOVIE_PREVIEWS = BoundedSemaphore(2)
_INPUT_OPTIONS = ["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"]


def _media_tool(name: str) -> str | None:
    exe = f"{name}.exe" if os.name == "nt" else name
    override = os.environ.get("ORGANIZER_MEDIA_TOOLS_DIR")
    if override:
        path = Path(override) / exe
        return str(path.resolve()) if path.is_file() else None
    if getattr(sys, "frozen", False):
        path = Path(sys.executable).parent.parent / "media-tools" / exe
        return str(path) if path.is_file() else None
    path = APP_ROOT.parent / "dist" / "media-tools" / exe
    return str(path) if path.is_file() else shutil.which(name)


def _run_tool(name: str, arguments: list[str], timeout: int) -> bytes | None:
    executable = _media_tool(name)
    if not executable:
        return None
    try:
        return subprocess.run(
            [executable, "-hide_banner", "-v", "error", *arguments], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=timeout,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None


def _probe(source: Path) -> dict:
    result = _run_tool("ffprobe", [*_INPUT_OPTIONS, "-show_format", "-show_streams", "-of", "json", str(source)], 20)
    try:
        return json.loads(result) if result else {}
    except (UnicodeError, ValueError):
        return {}


def _stream(metadata: dict, kind: str) -> dict:
    return next((stream for stream in metadata.get("streams", []) if stream.get("codec_type") == kind), {})


@lru_cache(maxsize=256)
def _playback_codecs(source: Path, size: int, mtime_ns: int) -> tuple[str, str | None]:
    # Range requests for one file version share the same successful probe.
    metadata = _probe(source)
    video = _stream(metadata, "video").get("codec_name")
    if not video:
        raise ValueError("Video codec unavailable")
    return video, _stream(metadata, "audio").get("codec_name")


def _render(source: Path, destination: Path, options: list[str], timeout: int) -> bool:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, suffix=destination.suffix, delete=False) as temporary:
        temp_path = Path(temporary.name)
    try:
        result = _run_tool("ffmpeg", ["-nostdin", "-y", "-threads", "2", *_INPUT_OPTIONS, "-i", str(source),
                                      "-map", "0:v:0", "-filter_threads", "2", *options, str(temp_path)], timeout)
        if result is None or not temp_path.stat().st_size:
            return False
        temp_path.replace(destination)
        return True
    finally:
        temp_path.unlink(missing_ok=True)


class VideoAnalyzerPlugin(MediaAnalyzerPlugin):
    media_type = MediaType.VIDEO
    supported_extensions = frozenset({"mov", "mp4", "m4v", "webm", "mkv"})

    def extract_fast_metadata(self, asset: AssetInput) -> FastMetadataResult:
        result = FastMetadataResult(sha256=_compute_sha256(asset.path), captured_at=asset.file_mtime)
        metadata = _probe(asset.path)
        video = _stream(metadata, "video")
        if not video:
            return result
        result.width, result.height = video.get("width"), video.get("height")
        rotation = next((item["rotation"] for item in video.get("side_data_list", []) if "rotation" in item), 0)
        if rotation % 180:
            result.width, result.height = result.height, result.width
        info = metadata.get("format", {})
        tags = info.get("tags", {})
        result.raw_metadata["live_content_identifier"] = normalize_identifier(tags.get("com.apple.quicktime.content.identifier"))
        result.raw_metadata["video_codec"] = video.get("codec_name")
        try:
            if duration := info.get("duration"):
                result.duration_ms = round(float(duration) * 1000)
            if captured := tags.get("com.apple.quicktime.creationdate") or tags.get("creation_time"):
                parsed = datetime.fromisoformat(captured)
                result.captured_at = parsed if parsed.tzinfo else parsed.replace(tzinfo=asset.file_mtime.tzinfo)
        except (ValueError, OverflowError):
            pass
        return result

    def generate_thumbnail(self, asset: AssetInput, output_dir: Path, max_edge: int = 480) -> Path | None:
        destination = output_dir / f"{asset.asset_id}.webp"
        try:
            if destination.exists() and destination.stat().st_mtime_ns >= asset.path.stat().st_mtime_ns:
                return destination
            scale = f"scale=w='min(iw,{max_edge})':h='min(ih,{max_edge})':force_original_aspect_ratio=decrease"
            if _render(asset.path, destination, ["-an", "-frames:v", "1", "-vf", scale, "-c:v", "libwebp", "-quality", "85"], 30):
                return destination
        except OSError:
            pass
        return None

    def analyze_deep(self, asset, fast_meta, taxonomy_tree, vlm_config=None) -> AnalysisOutput:
        return AnalysisOutput(DominantSubject.LIFE, (), "本地视频", 1.0)


def playable_video(source: Path, preview_dir: Path, asset_id: str, *, compatibility: bool = False) -> tuple[Path, str] | None:
    """Stream common codecs directly and prepare a WebM preview when needed."""
    try:
        stat = source.stat()
        destination = preview_dir / f"{asset_id}-{stat.st_size}-{stat.st_mtime_ns}.webm"
        if destination.is_file():
            return destination, "video/webm"
        try:
            video, audio = _playback_codecs(source, stat.st_size, stat.st_mtime_ns)
        except ValueError:
            return None
        suffix = source.suffix.lower()
        if not compatibility:
            if suffix in {".mov", ".mp4", ".m4v"} and video == "h264" and audio in {None, "aac", "mp3"}:
                return source, "video/mp4"
            if suffix == ".webm" and video in {"vp8", "vp9", "av1"} and audio in {None, "opus", "vorbis"}:
                return source, "video/webm"
        if not _MOVIE_PREVIEWS.acquire(blocking=False):
            return None
        try:
            scale = "scale=w='min(iw,1280)':h='min(ih,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2"
            options = ["-map", "0:a:0?", "-vf", scale, "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-threads", "2",
                       "-deadline", "realtime", "-cpu-used", "5", "-crf", "34", "-b:v", "0", "-c:a", "libopus"]
            if not _render(source, destination, options, 900):
                return None
            current = source.stat()
            return (destination, "video/webm") if (current.st_size, current.st_mtime_ns) == (stat.st_size, stat.st_mtime_ns) else None
        finally:
            _MOVIE_PREVIEWS.release()
    except OSError:
        return None
