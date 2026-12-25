from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models import User
from app.realtime import manager
from app.retention import apply_retention_for_user
from app.schemas import (
    ChangePasswordRequest,
    LanguageUpdateRequest,
    LoginRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    RetentionSettingsRequest,
    UserPublic,
)
from app.security import (
    create_access_token,
    get_current_user,
    hash_password,
    pick_avatar_color,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_auth_cookie(response: Response, token: str, remember_me: bool) -> None:
    settings = get_settings()
    max_age = settings.REMEMBER_ME_EXPIRE_DAYS * 86400 if remember_me else None
    response.set_cookie(
        key=settings.COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.COOKIE_SECURE,
        max_age=max_age,
        path="/",
    )


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    response: Response,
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
        is_admin=False,
        avatar_color=pick_avatar_color(payload.email),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.internal_email, payload.remember_me)
    _set_auth_cookie(response, token, payload.remember_me)

    user_out = UserPublic.model_validate(user)
    await manager.broadcast_all({"type": "directory_updated", "user": user_out.model_dump(mode="json")})
    return {"user": user_out}


@router.post("/login")
def login(
    payload: LoginRequest,
    response: Response,
    db: Session = Depends(get_db),
):
    user = db.query(User).filter(User.internal_email == payload.email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Gmail address or password.",
        )

    apply_retention_for_user(db, user)
    token = create_access_token(user.id, user.internal_email, payload.remember_me)
    _set_auth_cookie(response, token, payload.remember_me)
    return {"user": UserPublic.model_validate(user)}


@router.post("/logout")
def logout(response: Response):
    settings = get_settings()
    response.delete_cookie(key=settings.COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me")
def me(current_user: User = Depends(get_current_user)):
    return {"user": UserPublic.model_validate(current_user)}


@router.patch("/profile")
async def update_profile(
    payload: ProfileUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    current_user.full_name = payload.full_name
    current_user.role = payload.role
    if "avatar_url" in payload.model_fields_set:
        current_user.avatar_url = payload.avatar_url
    db.add(current_user)
    db.commit()
    db.refresh(current_user)

    user_out = UserPublic.model_validate(current_user)
    await manager.broadcast_all({"type": "directory_updated", "user": user_out.model_dump(mode="json")})
    return {"user": user_out}


@router.patch("/retention")
def update_retention_settings(
    payload: RetentionSettingsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    current_user.mail_retention_days = payload.mail_retention_days
    current_user.chat_retention_days = payload.chat_retention_days
    db.add(current_user)
    db.commit()
    db.refresh(current_user)

    cleanup = apply_retention_for_user(db, current_user)
    return {"user": UserPublic.model_validate(current_user), "cleanup": cleanup}


@router.patch("/language")
def update_language(
    payload: LanguageUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    current_user.language = payload.language
    db.add(current_user)
    db.commit()
    db.refresh(current_user)
    return {"user": UserPublic.model_validate(current_user)}


@router.post("/change-password")
def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if payload.new_password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirmation do not match.",
        )
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )
    if payload.current_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from your current password.",
        )

    current_user.password_hash = hash_password(payload.new_password)
    db.add(current_user)
    db.commit()
    return {"ok": True, "message": "Password updated successfully."}
