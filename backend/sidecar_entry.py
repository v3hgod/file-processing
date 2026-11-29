"""PyInstaller frozen entry point for the FastAPI Sidecar."""

from __future__ import annotations

import argparse
import multiprocessing
import os
import sys
import traceback
from pathlib import Path

import uvicorn


def _ensure_valid_stdio() -> Path:
    local_app = os.environ.get("LOCALAPPDATA")
    log_dir = (Path(local_app) / "FileOrganizer" / "logs") if local_app else Path(".")
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "sidecar-boot.log"

    if sys.stdout is None:
        sys.stdout = log_file.open("a", encoding="utf-8", buffering=1)
    if sys.stderr is None:
        sys.stderr = log_file.open("a", encoding="utf-8", buffering=1)
    return log_file


def main() -> None:
    multiprocessing.freeze_support()
    log_file = _ensure_valid_stdio()

    parser = argparse.ArgumentParser(description="File Organizer FastAPI Sidecar")
    parser.add_argument("--host", default=os.environ.get("ORGANIZER_HOST", "127.0.0.1"))
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("ORGANIZER_PORT", "48100")),
    )
    args = parser.parse_args()

    os.environ["ORGANIZER_HOST"] = args.host
    os.environ["ORGANIZER_PORT"] = str(args.port)

    try:
        from app.main import app

        uvicorn.run(
            app,
            host=args.host,
            port=args.port,
            log_level="info",
            access_log=True,
            use_colors=False,
        )
    except BaseException:
        log_file.write_text(traceback.format_exc(), encoding="utf-8")
        raise


if __name__ == "__main__":
    main()
