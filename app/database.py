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
        col_names = {col["name"] for col in inspector.get_columns("users")}
        migrations = []
        if "is_admin" not in col_names:
            migrations.append("ALTER TABLE users ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE")
        if "avatar_url" not in col_names:
            migrations.append("ALTER TABLE users ADD COLUMN avatar_url TEXT")
        if "mail_retention_days" not in col_names:
            migrations.append("ALTER TABLE users ADD COLUMN mail_retention_days INTEGER")
        if "chat_retention_days" not in col_names:
            migrations.append("ALTER TABLE users ADD COLUMN chat_retention_days INTEGER")

        if migrations:
            with engine.begin() as conn:
                for stmt in migrations:
                    conn.execute(text(stmt))


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
