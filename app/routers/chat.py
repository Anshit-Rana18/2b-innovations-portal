import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, joinedload

from app.database import UPLOAD_DIR, get_db
from app.models import (
    ChatHiddenMessage,
    ChatMember,
    ChatMessage,
    ChatRoom,
    ChatSavedMessage,
    StoredFile,
    User,
    utc_now,
)
from app.realtime import manager
from app.retention import apply_retention_for_user
from app.schemas import (
    ChatMessageOut,
    ChatRoomOut,
    CreateGroupRequest,
    DirectChatRequest,
    GroupMembersRequest,
    SendChatMessageRequest,
    UpdateGroupRequest,
    UserPublic,
)
from app.security import get_current_user

router = APIRouter(prefix="/api/chat", tags=["chat"])

MAX_IMAGE_BYTES = 2 * 1024 * 1024       # 2 MB for images (stored persistently in DB)
MAX_FILE_BYTES = 15 * 1024 * 1024       # 15 MB for documents / PDFs / archives (DB-safe persistence)
UNSEND_WINDOW = timedelta(minutes=15)   # 15-minute unsend limit
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"}


def _safe_filename(name: str) -> str:
    base = Path(name or "file").name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned[:120] or "file"


def _compute_delivery_status(msg: ChatMessage, members: list[ChatMember]) -> str:
    others = [m for m in members if m.user_id != msg.sender_id]
    if not others:
        return "read"
    if all(m.last_read_message_id >= msg.id for m in others):
        return "read"
    if all(m.last_delivered_message_id >= msg.id for m in others):
        return "delivered"
    return "sent"


def _serialize_message(
    msg: ChatMessage,
    saved_ids: set[int] | None = None,
    members: list[ChatMember] | None = None,
) -> ChatMessageOut:
    status_val = _compute_delivery_status(msg, members) if members is not None else "sent"
    return ChatMessageOut(
        id=msg.id,
        room_id=msg.room_id,
        sender=UserPublic.model_validate(msg.sender),
        content=msg.content,
        attachment_name=msg.attachment_name,
        attachment_mime=msg.attachment_mime,
        attachment_data=msg.attachment_data,
        attachment_url=msg.attachment_url,
        attachment_size=msg.attachment_size,
        is_saved=(msg.id in saved_ids) if saved_ids is not None else False,
        delivery_status=status_val,  # type: ignore[arg-type]
        created_at=msg.created_at,
    )


def _hidden_ids_for_user(db: Session, user_id: int) -> set[int]:
    return {
        row[0]
        for row in db.query(ChatHiddenMessage.message_id)
        .filter(ChatHiddenMessage.user_id == user_id)
        .all()
    }


def _saved_ids_for_user(db: Session, user_id: int) -> set[int]:
    return {
        row[0]
        for row in db.query(ChatSavedMessage.message_id)
        .filter(ChatSavedMessage.user_id == user_id)
        .all()
    }


def _room_owner_id(room: ChatRoom) -> int | None:
    if room.created_by is not None:
        return room.created_by
    owner = next((m for m in room.members if m.member_role == "owner"), None)
    return owner.user_id if owner else None


def _is_group_owner(room: ChatRoom, membership: ChatMember, user_id: int) -> bool:
    return membership.member_role == "owner" or room.created_by == user_id


