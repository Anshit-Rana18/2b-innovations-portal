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


def test_branding_admin_seed_and_clean_auth_pages():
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

        login_html = client.get("/login").text
        assert ADMIN_EMAIL not in login_html
        assert "Quick Fill" not in login_html
        assert "CONNECT" in login_html
        assert "2b INNOVATIONS" in login_html

        reg_html = client.get("/register").text
        assert ADMIN_EMAIL not in reg_html

        login_res = client.post(
            "/api/auth/login",
            json={"email": ADMIN_EMAIL, "password": ADMIN_PASS, "remember_me": True},
        )
        assert login_res.status_code == 200

        home = client.get("/").text
        assert "CONNECT" in home
        assert "2b INNOVATIONS" in home
        assert "TODAY'S CHECK-IN" not in home.upper()
        assert "+ Morning Plan" not in home


def test_mail_folder_isolation_daily_reports_sent_inbox():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.mail@gmail.com", "password": "Password@123"},
    )

    # Anshit sends 1 Morning Plan and 1 General email to Sameer
    r_morning = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": ["sameer.mail@gmail.com"],
            "cc_emails": [],
            "subject": "[Morning Plan] - Dec 19, 2026 - Anshit",
            "body_html": "<h3>Today's Primary Goals</h3><p>Ship 2bCONNECT</p>",
            "category": "morning_report",
        },
    )
    assert r_morning.status_code == 201
    morning_id = r_morning.json()["id"]

    r_general = anshit.post(
        "/api/emails",
        json={
            "recipient_emails": ["sameer.mail@gmail.com"],
            "cc_emails": [],
            "subject": "General Sync Note",
            "body_html": "<p>Quick general note</p>",
            "category": "general",
        },
    )
    assert r_general.status_code == 201
    general_id = r_general.json()["id"]

    # Sameer sends an EOD report to Anshit
    r_eod_sameer = sameer.post(
        "/api/emails",
        json={
            "recipient_emails": [ADMIN_EMAIL],
            "cc_emails": [],
            "subject": "[EOD Report] - Dec 19, 2026 - Sameer",
            "body_html": "<p>Sameer EOD</p>",
            "category": "eod_report",
        },
    )
    assert r_eod_sameer.status_code == 201
    sameer_eod_id = r_eod_sameer.json()["id"]

    # Daily Reports for Anshit contains ONLY Morning/EOD that Anshit sent (not Sameer's EOD, not General)
    dr_ids = {e["id"] for e in anshit.get("/api/emails?folder=daily_reports").json()}
    assert morning_id in dr_ids
    assert general_id not in dr_ids
    assert sameer_eod_id not in dr_ids

    # Sent for Anshit contains ONLY general mails that Anshit sent (not Morning/EOD)
    sent_ids = {e["id"] for e in anshit.get("/api/emails?folder=sent").json()}
    assert general_id in sent_ids
    assert morning_id not in sent_ids

    # Inbox for Anshit contains mails received (including Sameer's EOD)
    inbox_ids = {e["id"] for e in anshit.get("/api/emails?folder=inbox").json()}
    assert sameer_eod_id in inbox_ids


