from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import ChatRoom, User
from app.realtime import manager
from app.schemas import AdminCreateUserRequest, AdminRoleUpdateRequest, UserPublic
from app.security import get_current_admin, hash_password, pick_avatar_color

router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.get("/users", response_model=list[UserPublic])
def list_all_users(
    _admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    users = db.query(User).order_by(User.is_admin.desc(), User.full_name.asc()).all()
    return [UserPublic.model_validate(u) for u in users]


@router.post("/users", status_code=status.HTTP_201_CREATED, response_model=UserPublic)
async def create_user_by_admin(
    payload: AdminCreateUserRequest,
    _admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    existing = db.query(User).filter(User.internal_email == payload.email).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"The Gmail account {payload.email} is already registered.",
        )

    user = User(
        full_name=payload.full_name,
        internal_email=payload.email,
        password_hash=hash_password(payload.password),
        role=payload.role,
        is_admin=payload.is_admin,
        avatar_color=pick_avatar_color(payload.email),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    user_out = UserPublic.model_validate(user)
    await manager.broadcast_all({"type": "directory_updated", "user": user_out.model_dump(mode="json")})
    return user_out


@router.patch("/users/{user_id}/role", response_model=UserPublic)
async def update_user_admin_role(
    user_id: int,
    payload: AdminRoleUpdateRequest,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    if target.id == admin.id and not payload.is_admin:
        admin_count = db.query(User).filter(User.is_admin.is_(True)).count()
        if admin_count <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cannot remove admin privileges from the only admin.",
            )

    target.is_admin = payload.is_admin
    db.add(target)
    db.commit()
    db.refresh(target)

    user_out = UserPublic.model_validate(target)
    await manager.broadcast_all({"type": "directory_updated", "user": user_out.model_dump(mode="json")})
    return user_out


@router.delete("/users/{user_id}")
async def remove_user_by_admin(
    user_id: int,
    admin: User = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    if user_id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot remove your own active admin account.",
        )

    target = db.query(User).filter(User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

    # Clean up direct chat rooms involving the removed user
    direct_rooms = (
        db.query(ChatRoom)
        .filter(ChatRoom.room_type == "direct")
        .all()
    )
    for rm in direct_rooms:
        if rm.direct_key:
            parts = rm.direct_key.split(":")
            if str(user_id) in parts:
                db.delete(rm)

    db.delete(target)
    db.commit()

    await manager.broadcast_all({"type": "user_removed", "user_id": user_id})
    return {"ok": True, "removed_user_id": user_id}
