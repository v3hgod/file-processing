"""Local video indexing and browser-compatible previews."""

from datetime import datetime
from fractions import Fraction
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import BoundedSemaphore

import av
import numpy as np
from PIL import Image

from app.plugins.base import AnalysisOutput, AssetInput, DominantSubject, FastMetadataResult, MediaAnalyzerPlugin, MediaType
from app.plugins.photo.fast_meta import _compute_sha256
from app.services.live_photos import normalize_identifier

_MOVIE_PREVIEWS = BoundedSemaphore(2)
_VIDEO_TIME_BASE = Fraction(1, 1000)
_INPUT_OPTIONS = {"protocol_whitelist": "file", "format_whitelist": "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"}


def open_local_video(path: Path):
    return av.open(str(path), options=_INPUT_OPTIONS)


def _dimensions(width: int, height: int, limit: int) -> tuple[int, int]:
    scale = min(1, limit / max(width, height))
    return max(2, round(width * scale / 2) * 2), max(2, round(height * scale / 2) * 2)


def _upright_frame(frame: av.VideoFrame, limit: int) -> av.VideoFrame:
    width, height = _dimensions(frame.width, frame.height, limit)
    if frame.rotation % 90 == 0 and frame.rotation % 360:
        pixels = frame.reformat(width, height, format="rgb24").to_ndarray()
        rotated = np.ascontiguousarray(np.rot90(pixels, frame.rotation // 90))
        return av.VideoFrame.from_ndarray(rotated, format="rgb24")
    return frame.reformat(width, height, format="yuv420p")


class VideoAnalyzerPlugin(MediaAnalyzerPlugin):
    media_type = MediaType.VIDEO
    supported_extensions = frozenset({"mov", "mp4", "m4v", "webm", "mkv"})

    def extract_fast_metadata(self, asset: AssetInput) -> FastMetadataResult:
        result = FastMetadataResult(sha256=_compute_sha256(asset.path), captured_at=asset.file_mtime)
        try:
            with open_local_video(asset.path) as container:
                stream = next(iter(container.streams.video), None)
                if stream is None:
                    return result
                result.width, result.height = stream.width or None, stream.height or None
                result.duration_ms = round(container.duration / 1000) if container.duration is not None else None
                metadata = container.metadata
                result.raw_metadata["live_content_identifier"] = normalize_identifier(metadata.get("com.apple.quicktime.content.identifier"))
                result.raw_metadata["video_codec"] = stream.codec_context.name
                captured = metadata.get("com.apple.quicktime.creationdate") or metadata.get("creation_time")
                if captured:
                    parsed = datetime.fromisoformat(captured)
                    result.captured_at = parsed if parsed.tzinfo else parsed.replace(tzinfo=asset.file_mtime.tzinfo)
        except (OSError, ValueError, av.FFmpegError):
            pass
        return result

    def generate_thumbnail(self, asset: AssetInput, output_dir: Path, max_edge: int = 480) -> Path | None:
        destination = output_dir / f"{asset.asset_id}.webp"
        if destination.exists() and destination.stat().st_mtime_ns >= asset.path.stat().st_mtime_ns:
            return destination
        try:
            with open_local_video(asset.path) as container:
                if not container.streams.video:
                    return None
                frame = next(container.decode(video=0), None)
                if frame is None:
                    return None
                image: Image.Image = _upright_frame(frame, max_edge).to_image()
                output_dir.mkdir(parents=True, exist_ok=True)
                with NamedTemporaryFile(dir=output_dir, suffix=".webp", delete=False) as temporary:
                    temp_path = Path(temporary.name)
                try:
                    image.save(temp_path, "WEBP", quality=85)
                    temp_path.replace(destination)
                finally:
                    temp_path.unlink(missing_ok=True)
                return destination
        except (OSError, ValueError, av.FFmpegError):
            return None

    def analyze_deep(self, asset, fast_meta, taxonomy_tree, vlm_config=None) -> AnalysisOutput:
        return AnalysisOutput(DominantSubject.LIFE, (), "本地视频", 1.0)


def playable_video(source: Path, preview_dir: Path, asset_id: str, *, compatibility: bool = False) -> tuple[Path, str] | None:
    """Stream common codecs directly and prepare a bounded-resolution preview on demand."""
    try:
        with open_local_video(source) as container:
            video = next(iter(container.streams.video), None)
            audio = next(iter(container.streams.audio), None)
            if video is None:
                return None
            audio_codec = audio.codec_context.name if audio else None
            if not compatibility:
                if source.suffix.lower() in {".mov", ".mp4", ".m4v"} and video.codec_context.name == "h264" and audio_codec in {None, "aac", "mp3"}:
                    return source, "video/mp4"
                if source.suffix.lower() == ".webm" and video.codec_context.name in {"vp8", "vp9", "av1"} and audio_codec in {None, "opus", "vorbis"}:
                    return source, "video/webm"

            stat = source.stat()
            destination = preview_dir / f"{asset_id}-{stat.st_size}-{stat.st_mtime_ns}.mp4"
            if destination.is_file():
                return destination, "video/mp4"
            if not _MOVIE_PREVIEWS.acquire(blocking=False):
                return None
            try:
                preview_dir.mkdir(parents=True, exist_ok=True)
                with NamedTemporaryFile(dir=preview_dir, suffix=".mp4", delete=False) as temporary:
                    temp_path = Path(temporary.name)
                try:
                    _transcode(container, video, audio, temp_path)
                    current = source.stat()
                    if (current.st_size, current.st_mtime_ns) != (stat.st_size, stat.st_mtime_ns):
                        return None
                    temp_path.replace(destination)
                    return destination, "video/mp4"
                finally:
                    temp_path.unlink(missing_ok=True)
            finally:
                _MOVIE_PREVIEWS.release()
    except (OSError, ValueError, av.FFmpegError):
        return None


def _transcode(container, video, audio, destination: Path) -> None:
    start = (container.start_time or 0) / av.time_base
    rate = video.average_rate or Fraction(30)
    streams = [video, audio] if audio else [video]
    with av.open(str(destination), "w", options={"movflags": "+faststart"}) as output:
        movie = output.add_stream("libx264", rate=rate, options={"preset": "veryfast", "crf": "23", "threads": "2"})
        movie.pix_fmt = "yuv420p"
        movie.time_base = movie.codec_context.time_base = _VIDEO_TIME_BASE
        sound = output.add_stream("aac", rate=48000, layout="stereo") if audio else None
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=48000) if sound else None
        last_pts = -1
        leading_audio = []

        def mux_audio(frame):
            for sample in resampler.resample(frame):
                if sample.pts is not None:
                    sample.pts -= round(start / sample.time_base)
                output.mux(sound.encode(sample))

        for packet in container.demux(streams):
            for frame in packet.decode():
                if isinstance(frame, av.VideoFrame):
                    upright = _upright_frame(frame, 1280)
                    if last_pts < 0:
                        movie.width, movie.height = upright.width, upright.height
                        for leading_frame in leading_audio:
                            mux_audio(leading_frame)
                        leading_audio.clear()
                    timestamp = frame.time
                    pts = round((timestamp - start) * 1000) if timestamp is not None else last_pts + round(1000 / rate)
                    last_pts = upright.pts = max(last_pts + 1, pts)
                    upright.time_base = _VIDEO_TIME_BASE
                    output.mux(movie.encode(upright))
                elif resampler and sound:
                    if last_pts >= 0:
                        mux_audio(frame)
                    elif len(leading_audio) < 120:
                        leading_audio.append(frame)
        if last_pts < 0:
            raise ValueError("Video has no decodable frame")
        if resampler and sound:
            mux_audio(None)
            output.mux(sound.encode(None))
        output.mux(movie.encode(None))
