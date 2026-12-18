from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.models import ChatMember, ChatMessage, ChatRoom, User, utc_now
from app.realtime import manager
from app.schemas import (
    ChatMessageOut,
    ChatRoomOut,
    CreateGroupRequest,
    DirectChatRequest,
    GroupMembersRequest,
    SendChatMessageRequest,
    UserPublic,
)
from app.security import get_current_user

router = APIRouter(prefix="/api/chat", tags=["chat"])


def _serialize_message(msg: ChatMessage) -> ChatMessageOut:
    return ChatMessageOut(
        id=msg.id,
        room_id=msg.room_id,
        sender=UserPublic.model_validate(msg.sender),
        content=msg.content,
        created_at=msg.created_at,
    )


def _serialize_room(room: ChatRoom, viewer_id: int, db: Session) -> ChatRoomOut:
    members_sorted = sorted(room.members, key=lambda m: (m.user_id == viewer_id, m.user.full_name.lower()))
    member_users = [UserPublic.model_validate(m.user) for m in members_sorted]

    viewer_member = next((m for m in room.members if m.user_id == viewer_id), None)
    last_read_id = viewer_member.last_read_message_id if viewer_member else 0

    last_msg = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(ChatMessage.room_id == room.id)
        .order_by(ChatMessage.id.desc())
        .first()
    )

    unread_count = (
        db.query(ChatMessage)
        .filter(
            ChatMessage.room_id == room.id,
            ChatMessage.id > last_read_id,
            ChatMessage.sender_id != viewer_id,
        )
        .count()
    )

    if room.room_type == "direct":
        other = next((m.user for m in room.members if m.user_id != viewer_id), None)
        display_name = other.full_name if other else (viewer_member.user.full_name if viewer_member else "Direct Chat")
        description = other.internal_email if other else ""
    else:
        display_name = room.name or "Untitled Group"
        description = room.description or ""

    return ChatRoomOut(
        id=room.id,
        name=display_name,
        description=description,
        room_type=room.room_type,  # type: ignore[arg-type]
        members=member_users,
        unread_count=unread_count,
        last_message=_serialize_message(last_msg) if last_msg else None,
        updated_at=room.updated_at,
    )


def _get_room_for_member(db: Session, room_id: int, user_id: int) -> tuple[ChatRoom, ChatMember]:
    room = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id == room_id)
        .first()
    )
    if not room:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Chat room not found.")
    membership = next((m for m in room.members if m.user_id == user_id), None)
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You are not a member of this chat.")
    return room, membership


async def _push_room_updates(room: ChatRoom, db: Session, event_type: str = "room_updated") -> None:
    for member in room.members:
        room_out = _serialize_room(room, member.user_id, db).model_dump(mode="json")
        await manager.send_to_users(
            [member.user_id],
            {"type": event_type, "room": room_out},
        )


@router.get("/online")
def get_online_users(_current_user: User = Depends(get_current_user)):
    return {"online_user_ids": manager.get_online_user_ids()}


@router.get("/rooms", response_model=list[ChatRoomOut])
def list_chat_rooms(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room_ids = [
        row[0]
        for row in db.query(ChatMember.room_id).filter(ChatMember.user_id == current_user.id).all()
    ]
    if not room_ids:
        return []

    rooms = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id.in_(room_ids))
        .order_by(ChatRoom.updated_at.desc())
        .all()
    )
    return [_serialize_room(r, current_user.id, db) for r in rooms]


@router.post("/direct", response_model=ChatRoomOut)
async def start_direct_chat(
    payload: DirectChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == payload.target_user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Colleague not found.")

    a, b = sorted([current_user.id, target.id])
    direct_key = f"{a}:{b}"

    existing = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.direct_key == direct_key)
        .first()
    )
    if existing:
        return _serialize_room(existing, current_user.id, db)

    now = utc_now()
    room = ChatRoom(
        room_type="direct",
        direct_key=direct_key,
        created_by=current_user.id,
        created_at=now,
        updated_at=now,
    )
    db.add(room)
    db.flush()

    db.add(ChatMember(room_id=room.id, user_id=current_user.id, member_role="owner", joined_at=now))
    if target.id != current_user.id:
        db.add(ChatMember(room_id=room.id, user_id=target.id, member_role="member", joined_at=now))

    db.commit()
    room = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id == room.id)
        .first()
    )
    assert room is not None
    await _push_room_updates(room, db)
    return _serialize_room(room, current_user.id, db)


