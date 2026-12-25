from pathlib import Path
from typing import Generator

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


def _normalize_database_url(url: str) -> str:
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg2://", 1)
    if url.startswith("postgresql+psycopg://"):
        return url.replace("postgresql+psycopg://", "postgresql+psycopg2://", 1)
    if url.startswith("postgresql://") and "+psycopg2" not in url:
        return url.replace("postgresql://", "postgresql+psycopg2://", 1)
    return url


settings = get_settings()
DATABASE_URL = _normalize_database_url(settings.DATABASE_URL)
UPLOAD_DIR = Path(__file__).resolve().parent.parent / "data" / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

connect_args = {}
if DATABASE_URL.startswith("sqlite"):
    connect_args["check_same_thread"] = False
    if DATABASE_URL.startswith("sqlite:///"):
        db_path_str = DATABASE_URL.replace("sqlite:///", "", 1)
        if db_path_str and db_path_str != ":memory:":
            Path(db_path_str).parent.mkdir(parents=True, exist_ok=True)

engine = create_engine(
    DATABASE_URL,
    connect_args=connect_args,
    pool_pre_ping=True,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def ensure_schema_updates() -> None:
    """Safely add new columns to pre-existing tables without dropping production data."""
    inspector = inspect(engine)

    if inspector.has_table("users"):
        user_cols = {col["name"] for col in inspector.get_columns("users")}
        stmts = []
        if "is_admin" not in user_cols:
            stmts.append("ALTER TABLE users ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE")
        if "avatar_url" not in user_cols:
            stmts.append("ALTER TABLE users ADD COLUMN avatar_url TEXT")
        if "mail_retention_days" not in user_cols:
            stmts.append("ALTER TABLE users ADD COLUMN mail_retention_days INTEGER")
        if "chat_retention_days" not in user_cols:
            stmts.append("ALTER TABLE users ADD COLUMN chat_retention_days INTEGER")
        if "language" not in user_cols:
            stmts.append("ALTER TABLE users ADD COLUMN language VARCHAR(8) NOT NULL DEFAULT 'en'")
        if stmts:
            with engine.begin() as conn:
                for stmt in stmts:
                    conn.execute(text(stmt))

    if inspector.has_table("chat_rooms"):
        room_cols = {col["name"] for col in inspector.get_columns("chat_rooms")}
        if "avatar_url" not in room_cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE chat_rooms ADD COLUMN avatar_url TEXT"))

    if inspector.has_table("chat_members"):
        mem_cols = {col["name"] for col in inspector.get_columns("chat_members")}
        stmts = []
        if "visible_from_message_id" not in mem_cols:
            stmts.append("ALTER TABLE chat_members ADD COLUMN visible_from_message_id INTEGER NOT NULL DEFAULT 0")
        if "last_delivered_message_id" not in mem_cols:
            stmts.append("ALTER TABLE chat_members ADD COLUMN last_delivered_message_id INTEGER NOT NULL DEFAULT 0")
        if stmts:
            with engine.begin() as conn:
                for stmt in stmts:
                    conn.execute(text(stmt))

    if inspector.has_table("chat_messages"):
        msg_cols = {col["name"] for col in inspector.get_columns("chat_messages")}
        stmts = []
        if "attachment_name" not in msg_cols:
            stmts.append("ALTER TABLE chat_messages ADD COLUMN attachment_name VARCHAR(255)")
        if "attachment_mime" not in msg_cols:
            stmts.append("ALTER TABLE chat_messages ADD COLUMN attachment_mime VARCHAR(120)")
        if "attachment_data" not in msg_cols:
            stmts.append("ALTER TABLE chat_messages ADD COLUMN attachment_data TEXT")
        if "attachment_url" not in msg_cols:
            stmts.append("ALTER TABLE chat_messages ADD COLUMN attachment_url VARCHAR(500)")
        if "attachment_size" not in msg_cols:
            stmts.append("ALTER TABLE chat_messages ADD COLUMN attachment_size INTEGER")
        if stmts:
            with engine.begin() as conn:
                for stmt in stmts:
                    conn.execute(text(stmt))


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
