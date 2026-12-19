from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from app.database import get_db
from app.models import ChatHiddenMessage, ChatMember, ChatMessage, Email, EmailMailboxState, User, utc_now
from app.realtime import manager
from app.retention import apply_retention_for_user
from app.sanitizer import html_to_plain_text, make_snippet, sanitize_email_html
from app.schemas import (
    EmailCategory,
    EmailItemOut,
    EmailStateUpdate,
    FolderType,
    SendEmailRequest,
    StatsOut,
    UserPublic,
)
from app.security import get_current_user

router = APIRouter(prefix="/api/emails", tags=["emails"])


def _split_emails(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [item.strip().lower() for item in raw.split(",") if item.strip()]


def _resolve_user_map(db: Session, addresses: set[str]) -> dict[str, User]:
    if not addresses:
        return {}
    users = db.query(User).filter(User.internal_email.in_(list(addresses))).all()
    return {u.internal_email: u for u in users}


def _dedupe_states(states: list[EmailMailboxState]) -> list[EmailMailboxState]:
    """Deduplicate states by email_id, preferring inbox role ('to'/'cc') over 'sender'."""
    priority = {"to": 0, "cc": 1, "sender": 2}
    chosen: dict[int, EmailMailboxState] = {}
    for st in states:
        existing = chosen.get(st.email_id)
        if existing is None or priority.get(st.mailbox_role, 9) < priority.get(existing.mailbox_role, 9):
            chosen[st.email_id] = st
    return sorted(chosen.values(), key=lambda s: s.email.created_at, reverse=True)


def _serialize_email(
    email: Email,
    state: EmailMailboxState,
    user_map: dict[str, User],
) -> EmailItemOut:
    to_list = _split_emails(email.recipient_email)
    cc_list = _split_emails(email.cc_emails)
    return EmailItemOut(
        id=email.id,
        sender=UserPublic.model_validate(email.sender),
        recipient_emails=to_list,
        cc_emails=cc_list,
        recipient_users=[UserPublic.model_validate(user_map[a]) for a in to_list if a in user_map],
        cc_users=[UserPublic.model_validate(user_map[a]) for a in cc_list if a in user_map],
        subject=email.subject,
        body_html=email.body_html,
        snippet=make_snippet(email.body_text or html_to_plain_text(email.body_html)),
        category=email.category,  # type: ignore[arg-type]
        is_read=state.is_read,
        is_starred=state.is_starred,
        is_deleted=state.is_deleted,
        mailbox_role=state.mailbox_role,
        parent_id=email.parent_id,
        created_at=email.created_at,
    )


def _collect_user_map_for_emails(db: Session, emails: list[Email]) -> dict[str, User]:
    addrs: set[str] = set()
    for em in emails:
        addrs.update(_split_emails(em.recipient_email))
        addrs.update(_split_emails(em.cc_emails))
    return _resolve_user_map(db, addrs)


@router.get("/stats", response_model=StatsOut)
def get_stats(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    apply_retention_for_user(db, current_user)
    states = (
        db.query(EmailMailboxState)
        .options(joinedload(EmailMailboxState.email))
        .filter(EmailMailboxState.user_id == current_user.id)
        .all()
    )

    # Inbox contains all mails we receive
    inbox_states = [s for s in states if s.mailbox_role in ("to", "cc") and not s.is_deleted]
    unread_count = sum(1 for s in inbox_states if not s.is_read)

    # Sent contains only general mails that we send
    sent_states = [
        s
        for s in states
        if s.mailbox_role == "sender" and not s.is_deleted and s.email.category == "general"
    ]

    # Daily Reports contains only morning_report & eod_report mails that we send
    daily_report_ids = {
        s.email_id
        for s in states
        if s.mailbox_role == "sender"
        and not s.is_deleted
        and s.email.category in ("morning_report", "eod_report")
    }
    starred_ids = {s.email_id for s in states if not s.is_deleted and s.is_starred}
    trash_ids = {s.email_id for s in states if s.is_deleted}

    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)

    def _aware(dt: datetime) -> datetime:
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)

    sent_reports_week = (
        db.query(Email)
        .filter(
            Email.sender_id == current_user.id,
            Email.category.in_(["morning_report", "eod_report"]),
            Email.created_at >= week_ago,
        )
        .all()
    )

    morning_sent_today = any(
        e.category == "morning_report" and _aware(e.created_at) >= today_start
        for e in sent_reports_week
    )
    eod_sent_today = any(
        e.category == "eod_report" and _aware(e.created_at) >= today_start
        for e in sent_reports_week
    )

    chat_unread_count = 0
    hidden_ids = [
        row[0]
        for row in db.query(ChatHiddenMessage.message_id)
        .filter(ChatHiddenMessage.user_id == current_user.id)
        .all()
    ]
    memberships = db.query(ChatMember).filter(ChatMember.user_id == current_user.id).all()
    for m in memberships:
        q = db.query(ChatMessage).filter(
            ChatMessage.room_id == m.room_id,
            ChatMessage.id > max(m.last_read_message_id, m.visible_from_message_id),
            ChatMessage.sender_id != current_user.id,
        )
        if hidden_ids:
            q = q.filter(~ChatMessage.id.in_(hidden_ids))
        chat_unread_count += q.count()

    return StatsOut(
        unread_count=unread_count,
        inbox_count=len(inbox_states),
        daily_reports_count=len(daily_report_ids),
        sent_count=len(sent_states),
        starred_count=len(starred_ids),
        trash_count=len(trash_ids),
        reports_this_week=len(sent_reports_week),
        morning_sent_today=morning_sent_today,
        eod_sent_today=eod_sent_today,
        chat_unread_count=chat_unread_count,
    )