@router.post("/groups", status_code=status.HTTP_201_CREATED, response_model=ChatRoomOut)
async def create_group_chat(
    payload: CreateGroupRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member_ids = {uid for uid in payload.member_ids if uid != current_user.id}
    if member_ids:
        found = db.query(User.id).filter(User.id.in_(list(member_ids))).all()
        found_ids = {row[0] for row in found}
        missing = member_ids - found_ids
        if missing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more selected colleagues do not exist.",
            )

    now = utc_now()
    room = ChatRoom(
        name=payload.name,
        description=payload.description,
        room_type="group",
        created_by=current_user.id,
        created_at=now,
        updated_at=now,
    )
    db.add(room)
    db.flush()

    db.add(ChatMember(room_id=room.id, user_id=current_user.id, member_role="owner", joined_at=now))
    for uid in sorted(member_ids):
        db.add(ChatMember(room_id=room.id, user_id=uid, member_role="member", joined_at=now))

    db.commit()
    room = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id == room.id)
        .first()
    )
    assert room is not None
    await _push_room_updates(room, db)
    return _serialize_room(room, current_user.id, db)


@router.post("/groups/{room_id}/members", response_model=ChatRoomOut)
async def add_group_members(
    room_id: int,
    payload: GroupMembersRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room, _ = _get_room_for_member(db, room_id, current_user.id)
    if room.room_type != "group":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot add members to a direct chat.")

    existing_ids = {m.user_id for m in room.members}
    new_ids = {uid for uid in payload.user_ids if uid not in existing_ids}
    if new_ids:
        users = db.query(User).filter(User.id.in_(list(new_ids))).all()
        if len(users) != len(new_ids):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid colleague ID.")
        now = utc_now()
        for u in users:
            db.add(ChatMember(room_id=room.id, user_id=u.id, member_role="member", joined_at=now))
        db.commit()

    room = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id == room.id)
        .first()
    )
    assert room is not None
    await _push_room_updates(room, db)
    return _serialize_room(room, current_user.id, db)


@router.delete("/groups/{room_id}/members/{user_id}")
async def remove_group_member(
    room_id: int,
    user_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room, membership = _get_room_for_member(db, room_id, current_user.id)
    if room.room_type != "group":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot leave or remove from direct chat.")

    if user_id != current_user.id and membership.member_role != "owner" and not current_user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only group owner or admin can remove members.")

    target_member = next((m for m in room.members if m.user_id == user_id), None)
    if not target_member:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not in group.")

    db.delete(target_member)
    db.commit()

    await manager.send_to_users([user_id], {"type": "room_removed", "room_id": room_id})
    refreshed = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id == room_id)
        .first()
    )
    if refreshed and refreshed.members:
        await _push_room_updates(refreshed, db)
    return {"ok": True}


@router.get("/rooms/{room_id}/messages", response_model=list[ChatMessageOut])
def list_room_messages(
    room_id: int,
    limit: int = Query(default=100, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _, membership = _get_room_for_member(db, room_id, current_user.id)

    messages = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(ChatMessage.room_id == room_id)
        .order_by(ChatMessage.id.desc())
        .limit(limit)
        .all()
    )
    messages.reverse()

    if messages:
        latest_id = messages[-1].id
        if latest_id > membership.last_read_message_id:
            membership.last_read_message_id = latest_id
            db.add(membership)
            db.commit()

    return [_serialize_message(m) for m in messages]


@router.post("/rooms/{room_id}/read")
def mark_room_read(
    room_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _, membership = _get_room_for_member(db, room_id, current_user.id)
    latest = (
        db.query(ChatMessage.id)
        .filter(ChatMessage.room_id == room_id)
        .order_by(ChatMessage.id.desc())
        .first()
    )
    if latest and latest[0] > membership.last_read_message_id:
        membership.last_read_message_id = latest[0]
        db.add(membership)
        db.commit()
    return {"ok": True}


@router.post("/rooms/{room_id}/messages", status_code=status.HTTP_201_CREATED, response_model=ChatMessageOut)
async def send_room_message(
    room_id: int,
    payload: SendChatMessageRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room, membership = _get_room_for_member(db, room_id, current_user.id)
    now = utc_now()

    msg = ChatMessage(
        room_id=room.id,
        sender_id=current_user.id,
        content=payload.content,
        created_at=now,
    )
    db.add(msg)
    db.flush()

    room.updated_at = now
    membership.last_read_message_id = msg.id
    db.add(room)
    db.add(membership)
    db.commit()

    msg = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(ChatMessage.id == msg.id)
        .first()
    )
    assert msg is not None
    msg_out = _serialize_message(msg)

    recipient_ids = {m.user_id for m in room.members}
    room_label = room.name if room.room_type == "group" else current_user.full_name
    await manager.send_to_users(
        recipient_ids,
        {
            "type": "new_chat_message",
            "room_id": room.id,
            "room_name": room_label or "Chat",
            "room_type": room.room_type,
            "message": msg_out.model_dump(mode="json"),
        },
    )
    return msg_out
