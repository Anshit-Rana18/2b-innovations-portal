from datetime import datetime, timezone
from sqlalchemy.orm import Session

from app.models import Email, EmailMailboxState, User
from app.sanitizer import html_to_plain_text, sanitize_email_html
from app.security import hash_password, pick_avatar_color


SEED_USERS = [
    {
        "full_name": "Anshit",
        "internal_email": "anshit.tob@tobe.internal",
        "role": "Admin",
        "password": "Password@123",
    },
]


def seed_database(db: Session, force: bool = False) -> dict[str, int]:
    if not force and db.query(User).count() > 0:
        return {"users_created": 0, "emails_created": 0}

    if force:
        db.query(EmailMailboxState).delete()
        db.query(Email).delete()
        db.query(User).delete()
        db.commit()

    users_by_email: dict[str, User] = {}
    for entry in SEED_USERS:
        user = User(
            full_name=entry["full_name"],
            internal_email=entry["internal_email"],
            password_hash=hash_password(entry["password"]),
            role=entry["role"],
            avatar_color=pick_avatar_color(entry["internal_email"]),
        )
        db.add(user)
        db.flush()
        users_by_email[user.internal_email] = user

    now = datetime.now(timezone.utc)
    admin = users_by_email["anshit.tob@tobe.internal"]

    welcome_html = sanitize_email_html("""
        <h3>2B Innovations Internal Portal Ready</h3>
        <p>Welcome <strong>Anshit</strong>! You are configured as the workspace <strong>Admin</strong> (<code>anshit.tob@tobe.internal</code>).</p>
        <ul>
            <li><strong>Invite / Add Team Members:</strong> Colleagues can self-register at <code>/register</code> with their name, role, and username (auto-appends <code>.tob@tobe.internal</code>).</li>
            <li><strong>Security Tip:</strong> Click <strong>Password</strong> in the bottom-left sidebar to update your default password right away.</li>
            <li><strong>Daily Reporting:</strong> Use the one-click <strong>Morning Work Plan</strong> and <strong>Evening EOD Report</strong> templates inside Compose.</li>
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

    db.commit()
    return {"users_created": len(users_by_email), "emails_created": 1}
