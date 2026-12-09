from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.database import Base, SessionLocal, engine
from app.routers import auth, emails, pages, users
from app.seed_data import seed_database


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    Base.metadata.create_all(bind=engine)
    if settings.AUTO_SEED_ON_EMPTY:
        db = SessionLocal()
        try:
            seed_database(db, force=False)
        finally:
            db.close()
    yield


app = FastAPI(
    title="2B Innovations — Internal Webmail & Daily Reporting Portal",
    version="1.0.0",
    lifespan=lifespan,
)

static_dir = Path(__file__).resolve().parent / "static"
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")

app.include_router(pages.router)
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(emails.router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "2b-innovations-portal"}