@router.get("", response_model=list[EmailItemOut])
def list_emails(
    folder: FolderType = Query(default="inbox"),
    category: EmailCategory | None = Query(default=None),
    unread_only: bool = Query(default=False),
    q: str = Query(default="", max_length=150),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    query = (
        db.query(EmailMailboxState)
        .join(Email, EmailMailboxState.email_id == Email.id)
        .join(User, Email.sender_id == User.id)
        .options(joinedload(EmailMailboxState.email).joinedload(Email.sender))
        .filter(EmailMailboxState.user_id == current_user.id)
    )

    if folder == "inbox":
        query = query.filter(
            EmailMailboxState.mailbox_role.in_(["to", "cc"]),
            EmailMailboxState.is_deleted.is_(False),
        )
    elif folder == "sent":
        # Sent section only shows general mails that we send
        query = query.filter(
            EmailMailboxState.mailbox_role == "sender",
            EmailMailboxState.is_deleted.is_(False),
            Email.category == "general",
        )
    elif folder == "daily_reports":
        # Daily Reports section only shows Morning Plan and EOD reports that we send
        query = query.filter(
            EmailMailboxState.mailbox_role == "sender",
            EmailMailboxState.is_deleted.is_(False),
            Email.category.in_(["morning_report", "eod_report"]),
        )
    elif folder == "starred":
        query = query.filter(
            EmailMailboxState.is_deleted.is_(False),
            EmailMailboxState.is_starred.is_(True),
        )
    elif folder == "trash":
        query = query.filter(EmailMailboxState.is_deleted.is_(True))

    if category:
        query = query.filter(Email.category == category)

    if unread_only:
        query = query.filter(EmailMailboxState.is_read.is_(False))

    term = q.strip()
    if term:
        pattern = f"%{term}%"
        query = query.filter(
            or_(
                Email.subject.ilike(pattern),
                Email.body_text.ilike(pattern),
                Email.recipient_email.ilike(pattern),
                Email.cc_emails.ilike(pattern),
                User.full_name.ilike(pattern),
                User.internal_email.ilike(pattern),
            )
        )

    states = query.order_by(Email.created_at.desc()).all()
    deduped = _dedupe_states(states)
    user_map = _collect_user_map_for_emails(db, [s.email for s in deduped])
    return [_serialize_email(s.email, s, user_map) for s in deduped]


@router.get("/{email_id}")
def get_email_detail(
    email_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    states = (
        db.query(EmailMailboxState)
        .options(joinedload(EmailMailboxState.email).joinedload(Email.sender))
        .filter(
            EmailMailboxState.email_id == email_id,
            EmailMailboxState.user_id == current_user.id,
        )
        .all()
    )
    if not states:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Email not found.")

    selected_state = _dedupe_states(states)[0]
    email = selected_state.email

    thread_emails: list[Email] = []
    if email.parent_id:
        parent_states = (
            db.query(EmailMailboxState)
            .options(joinedload(EmailMailboxState.email).joinedload(Email.sender))
            .filter(
                EmailMailboxState.email_id == email.parent_id,
                EmailMailboxState.user_id == current_user.id,
            )
            .all()
        )
        if parent_states:
            thread_emails.append(parent_states[0].email)

    user_map = _collect_user_map_for_emails(db, [email, *thread_emails])
    return {
        "email": _serialize_email(email, selected_state, user_map),
        "parent": _serialize_email(thread_emails[0], selected_state, user_map) if thread_emails else None,
    }


@router.post("", status_code=status.HTTP_201_CREATED, response_model=EmailItemOut)
async def send_email(
    payload: SendEmailRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    all_targets = set(payload.recipient_emails) | set(payload.cc_emails)
    user_map = _resolve_user_map(db, all_targets)
    missing = sorted(addr for addr in all_targets if addr not in user_map)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown registered colleague Gmail(s): {', '.join(missing)}",
        )

    clean_html = sanitize_email_html(payload.body_html)
    plain_text = html_to_plain_text(clean_html)
    if not plain_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Message body cannot be empty.",
        )

    if payload.parent_id is not None:
        parent_access = (
            db.query(EmailMailboxState)
            .filter(
                EmailMailboxState.email_id == payload.parent_id,
                EmailMailboxState.user_id == current_user.id,
            )
            .first()
        )
        if not parent_access:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Parent email not found.")

    cc_filtered = [addr for addr in payload.cc_emails if addr not in payload.recipient_emails]

    email = Email(
        sender_id=current_user.id,
        recipient_email=", ".join(payload.recipient_emails),
        cc_emails=", ".join(cc_filtered),
        subject=payload.subject,
        body_html=clean_html,
        body_text=plain_text,
        category=payload.category,
        is_read=False,
        is_starred=False,
        is_deleted=False,
        parent_id=payload.parent_id,
    )
    db.add(email)
    db.flush()

    sender_state = EmailMailboxState(
        email_id=email.id,
        user_id=current_user.id,
        mailbox_role="sender",
        is_read=True,
        is_starred=False,
        is_deleted=False,
    )
    db.add(sender_state)

    recipient_states: list[tuple[int, EmailMailboxState]] = []
    for addr in payload.recipient_emails:
        recipient_user = user_map[addr]
        st = EmailMailboxState(
            email_id=email.id,
            user_id=recipient_user.id,
            mailbox_role="to",
            is_read=False,
            is_starred=False,
            is_deleted=False,
        )
        db.add(st)
        recipient_states.append((recipient_user.id, st))

    for addr in cc_filtered:
        cc_user = user_map[addr]
        st = EmailMailboxState(
            email_id=email.id,
            user_id=cc_user.id,
            mailbox_role="cc",
            is_read=False,
            is_starred=False,
            is_deleted=False,
        )
        db.add(st)
        recipient_states.append((cc_user.id, st))

    db.commit()
    db.refresh(email)

    for recipient_uid, rec_state in recipient_states:
        serialized_for_rec = _serialize_email(email, rec_state, user_map).model_dump(mode="json")
        await manager.send_to_users(
            [recipient_uid],
            {
                "type": "new_email",
                "email": serialized_for_rec,
            },
        )

    return _serialize_email(email, sender_state, user_map)


@router.patch("/{email_id}", response_model=EmailItemOut)
def update_email_state(
    email_id: int,
    payload: EmailStateUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    states = (
        db.query(EmailMailboxState)
        .options(joinedload(EmailMailboxState.email).joinedload(Email.sender))
        .filter(
            EmailMailboxState.email_id == email_id,
            EmailMailboxState.user_id == current_user.id,
        )
        .all()
    )
    if not states:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Email not found.")

    now = utc_now()
    for st in states:
        if payload.is_read is not None:
            st.is_read = payload.is_read
        if payload.is_starred is not None:
            st.is_starred = payload.is_starred
        if payload.is_deleted is not None:
            st.is_deleted = payload.is_deleted
        st.updated_at = now
        db.add(st)

    email = states[0].email
    if any(s.mailbox_role in ("to", "cc") for s in states):
        if payload.is_read is not None:
            email.is_read = payload.is_read
        if payload.is_starred is not None:
            email.is_starred = payload.is_starred
        if payload.is_deleted is not None:
            email.is_deleted = payload.is_deleted
        db.add(email)

    db.commit()
    primary = _dedupe_states(states)[0]
    user_map = _collect_user_map_for_emails(db, [email])
    return _serialize_email(email, primary, user_map)


@router.delete("/{email_id}")
def permanent_delete_email(
    email_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    states = (
        db.query(EmailMailboxState)
        .filter(
            EmailMailboxState.email_id == email_id,
            EmailMailboxState.user_id == current_user.id,
        )
        .all()
    )
    if not states:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Email not found.")

    if not all(s.is_deleted for s in states):
        for s in states:
            s.is_deleted = True
            s.updated_at = utc_now()
            db.add(s)
        db.commit()
        return {"ok": True, "moved_to_trash": True}

    for s in states:
        db.delete(s)
    db.flush()

    remaining = db.query(EmailMailboxState).filter(EmailMailboxState.email_id == email_id).count()
    if remaining == 0:
        email = db.query(Email).filter(Email.id == email_id).first()
        if email:
            db.delete(email)

    db.commit()
    return {"ok": True, "permanently_deleted": True}
