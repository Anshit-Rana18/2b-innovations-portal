from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from app.config import get_settings
from app.database import SessionLocal
from app.models import ChatMember
from app.realtime import manager
from app.routers.chat import mark_delivered_for_user
from app.security import get_user_from_token

router = APIRouter(tags=["ws"])


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    settings = get_settings()
    token = websocket.cookies.get(settings.COOKIE_NAME)

    db = SessionLocal()
    try:
        user = get_user_from_token(token, db)
    finally:
        db.close()

    if not user:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    user_id = user.id
    user_name = user.full_name
    await manager.connect(user_id, websocket)

    # Mark pending messages as delivered as soon as the user comes online
    db_deliv = SessionLocal()
    try:
        await mark_delivered_for_user(db_deliv, user_id)
    finally:
        db_deliv.close()

    try:
        await websocket.send_json(
            {
                "type": "connected",
                "user_id": user_id,
                "online_user_ids": manager.get_online_user_ids(),
            }
        )
    except Exception:
        await manager.disconnect(user_id, websocket)
        return

    try:
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
            elif msg_type == "typing":
                room_id = data.get("room_id")
                if isinstance(room_id, int):
                    db_check = SessionLocal()
                    try:
                        members = (
                            db_check.query(ChatMember.user_id)
                            .filter(ChatMember.room_id == room_id)
                            .all()
                        )
                        member_ids = [row[0] for row in members]
                    finally:
                        db_check.close()

                    if user_id in member_ids:
                        targets = [uid for uid in member_ids if uid != user_id]
                        if targets:
                            await manager.send_to_users(
                                targets,
                                {
                                    "type": "typing",
                                    "room_id": room_id,
                                    "user_id": user_id,
                                    "full_name": user_name,
                                },
                            )
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        await manager.disconnect(user_id, websocket)
