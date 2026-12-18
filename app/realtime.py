import asyncio
from collections import defaultdict
from fastapi import WebSocket


class ConnectionManager:
    """Manages concurrent WebSocket connections per user for real-time mail, chat, and presence."""

    def __init__(self) -> None:
        self._connections: dict[int, set[WebSocket]] = defaultdict(set)
        self._lock = asyncio.Lock()

    async def connect(self, user_id: int, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections[user_id].add(websocket)
        await self.broadcast_presence()

    async def disconnect(self, user_id: int, websocket: WebSocket) -> None:
        should_broadcast = False
        async with self._lock:
            sockets = self._connections.get(user_id)
            if sockets and websocket in sockets:
                sockets.discard(websocket)
            if sockets is not None and len(sockets) == 0:
                self._connections.pop(user_id, None)
                should_broadcast = True
        if should_broadcast:
            await self.broadcast_presence()

    def get_online_user_ids(self) -> list[int]:
        return sorted(self._connections.keys())

    async def send_to_users(self, user_ids: set[int] | list[int], payload: dict) -> None:
        targets: list[tuple[int, WebSocket]] = []
        async with self._lock:
            for uid in set(user_ids):
                for ws in self._connections.get(uid, ()):
                    targets.append((uid, ws))

        if not targets:
            return

        async def _safe_send(uid: int, ws: WebSocket) -> tuple[int, WebSocket] | None:
            try:
                await ws.send_json(payload)
                return None
            except Exception:
                return (uid, ws)

        results = await asyncio.gather(*(_safe_send(uid, ws) for uid, ws in targets))
        stale = [item for item in results if item is not None]
        if stale:
            async with self._lock:
                for uid, ws in stale:
                    sockets = self._connections.get(uid)
                    if sockets:
                        sockets.discard(ws)
                        if not sockets:
                            self._connections.pop(uid, None)

    async def broadcast_all(self, payload: dict) -> None:
        async with self._lock:
            user_ids = list(self._connections.keys())
        await self.send_to_users(user_ids, payload)

    async def broadcast_presence(self) -> None:
        await self.broadcast_all(
            {
                "type": "presence",
                "online_user_ids": self.get_online_user_ids(),
            }
        )


manager = ConnectionManager()
