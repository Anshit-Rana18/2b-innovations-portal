import re
from datetime import datetime
from typing import Literal
from pydantic import AliasChoices, BaseModel, Field, field_validator


EmailCategory = Literal["morning_report", "eod_report", "general"]
FolderType = Literal["inbox", "daily_reports", "sent", "starred", "trash"]

GMAIL_RE = re.compile(r"^[a-z0-9][a-z0-9._+-]{1,62}@gmail\.com$")


def validate_gmail_address(raw: str) -> str:
    cleaned = raw.strip().lower()
    if "@" not in cleaned:
        cleaned = f"{cleaned}@gmail.com"
    if not GMAIL_RE.match(cleaned) or ".." in cleaned.split("@")[0]:
        raise ValueError("Please enter a valid @gmail.com address (e.g. yourname@gmail.com)")
    return cleaned


class RegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    role: str = Field(..., min_length=2, max_length=100)
    email: str = Field(
        ...,
        min_length=5,
        max_length=160,
        validation_alias=AliasChoices("email", "internal_email", "username"),
    )
    password: str = Field(..., min_length=6, max_length=128)
    remember_me: bool = True

    @field_validator("full_name", "role")
    @classmethod
    def strip_text(cls, v: str) -> str:
        cleaned = " ".join(v.strip().split())
        if len(cleaned) < 2:
            raise ValueError("Must be at least 2 characters")
        return cleaned

    @field_validator("email")
    @classmethod
    def check_gmail(cls, v: str) -> str:
        return validate_gmail_address(v)


class LoginRequest(BaseModel):
    email: str = Field(
        ...,
        min_length=3,
        max_length=160,
        validation_alias=AliasChoices("email", "internal_email"),
    )
    password: str = Field(..., min_length=1, max_length=128)
    remember_me: bool = True

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return validate_gmail_address(v)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)
    confirm_password: str = Field(..., min_length=6, max_length=128)


class ProfileUpdateRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    role: str = Field(..., min_length=2, max_length=100)
    avatar_url: str | None = Field(default=None, max_length=700000)

    @field_validator("full_name", "role")
    @classmethod
    def strip_text(cls, v: str) -> str:
        cleaned = " ".join(v.strip().split())
        if len(cleaned) < 2:
            raise ValueError("Must be at least 2 characters")
        return cleaned

    @field_validator("avatar_url")
    @classmethod
    def validate_avatar_url(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        if not v.startswith("data:image/"):
            raise ValueError("Profile image must be a valid uploaded image.")
        return v


class RetentionSettingsRequest(BaseModel):
    mail_retention_days: Literal[1, 30] | None = None
    chat_retention_days: Literal[1, 30] | None = None


class LanguageUpdateRequest(BaseModel):
    language: Literal["en", "hi"]


class ContactAliasIn(BaseModel):
    nickname: str = Field(..., min_length=0, max_length=120)

    @field_validator("nickname")
    @classmethod
    def clean_nick(cls, v: str) -> str:
        return " ".join(v.strip().split())


class ContactAliasOut(BaseModel):
    contact_user_id: int
    nickname: str


class UserPublic(BaseModel):
    id: int
    full_name: str
    internal_email: str
    role: str
    is_admin: bool
    avatar_color: str
    avatar_url: str | None = None
    mail_retention_days: int | None = None
    chat_retention_days: int | None = None
    language: str = "en"
    created_at: datetime

    model_config = {"from_attributes": True}


class AdminCreateUserRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    role: str = Field(default="Team Member", min_length=2, max_length=100)
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=6, max_length=128)
    is_admin: bool = True

    @field_validator("full_name", "role")
    @classmethod
    def strip_text(cls, v: str) -> str:
        cleaned = " ".join(v.strip().split())
        if len(cleaned) < 2:
            raise ValueError("Must be at least 2 characters")
        return cleaned

    @field_validator("email")
    @classmethod
    def check_gmail(cls, v: str) -> str:
        return validate_gmail_address(v)


class AdminRoleUpdateRequest(BaseModel):
    is_admin: bool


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
    chat_unread_count: int = 0


class DirectChatRequest(BaseModel):
    target_user_id: int


class CreateGroupRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    description: str = Field(default="", max_length=255)
    avatar_url: str | None = Field(default=None, max_length=700000)
    member_ids: list[int] = Field(default_factory=list)

    @field_validator("name", "description")
    @classmethod
    def clean_strings(cls, v: str) -> str:
        return " ".join(v.strip().split())

    @field_validator("avatar_url")
    @classmethod
    def validate_avatar(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        if not v.startswith("data:image/"):
            raise ValueError("Group icon must be a valid image.")
        return v


class UpdateGroupRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=100)
    description: str = Field(default="", max_length=255)
    avatar_url: str | None = Field(default=None, max_length=700000)

    @field_validator("name", "description")
    @classmethod
    def clean_strings(cls, v: str) -> str:
        return " ".join(v.strip().split())

    @field_validator("avatar_url")
    @classmethod
    def validate_avatar(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        if not v.startswith("data:image/"):
            raise ValueError("Group icon must be a valid image.")
        return v


class GroupMembersRequest(BaseModel):
    user_ids: list[int] = Field(..., min_length=1)
    include_history: bool = False


class SendChatMessageRequest(BaseModel):
    content: str = Field(default="", max_length=4000)
    attachment_name: str | None = Field(default=None, max_length=255)
    attachment_mime: str | None = Field(default=None, max_length=120)
    attachment_data: str | None = Field(default=None, max_length=3500000)
    attachment_url: str | None = Field(default=None, max_length=500)
    attachment_size: int | None = Field(default=None, ge=0)

    @field_validator("content")
    @classmethod
    def clean_content(cls, v: str) -> str:
        return v.strip()

    @field_validator("attachment_data")
    @classmethod
    def validate_attachment(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        if not v.startswith("data:"):
            raise ValueError("Invalid attachment encoding.")
        return v


class ChatMessageOut(BaseModel):
    id: int
    room_id: int
    sender: UserPublic
    content: str
    attachment_name: str | None = None
    attachment_mime: str | None = None
    attachment_data: str | None = None
    attachment_url: str | None = None
    attachment_size: int | None = None
    is_saved: bool = False
    delivery_status: Literal["sent", "delivered", "read"] = "sent"
    created_at: datetime


class ChatRoomOut(BaseModel):
    id: int
    name: str
    description: str
    avatar_url: str | None = None
    room_type: Literal["direct", "group"]
    created_by: int | None = None
    owner_id: int | None = None
    members: list[UserPublic]
    unread_count: int
    last_message: ChatMessageOut | None = None
    updated_at: datetime
