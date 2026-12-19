from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.database import Base, SessionLocal, engine, ensure_schema_updates
from app.routers import admin, auth, chat, emails, pages, users, ws
from app.seed_data import seed_database


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    Base.metadata.create_all(bind=engine)
    ensure_schema_updates()
    if settings.AUTO_SEED_ON_EMPTY:
        db = SessionLocal()
        try:
            seed_database(db, force=False)
        finally:
            db.close()
    yield


app = FastAPI(
    title="2B Innovations — Internal Webmail, Teams Chat & Daily Reporting Portal",
    version="2.0.0",
    lifespan=lifespan,
)


@app.middleware("http")
async def prevent_stale_asset_cache(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/") or path in ("/", "/login", "/register"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response

static_dir = Path(__file__).resolve().parent / "static"
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")

app.include_router(pages.router)
app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(users.router)
app.include_router(emails.router)
app.include_router(chat.router)
app.include_router(ws.router)


@app.get("/health")
def health_check():
    return {"status": "ok", "service": "2b-innovations-portal"}
