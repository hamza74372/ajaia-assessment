# Ajaia Docs

A lightweight collaborative document editor built with **React + Vite + Quill** and **FastAPI + SQLAlchemy + SQLite**.

> **Live deployment:** `<ADD_LIVE_FRONTEND_URL>` (API: `<ADD_LIVE_BACKEND_URL>`)
> **Walkthrough video:** `<ADD_LOOM_OR_YOUTUBE_URL>`

---

## Features

- **Document creation, editing & deletion:** Create, rename, edit, debounced **autosave (1.2s)** or manual save (`Save` button / `Ctrl+S` / `Cmd+S`), reopen, and owner-only **delete** with confirmation modal.
- **Rich-text formatting:** Headings (`H1`–`H3`), bold, italic, underline, strikethrough, ordered and bulleted lists, blockquotes, code blocks, and links — with a sticky toolbar on scroll.
- **File import:** Drag-and-drop or browse to import **`.txt`, `.md` (UTF-8), and `.docx` files (max 2 MB)** — either as a **new editable document** or **appended into the currently open draft** (for owners/editors). Markdown headings (`#`–`###`), bold/italic, inline code, links, blockquotes, fenced code blocks, and bullet/numbered lists are converted to HTML, and `.docx` files are converted via `mammoth`. All imported HTML is sanitized on the backend. Invalid extensions, corrupt `.docx` files, oversized files, and non-UTF-8 text files are rejected cleanly. *(Supported types are stated visibly in both the sidebar and empty state.)*
- **Sharing & access control:** Seeded demo users with `owner`, `editor`, and `viewer` roles. Owners can grant or update collaborator access; shared documents appear under **Shared with Me** with role badges and read-only enforcement for viewers (client-side UI lock and server-side `403`).
- **Persistence & safety:** Documents, shares, and activity logs are persisted via SQLAlchemy (`DATABASE_URL`, defaulting to SQLite). Submitted `content_html` is sanitized on the backend using an allow-list HTML parser to prevent stored XSS.
- **Activity & Live API Logs:** Dedicated **Logs** tab in the top bar with a persisted **Activity & Audit Log** (filterable by `created`, `updated`, `imported`, `appended`, `shared`, `deleted` with clickable document links) and a real-time **Live API Monitor** (HTTP method, endpoint, status code, and latency in ms).

---

## Seeded Test Users

No login or paid service is required. Switch users via the **Active User** dropdown in the sidebar (sends the `X-User-Email` header):

| Name | Email |
| :--- | :--- |
| Alice Demo | `alice@ajaia.dev` |
| Bob Demo | `bob@ajaia.dev` |
| Carol Demo | `carol@ajaia.dev` |

To verify sharing:
1. Create or open a document as **Alice Demo**.
2. In **Sharing & Access**, share it with **Bob Demo** as **Viewer** (or **Editor**).
3. Switch **Active User** to **Bob Demo** and confirm the document appears under **Shared with Me** with the assigned role.
4. Switch **Active User** to **Carol Demo** and confirm the document is not accessible (`403` from the API).

---

## Local Setup & Run Instructions

### Prerequisites
- Python 3.11+
- Node.js 18+ and npm

### 1. Backend (FastAPI)

From the project root (`ajaia-assessment/`):

```powershell
# Create and activate virtual environment (Windows PowerShell)
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# Install dependencies
pip install -r backend/requirements.txt

# Run the API server (from project root so backend.app imports and SQLite DB path resolve cleanly)
uvicorn backend.app.main:app --reload --port 8000
```

- API: `http://127.0.0.1:8000`
- Interactive OpenAPI docs: `http://127.0.0.1:8000/docs`
- Health check: `http://127.0.0.1:8000/health`

Optional environment variables (`backend/.env.example`):
- `DATABASE_URL` (default: `sqlite:///./ajaia_docs.db`, also accepts `postgres://` / `postgresql://`)
- `ALLOWED_ORIGINS` (comma-separated CORS origins, default: `*`)

