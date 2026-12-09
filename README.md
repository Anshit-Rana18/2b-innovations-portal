# 2B Innovations — Internal Webmail & Daily Reporting Portal

A closed-loop, production-ready internal communication and daily work-reporting web application for **2B Innovations** (**ToBe Innovations**), built with **Python (FastAPI + SQLAlchemy + Jinja2)** and a Linear / Superhuman / Notion-inspired 3-pane interface.

All emails and daily reports are routed strictly inside your internal database (`firstname.tob@tobe.internal`) with zero external SMTP or Gmail dependencies.

---

## Key Features

- **Closed-Loop Internal Email (`firstname.tob@tobe.internal`):**
  - Self-registration with Full Name, Department/Role, username (auto-appends `.tob@tobe.internal`), and password.
  - Secure **bcrypt** password hashing and **HttpOnly JWT** cookie sessions with **Remember Me (30 days)**.
  - **Change Password** modal inside the workspace (requires current password verification).
- **3-Pane Modern Email Client:**
  - **Left Sidebar:** Company branding (`ToBe Innovations`), primary Compose CTA, folders (`Inbox`, `Daily Reports`, `Sent`, `Starred`, `Trash`), Today's Check-In cadence widget, and user profile badge with Theme Toggle, Password Settings, and Logout.
  - **Middle Pane:** Quick stats (`Reports/wk`, `Unread`), 1-click `+ Morning Plan` / `+ EOD Report` launchers, live search, category/unread filters, and unread dot indicators.
  - **Right Pane:** Clean formatted reading view, Reply / Reply All / Forward, Star, Mark Read/Unread, Trash/Restore, and reply thread context.
- **Rich-Text Compose & Colleague Autocomplete:**
  - Debounced `To` and `CC` chip autocomplete searching registered colleagues by name, role, or `@tobe.internal` email.
  - Rich-text editor (Bold, Italic, Underline, Headings, Bullet/Numbered Lists, Inline Code, Links) with server-side HTML sanitization (`bleach`).
  - **One-Click Daily Report Templates:**
    - **Morning Work Plan:** Auto-fills `[Morning Plan] - [Date] - [User Name]` with *Today's Primary Goals*, *Tasks Planned*, and *Dependencies / Blockers*.
    - **Evening EOD Report:** Auto-fills `[EOD Report] - [Date] - [User Name]` with *Tasks Completed Today*, *In-Progress Tasks*, and *Plan for Tomorrow*.
- **Seamless Dark & Light Mode** + Keyboard Shortcuts (`C` Compose, `/` Search, `J`/`K` Navigate, `R` Reply, `S` Star, `E` Trash, `Esc` Close).

---

## Project Structure

```text
2b-innovations-portal/
├── .env.example
├── README.md
├── requirements.txt
├── run.py                     # Local dev entrypoint (uvicorn)
├── seed.py                    # Standalone database seeder CLI
├── app/
│   ├── main.py                # FastAPI application & startup lifespan
│   ├── config.py              # Pydantic settings (.env)
│   ├── database.py            # SQLAlchemy engine (SQLite & PostgreSQL ready)
│   ├── models.py              # User, Email, EmailMailboxState tables
│   ├── schemas.py             # Request/response validation schemas
│   ├── security.py            # bcrypt hashing & JWT cookie auth
│   ├── sanitizer.py           # HTML sanitization & snippet extraction
│   ├── seed_data.py           # Seed users & realistic sample emails
│   ├── routers/
│   │   ├── auth.py            # /api/auth/* (register, login, logout, me, change-password)
│   │   ├── users.py           # /api/users/search
│   │   ├── emails.py          # /api/emails/* (list, stats, detail, send, patch, delete)
│   │   └── pages.py           # /, /login, /register HTML views
│   ├── templates/
│   │   ├── base.html
│   │   ├── auth.html
│   │   └── workspace.html
│   └── static/
│       ├── css/app.css
│       └── js/
│           ├── theme.js
│           ├── auth.js
│           └── workspace.js
└── tests/
    └── test_portal.py         # Automated end-to-end API & security test suite
```

---

## Quick Start (Local Development)

### 1. Create & Activate a Virtual Environment

```bash
cd 2b-innovations-portal
python -m venv .venv
```

**Windows (PowerShell):**
```powershell
.\.venv\Scripts\Activate.ps1
```

**macOS / Linux:**
```bash
source .venv/bin/activate
```

### 2. Install Dependencies

```bash
pip install -r requirements.txt
```

### 3. Configure Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

The default `.env` uses a zero-config local SQLite database (`sqlite:///./data/tobe_portal.db`) and automatically seeds demo accounts on first launch.

### 4. Seed Demo Data (Optional — also auto-seeds on empty DB)

```bash
python seed.py
# Or wipe and re-seed fresh demo data:
python seed.py --reset
```

**Pre-seeded Admin Account:**
- `anshit.tob@tobe.internal` — Anshit (`Admin`, default password: `Password@123`)

> **Important for Production:** Log in as `anshit.tob@tobe.internal`, click **Password** in the bottom-left sidebar, and change your password immediately. Other employees can self-register at `/register` (`firstname.tob@tobe.internal`).

### 5. Run the Server

```bash
python run.py
# Or:
uvicorn app.main:app --reload --port 8000
```

Open **http://localhost:8000** in your browser. You can sign in immediately using the Quick Demo Account buttons on `/login`, or register a brand-new colleague on `/register`.

---

## Running Automated Tests

```bash
pytest -v
```

---

## Free Production Deployment Guide (Render + Supabase PostgreSQL)

SQLite works great locally, while cloud platforms with ephemeral filesystems (like Render or Railway) should use a persistent free PostgreSQL database such as **Supabase** or **Neon**.

### Step 1: Create a Free PostgreSQL Database (Supabase or Neon)
1. Sign up for a free account at **https://supabase.com** (or **https://neon.tech**).
2. Create a new project and copy your **PostgreSQL Connection String**:
   ```text
   postgresql://postgres:YOUR_PASSWORD@db.YOUR_PROJECT_REF.supabase.co:5432/postgres?sslmode=require
   ```

### Step 2: Deploy the App for Free on Render
1. Push this repository to GitHub/GitLab.
2. Go to **https://render.com** and create a **New Web Service** connected to your repo.
3. Configure:
   - **Runtime:** Python 3
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
4. Add **Environment Variables** in Render:
   - `APP_NAME` = `2B Innovations`
   - `WORKSPACE_BRAND` = `ToBe Innovations`
   - `INTERNAL_EMAIL_SUFFIX` = `.tob@tobe.internal`
   - `SECRET_KEY` = *(generate via `python -c "import secrets; print(secrets.token_hex(32))"`) *
   - `DATABASE_URL` = *(your Supabase/Neon PostgreSQL URL)*
   - `COOKIE_SECURE` = `true`
   - `AUTO_SEED_ON_EMPTY` = `true` *(set to `false` after initial setup if desired)*
5. Click **Deploy Web Service**. Tables are created automatically on startup!
