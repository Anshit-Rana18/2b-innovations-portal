import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Point tests at an isolated temporary SQLite database before importing app modules
_tmp_dir = tempfile.mkdtemp(prefix="tobe_test_")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_tmp_dir) / 'test_portal.db'}"
os.environ["SECRET_KEY"] = "test-secret-key-for-pytest-only-123456"
os.environ["AUTO_SEED_ON_EMPTY"] = "false"

from app.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402
from app.seed_data import seed_database  # noqa: E402


@pytest.fixture(autouse=True)
def reset_db():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_database(db, force=True)
    finally:
        db.close()
    yield


def test_only_anshit_admin_seeded_and_login():
    db = SessionLocal()
    try:
        users = db.query(User).all()
        assert len(users) == 1
        assert users[0].internal_email == "anshit.tob@tobe.internal"
        assert users[0].role == "Admin"
    finally:
        db.close()

    with TestClient(app) as client:
        res = client.get("/health")
        assert res.status_code == 200
        assert res.json()["status"] == "ok"

        page = client.get("/", follow_redirects=False)
        assert page.status_code == 302
        assert page.headers["location"] == "/login"

        login_res = client.post(
            "/api/auth/login",
            json={
                "internal_email": "anshit.tob@tobe.internal",
                "password": "Password@123",
                "remember_me": True,
            },
        )
        assert login_res.status_code == 200
        user_data = login_res.json()["user"]
        assert user_data["internal_email"] == "anshit.tob@tobe.internal"
        assert user_data["role"] == "Admin"

        home = client.get("/")
        assert home.status_code == 200
        assert "ToBe Innovations" in home.text


def test_register_and_duplicate_rejection():
    with TestClient(app) as client:
        res = client.post(
            "/api/auth/register",
            json={
                "full_name": "Karan Mehta",
                "role": "QA Engineer",
                "username": "karan",
                "password": "StrongPass99",
                "remember_me": False,
            },
        )
        assert res.status_code == 201
        assert res.json()["user"]["internal_email"] == "karan.tob@tobe.internal"

        dup = client.post(
            "/api/auth/register",
            json={
                "full_name": "Karan Two",
                "role": "QA",
                "username": "karan",
                "password": "StrongPass99",
            },
        )
        assert dup.status_code == 409


def test_change_password_flow():
    with TestClient(app) as client:
        client.post(
            "/api/auth/login",
            json={"internal_email": "anshit.tob@tobe.internal", "password": "Password@123"},
        )

        bad_cur = client.post(
            "/api/auth/change-password",
            json={
                "current_password": "WrongPassword",
                "new_password": "NewPassword@456",
                "confirm_password": "NewPassword@456",
            },
        )
        assert bad_cur.status_code == 400

        ok_res = client.post(
            "/api/auth/change-password",
            json={
                "current_password": "Password@123",
                "new_password": "NewPassword@456",
                "confirm_password": "NewPassword@456",
            },
        )
        assert ok_res.status_code == 200

        client.post("/api/auth/logout")
        old_login = client.post(
            "/api/auth/login",
            json={"internal_email": "anshit.tob@tobe.internal", "password": "Password@123"},
        )
        assert old_login.status_code == 401

        new_login = client.post(
            "/api/auth/login",
            json={"internal_email": "anshit.tob@tobe.internal", "password": "NewPassword@456"},
        )
        assert new_login.status_code == 200


def test_closed_loop_email_routing_sanitization_and_isolation():
    anshit = TestClient(app)
    sameer = TestClient(app)
    priya = TestClient(app)

    anshit.post(
        "/api/auth/login",
        json={"internal_email": "anshit.tob@tobe.internal", "password": "Password@123"},
    )
    sameer.post(
        "/api/auth/register",
        json={
            "full_name": "Sameer",
            "role": "Product",
            "username": "sameer",
            "password": "Password@123",
        },
    )
    priya.post(
        "/api/auth/register",
        json={
            "full_name": "Priya Nair",
            "role": "Design",
            "username": "priya",
            "password": "Password@123",
        },
    )

    search_res = anshit.get("/api/users/search?q=Sameer")
    assert search_res.status_code == 200
    assert any(u["internal_email"] == "sameer.tob@tobe.internal" for u in search_res.json())

    bad_send = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": ["nobody.tob@tobe.internal"],
            "cc_emails": [],
            "subject": "Invalid Target",
            "body_html": "<p>Test</p>",
            "category": "general",
        },
    )
    assert bad_send.status_code == 400

    send_res = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": ["sameer.tob@tobe.internal"],
            "cc_emails": ["priya.tob@tobe.internal"],
            "subject": "[Morning Plan] - Dec 09, 2026 - Anshit",
            "body_html": "<h3>Today's Primary Goals</h3><ul><li>Ship release</li></ul><script>alert('xss')</script>",
            "category": "morning_report",
        },
    )
    assert send_res.status_code == 201
    created = send_res.json()
    assert "<script>" not in created["body_html"]
    assert "Ship release" in created["body_html"]

    anshit_stats = anshit.get("/api/emails/stats").json()
    assert anshit_stats["morning_sent_today"] is True

    sameer_inbox = sameer.get("/api/emails?folder=inbox").json()
    match = next((e for e in sameer_inbox if e["id"] == created["id"]), None)
    assert match is not None
    assert match["is_read"] is False

    sameer.patch(f"/api/emails/{created['id']}", json={"is_read": True, "is_starred": True})
    sameer.patch(f"/api/emails/{created['id']}", json={"is_deleted": True})

    sameer_trash = sameer.get("/api/emails?folder=trash").json()
    assert any(e["id"] == created["id"] for e in sameer_trash)

    anshit_sent = anshit.get("/api/emails?folder=sent").json()
    sent_match = next((e for e in anshit_sent if e["id"] == created["id"]), None)
    assert sent_match is not None
    assert sent_match["is_deleted"] is False
    assert sent_match["is_starred"] is False