def test_group_admin_permissions_history_visibility_clear_chat_and_attachments():
    anshit = TestClient(app)
    sameer = TestClient(app)
    priya = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    s_user = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.grp@gmail.com", "password": "Password@123"},
    ).json()["user"]
    p_user = priya.post(
        "/api/auth/register",
        json={"full_name": "Priya", "role": "Design", "email": "priya.grp@gmail.com", "password": "Password@123"},
    ).json()["user"]

    # Anshit creates a group with Sameer (Anshit is Group Admin)
    grp = anshit.post(
        "/api/chat/groups",
        json={"name": "Core Team", "description": "Initial", "member_ids": [s_user["id"]]},
    ).json()
    gid = grp["id"]
    assert grp["owner_id"] == 1

    # Non-owner (Sameer) CANNOT edit group info, add participants, or remove others
    assert sameer.patch(f"/api/chat/groups/{gid}", json={"name": "Hacked", "description": ""}).status_code == 403
    assert (
        sameer.post(f"/api/chat/groups/{gid}/members", json={"user_ids": [p_user["id"]], "include_history": False}).status_code
        == 403
    )
    assert sameer.delete(f"/api/chat/groups/{gid}/members/1").status_code == 403

    # Group Admin updates group icon & name
    icon_data = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    upd = anshit.patch(
        f"/api/chat/groups/{gid}",
        json={"name": "2bCONNECT Core", "description": "Updated", "avatar_url": icon_data},
    )
    assert upd.status_code == 200
    assert upd.json()["name"] == "2bCONNECT Core"
    assert upd.json()["avatar_url"] == icon_data

    # Send a message + attachment BEFORE Priya is added
    old_msg = anshit.post(
        f"/api/chat/rooms/{gid}/messages",
        json={
            "content": "Secret before Priya",
            "attachment_name": "spec.pdf",
            "attachment_mime": "application/pdf",
            "attachment_data": "data:application/pdf;base64,JVBERi0xLjQK",
        },
    ).json()
    assert old_msg["attachment_name"] == "spec.pdf"

    # Add Priya WITHOUT previous messages (include_history=False) -> Priya cannot see old_msg
    anshit.post(f"/api/chat/groups/{gid}/members", json={"user_ids": [p_user["id"]], "include_history": False})
    priya_msgs_before = priya.get(f"/api/chat/rooms/{gid}/messages").json()
    assert all(m["id"] != old_msg["id"] for m in priya_msgs_before)

    # New message after Priya joined IS visible to Priya
    new_msg = anshit.post(f"/api/chat/rooms/{gid}/messages", json={"content": "Welcome Priya!"}).json()
    priya_msgs_after = priya.get(f"/api/chat/rooms/{gid}/messages").json()
    assert any(m["id"] == new_msg["id"] for m in priya_msgs_after)

    # Remove Priya and re-add WITH include_history=True -> Priya sees old_msg too!
    anshit.delete(f"/api/chat/groups/{gid}/members/{p_user['id']}")
    anshit.post(f"/api/chat/groups/{gid}/members", json={"user_ids": [p_user["id"]], "include_history": True})
    priya_msgs_full = priya.get(f"/api/chat/rooms/{gid}/messages").json()
    assert any(m["id"] == old_msg["id"] for m in priya_msgs_full)

    # Star new_msg for Sameer, then Clear Chat -> only starred message remains for Sameer
    sameer.post(f"/api/chat/messages/{new_msg['id']}/save")
    clr = sameer.post(f"/api/chat/rooms/{gid}/clear")
    assert clr.status_code == 200
    sameer_msgs = sameer.get(f"/api/chat/rooms/{gid}/messages").json()
    assert [m["id"] for m in sameer_msgs] == [new_msg["id"]]

    # Delete for everyone removes message for all members
    del_all = anshit.delete(f"/api/chat/messages/{new_msg['id']}?for_everyone=true")
    assert del_all.status_code == 200
    assert sameer.get(f"/api/chat/rooms/{gid}/messages").json() == []

    # Sameer can leave group on his own
    assert sameer.delete(f"/api/chat/groups/{gid}/members/{s_user['id']}").status_code == 200


def test_retention_policy_preserves_starred_and_saved_messages():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    sameer_reg = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.ret@gmail.com", "password": "Password@123"},
    )
    sameer_id = sameer_reg.json()["user"]["id"]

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

    anshit.patch(f"/api/emails/{em_keep['id']}", json={"is_starred": True})

    room = anshit.post("/api/chat/direct", json={"target_user_id": sameer_id}).json()
    msg_keep = anshit.post(f"/api/chat/rooms/{room['id']}/messages", json={"content": "Saved note"}).json()
    msg_expire = anshit.post(f"/api/chat/rooms/{room['id']}/messages", json={"content": "Old temp note"}).json()
    anshit.post(f"/api/chat/messages/{msg_keep['id']}/save")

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

    ret_res = anshit.patch("/api/auth/retention", json={"mail_retention_days": 1, "chat_retention_days": 1})
    assert ret_res.status_code == 200

    inbox_ids = {e["id"] for e in anshit.get("/api/emails?folder=inbox").json()}
    assert em_keep["id"] in inbox_ids
    assert em_expire["id"] not in inbox_ids

    chat_ids = {m["id"] for m in anshit.get(f"/api/chat/rooms/{room['id']}/messages").json()}
    assert msg_keep["id"] in chat_ids
    assert msg_expire["id"] not in chat_ids


def test_realtime_websocket_and_admin_remove_user():
    anshit = TestClient(app)
    sameer = TestClient(app)

    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})
    sameer_user = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Product", "email": "sameer.ws@gmail.com", "password": "Password@123"},
    ).json()["user"]

    with sameer.websocket_connect("/ws") as ws_sameer:
        ev1 = ws_sameer.receive_json()
        ev2 = ws_sameer.receive_json()
        assert {"presence", "connected"} == {ev1["type"], ev2["type"]}

        dm_room = anshit.post("/api/chat/direct", json={"target_user_id": sameer_user["id"]}).json()
        assert ws_sameer.receive_json()["type"] == "room_updated"

        anshit.post(f"/api/chat/rooms/{dm_room['id']}/messages", json={"content": "Live ping!"})
        ws_msg = ws_sameer.receive_json()
        assert ws_msg["type"] == "new_chat_message"
        assert ws_msg["message"]["content"] == "Live ping!"

    assert anshit.delete(f"/api/admin/users/{sameer_user['id']}").status_code == 200
    assert all(u["id"] != sameer_user["id"] for u in anshit.get("/api/admin/users").json())


