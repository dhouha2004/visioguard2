import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/webrtc", tags=["webrtc-room-signaling"])

FORWARDABLE_MESSAGE_TYPES = {
    "offer",
    "answer",
    "ice-candidate",
    "hangup",
    "restart",
}


class ConnectionManager:
    def __init__(self):
        self.rooms: dict[str, list[WebSocket]] = {}

    async def connect(self, websocket: WebSocket, room_id: str) -> bool:
        await websocket.accept()

        room = self.rooms.setdefault(room_id, [])
        if len(room) >= 2:
            logger.warning("Rejected WebRTC room join for '%s': room is full", room_id)
            await websocket.send_json({"type": "error", "message": "Room is full"})
            await websocket.close(code=4000, reason="Room is full")
            return False

        room.append(websocket)
        participant_index = len(room) - 1
        role = "caller" if participant_index == 0 else "callee"

        logger.info(
            "Client joined WebRTC room '%s' - %s/2 participants (%s)",
            room_id,
            len(room),
            role,
        )

        await websocket.send_json(
            {
                "type": "joined",
                "room_id": room_id,
                "role": role,
                "participants": len(room),
            }
        )

        if len(room) == 2:
            await self.broadcast_room(
                room_id,
                {
                    "type": "ready",
                    "room_id": room_id,
                    "participants": 2,
                },
            )

        return True

    def disconnect(self, websocket: WebSocket, room_id: str) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return

        remaining_connections = [ws for ws in room if ws is not websocket]
        if remaining_connections:
            self.rooms[room_id] = remaining_connections
            logger.info(
                "Client left WebRTC room '%s' - %s/2 remaining",
                room_id,
                len(remaining_connections),
            )
            return

        self.rooms.pop(room_id, None)
        logger.info("WebRTC room '%s' closed - no participants remaining", room_id)

    async def relay(self, message: str, sender: WebSocket, room_id: str) -> int:
        room = self.rooms.get(room_id)
        if not room:
            return 0

        dead_connections: list[WebSocket] = []
        relayed = 0

        for ws in room:
            if ws is sender:
                continue

            try:
                await ws.send_text(message)
                relayed += 1
            except Exception:
                dead_connections.append(ws)

        for ws in dead_connections:
            self.disconnect(ws, room_id)

        return relayed

    async def broadcast_room(self, room_id: str, payload: dict) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return

        dead_connections: list[WebSocket] = []
        for ws in room:
            try:
                await ws.send_json(payload)
            except Exception:
                dead_connections.append(ws)

        for ws in dead_connections:
            self.disconnect(ws, room_id)

    async def broadcast_disconnect(self, room_id: str) -> None:
        await self.broadcast_room(
            room_id,
            {
                "type": "peer-disconnected",
                "room_id": room_id,
            },
        )

    def room_info(self) -> dict[str, int]:
        return {room_id: len(connections) for room_id, connections in self.rooms.items()}

    def reset(self) -> None:
        self.rooms.clear()


manager = ConnectionManager()


@router.get("")
async def root():
    return {
        "status": "WebRTC room signaling server is running",
        "allowed_message_types": sorted(FORWARDABLE_MESSAGE_TYPES),
        "rooms": manager.room_info(),
    }


@router.get("/rooms")
async def list_rooms():
    return {"rooms": manager.room_info()}


@router.websocket("/ws/{room_id}")
async def websocket_endpoint(websocket: WebSocket, room_id: str):
    connected = await manager.connect(websocket, room_id)
    if not connected:
        return

    try:
        while True:
            raw = await websocket.receive_text()
            if raw == "ping":
                await websocket.send_text("pong")
                continue

            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                logger.warning("Invalid JSON payload received for WebRTC room '%s'", room_id)
                await websocket.send_json({"type": "error", "message": "Invalid JSON payload"})
                continue

            msg_type = message.get("type", "unknown")
            logger.info("WebRTC room '%s' received signal '%s'", room_id, msg_type)

            if msg_type in FORWARDABLE_MESSAGE_TYPES:
                relayed = await manager.relay(raw, websocket, room_id)
                logger.info(
                    "Relayed WebRTC signal '%s' for room '%s' to %s peer(s)",
                    msg_type,
                    room_id,
                    relayed,
                )
            else:
                logger.warning(
                    "Unsupported WebRTC signal '%s' for room '%s'",
                    msg_type,
                    room_id,
                )
                await websocket.send_json(
                    {
                        "type": "error",
                        "message": f"Unsupported message type: {msg_type}",
                    }
                )

    except WebSocketDisconnect:
        manager.disconnect(websocket, room_id)
        await manager.broadcast_disconnect(room_id)

    except Exception:
        logger.exception("Unexpected error in WebRTC room '%s'", room_id)
        manager.disconnect(websocket, room_id)
        await manager.broadcast_disconnect(room_id)
