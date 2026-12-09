from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field, field_validator


EmailCategory = Literal["morning_report", "eod_report", "general"]
FolderType = Literal["inbox", "daily_reports", "sent", "starred", "trash"]


class RegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    role: str = Field(..., min_length=2, max_length=100)
    username: str = Field(..., min_length=2, max_length=60)
    password: str = Field(..., min_length=6, max_length=128)
    remember_me: bool = True

    @field_validator("full_name", "role")
    @classmethod
    def strip_text(cls, v: str) -> str:
        cleaned = " ".join(v.strip().split())
        if len(cleaned) < 2:
            raise ValueError("Must be at least 2 characters")
        return cleaned

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: str) -> str:
        cleaned = v.strip().lower()
        # Allow user to pass either 'anshit' or 'anshit.tob@tobe.internal'
        if cleaned.endswith(".tob@tobe.internal"):
            cleaned = cleaned[: -len(".tob@tobe.internal")]
        elif "@" in cleaned:
            raise ValueError("Only enter your username; .tob@tobe.internal is appended automatically")
        if not cleaned or not all(ch.isalnum() or ch in "._-" for ch in cleaned):
            raise ValueError("Username may only contain letters, numbers, dots, underscores, or hyphens")
        if cleaned.startswith(".") or cleaned.endswith(".") or ".." in cleaned:
            raise ValueError("Username cannot start/end with a dot or contain consecutive dots")
        return cleaned


class LoginRequest(BaseModel):
    internal_email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=1, max_length=128)
    remember_me: bool = True

    @field_validator("internal_email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return v.strip().lower()


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)
    confirm_password: str = Field(..., min_length=6, max_length=128)


class UserPublic(BaseModel):
    id: int
    full_name: str
    internal_email: str
    role: str
    avatar_color: str
    created_at: datetime

    model_config = {"from_attributes": True}


class SendEmailRequest(BaseModel):
    recipient_emails: list[str] = Field(..., min_length=1)
    cc_emails: list[str] = Field(default_factory=list)
    subject: str = Field(..., min_length=1, max_length=300)
    body_html: str = Field(..., min_length=1)
    category: EmailCategory = "general"
    parent_id: int | None = None

    @field_validator("recipient_emails", "cc_emails")
    @classmethod
    def normalize_emails(cls, emails: list[str]) -> list[str]:
        result: list[str] = []
        seen: set[str] = set()
        for raw in emails:
            item = raw.strip().lower()
            if item and item not in seen:
                seen.add(item)
                result.append(item)
        return result

    @field_validator("subject")
    @classmethod
    def validate_subject(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Subject cannot be empty")
        return cleaned


class EmailStateUpdate(BaseModel):
    is_read: bool | None = None
    is_starred: bool | None = None
    is_deleted: bool | None = None


class EmailItemOut(BaseModel):
    id: int
    sender: UserPublic
    recipient_emails: list[str]
    cc_emails: list[str]
    recipient_users: list[UserPublic]
    cc_users: list[UserPublic]
    subject: str
    body_html: str
    snippet: str
    category: EmailCategory
    is_read: bool
    is_starred: bool
    is_deleted: bool
    mailbox_role: str
    parent_id: int | None = None
    created_at: datetime


class StatsOut(BaseModel):
    unread_count: int
    inbox_count: int
    daily_reports_count: int
    sent_count: int
    starred_count: int
    trash_count: int
    reports_this_week: int
    morning_sent_today: bool
    eod_sent_today: bool