def test_upload_limits_delivery_ticks_and_15min_unsend():
    anshit = TestClient(app)
    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})

    sameer = TestClient(app)
    sameer_user = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Engineer", "email": "sameer.ticks@gmail.com", "password": "Password@123"},
    ).json()["user"]

    # 1) Multipart image upload limit (2 MB max) & valid upload + file download toggle
    oversize_img = b"\x89PNG\r\n\x1a\n" + (b"0" * (2 * 1024 * 1024 + 64))
    res_big_img = anshit.post(
        "/api/chat/upload",
        files={"file": ("huge.png", oversize_img, "image/png")},
    )
    assert res_big_img.status_code == 413

    valid_img = b"\x89PNG\r\n\x1a\n" + (b"A" * 256)
    res_ok_img = anshit.post(
        "/api/chat/upload",
        files={"file": ("avatar.png", valid_img, "image/png")},
    )
    assert res_ok_img.status_code == 200
    upload_meta = res_ok_img.json()
    assert upload_meta["attachment_url"].startswith("/api/chat/files/")
    assert upload_meta["attachment_size"] == len(valid_img)

    inline_resp = anshit.get(upload_meta["attachment_url"])
    assert inline_resp.status_code == 200
    assert inline_resp.content == valid_img

    dl_resp = anshit.get(f"{upload_meta['attachment_url']}?download=1")
    assert dl_resp.status_code == 200
    assert "attachment" in (dl_resp.headers.get("content-disposition") or "").lower()

    # 2) Delivery & read ticks: sent -> delivered -> read
    dm_room = anshit.post("/api/chat/direct", json={"target_user_id": sameer_user["id"]}).json()
    msg = anshit.post(
        f"/api/chat/rooms/{dm_room['id']}/messages",
        json={
            "content": "Checking ticks",
            "attachment_name": upload_meta["attachment_name"],
            "attachment_mime": upload_meta["attachment_mime"],
            "attachment_url": upload_meta["attachment_url"],
            "attachment_size": upload_meta["attachment_size"],
        },
    ).json()
    assert msg["delivery_status"] == "sent"

    with sameer.websocket_connect("/ws") as _ws_sameer:
        msgs_after_connect = anshit.get(f"/api/chat/rooms/{dm_room['id']}/messages").json()
        assert msgs_after_connect[-1]["delivery_status"] == "delivered"

        # Recipient reads room -> status upgrades to read
        sameer.get(f"/api/chat/rooms/{dm_room['id']}/messages")
        msgs_after_read = anshit.get(f"/api/chat/rooms/{dm_room['id']}/messages").json()
        assert msgs_after_read[-1]["delivery_status"] == "read"

    # 3) 15-minute unsend rule
    old_msg = anshit.post(
        f"/api/chat/rooms/{dm_room['id']}/messages",
        json={"content": "Old message"},
    ).json()
    db = SessionLocal()
    try:
        row = db.query(ChatMessage).filter(ChatMessage.id == old_msg["id"]).first()
        row.created_at = datetime.now(timezone.utc) - timedelta(minutes=20)
        db.commit()
    finally:
        db.close()

    unsend_old = anshit.delete(f"/api/chat/messages/{old_msg['id']}?for_everyone=true")
    assert unsend_old.status_code == 400

    unsend_fresh = anshit.delete(f"/api/chat/messages/{msg['id']}?for_everyone=true")
    assert unsend_fresh.status_code == 200


def test_db_file_persistence_contacts_aliases_and_language():
    from app.models import StoredFile

    anshit = TestClient(app)
    anshit.post("/api/auth/login", json={"email": ADMIN_EMAIL, "password": ADMIN_PASS})

    sameer = TestClient(app)
    sameer_user = sameer.post(
        "/api/auth/register",
        json={"full_name": "Sameer", "role": "Engineer", "email": "sameer.cfg@gmail.com", "password": "Password@123"},
    ).json()["user"]

    # Directory endpoint returns both users cleanly without /search?q=
    dir_res = anshit.get("/api/users/directory")
    assert dir_res.status_code == 200
    assert len(dir_res.json()) == 2

    # Contact aliases (Settings -> Contacts)
    put_alias = anshit.put(f"/api/users/contacts/{sameer_user['id']}", json={"nickname": "Sam Tech"})
    assert put_alias.status_code == 200
    assert put_alias.json()["nickname"] == "Sam Tech"
    aliases = anshit.get("/api/users/contacts").json()
    assert aliases == [{"contact_user_id": sameer_user["id"], "nickname": "Sam Tech"}]

    # Language preference (Settings -> General)
    lang_res = anshit.patch("/api/auth/language", json={"language": "hi"})
    assert lang_res.status_code == 200
    assert lang_res.json()["user"]["language"] == "hi"

    # Uploaded files persist directly in StoredFile table & enforce 15 MB non-image cap
    pdf_bytes = b"%PDF-1.4\n%fake-pdf-body"
    up_pdf = anshit.post("/api/chat/upload", files={"file": ("doc.pdf", pdf_bytes, "application/pdf")})
    assert up_pdf.status_code == 200
    pdf_url = up_pdf.json()["attachment_url"]
    stored_name = pdf_url.rsplit("/", 1)[-1]

    db = SessionLocal()
    try:
        sf = db.query(StoredFile).filter(StoredFile.stored_name == stored_name).first()
        assert sf is not None
        assert sf.data == pdf_bytes
    finally:
        db.close()

    oversize_doc = b"Z" * (15 * 1024 * 1024 + 64)
    res_big_doc = anshit.post("/api/chat/upload", files={"file": ("huge.zip", oversize_doc, "application/zip")})
    assert res_big_doc.status_code == 413
