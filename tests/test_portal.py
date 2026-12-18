import os
import tempfile
from datetime import datetime, timedelta, timezone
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
from app.models import ChatMessage, Email, User  # noqa: E402
from app.seed_data import seed_database  # noqa: E402

ADMIN_EMAIL = "ranaanshit3@gmail.com"
ADMIN_PASS = "@anshit#1"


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


def test_only_anshit_admin_seeded_and_clean_auth_pages():
    db = SessionLocal()
    try:
        users = db.query(User).all()
        assert len(users) == 1
        assert users[0].internal_email == ADMIN_EMAIL
        assert users[0].is_admin is True
    finally:
        db.close()

    with TestClient(app) as client:
        res = client.get("/health")
        assert res.status_code == 200
        assert res.json()["status"] == "ok"

        # Auth pages must NOT leak admin email or quick-fill hints
        login_html = client.get("/login").text
        assert ADMIN_EMAIL not in login_html
        assert "Quick Fill" not in login_html

        reg_html = client.get("/register").text
        assert ADMIN_EMAIL not in reg_html

        login_res = client.post(
            "/api/auth/login",
            json={"email": ADMIN_EMAIL, "password": ADMIN_PASS, "remember_me": True},
        )
        assert login_res.status_code == 200
        user_data = login_res.json()["user"]
        assert user_data["internal_email"] == ADMIN_EMAIL
        assert user_data["is_admin"] is True

        home = client.get("/")
        assert home.status_code == 200
        assert "ToBe Innovations" in home.text
        assert "TODAY'S CHECK-IN" not in home.text.upper()


def test_gmail_registration_and_admin_create_promote_remove():
    admin = TestClient(app)
    user_client = TestClient(app)

    admin.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})

    reg = user_client.post(
        "/api/auth/register",
        json={
            "full_name": "Karan Mehta",
            "role": "QA Engineer",
            "email": "karan.mehta@gmail.com",
            "password": "StrongPass99",
        },
    )
    assert reg.status_code == 201
    karan = reg.json()["user"]
    assert karan["is_admin"] is False

    # Regular user cannot access admin endpoints
    assert user_client.get("/api/admin/users").status_code == 403
    assert user_client.delete(f"/api/admin/users/{karan['id']}").status_code == 403

    # Admin creates another admin
    new_admin = admin.post(
        "/api/admin/users",
        json={
            "full_name": "Sameer Lead",
            "role": "Operations",
            "email": "sameer.lead@gmail.com",
            "password": "Password@123",
            "is_admin": True,
        },
    )
    assert new_admin.status_code == 201
    assert new_admin.json()["is_admin"] is True

    # Admin promotes Karan to admin, then removes Karan completely
    promote_res = admin.patch(f"/api/admin/users/{karan['id']}/role", json={"is_admin": True})
    assert promote_res.status_code == 200
    assert promote_res.json()["is_admin"] is True

    del_res = admin.delete(f"/api/admin/users/{karan['id']}")
    assert del_res.status_code == 200

    all_users = admin.get("/api/admin/users").json()
    assert all(u["id"] != karan["id"] for u in all_users)


def test_profile_update_and_change_password():
    with TestClient(app) as client:
        client.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})

        sample_data_url = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        prof_res = client.patch(
            "/api/auth/profile",
            json={
                "full_name": "Anshit Rana",
                "role": "Founder & Admin",
                "avatar_url": sample_data_url,
            },
        )
        assert prof_res.status_code == 200
        updated = prof_res.json()["user"]
        assert updated["full_name"] == "Anshit Rana"
        assert updated["role"] == "Founder & Admin"
        assert updated["avatar_url"] == sample_data_url

        ok_res = client.post(
            "/api/auth/change-password",
            json={
                "current_password": ADMIN_PASS,
                "new_password": "NewPassword@456",
                "confirm_password": "NewPassword@456",
            },
        )
        assert ok_res.status_code == 200

        client.post("/api/auth/logout")
        assert (
            client.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS}).status_code == 401
        )
        assert (
            client.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": "NewPassword@456"}).status_code
            == 200
        )