def _serialize_room(
    room: ChatRoom,
    viewer_id: int,
    db: Session,
    hidden_ids: set[int] | None = None,
    saved_ids: set[int] | None = None,
) -> ChatRoomOut:
    members_sorted = sorted(room.members, key=lambda m: (m.user_id == viewer_id, m.user.full_name.lower()))
    member_users = [UserPublic.model_validate(m.user) for m in members_sorted]

    viewer_member = next((m for m in room.members if m.user_id == viewer_id), None)
    last_read_id = viewer_member.last_read_message_id if viewer_member else 0
    visible_from_id = viewer_member.visible_from_message_id if viewer_member else 0

    if hidden_ids is None:
        hidden_ids = _hidden_ids_for_user(db, viewer_id)
    if saved_ids is None:
        saved_ids = _saved_ids_for_user(db, viewer_id)

    last_msg_q = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(
            ChatMessage.room_id == room.id,
            ChatMessage.id > visible_from_id,
        )
    )
    if hidden_ids:
        last_msg_q = last_msg_q.filter(~ChatMessage.id.in_(list(hidden_ids)))
    last_msg = last_msg_q.order_by(ChatMessage.id.desc()).first()

    unread_q = db.query(ChatMessage).filter(
        ChatMessage.room_id == room.id,
        ChatMessage.id > max(last_read_id, visible_from_id),
        ChatMessage.sender_id != viewer_id,
    )
    if hidden_ids:
        unread_q = unread_q.filter(~ChatMessage.id.in_(list(hidden_ids)))
    unread_count = unread_q.count()

    if room.room_type == "direct":
        other = next((m.user for m in room.members if m.user_id != viewer_id), None)
        display_name = other.full_name if other else (viewer_member.user.full_name if viewer_member else "Direct Chat")
        description = other.role if other else ""
        avatar_url = other.avatar_url if other else None
    else:
        display_name = room.name or "Untitled Group"
        description = room.description or ""
        avatar_url = room.avatar_url

    return ChatRoomOut(
        id=room.id,
        name=display_name,
        description=description,
        avatar_url=avatar_url,
        room_type=room.room_type,  # type: ignore[arg-type]
        created_by=room.created_by,
        owner_id=_room_owner_id(room),
        members=member_users,
        unread_count=unread_count,
        last_message=_serialize_message(last_msg, saved_ids, room.members) if last_msg else None,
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


async def mark_delivered_for_user(db: Session, user_id: int) -> None:
    """Marks all current room messages as delivered for `user_id` and notifies senders live."""
    memberships = (
        db.query(ChatMember)
        .options(joinedload(ChatMember.room).joinedload(ChatRoom.members))
        .filter(ChatMember.user_id == user_id)
        .all()
    )
    updates: list[tuple[int, int, list[int]]] = []
    for m in memberships:
        latest = (
            db.query(ChatMessage.id)
            .filter(ChatMessage.room_id == m.room_id)
            .order_by(ChatMessage.id.desc())
            .first()
        )
        if latest and latest[0] > m.last_delivered_message_id:
            m.last_delivered_message_id = latest[0]
            db.add(m)
            other_ids = [om.user_id for om in m.room.members if om.user_id != user_id]
            if other_ids:
                updates.append((m.room_id, m.last_delivered_message_id, other_ids))

    if updates:
        db.commit()
        for room_id, deliv_id, other_ids in updates:
            await manager.send_to_users(
                other_ids,
                {
                    "type": "receipt_updated",
                    "room_id": room_id,
                    "user_id": user_id,
                    "last_delivered_message_id": deliv_id,
                },
            )


@router.get("/online")
def get_online_users(_current_user: User = Depends(get_current_user)):
    return {"online_user_ids": manager.get_online_user_ids()}


@router.post("/upload")
async def upload_chat_attachment(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    safe_name = _safe_filename(file.filename or "attachment")
    mime = (file.content_type or "application/octet-stream").lower()
    ext = Path(safe_name).suffix.lower()
    is_image = mime.startswith("image/") or ext in IMAGE_EXTS
    max_bytes = MAX_IMAGE_BYTES if is_image else MAX_FILE_BYTES
    limit_label = "2 MB" if is_image else "15 MB"

    stored_name = f"{uuid.uuid4().hex}_{safe_name}"
    chunks: list[bytes] = []
    total_bytes = 0

    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"{'Image' if is_image else 'File'} exceeds the {limit_label} maximum size.",
            )
        chunks.append(chunk)

    raw_bytes = b"".join(chunks)
    stored = StoredFile(
        stored_name=stored_name,
        original_name=safe_name,
        mime_type=mime,
        size_bytes=total_bytes,
        data=raw_bytes,
        uploader_id=current_user.id,
        created_at=utc_now(),
    )
    db.add(stored)
    db.commit()

    return {
        "attachment_name": safe_name,
        "attachment_mime": mime,
        "attachment_url": f"/api/chat/files/{stored_name}",
        "attachment_size": total_bytes,
    }


@router.get("/files/{stored_name}")
def download_chat_attachment(
    stored_name: str,
    download: bool = Query(default=False),
    _current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if "/" in stored_name or "\\" in stored_name or ".." in stored_name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid file path.")

    row = db.query(StoredFile).filter(StoredFile.stored_name == stored_name).first()
    if row:
        headers = {"Cache-Control": "private, max-age=86400"}
        if download:
            safe_disp = row.original_name.replace('"', "")
            headers["Content-Disposition"] = f'attachment; filename="{safe_disp}"'
            return Response(content=row.data, media_type="application/octet-stream", headers=headers)
        return Response(content=row.data, media_type=row.mime_type or "application/octet-stream", headers=headers)

    file_path = UPLOAD_DIR / stored_name
    if not file_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")

    original_name = stored_name.split("_", 1)[1] if "_" in stored_name else stored_name
    if download:
        return FileResponse(path=str(file_path), filename=original_name, media_type="application/octet-stream")
    return FileResponse(path=str(file_path))


@router.get("/rooms", response_model=list[ChatRoomOut])
async def list_chat_rooms(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    apply_retention_for_user(db, current_user)
    await mark_delivered_for_user(db, current_user.id)

    room_ids = [
        row[0]
        for row in db.query(ChatMember.room_id).filter(ChatMember.user_id == current_user.id).all()
    ]
    if not room_ids:
        return []

    hidden_ids = _hidden_ids_for_user(db, current_user.id)
    saved_ids = _saved_ids_for_user(db, current_user.id)
    rooms = (
        db.query(ChatRoom)
        .options(joinedload(ChatRoom.members).joinedload(ChatMember.user))
        .filter(ChatRoom.id.in_(room_ids))
        .order_by(ChatRoom.updated_at.desc())
        .all()
    )
    return [_serialize_room(r, current_user.id, db, hidden_ids=hidden_ids, saved_ids=saved_ids) for r in rooms]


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
        if member_ids - found_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more selected colleagues do not exist.",
            )

    now = utc_now()
    room = ChatRoom(
        name=payload.name,
        description=payload.description,
        avatar_url=payload.avatar_url,
        room_type="group",
        created_by=current_user.id,
        created_at=now,
        updated_at=now,
    )
    db.add(room)
    db.flush()

    db.add(
        ChatMember(
            room_id=room.id,
            user_id=current_user.id,
            member_role="owner",
            visible_from_message_id=0,
            joined_at=now,
        )
    )
    for uid in sorted(member_ids):
        db.add(
            ChatMember(
                room_id=room.id,
                user_id=uid,
                member_role="member",
                visible_from_message_id=0,
                joined_at=now,
            )
        )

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


@router.patch("/groups/{room_id}", response_model=ChatRoomOut)
async def update_group_settings(
    room_id: int,
    payload: UpdateGroupRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room, membership = _get_room_for_member(db, room_id, current_user.id)
    if room.room_type != "group":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only group chats can be edited.")
    if not _is_group_owner(room, membership, current_user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group creator (group admin) can update group name or icon.",
        )

    room.name = payload.name
    room.description = payload.description
    if "avatar_url" in payload.model_fields_set:
        room.avatar_url = payload.avatar_url
    room.updated_at = utc_now()
    db.add(room)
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
    room, membership = _get_room_for_member(db, room_id, current_user.id)
    if room.room_type != "group":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot add members to a direct chat.")
    if not _is_group_owner(room, membership, current_user.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group creator (group admin) can add participants.",
        )

    existing_ids = {m.user_id for m in room.members}
    new_ids = {uid for uid in payload.user_ids if uid not in existing_ids}
    if new_ids:
        users = db.query(User).filter(User.id.in_(list(new_ids))).all()
        if len(users) != len(new_ids):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid colleague ID.")

        latest_msg = (
            db.query(ChatMessage.id)
            .filter(ChatMessage.room_id == room.id)
            .order_by(ChatMessage.id.desc())
            .first()
        )
        visible_from_id = 0 if payload.include_history else (latest_msg[0] if latest_msg else 0)

        now = utc_now()
        for u in users:
            db.add(
                ChatMember(
                    room_id=room.id,
                    user_id=u.id,
                    member_role="member",
                    visible_from_message_id=visible_from_id,
                    last_read_message_id=visible_from_id,
                    last_delivered_message_id=visible_from_id,
                    joined_at=now,
                )
            )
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

    is_self_leave = user_id == current_user.id
    is_owner = _is_group_owner(room, membership, current_user.id)

    if not is_self_leave and not is_owner:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the group creator (group admin) can remove other participants.",
        )

    target_member = next((m for m in room.members if m.user_id == user_id), None)
    if not target_member:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not in group.")

    if not is_self_leave and target_member.member_role == "owner":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot remove the group admin.")

    db.delete(target_member)
    db.flush()

    if is_self_leave and is_owner:
        remaining = (
            db.query(ChatMember)
            .filter(ChatMember.room_id == room_id)
            .order_by(ChatMember.joined_at.asc())
            .first()
        )
        if remaining:
            remaining.member_role = "owner"
            room.created_by = remaining.user_id
            db.add(remaining)
            db.add(room)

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
async def list_room_messages(
    room_id: int,
    limit: int = Query(default=100, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    apply_retention_for_user(db, current_user)
    room, membership = _get_room_for_member(db, room_id, current_user.id)

    hidden_ids = _hidden_ids_for_user(db, current_user.id)
    saved_ids = _saved_ids_for_user(db, current_user.id)

    msg_q = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(
            ChatMessage.room_id == room_id,
            ChatMessage.id > membership.visible_from_message_id,
        )
    )
    if hidden_ids:
        msg_q = msg_q.filter(~ChatMessage.id.in_(list(hidden_ids)))

    messages = msg_q.order_by(ChatMessage.id.desc()).limit(limit).all()
    messages.reverse()

    if messages:
        latest_id = messages[-1].id
        changed = False
        if latest_id > membership.last_delivered_message_id:
            membership.last_delivered_message_id = latest_id
            changed = True
        if latest_id > membership.last_read_message_id:
            membership.last_read_message_id = latest_id
            changed = True
        if changed:
            db.add(membership)
            db.commit()
            other_ids = [m.user_id for m in room.members if m.user_id != current_user.id]
            if other_ids:
                await manager.send_to_users(
                    other_ids,
                    {
                        "type": "receipt_updated",
                        "room_id": room_id,
                        "user_id": current_user.id,
                        "last_delivered_message_id": membership.last_delivered_message_id,
                        "last_read_message_id": membership.last_read_message_id,
                    },
                )

    return [_serialize_message(m, saved_ids, room.members) for m in messages]


@router.post("/rooms/{room_id}/read")
async def mark_room_read(
    room_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    room, membership = _get_room_for_member(db, room_id, current_user.id)
    latest = (
        db.query(ChatMessage.id)
        .filter(ChatMessage.room_id == room_id)
        .order_by(ChatMessage.id.desc())
        .first()
    )
    if latest:
        changed = False
        if latest[0] > membership.last_delivered_message_id:
            membership.last_delivered_message_id = latest[0]
            changed = True
        if latest[0] > membership.last_read_message_id:
            membership.last_read_message_id = latest[0]
            changed = True
        if changed:
            db.add(membership)
            db.commit()
            other_ids = [m.user_id for m in room.members if m.user_id != current_user.id]
            if other_ids:
                await manager.send_to_users(
                    other_ids,
                    {
                        "type": "receipt_updated",
                        "room_id": room_id,
                        "user_id": current_user.id,
                        "last_delivered_message_id": membership.last_delivered_message_id,
                        "last_read_message_id": membership.last_read_message_id,
                    },
                )
    return {"ok": True}


@router.post("/rooms/{room_id}/clear")
def clear_chat_except_starred(
    room_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _, membership = _get_room_for_member(db, room_id, current_user.id)
    saved_ids = _saved_ids_for_user(db, current_user.id)
    hidden_ids = _hidden_ids_for_user(db, current_user.id)

    all_room_msg_ids = [
        row[0]
        for row in db.query(ChatMessage.id)
        .filter(
            ChatMessage.room_id == room_id,
            ChatMessage.id > membership.visible_from_message_id,
        )
        .all()
    ]
    now = utc_now()
    cleared_count = 0
    for mid in all_room_msg_ids:
        if mid not in saved_ids and mid not in hidden_ids:
            db.add(ChatHiddenMessage(message_id=mid, user_id=current_user.id, created_at=now))
            cleared_count += 1

    if all_room_msg_ids:
        membership.last_read_message_id = max(membership.last_read_message_id, max(all_room_msg_ids))
        db.add(membership)

    db.commit()
    return {"ok": True, "cleared_count": cleared_count, "kept_starred_count": len(saved_ids & set(all_room_msg_ids))}


@router.post("/rooms/{room_id}/messages", status_code=status.HTTP_201_CREATED, response_model=ChatMessageOut)
async def send_room_message(
    room_id: int,
    payload: SendChatMessageRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not payload.content and not payload.attachment_data and not payload.attachment_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a message or attach a file.",
        )

    room, membership = _get_room_for_member(db, room_id, current_user.id)
    now = utc_now()

    msg = ChatMessage(
        room_id=room.id,
        sender_id=current_user.id,
        content=payload.content,
        attachment_name=payload.attachment_name,
        attachment_mime=payload.attachment_mime,
        attachment_data=payload.attachment_data,
        attachment_url=payload.attachment_url,
        attachment_size=payload.attachment_size,
        created_at=now,
    )
    db.add(msg)
    db.flush()

    room.updated_at = now
    membership.last_read_message_id = msg.id
    membership.last_delivered_message_id = msg.id
    db.add(room)
    db.add(membership)

    # Mark delivered immediately for recipients currently connected via WebSocket
    online_ids = set(manager.get_online_user_ids())
    for m in room.members:
        if m.user_id != current_user.id and m.user_id in online_ids:
            if msg.id > m.last_delivered_message_id:
                m.last_delivered_message_id = msg.id
                db.add(m)

    db.commit()

    msg = (
        db.query(ChatMessage)
        .options(joinedload(ChatMessage.sender))
        .filter(ChatMessage.id == msg.id)
        .first()
    )
    assert msg is not None
    msg_out = _serialize_message(msg, set(), room.members)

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


@router.post("/messages/{message_id}/save")
def toggle_save_chat_message(
    message_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    msg = db.query(ChatMessage).filter(ChatMessage.id == message_id).first()
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found.")
    _get_room_for_member(db, msg.room_id, current_user.id)

    existing = (
        db.query(ChatSavedMessage)
        .filter(
            ChatSavedMessage.message_id == message_id,
            ChatSavedMessage.user_id == current_user.id,
        )
        .first()
    )
    if existing:
        db.delete(existing)
        db.commit()
        return {"message_id": message_id, "is_saved": False}

    db.add(ChatSavedMessage(message_id=message_id, user_id=current_user.id))
    db.commit()
    return {"message_id": message_id, "is_saved": True}


@router.delete("/messages/{message_id}")
async def delete_chat_message(
    message_id: int,
    for_everyone: bool = Query(default=False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    msg = db.query(ChatMessage).filter(ChatMessage.id == message_id).first()
    if not msg:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found.")
    room, membership = _get_room_for_member(db, msg.room_id, current_user.id)

    if for_everyone:
        can_delete_all = (
            msg.sender_id == current_user.id
            or (room.room_type == "group" and _is_group_owner(room, membership, current_user.id))
        )
        if not can_delete_all:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the sender or group admin can unsend this message.",
            )

        msg_time = msg.created_at if msg.created_at.tzinfo is not None else msg.created_at.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - msg_time > UNSEND_WINDOW:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsend is only available within 15 minutes of sending.",
            )

        member_ids = [m.user_id for m in room.members]
        att_url = msg.attachment_url
        db.delete(msg)
        db.flush()
        if att_url and att_url.startswith("/api/chat/files/"):
            sname = att_url.rsplit("/", 1)[-1]
            still_used = db.query(ChatMessage.id).filter(ChatMessage.attachment_url == att_url).first()
            if not still_used:
                db.query(StoredFile).filter(StoredFile.stored_name == sname).delete()
        db.commit()
        await manager.send_to_users(
            member_ids,
            {"type": "chat_message_deleted", "room_id": room.id, "message_id": message_id},
        )
        return {"ok": True, "deleted_for_everyone": True}

    saved = (
        db.query(ChatSavedMessage)
        .filter(
            ChatSavedMessage.message_id == message_id,
            ChatSavedMessage.user_id == current_user.id,
        )
        .first()
    )
    if saved:
        db.delete(saved)

    hidden = (
        db.query(ChatHiddenMessage)
        .filter(
            ChatHiddenMessage.message_id == message_id,
            ChatHiddenMessage.user_id == current_user.id,
        )
        .first()
    )
    if not hidden:
        db.add(ChatHiddenMessage(message_id=message_id, user_id=current_user.id))
    db.commit()
    return {"ok": True, "deleted": True}
