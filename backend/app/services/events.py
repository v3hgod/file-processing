"""Thread-safe async EventBus for Server-Sent Events (SSE) notifications."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any


@dataclass(slots=True)
class ServerEvent:
    event: str
    data: dict[str, Any]


class EventBus:
    """Broadcasts scan, indexing, and taxonomy events to connected SSE subscribers."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[ServerEvent]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self) -> asyncio.Queue[ServerEvent]:
        queue: asyncio.Queue[ServerEvent] = asyncio.Queue(maxsize=256)
        self._subscribers.add(queue)
        return queue

    def unsubscribe(self, queue: asyncio.Queue[ServerEvent]) -> None:
        self._subscribers.discard(queue)

    def publish_sync(self, event: str, data: dict[str, Any]) -> None:
        """Publish from worker threads safely onto the FastAPI event loop."""
        payload = ServerEvent(event=event, data=data)
        loop = self._loop
        if loop is not None and loop.is_running():
            loop.call_soon_threadsafe(self._dispatch, payload)
        else:
            self._dispatch(payload)

    def _dispatch(self, payload: ServerEvent) -> None:
        for queue in self._subscribers:
            if queue.full():
                # A slow renderer can catch up from the database. Keep its
                # subscription alive so it also receives subsequent events.
                while not queue.empty():
                    queue.get_nowait()
                queue.put_nowait(ServerEvent(event="system.resync", data={}))
            queue.put_nowait(payload)

    async def stream(self) -> AsyncIterator[str]:
        queue = self.subscribe()
        try:
            yield f"event: system.connected\ndata: {json.dumps({'ok': True})}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(queue.get(), timeout=15.0)
                    serialized = json.dumps(msg.data, ensure_ascii=False)
                    yield f"event: {msg.event}\ndata: {serialized}\n\n"
                except TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            self.unsubscribe(queue)


event_bus = EventBus()
