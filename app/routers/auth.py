from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models import User
from app.schemas import (
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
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
def register(
    payload: RegisterRequest,
    response: Response,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    internal_email = f"{payload.username}{settings.INTERNAL_EMAIL_SUFFIX}"

    existing = db.query(User).filter(User.internal_email == internal_email).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"The internal email {internal_email} is already registered.",
        )

    user = User(
        full_name=payload.full_name,
        internal_email=internal_email,
        password_hash=hash_password(payload.password),
        role=payload.role,
        avatar_color=pick_avatar_color(internal_email),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token(user.id, user.internal_email, payload.remember_me)
    _set_auth_cookie(response, token, payload.remember_me)
    return {"user": UserPublic.model_validate(user)}


@router.post("/login")
def login(
    payload: LoginRequest,
    response: Response,
    db: Session = Depends(get_db),
):
    settings = get_settings()
    email = payload.internal_email
    if "@" not in email:
        email = f"{email}{settings.INTERNAL_EMAIL_SUFFIX}"

    user = db.query(User).filter(User.internal_email == email).first()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid internal email or password.",
        )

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
