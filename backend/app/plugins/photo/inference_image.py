"""Decode once into the orientation used by previews and model coordinates."""

from pathlib import Path

from PIL import Image, ImageOps

MAX_DECODE_PIXELS = 48_000_000


def inference_image(source: Path | Image.Image, edge: int) -> Image.Image:
    if isinstance(source, Image.Image):
        if max(source.size) <= edge and source.mode == "RGB":
            return source
        image = source.copy() if source.mode == "RGB" else source.convert("RGB")
    else:
        with Image.open(source) as raw:
            if raw.width * raw.height > MAX_DECODE_PIXELS:
                raw.draft("RGB", (edge, edge))
            if raw.width * raw.height > MAX_DECODE_PIXELS:
                raise ValueError("照片尺寸超出本地识别的解码上限")
            image = ImageOps.exif_transpose(raw)
            if image.mode != "RGB":
                image = image.convert("RGB")
    image.thumbnail((edge, edge), Image.Resampling.BILINEAR)
    return image
