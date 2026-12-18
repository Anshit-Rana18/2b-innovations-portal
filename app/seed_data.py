from datetime import datetime, timezone
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import (
    ChatMember,
    ChatMessage,
    ChatRoom,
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
        # Ensure configured primary admin exists and has is_admin=True if upgrading from v1
        existing_admin = db.query(User).filter(User.internal_email == admin_email).first()
        if existing_admin and not existing_admin.is_admin:
            existing_admin.is_admin = True
            db.add(existing_admin)
            db.commit()
        return {"users_created": 0, "emails_created": 0}

    if force:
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
        <h3>2B Innovations Internal Mail &amp; Team Chat Ready</h3>
        <p>Welcome <strong>{admin.full_name}</strong>! You are signed in as the workspace <strong>Admin</strong> (<code>{admin.internal_email}</code>).</p>
        <ul>
            <li><strong>Gmail Sign-In &amp; Mail:</strong> Colleagues sign up at <code>/register</code> using their <code>@gmail.com</code> address and receive internal mail &amp; daily reports directly at that address.</li>
            <li><strong>Admin Controls:</strong> Only an Admin can create another Admin or promote users from the <strong>Admin</strong> panel in the sidebar.</li>
            <li><strong>Real-Time Team Chat:</strong> Switch to <strong>Team Chat</strong> in the left sidebar to create groups, message teammates 1:1, and receive live notifications with zero page refresh.</li>
            <li><strong>Security Tip:</strong> Click <strong>Password</strong> in the bottom-left sidebar to update your default password right away.</li>
        </ul>
    """)
    welcome_text = html_to_plain_text(welcome_html)

    welcome_email = Email(
        sender_id=admin.id,
        recipient_email=admin.internal_email,
        cc_emails="",
        subject="Welcome to 2B Innovations — Mail & Team Chat Ready",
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

    # Create a starter Team Channel
    general_room = ChatRoom(
        name="2B General",
        description="Company-wide announcements & quick updates",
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
        content="Welcome to 2B Innovations Team Chat! Create groups or start a direct message anytime.",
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
