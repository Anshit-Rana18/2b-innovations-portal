from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import jwt
from fastapi import Cookie, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models import User

AVATAR_PALETTE = [
    "#d97706",  # Warm Amber
    "#059669",  # Emerald
    "#ea580c",  # Burnt Orange
    "#ca8a04",  # Gold
    "#0891b2",  # Teal Cyan
    "#be123c",  # Rose
    "#65a30d",  # Olive Lime
    "#57534e",  # Warm Stone
]


def pick_avatar_color(seed_str: str) -> str:
    idx = sum(ord(c) for c in seed_str) % len(AVATAR_PALETTE)
    return AVATAR_PALETTE[idx]


def hash_password(password: str) -> str:
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def create_access_token(user_id: int, internal_email: str, remember_me: bool = True) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    if remember_me:
        expire = now + timedelta(days=settings.REMEMBER_ME_EXPIRE_DAYS)
    else:
        expire = now + timedelta(hours=settings.SESSION_EXPIRE_HOURS)
    payload = {
        "sub": str(user_id),
        "email": internal_email,
        "iat": now,
        "exp": expire,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm="HS256")


def decode_access_token(token: str) -> Optional[dict]:
    settings = get_settings()
    try:
        return jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


def get_user_from_token(token: str | None, db: Session) -> User | None:
    if not token:
        return None
    payload = decode_access_token(token)
    if not payload or "sub" not in payload:
        return None
    try:
        user_id = int(payload["sub"])
    except (TypeError, ValueError):
        return None
    return db.query(User).filter(User.id == user_id).first()


def get_optional_current_user(
    db: Session = Depends(get_db),
    tobe_session: str | None = Cookie(default=None),
) -> User | None:
    return get_user_from_token(tobe_session, db)


def get_current_user(
    user: User | None = Depends(get_optional_current_user),
) -> User:
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    return user


def get_current_admin(
    current_user: User = Depends(get_current_user),
) -> User:
    if not current_user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin privileges required for this action.",
        )
    return current_user
