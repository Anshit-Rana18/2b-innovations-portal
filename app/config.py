from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    APP_NAME: str = "2bCONNECT"
    WORKSPACE_BRAND: str = "2bCONNECT"
    COMPANY_FOOTER_NAME: str = "2b INNOVATIONS"
    EMAIL_DOMAIN: str = "@gmail.com"
    ADMIN_EMAIL: str = "ranaanshit3@gmail.com"
    ADMIN_DEFAULT_PASSWORD: str = "@anshit#1"
    SECRET_KEY: str = "dev-secret-change-this-in-production-2b-innovations-9f4e2c1a"
    DATABASE_URL: str = "sqlite:///./data/tobe_portal.db"
    COOKIE_NAME: str = "tobe_session"
    COOKIE_SECURE: bool = False
    SESSION_EXPIRE_HOURS: int = 12
    REMEMBER_ME_EXPIRE_DAYS: int = 30
    AUTO_SEED_ON_EMPTY: bool = True

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
