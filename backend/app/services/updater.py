"""Cross-port version check, multi-mirror fallback, and SHA256-verified update downloader."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from app.config.settings import Settings
from app.services.events import event_bus

APP_VERSION = "0.2.2"
APP_NAME = "文件处理"

DEFAULT_UPDATE_CONFIG: dict[str, Any] = {
    "auto_check": True,
    "channel": "github",
    "primary_url": "https://raw.githubusercontent.com/v3hgod/file-processing/main/version.json",
    "backup_url": "https://github.com/v3hgod/file-processing/releases/latest/download/version.json",
    "custom_url": "",
    "ignored_version": "",
}

_LEGACY_PLACEHOLDER_URLS = {
    "https://gitee.com/file-organizer-releases/manifest/raw/main/version.json",
    "https://raw.githubusercontent.com/file-organizer-releases/manifest/main/version.json",
}


@dataclass(slots=True)
class UpdateDownloadState:
    is_downloading: bool = False
    progress_percent: int = 0
    downloaded_bytes: int = 0
    total_bytes: int = 0
    installer_path: str | None = None
    error: str | None = None
    verified_sha256: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "is_downloading": self.is_downloading,
            "progress_percent": self.progress_percent,
            "downloaded_bytes": self.downloaded_bytes,
            "total_bytes": self.total_bytes,
            "installer_path": self.installer_path,
            "error": self.error,
            "verified_sha256": self.verified_sha256,
        }


def parse_semver(ver: str) -> tuple[int, ...]:
    cleaned = ver.strip().lstrip("vV")
    parts: list[int] = []
    for seg in cleaned.split("."):
        digits = "".join(ch for ch in seg if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def get_update_config(conn: sqlite3.Connection) -> dict[str, Any]:
    row = conn.execute("SELECT value_json FROM app_settings WHERE key = 'update_config'").fetchone()
    if not row:
        return dict(DEFAULT_UPDATE_CONFIG)
    merged = dict(DEFAULT_UPDATE_CONFIG)
    saved = json.loads(row["value_json"])
    if saved.get("primary_url") in _LEGACY_PLACEHOLDER_URLS:
        saved["primary_url"] = DEFAULT_UPDATE_CONFIG["primary_url"]
    if saved.get("backup_url") in _LEGACY_PLACEHOLDER_URLS:
        saved["backup_url"] = DEFAULT_UPDATE_CONFIG["backup_url"]
    merged.update(saved)
    return merged


def save_update_config(conn: sqlite3.Connection, data: dict[str, Any]) -> dict[str, Any]:
    current = get_update_config(conn)
    current.update({k: v for k, v in data.items() if v is not None})
    conn.execute(
        """
        INSERT INTO app_settings (key, value_json)
        VALUES ('update_config', ?)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        """,
        (json.dumps(current, ensure_ascii=False),),
    )
    conn.commit()
    return current


def check_remote_version(
    config: dict[str, Any],
    *,
    current_version: str = APP_VERSION,
    timeout_sec: float = 4.0,
) -> dict[str, Any]:
    """Probe custom -> primary -> backup version.json manifests with fast offline fallback."""
    candidates: list[tuple[str, str]] = []
    if config.get("custom_url"):
        candidates.append(("自定义更新源", str(config["custom_url"]).strip()))
    if config.get("primary_url"):
        candidates.append(("GitHub 主更新源", str(config["primary_url"]).strip()))
    if config.get("backup_url"):
        candidates.append(("GitHub Releases 备用源", str(config["backup_url"]).strip()))

    errors: list[str] = []
    for channel_label, url in candidates:
        if not url:
            continue
        try:
            resp = httpx.get(url, timeout=timeout_sec, follow_redirects=True)
            resp.raise_for_status()
            manifest = resp.json()
            latest = str(manifest.get("version") or "").strip()
            if not latest:
                errors.append(f"{channel_label}: 清单缺少 version 字段")
                continue

            has_update = parse_semver(latest) > parse_semver(current_version)
            is_ignored = bool(config.get("ignored_version")) and config["ignored_version"] == latest
            win_info = (manifest.get("downloads") or {}).get("win_x64") or {}

            return {
                "status": "update_available" if (has_update and not is_ignored) else "latest",
                "has_newer_version": has_update,
                "is_ignored": is_ignored,
                "current_version": current_version,
                "latest_version": latest,
                "release_date": manifest.get("release_date", ""),
                "force_update": bool(manifest.get("force_update", False)),
                "changelog": manifest.get("changelog") or [],
                "download_url": win_info.get("url", ""),
                "backup_download_url": win_info.get("backup_url", ""),
                "sha256": win_info.get("sha256", ""),
                "size_bytes": int(win_info.get("size_bytes") or 0),
                "channel_used": channel_label,
                "message": (
                    f"发现新版本 {latest}"
                    if has_update
                    else f"当前已是最新版本（{current_version}）"
                ),
            }
        except Exception as exc:
            errors.append(f"{channel_label}: {exc}")

    return {
        "status": "offline",
        "has_newer_version": False,
        "is_ignored": False,
        "current_version": current_version,
        "latest_version": current_version,
        "changelog": [],
        "channel_used": "本地离线",
        "errors": errors,
        "message": "当前处于离线状态或更新源暂不可达，不影响本地所有功能使用。",
    }


class UpdateDownloadManager:
    """Streams update installer to local updates cache and validates SHA256 integrity."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        self._state = UpdateDownloadState()

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            return self._state.to_dict()

    def start_download(
        self,
        *,
        url: str,
        expected_sha256: str = "",
        file_name: str = "文件处理-更新安装包.exe",
    ) -> dict[str, Any]:
        with self._lock:
            if self._state.is_downloading:
                return self._state.to_dict()
            self._state = UpdateDownloadState(is_downloading=True)
            snapshot = self._state.to_dict()

        t = threading.Thread(
            target=self._download_worker,
            args=(url, expected_sha256, file_name),
            daemon=True,
        )
        t.start()
        return snapshot

    def _download_worker(self, url: str, expected_sha256: str, file_name: str) -> None:
        safe_name = Path(file_name).name or "文件处理-更新安装包.exe"
        dest = self._settings.updates_dir / safe_name
        tmp_dest = dest.with_suffix(".downloading")
        try:
            self._settings.updates_dir.mkdir(parents=True, exist_ok=True)
            hasher = hashlib.sha256()
            downloaded = 0

            with httpx.stream("GET", url, timeout=30.0, follow_redirects=True) as resp:
                resp.raise_for_status()
                total = int(resp.headers.get("Content-Length") or 0)
                with tmp_dest.open("wb") as fh:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        fh.write(chunk)
                        hasher.update(chunk)
                        downloaded += len(chunk)
                        pct = int((downloaded * 100) / total) if total > 0 else 0
                        with self._lock:
                            self._state.downloaded_bytes = downloaded
                            self._state.total_bytes = total
                            self._state.progress_percent = min(99, pct)
                        event_bus.publish_sync("system.update_progress", self.get_state())

            actual_sha = hasher.hexdigest().lower()
            if expected_sha256 and actual_sha != expected_sha256.strip().lower():
                tmp_dest.unlink(missing_ok=True)
                raise ValueError("安装包 SHA256 校验未通过，已自动删除防止损坏文件运行")

            if dest.exists():
                dest.unlink()
            tmp_dest.rename(dest)

            with self._lock:
                self._state.is_downloading = False
                self._state.progress_percent = 100
                self._state.installer_path = str(dest)
                self._state.verified_sha256 = bool(expected_sha256)
                self._state.error = None
            event_bus.publish_sync("system.update_progress", self.get_state())
        except Exception as exc:
            tmp_dest.unlink(missing_ok=True)
            with self._lock:
                self._state.is_downloading = False
                self._state.error = str(exc)
            event_bus.publish_sync("system.update_progress", self.get_state())
