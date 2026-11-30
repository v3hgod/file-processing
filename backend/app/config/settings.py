"""Application settings for the local FastAPI sidecar."""

from __future__ import annotations

import os
import sys
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    APP_ROOT = Path(getattr(sys, "_MEIPASS")) / "app"
else:
    APP_ROOT = Path(__file__).resolve().parent.parent


def _default_data_dir() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "FileOrganizer"
    return Path.home() / ".file_organizer"


class Settings(BaseSettings):
    """Runtime settings injected by Electron main process or local dev CLI."""

    model_config = SettingsConfigDict(env_prefix="ORGANIZER_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 48100
    sidecar_token: str = ""
    data_dir: Path = _default_data_dir()
    thumb_max_edge: int = 480
    preview_max_edge: int = 1280
    scan_workers: int = 4

    @property
    def db_path(self) -> Path:
        return self.data_dir / "data" / "library.db"

    @property
    def thumbs_dir(self) -> Path:
        return self.data_dir / "cache" / "thumbs"

    @property
    def previews_dir(self) -> Path:
        return self.data_dir / "cache" / "previews"

    @property
    def faces_dir(self) -> Path:
        return self.data_dir / "cache" / "faces"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def logs_dir(self) -> Path:
        return self.data_dir / "logs"

    @property
    def updates_dir(self) -> Path:
        return self.data_dir / "updates"

    def ensure_dirs(self) -> None:
        for directory in (
            self.data_dir,
            self.db_path.parent,
            self.thumbs_dir,
            self.previews_dir,
            self.faces_dir,
            self.models_dir,
            self.logs_dir,
            self.updates_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    settings = Settings()
    settings.ensure_dirs()
    return settings
