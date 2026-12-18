# 2B Innovations — Internal Mail, Teams Chat & Daily Reporting Portal

A closed-loop, production-ready internal communication, **Teams-style group/1:1 chat**, and **daily work-reporting** web application for **2B Innovations** (**ToBe Innovations**), built with **Python (FastAPI + SQLAlchemy + WebSockets + Jinja2)**.

---

## Key Features

- **Gmail Login & Strict Admin/User Roles:**
  - Employees sign up and sign in using their **`@gmail.com`** address and portal password (`bcrypt` + `HttpOnly` JWT cookie).
  - Self-registration always creates a standard **`User`** account.
  - **Only an existing `Admin`** can create another Admin or promote/demote users via the **Admin & Team Roles** panel.
- **Closed-Loop Internal Mail & Daily Reports:**
  - Route internal emails (`To` & `CC`) directly between registered colleagues' `@gmail.com` addresses inside the database (zero external SMTP required).
  - One-click **Morning Work Plan** and **Evening EOD Report** templates, rich-text formatting toolbar, colleague chip autocomplete, and full folder management (`Inbox`, `Daily Reports`, `Sent`, `Starred`, `Trash`).
- **Teams-Style Group & 1:1 Chat:**
  - Switch seamlessly between **Mail** and **Teams** in the left rail.
  - Start **1:1 Direct Chats** with any colleague or create **Group Channels** (e.g., *Engineering*, *Marketing*), add/remove members, and see live online/offline presence dots.
- **Real-Time Concurrency & Zero-Refresh Notifications (`/ws`):**
  - Authenticated **WebSockets** push new emails, direct messages, group messages, typing indicators, and online presence immediately across tabs and users — no page refresh required.
- **Warm Charcoal Frosted Bento UI + Light Mode Toggle.**

---

## Quick Start (Local Development)

```powershell
cd 2b-innovations-portal
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
python seed.py --reset
python run.py
```

Open **http://localhost:8000**.

**Initial Admin Account:**
- **Email:** `ranaanshit3@gmail.com`
- **Default Password:** `Password@123` *(change it immediately via **Password** in the bottom-left sidebar)*

---

## Running Automated Tests

```bash
python -m pytest -v
```

---

## Free Production Deployment (Render + Neon PostgreSQL)

1. **Create a Free PostgreSQL Database on Neon (`https://neon.tech`):**
   - Create a project and copy the PostgreSQL connection string (`postgresql://...`).
2. **Push to GitHub:**
   - `git add . && git commit -m "Update portal" && git push`
3. **Deploy on Render (`https://render.com`):**
   - Use the included `render.yaml` Blueprint or a Web Service:
     - **Build Command:** `pip install -r requirements.txt`
     - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - Environment variables:
     - `DATABASE_URL` = *(your Neon PostgreSQL connection string)*
     - `SECRET_KEY` = *(strong random hex string)*
     - `ADMIN_EMAIL` = `ranaanshit3@gmail.com`
     - `COOKIE_SECURE` = `true`
     - `AUTO_SEED_ON_EMPTY` = `true`
   - Note: `app/database.py` automatically normalizes `postgres://` and `postgresql://` URLs to `postgresql+psycopg2://` for SQLAlchemy 2.1 compatibility.
