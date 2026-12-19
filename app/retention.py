from datetime import datetime, timedelta, timezone
from sqlalchemy.orm import Session

from app.models import (
    ChatHiddenMessage,
    ChatMember,
    ChatMessage,
    ChatSavedMessage,
    Email,
    EmailMailboxState,
    User,
)


def apply_retention_for_user(db: Session, user: User) -> dict[str, int]:
    """
    Expire non-starred emails and non-saved chat messages older than the user's configured
    retention period (1 day or 30 days). Starred/saved items are preserved until unstarred
    or manually deleted.
    """
    now = datetime.now(timezone.utc)
    deleted_mail = 0
    deleted_chat = 0

    if user.mail_retention_days in (1, 30):
        cutoff = now - timedelta(days=user.mail_retention_days)
        expired_states = (
            db.query(EmailMailboxState)
            .join(Email, EmailMailboxState.email_id == Email.id)
            .filter(
                EmailMailboxState.user_id == user.id,
                EmailMailboxState.is_starred.is_(False),
                Email.created_at < cutoff,
            )
            .all()
        )
        touched_email_ids = set()
        for st in expired_states:
            touched_email_ids.add(st.email_id)
            db.delete(st)
            deleted_mail += 1

        if touched_email_ids:
            db.flush()
            for eid in touched_email_ids:
                remaining = db.query(EmailMailboxState).filter(EmailMailboxState.email_id == eid).count()
                if remaining == 0:
                    em = db.query(Email).filter(Email.id == eid).first()
                    if em:
                        db.delete(em)

    if user.chat_retention_days in (1, 30):
        cutoff = now - timedelta(days=user.chat_retention_days)
        memberships = db.query(ChatMember).filter(ChatMember.user_id == user.id).all()
        if memberships:
            saved_ids = {
                row[0]
                for row in db.query(ChatSavedMessage.message_id)
                .filter(ChatSavedMessage.user_id == user.id)
                .all()
            }
            hidden_ids = {
                row[0]
                for row in db.query(ChatHiddenMessage.message_id)
                .filter(ChatHiddenMessage.user_id == user.id)
                .all()
            }
            for m in memberships:
                old_msgs = (
                    db.query(ChatMessage.id)
                    .filter(
                        ChatMessage.room_id == m.room_id,
                        ChatMessage.id > m.visible_from_message_id,
                        ChatMessage.created_at < cutoff,
                    )
                    .all()
                )
                for (mid,) in old_msgs:
                    if mid not in saved_ids and mid not in hidden_ids:
                        db.add(ChatHiddenMessage(message_id=mid, user_id=user.id, created_at=now))
                        hidden_ids.add(mid)
                        deleted_chat += 1

    if deleted_mail or deleted_chat:
        db.commit()

    return {"deleted_mail": deleted_mail, "deleted_chat": deleted_chat}
