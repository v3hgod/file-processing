"""Watchdog real-time incremental directory monitor for enabled media sources."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from app.config.settings import Settings
from app.db.session import get_db_connection
from app.plugins.base import PluginRegistry
from app.services.events import event_bus
from app.services.scanner import ScanManager

_IGNORED_TEMP_SUFFIXES = frozenset({".tmp", ".part", ".crdownload", ".qkdownloading"})


class _DebouncedSourceHandler(FileSystemEventHandler):
    def __init__(
        self,
        *,
        source_id: str,
        registry: PluginRegistry,
        scan_manager: ScanManager,
        debounce_sec: float = 1.5,
    ) -> None:
        super().__init__()
        self._source_id = source_id
        self._registry = registry
        self._scan_manager = scan_manager
        self._debounce_sec = debounce_sec
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        self._pending_paths: list[str] = []

    def on_created(self, event: FileSystemEvent) -> None:
        self._maybe_schedule(event)

    def on_moved(self, event: FileSystemEvent) -> None:
        self._maybe_schedule(event)

    def _maybe_schedule(self, event: FileSystemEvent) -> None:
        if event.is_directory:
            return
        dest = getattr(event, "dest_path", None) or event.src_path
        path = Path(str(dest))
        if path.suffix.lower() in _IGNORED_TEMP_SUFFIXES or path.name.startswith("."):
            return
        if self._registry.resolve_for_path(path) is None:
            return

        with self._lock:
            self._pending_paths.append(str(path))
            if self._timer is not None:
                self._timer.cancel()
            self._timer = threading.Timer(self._debounce_sec, self._flush)
            self._timer.daemon = True
            self._timer.start()

    def _flush(self) -> None:
        with self._lock:
            paths = list(self._pending_paths)
            self._pending_paths.clear()
            self._timer = None
        if not paths:
            return
        event_bus.publish_sync(
            "watcher.new_assets",
            {"source_id": self._source_id, "count": len(paths), "sample": Path(paths[0]).name},
        )
        self._scan_manager.start_scan([self._source_id])


class FolderWatcherManager:
    """Manages active Watchdog observers synced with `media_sources.watch_enabled`."""

    def __init__(
        self,
        settings: Settings,
        registry: PluginRegistry,
        scan_manager: ScanManager,
    ) -> None:
        self._settings = settings
        self._registry = registry
        self._scan_manager = scan_manager
        self._lock = threading.Lock()
        self._observer: Observer | None = None
        self._watches: dict[str, Any] = {}

    def sync_from_db(self) -> int:
        with get_db_connection(self._settings.db_path) as conn:
            rows = conn.execute(
                "SELECT id, path FROM media_sources WHERE watch_enabled = 1"
            ).fetchall()

        desired = {r["id"]: Path(r["path"]) for r in rows if Path(r["path"]).exists()}

        with self._lock:
            if not desired:
                self._stop_observer_locked()
                return 0

            if self._observer is None:
                self._observer = Observer()
                self._observer.start()

            for sid in list(self._watches.keys()):
                if sid not in desired:
                    try:
                        self._observer.unschedule(self._watches[sid])
                    except Exception:
                        pass
                    del self._watches[sid]

            for sid, folder_path in desired.items():
                if sid in self._watches:
                    continue
                handler = _DebouncedSourceHandler(
                    source_id=sid,
                    registry=self._registry,
                    scan_manager=self._scan_manager,
                )
                watch = self._observer.schedule(handler, str(folder_path), recursive=True)
                self._watches[sid] = watch

            return len(self._watches)

    def shutdown(self) -> None:
        with self._lock:
            self._stop_observer_locked()

    def _stop_observer_locked(self) -> None:
        if self._observer is not None:
            self._observer.stop()
            self._observer.join(timeout=2.0)
            self._observer = None
        self._watches.clear()