def test_retention_policy_preserves_starred_and_saved_messages():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    sameer_reg = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.ret@gmail.com", "password": "Password@123"},
    )
    sameer_id = sameer_reg.json()["user"]["id"]

    # Send two emails from Sameer to Anshit
    em_keep = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": [ADMIN_EMAIL],
            "cc_emails": [],
            "subject": "Starred Important Mail",
            "body_html": "<p>Keep me</p>",
            "category": "general",
        },
    ).json()
    em_expire = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": [ADMIN_EMAIL],
            "cc_emails": [],
            "subject": "Old Unstarred Mail",
            "body_html": "<p>Expire me</p>",
            "category": "general",
        },
    ).json()

    # Star only the first email
    anshit.patch(f"/api/emails/{em_keep['id']}", json={"is_starred": True})

    # Start DM and send two chat messages (save one, leave one unsaved)
    room = anshit.post("/api/chat/direct", json={"target_user_id": sameer_id}).json()
    msg_keep = anshit.post(f"/api/chat/rooms/{room['id']}/messages", json={"content": "Saved note"}).json()
    msg_expire = anshit.post(f"/api/chat/rooms/{room['id']}/messages", json={"content": "Old temp note"}).json()
    anshit.post(f"/api/chat/messages/{msg_keep['id']}/save")

    # Age both emails and both chat messages to 5 days ago
    old_ts = datetime.now(timezone.utc) - timedelta(days=5)
    db = SessionLocal()
    try:
        db.query(Email).filter(Email.id.in_([em_keep["id"], em_expire["id"]])).update(
            {"created_at": old_ts}, synchronize_session=False
        )
        db.query(ChatMessage).filter(ChatMessage.id.in_([msg_keep["id"], msg_expire["id"]])).update(
            {"created_at": old_ts}, synchronize_session=False
        )
        db.commit()
    finally:
        db.close()

    # Apply 1-day retention for both Mail and Chat
    ret_res = anshit.patch(
        "/api/auth/retention",
        json={"mail_retention_days": 1, "chat_retention_days": 1},
    )
    assert ret_res.status_code == 200

    inbox_ids = {e["id"] for e in anshit.get("/api/emails?folder=inbox").json()}
    assert em_keep["id"] in inbox_ids
    assert em_expire["id"] not in inbox_ids

    chat_msgs = anshit.get(f"/api/chat/rooms/{room['id']}/messages").json()
    chat_ids = {m["id"] for m in chat_msgs}
    assert msg_keep["id"] in chat_ids
    assert msg_expire["id"] not in chat_ids


def test_teams_direct_group_chat_and_realtime_websocket():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    reg = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.chat@gmail.com", "password": "Password@123"},
    )
    sameer_user = reg.json()["user"]

    with sameer.websocket_connect("/ws") as ws_sameer:
        ev1 = ws_sameer.receive_json()
        ev2 = ws_sameer.receive_json()
        types = {ev1["type"], ev2["type"]}
        assert "presence" in types
        assert "connected" in types

        dm_res = anshit.post("/api/chat/direct", json={"target_user_id": sameer_user["id"]})
        assert dm_res.status_code == 200
        dm_room = dm_res.json()

        ws_room_evt = ws_sameer.receive_json()
        assert ws_room_evt["type"] == "room_updated"
        assert ws_room_evt["room"]["id"] == dm_room["id"]

        msg_res = anshit.post(f"/api/chat/rooms/{dm_room['id']}/messages", json={"content": "Hey Sameer, live check!"})
        assert msg_res.status_code == 201

        ws_msg_evt = ws_sameer.receive_json()
        assert ws_msg_evt["type"] == "new_chat_message"
        assert ws_msg_evt["message"]["content"] == "Hey Sameer, live check!"

        grp_res = sameer.post(
            "/api/chat/groups",
            json={"name": "Engineering", "description": "Core builds", "member_ids": [1]},
        )
        assert grp_res.status_code == 201
        assert grp_res.json()["name"] == "Engineering"
