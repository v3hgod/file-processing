"""FastAPI application entry point for the local Electron Sidecar."""

from __future__ import annotations

import asyncio
import os
import signal
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from app.config.settings import Settings, get_settings
from app.db.session import init_database
from app.plugins.base import PluginRegistry
from app.plugins.photo.clip_engine import ClipEngine
from app.plugins.photo.face_engine import FaceEngine
from app.plugins.photo.fast_meta import PhotoAnalyzerPlugin
from app.plugins.photo.ocr_engine import OcrEngine
from app.plugins.video import VideoAnalyzerPlugin
from app.routers import ai_people, assets, dedup, organize, rename, sources, system, tags, taxonomy, views
from app.services.ai_pipeline import AiPipelineManager
from app.services.events import event_bus
from app.services.scanner import ScanManager
from app.services.updater import APP_VERSION, UpdateDownloadManager
from app.services.vector_search import VectorSearchIndex
from app.services.watcher import FolderWatcherManager


def create_app(
    custom_settings: Settings | None = None,
    *,
    face_engine: FaceEngine | None = None,
    clip_engine: ClipEngine | None = None,
    ocr_engine: OcrEngine | None = None,
) -> FastAPI:
    settings = custom_settings or get_settings()
    settings.ensure_dirs()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        init_database(settings.db_path)
        registry = PluginRegistry()
        photo_plugin = PhotoAnalyzerPlugin()
        registry.register(photo_plugin)
        registry.register(VideoAnalyzerPlugin())

        vector_index = VectorSearchIndex(settings.db_path)
        vector_index.reload_from_db()

        f_engine = face_engine or FaceEngine(settings.models_dir, settings.faces_dir)
        c_engine = clip_engine or ClipEngine(settings.models_dir)
        o_engine = ocr_engine or OcrEngine()

        scan_manager = ScanManager(settings=settings, registry=registry)
        ai_manager = AiPipelineManager(
            settings=settings,
            face_engine=f_engine,
            clip_engine=c_engine,
            ocr_engine=o_engine,
            vector_index=vector_index,
        )
        watcher_manager = FolderWatcherManager(
            settings=settings,
            registry=registry,
            scan_manager=scan_manager,
        )
        watcher_manager.sync_from_db()
        update_manager = UpdateDownloadManager(settings=settings)

        app.state.settings = settings
        app.state.registry = registry
        app.state.photo_plugin = photo_plugin
        app.state.scan_manager = scan_manager
        app.state.vector_index = vector_index
        app.state.ai_manager = ai_manager
        app.state.watcher_manager = watcher_manager
        app.state.update_manager = update_manager
        event_bus.bind_loop(asyncio.get_running_loop())
        ai_manager.ocr_queue.start()
        try:
            yield
        finally:
            watcher_manager.shutdown()
            ai_manager.shutdown()
            scan_manager.shutdown()

    app = FastAPI(
        title="文件处理桌面服务",
        version=APP_VERSION,
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def verify_sidecar_token(request: Request, call_next):
        if request.method == "OPTIONS" or request.url.path == "/healthz":
            return await call_next(request)
        token = settings.sidecar_token
        if token:
            auth_header = request.headers.get("Authorization", "")
            x_token = request.headers.get("X-Sidecar-Token", "")
            query_token = request.query_params.get("token", "")
            bearer = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
            if token not in {bearer, x_token, query_token}:
                return JSONResponse(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    content={"detail": "Invalid or missing Sidecar token"},
                )
        return await call_next(request)

    # Register CORSMiddleware LAST so it sits outermost and handles OPTIONS preflight + error headers
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok", "active_domains": ["photo"]}

    @app.post("/internal/shutdown")
    def internal_shutdown() -> dict:
        def _exit_soon() -> None:
            os.kill(os.getpid(), signal.SIGTERM)

        threading.Timer(0.15, _exit_soon).start()
        return {"shutting_down": True}

    @app.get("/api/events/stream")
    async def sse_events() -> StreamingResponse:
        return StreamingResponse(
            event_bus.stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    app.include_router(sources.router)
    app.include_router(taxonomy.router)
    app.include_router(assets.router)
    app.include_router(views.router)
    app.include_router(organize.router)
    app.include_router(dedup.router)
    app.include_router(ai_people.router)
    app.include_router(rename.router)
    app.include_router(tags.router)
    app.include_router(system.router)
    return app


app = create_app()