### 2. Frontend (React + Vite + Quill)

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

- Open the URL printed by Vite (typically `http://localhost:5173`).
- Optional environment variable (`frontend/.env.example`): `VITE_API_URL` (default: `http://127.0.0.1:8000`).

---

## Running Tests & Checks

From the project root:

```powershell
# Backend API tests
.\.venv\Scripts\python.exe -m pytest backend/tests/test_documents.py -v

# Frontend production build & lint
npm --prefix frontend run build
npm --prefix frontend run lint
```

Tests cover sharing access control (`403` for non-shared users and viewer edits/appends), owner-only delete (`204` / `403` / `404`), unsupported upload rejection, XSS HTML sanitization, `.docx` import & corrupt `.docx` rejection, Markdown lists/headings/code blocks/blockquotes/safe links, appending to an existing draft, oversized file rejection, and whitespace-only title validation.

---

## Deployment Guide (Free: Vercel + Neon)

### 1. Database (Neon Postgres)
1. Create a free project on [neon.tech](https://neon.tech) and copy the connection string (`postgresql://...`).

### 2. Backend (Vercel)
1. Import this repo on Vercel with **Root Directory** = `backend` (uses `backend/api/index.py`, `backend/vercel.json`, and `backend/requirements.txt`).
2. Add Environment Variables:
   - `DATABASE_URL` = your Neon Postgres connection string
   - `ALLOWED_ORIGINS` = `*` (update to your frontend Vercel URL once deployed)
3. Deploy and verify `https://<backend-url>/health` returns `{"status":"ok"}`.

### 3. Frontend (Vercel)
1. Import the same repo as a second Vercel project with **Root Directory** = `frontend`.
2. Framework Preset: **Vite** (`npm run build`, output `dist`).
3. Add Environment Variable:
   - `VITE_API_URL` = `https://<backend-url>` (no trailing slash).

*(Alternative: `render.yaml` is also included at the repository root for Render deployments.)*

---

## Project Structure

```text
ajaia-assessment/
├── backend/
│   ├── app/
│   │   ├── database.py          # SQLAlchemy engine & session (env-configurable DATABASE_URL)
│   │   ├── main.py              # FastAPI routes, HTML sanitizer, markdown importer, CORS
│   │   ├── models.py            # User, Document, DocumentShare ORM models
│   │   └── schemas.py           # Pydantic v2 request/response schemas
│   ├── tests/
│   │   └── test_documents.py    # Automated API tests (12 tests)
│   ├── .env.example
│   ├── requirements.txt
│   └── requirements.lock.txt
├── frontend/
│   ├── src/
│   │   ├── App.jsx              # Main collaborative workspace UI & API integration
│   │   ├── App.css              # Layout, theme, sticky Quill overrides, responsive styles
│   │   ├── index.css            # Base tokens & reset
│   │   └── main.jsx
│   ├── .env.example
│   ├── index.html
│   └── package.json
├── docs/
│   ├── ARCHITECTURE.md
│   └── AI_WORKFLOW.md
├── render.yaml
├── SUBMISSION.md
└── README.md
```

---

## Status & Known Limitations

- **Working:** Document CRUD (create, read, update, owner-only delete), rich-text editing with sticky toolbar, debounced autosave (1.2s) + `Ctrl+S` save & dirty tracking, `.txt`/`.md`/`.docx` import (drag-and-drop, new doc or append to draft, max 2 MB), sharing (`owner`/`editor`/`viewer`), collaborator list, search filter, **Logs** tab (persisted audit log + live API monitor), backend HTML sanitization, and 12 automated API tests.
- **Intentionally scoped out:** Full authentication (passwords/OAuth), binary file attachments (would require persistent object storage on free-tier hosts), real-time multi-cursor editing (CRDT/WebSockets), share revocation UI, version history, and PDF/Markdown export.
- **Next with 2–4 more hours:** Add real authentication, share revocation, Postgres persistence with Alembic migrations, and document version snapshots.
