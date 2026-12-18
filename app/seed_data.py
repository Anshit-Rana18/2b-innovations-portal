from datetime import datetime, timezone
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import (
    ChatHiddenMessage,
    ChatMember,
    ChatMessage,
    ChatRoom,
    ChatSavedMessage,
    Email,
    EmailMailboxState,
    User,
)
from app.sanitizer import html_to_plain_text, sanitize_email_html
from app.security import hash_password, pick_avatar_color


def get_seed_users() -> list[dict]:
    settings = get_settings()
    return [
        {
            "full_name": "Anshit",
            "internal_email": settings.ADMIN_EMAIL.strip().lower(),
            "role": "Admin",
            "is_admin": True,
            "password": settings.ADMIN_DEFAULT_PASSWORD,
        }
    ]


def seed_database(db: Session, force: bool = False) -> dict[str, int]:
    seed_users = get_seed_users()
    admin_email = seed_users[0]["internal_email"]

    if not force and db.query(User).count() > 0:
        existing_admin = db.query(User).filter(User.internal_email == admin_email).first()
        if existing_admin and not existing_admin.is_admin:
            existing_admin.is_admin = True
            db.add(existing_admin)
            db.commit()
        return {"users_created": 0, "emails_created": 0}

    if force:
        db.query(ChatSavedMessage).delete()
        db.query(ChatHiddenMessage).delete()
        db.query(ChatMessage).delete()
        db.query(ChatMember).delete()
        db.query(ChatRoom).delete()
        db.query(EmailMailboxState).delete()
        db.query(Email).delete()
        db.query(User).delete()
        db.commit()

    users_by_email: dict[str, User] = {}
    for entry in seed_users:
        user = User(
            full_name=entry["full_name"],
            internal_email=entry["internal_email"],
            password_hash=hash_password(entry["password"]),
            role=entry["role"],
            is_admin=entry["is_admin"],
            avatar_color=pick_avatar_color(entry["internal_email"]),
        )
        db.add(user)
        db.flush()
        users_by_email[user.internal_email] = user

    now = datetime.now(timezone.utc)
    admin = users_by_email[admin_email]

    welcome_html = sanitize_email_html(f"""
        <h3>2B Innovations Internal Chat &amp; Mail Portal</h3>
        <p>Welcome <strong>{admin.full_name}</strong>! You are signed in as the workspace <strong>Admin</strong> (<code>{admin.internal_email}</code>).</p>
        <ul>
            <li><strong>Chat &amp; Groups:</strong> Open <strong>Chat</strong> in the sidebar to message teammates 1:1 or create group channels.</li>
            <li><strong>Internal Mail:</strong> Use <strong>Compose / Report</strong> to send emails or Morning/EOD reports to colleagues' Gmail addresses.</li>
            <li><strong>Retention &amp; Saved Messages:</strong> Configure 1-day or 30-day auto-deletion in <strong>Settings</strong>. Starred emails and saved chat messages stay protected.</li>
        </ul>
    """)
    welcome_text = html_to_plain_text(welcome_html)

    welcome_email = Email(
        sender_id=admin.id,
        recipient_email=admin.internal_email,
        cc_emails="",
        subject="Welcome to 2B Innovations — Admin Workspace Ready",
        body_html=welcome_html,
        body_text=welcome_text,
        category="general",
        is_read=False,
        is_starred=True,
        is_deleted=False,
        created_at=now,
    )
    db.add(welcome_email)
    db.flush()

    db.add(
        EmailMailboxState(
            email_id=welcome_email.id,
            user_id=admin.id,
            mailbox_role="sender",
            is_read=True,
            is_starred=True,
            is_deleted=False,
            updated_at=now,
        )
    )
    db.add(
        EmailMailboxState(
            email_id=welcome_email.id,
            user_id=admin.id,
            mailbox_role="to",
            is_read=False,
            is_starred=True,
            is_deleted=False,
            updated_at=now,
        )
    )

    general_room = ChatRoom(
        name="2B General",
        description="Company-wide announcements & updates",
        room_type="group",
        created_by=admin.id,
        created_at=now,
        updated_at=now,
    )
    db.add(general_room)
    db.flush()

    starter_msg = ChatMessage(
        room_id=general_room.id,
        sender_id=admin.id,
        content="Welcome to 2B Innovations Chat! Click any colleague to start a direct chat or create a group.",
        created_at=now,
    )
    db.add(starter_msg)
    db.flush()

    db.add(
        ChatMember(
            room_id=general_room.id,
            user_id=admin.id,
            member_role="owner",
            last_read_message_id=starter_msg.id,
            joined_at=now,
        )
    )

    db.commit()
    return {"users_created": len(users_by_email), "emails_created": 1}
