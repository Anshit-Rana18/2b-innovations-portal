from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User, UserContactAlias, utc_now
from app.schemas import ContactAliasIn, ContactAliasOut, UserPublic
from app.security import get_current_user

router = APIRouter(prefix="/api/users", tags=["users"])


@router.get("/directory", response_model=list[UserPublic])
def list_directory(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Fetch full colleague directory once without hitting search queries."""
    users = db.query(User).order_by(User.full_name.asc()).all()
    users.sort(key=lambda u: (u.id == current_user.id, u.full_name.lower()))
    return [UserPublic.model_validate(u) for u in users]


@router.get("/search", response_model=list[UserPublic])
def search_colleagues(
    q: str = Query(default="", max_length=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    query = db.query(User)
    term = q.strip()
    if term:
        pattern = f"%{term}%"
        query = query.filter(
            or_(
                User.full_name.ilike(pattern),
                User.internal_email.ilike(pattern),
                User.role.ilike(pattern),
            )
        )
    users = query.order_by(User.full_name.asc()).limit(20).all()
    users.sort(key=lambda u: (u.id == current_user.id, u.full_name.lower()))
    return [UserPublic.model_validate(u) for u in users]


@router.get("/contacts", response_model=list[ContactAliasOut])
def list_contact_aliases(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(UserContactAlias)
        .filter(UserContactAlias.owner_id == current_user.id)
        .all()
    )
    return [
        ContactAliasOut(contact_user_id=r.contact_user_id, nickname=r.nickname)
        for r in rows
    ]


@router.put("/contacts/{contact_user_id}", response_model=ContactAliasOut)
def upsert_contact_alias(
    contact_user_id: int,
    payload: ContactAliasIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if contact_user_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot set a contact nickname for yourself.",
        )
    target = db.query(User).filter(User.id == contact_user_id).first()
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Colleague not found.")

    existing = (
        db.query(UserContactAlias)
        .filter(
            UserContactAlias.owner_id == current_user.id,
            UserContactAlias.contact_user_id == contact_user_id,
        )
        .first()
    )

    if not payload.nickname:
        if existing:
            db.delete(existing)
            db.commit()
        return ContactAliasOut(contact_user_id=contact_user_id, nickname="")

    if existing:
        existing.nickname = payload.nickname
        existing.updated_at = utc_now()
        db.add(existing)
    else:
        db.add(
            UserContactAlias(
                owner_id=current_user.id,
                contact_user_id=contact_user_id,
                nickname=payload.nickname,
                updated_at=utc_now(),
            )
        )
    db.commit()
    return ContactAliasOut(contact_user_id=contact_user_id, nickname=payload.nickname)
