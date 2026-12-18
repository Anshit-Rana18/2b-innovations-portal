import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

_tmp_dir = tempfile.mkdtemp(prefix="tobe_test_")
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_tmp_dir) / 'test_portal.db'}"
os.environ["SECRET_KEY"] = "test-secret-key-for-pytest-only-123456"
os.environ["AUTO_SEED_ON_EMPTY"] = "false"

from app.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.database import Base, SessionLocal, engine, ensure_schema_updates  # noqa: E402
from app.main import app  # noqa: E402
from app.models import User  # noqa: E402
from app.seed_data import seed_database  # noqa: E402


@pytest.fixture(autouse=True)
def reset_db():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    ensure_schema_updates()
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
        assert users[0].internal_email == "ranaanshit3@gmail.com"
        assert users[0].is_admin is True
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
                "email": "ranaanshit3@gmail.com",
                "password": "Password@123",
                "remember_me": True,
            },
        )
        assert login_res.status_code == 200
        user_data = login_res.json()["user"]
        assert user_data["internal_email"] == "ranaanshit3@gmail.com"
        assert user_data["is_admin"] is True

        home = client.get("/")
        assert home.status_code == 200
        assert "ToBe Innovations" in home.text


def test_gmail_registration_and_admin_rbac():
    admin = TestClient(app)
    user_client = TestClient(app)

    admin.post(
        "/api/auth/login",
        json={"email": "ranaanshit3@gmail.com", "password": "Password@123"},
    )

    # Reject non-gmail domains
    bad_domain = user_client.post(
        "/api/auth/register",
        json={
            "full_name": "Invalid Domain",
            "role": "QA",
            "email": "someone@yahoo.com",
            "password": "StrongPass99",
        },
    )
    assert bad_domain.status_code == 422

    # Valid Gmail self-registration always creates non-admin user
    reg = user_client.post(
        "/api/auth/register",
        json={
            "full_name": "Karan Mehta",
            "role": "QA Engineer",
            "email": "karan.mehta@gmail.com",
            "password": "StrongPass99",
            "remember_me": False,
        },
    )
    assert reg.status_code == 201
    karan = reg.json()["user"]
    assert karan["internal_email"] == "karan.mehta@gmail.com"
    assert karan["is_admin"] is False

    # Duplicate Gmail rejected
    dup = user_client.post(
        "/api/auth/register",
        json={
            "full_name": "Karan Two",
            "role": "QA",
            "email": "karan.mehta@gmail.com",
            "password": "StrongPass99",
        },
    )
    assert dup.status_code == 409

    # Regular user CANNOT access admin endpoints or create another admin
    assert user_client.get("/api/admin/users").status_code == 403
    assert (
        user_client.post(
            "/api/admin/users",
            json={
                "full_name": "Rogue Admin",
                "role": "Admin",
                "email": "rogue@gmail.com",
                "password": "Password@123",
                "is_admin": True,
            },
        ).status_code
        == 403
    )

    # Existing Admin CAN create another Admin and promote/demote users
    new_admin_res = admin.post(
        "/api/admin/users",
        json={
            "full_name": "Sameer Lead",
            "role": "Co-Founder",
            "email": "sameer.lead@gmail.com",
            "password": "Password@123",
            "is_admin": True,
        },
    )
    assert new_admin_res.status_code == 201
    assert new_admin_res.json()["is_admin"] is True

    promote_res = admin.patch(f"/api/admin/users/{karan['id']}/role", json={"is_admin": True})
    assert promote_res.status_code == 200
    assert promote_res.json()["is_admin"] is True


