import time
from pathlib import Path
from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from app.config import get_settings
from app.models import User
from app.schemas import UserPublic
from app.security import get_optional_current_user

router = APIRouter(tags=["pages"])
templates = Jinja2Templates(directory=str(Path(__file__).resolve().parent.parent / "templates"))
ASSET_VERSION = str(int(time.time()))


@router.get("/", response_class=HTMLResponse)
def workspace_page(
    request: Request,
    current_user: User | None = Depends(get_optional_current_user),
):
    if not current_user:
        return RedirectResponse(url="/login", status_code=302)

    settings = get_settings()
    return templates.TemplateResponse(
        request=request,
        name="workspace.html",
        context={
            "app_name": settings.APP_NAME,
            "workspace_brand": settings.WORKSPACE_BRAND,
            "company_footer_name": settings.COMPANY_FOOTER_NAME,
            "email_domain": settings.EMAIL_DOMAIN,
            "admin_email": settings.ADMIN_EMAIL,
            "asset_version": ASSET_VERSION,
            "user_json": UserPublic.model_validate(current_user).model_dump(mode="json"),
        },
    )


@router.get("/login", response_class=HTMLResponse)
def login_page(
    request: Request,
    current_user: User | None = Depends(get_optional_current_user),
):
    if current_user:
        return RedirectResponse(url="/", status_code=302)

    settings = get_settings()
    return templates.TemplateResponse(
        request=request,
        name="auth.html",
        context={
            "mode": "login",
            "app_name": settings.APP_NAME,
            "workspace_brand": settings.WORKSPACE_BRAND,
            "company_footer_name": settings.COMPANY_FOOTER_NAME,
            "email_domain": settings.EMAIL_DOMAIN,
            "admin_email": settings.ADMIN_EMAIL,
            "asset_version": ASSET_VERSION,
        },
    )


@router.get("/register", response_class=HTMLResponse)
def register_page(
    request: Request,
    current_user: User | None = Depends(get_optional_current_user),
):
    if current_user:
        return RedirectResponse(url="/", status_code=302)

    settings = get_settings()
    return templates.TemplateResponse(
        request=request,
        name="auth.html",
        context={
            "mode": "register",
            "app_name": settings.APP_NAME,
            "workspace_brand": settings.WORKSPACE_BRAND,
            "company_footer_name": settings.COMPANY_FOOTER_NAME,
            "email_domain": settings.EMAIL_DOMAIN,
            "admin_email": settings.ADMIN_EMAIL,
            "asset_version": ASSET_VERSION,
        },
    )
