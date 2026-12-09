from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas import UserPublic
from app.security import get_current_user

router = APIRouter(prefix="/api/users", tags=["users"])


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
    # Put colleagues ahead of current user for quicker autocomplete, while still allowing self-send
    users.sort(key=lambda u: (u.id == current_user.id, u.full_name.lower()))
    return [UserPublic.model_validate(u) for u in users]
