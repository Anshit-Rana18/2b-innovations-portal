from datetime import datetime, timezone
from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    internal_email: Mapped[str] = mapped_column(String(160), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(100), nullable=False, default="Team Member")
    avatar_color: Mapped[str] = mapped_column(String(32), nullable=False, default="#6366f1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    sent_emails: Mapped[list["Email"]] = relationship(
        "Email",
        back_populates="sender",
        cascade="all, delete-orphan",
    )
    mailbox_states: Mapped[list["EmailMailboxState"]] = relationship(
        "EmailMailboxState",
        back_populates="user",
        cascade="all, delete-orphan",
    )


class Email(Base):
    __tablename__ = "emails"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sender_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    recipient_email: Mapped[str] = mapped_column(String(500), nullable=False)
    cc_emails: Mapped[str | None] = mapped_column(String(500), nullable=True, default="")
    subject: Mapped[str] = mapped_column(String(300), nullable=False)
    body_html: Mapped[str] = mapped_column(Text, nullable=False)
    body_text: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(String(32), nullable=False, default="general", index=True)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_starred: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    parent_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("emails.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True, nullable=False)

    sender: Mapped["User"] = relationship("User", back_populates="sent_emails")
    mailbox_states: Mapped[list["EmailMailboxState"]] = relationship(
        "EmailMailboxState",
        back_populates="email",
        cascade="all, delete-orphan",
    )


class EmailMailboxState(Base):
    """Tracks per-user mailbox flags (read, starred, deleted) independently for sender and recipients."""

    __tablename__ = "email_mailbox_states"
    __table_args__ = (
        UniqueConstraint("email_id", "user_id", "mailbox_role", name="uq_email_user_role"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("emails.id", ondelete="CASCADE"), index=True, nullable=False
    )
    user_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False
    )
    mailbox_role: Mapped[str] = mapped_column(String(16), nullable=False, index=True)  # sender | to | cc
    is_read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_starred: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    email: Mapped["Email"] = relationship("Email", back_populates="mailbox_states")
    user: Mapped["User"] = relationship("User", back_populates="mailbox_states")