def test_change_password_flow():
    with TestClient(app) as client:
        client.post(
            "/api/auth/login",
            json={"email": "ranaanshit3@gmail.com", "password": "Password@123"},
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
        assert (
            client.post(
                "/api/auth/login",
                json={"email": "ranaanshit3@gmail.com", "password": "Password@123"},
            ).status_code
            == 401
        )
        assert (
            client.post(
                "/api/auth/login",
                json={"email": "ranaanshit3@gmail.com", "password": "NewPassword@456"},
            ).status_code
            == 200
        )


def test_gmail_email_routing_sanitization_and_isolation():
    anshit = TestClient(app)
    sameer = TestClient(app)
    priya = TestClient(app)

    anshit.post("/api/auth/login", json={"email": "ranaanshit3@gmail.com", "password": "Password@123"})
    sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.dev@gmail.com", "password": "Password@123"},
    )
    priya.post(
        "/api/auth/register",
        json={"full_name": "Priya Nair", "role": "Design", "email": "priya.nair@gmail.com", "password": "Password@123"},
    )

    search_res = anshit.get("/api/users/search?q=Sameer")
    assert search_res.status_code == 200
    assert any(u["internal_email"] == "sameer.dev@gmail.com" for u in search_res.json())

    bad_send = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": ["nobody@gmail.com"],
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
            "recipient_emails": ["sameer.dev@gmail.com"],
            "cc_emails": ["priya.nair@gmail.com"],
            "subject": "[Morning Plan] - Dec 18, 2026 - Anshit",
            "body_html": "<h3>Today's Primary Goals</h3><ul><li>Ship Teams Chat</li></ul><script>alert('xss')</script>",
            "category": "morning_report",
        },
    )
    assert send_res.status_code == 201
    created = send_res.json()
    assert "<script>" not in created["body_html"]
    assert "Ship Teams Chat" in created["body_html"]

    sameer_inbox = sameer.get("/api/emails?folder=inbox").json()
    match = next((e for e in sameer_inbox if e["id"] == created["id"]), None)
    assert match is not None
    assert match["is_read"] is False

    sameer.patch(f"/api/emails/{created['id']}", json={"is_read": True, "is_starred": True})
    sameer.patch(f"/api/emails/{created['id']}", json={"is_deleted": True})

    anshit_sent = anshit.get("/api/emails?folder=sent").json()
    sent_match = next((e for e in anshit_sent if e["id"] == created["id"]), None)
    assert sent_match is not None
    assert sent_match["is_deleted"] is False
    assert sent_match["is_starred"] is False


def test_teams_direct_group_chat_and_realtime_websocket():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": "ranaanshit3@gmail.com", "password": "Password@123"})
    reg = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.chat@gmail.com", "password": "Password@123"},
    )
    sameer_user = reg.json()["user"]

    # Connect Sameer over WebSocket to receive real-time events without refreshing
    with sameer.websocket_connect("/ws") as ws_sameer:
        first_event = ws_sameer.receive_json()
        assert first_event["type"] == "presence"
        assert sameer_user["id"] in first_event["online_user_ids"]

        # Anshit starts a 1:1 Direct Chat with Sameer
        dm_res = anshit.post("/api/chat/direct", json={"target_user_id": sameer_user["id"]})
        assert dm_res.status_code == 200
        dm_room = dm_res.json()
        assert dm_room["room_type"] == "direct"

        ws_room_evt = ws_sameer.receive_json()
        assert ws_room_evt["type"] == "room_updated"
        assert ws_room_evt["room"]["id"] == dm_room["id"]

        # Anshit sends a DM; Sameer receives it live on WebSocket
        msg_res = anshit.post(f"/api/chat/rooms/{dm_room['id']}/messages", json={"content": "Hey Sameer, live check!"})
        assert msg_res.status_code == 201

        ws_msg_evt = ws_sameer.receive_json()
        assert ws_msg_evt["type"] == "new_chat_message"
        assert ws_msg_evt["message"]["content"] == "Hey Sameer, live check!"

        # Sameer creates a Group Chat with Anshit
        grp_res = sameer.post(
            "/api/chat/groups",
            json={"name": "Engineering", "description": "Core builds", "member_ids": [1]},
        )
        assert grp_res.status_code == 201
        grp = grp_res.json()
        assert grp["room_type"] == "group"
        assert grp["name"] == "Engineering"
        assert len(grp["members"]) == 2
