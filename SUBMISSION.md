# Submission — Ajaia Docs

**Candidate:** Hamza Shakil (`hamzashakil497@gmail.com`)
**Assignment:** Ajaia LLC — AI-Native Full Stack Developer Assignment

---

## Live Links & Video
- **Live Product URL:** `<ADD_LIVE_FRONTEND_URL>`
- **Backend API URL:** `<ADD_LIVE_BACKEND_URL>` (health check: `/health`)
- **Walkthrough Video (3–5 min):** `<ADD_LOOM_OR_YOUTUBE_URL>`

---

## Included Deliverables
- **Source code:**
  - `backend/` — FastAPI API, SQLAlchemy models, Pydantic schemas, HTML sanitizer, Markdown importer, `pytest` suite (`backend/tests/test_documents.py`), `.env.example`, `requirements.txt`, `requirements.lock.txt`.
  - `frontend/` — React + Vite + Quill collaborative workspace (`App.jsx`, `App.css`, `index.css`, `index.html`, `.env.example`, `package.json`).
  - `render.yaml` — Backend deployment configuration.
- **Documentation:**
  - `README.md` — Local setup, run instructions, test commands, deployment guide, and supported file types.
  - `docs/ARCHITECTURE.md` — Data model, API surface, technical decisions, and tradeoffs.
  - `docs/AI_WORKFLOW.md` — AI tools used, speedups, bugs caught/rejected, and verification process.
  - `SUBMISSION.md` — This file.
- **Video link file:** `<ADD_VIDEO_LINK_TXT_FILENAME_IN_DRIVE>`

---

## Test Accounts (Seeded Demo Users)
No password or paid service is required. Use the **Active User** dropdown in the sidebar:

- **Alice Demo** — `alice@ajaia.dev`
- **Bob Demo** — `bob@ajaia.dev`
- **Carol Demo** — `carol@ajaia.dev`

Recommended review flow:
1. Create a document or drag-and-drop/import a `.txt`, `.md`, or `.docx` file as **Alice Demo** (try both **Create new doc** and **Append to draft**).
2. Add headings, bold/italic/underline, and a list; scroll down to confirm the toolbar stays pinned.
3. Click **Save** (or press `Ctrl+S`), hard-refresh the page, and verify content and timestamp persist.
4. Share the document with **Bob Demo** as **Viewer**.
5. Switch to **Bob Demo** → confirm the document appears under **Shared with Me** with read-only access (and cannot be edited).
6. Switch to **Carol Demo** → confirm the document is hidden and inaccessible (`403` on the API).

---

## Local Run Instructions
See `README.md` for full details. Quick start from the project root:

```powershell
# Terminal 1 — Backend
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --reload --port 8000

# Terminal 2 — Frontend
npm --prefix frontend run dev

# Automated tests
.\.venv\Scripts\python.exe -m pytest backend/tests/test_documents.py -v
```

---

## Status Summary

### What Is Working
- Document creation, renaming, rich-text editing (Quill Snow with sticky toolbar), debounced autosave (1.2s) + manual save (`Ctrl+S` / button), dirty-state indicator, owner-only delete with confirmation modal, and persistence across refreshes.
- `.txt`, `.md` (UTF-8), and `.docx` file import (max 2 MB) with drag-and-drop, client + server validation, `Create new doc` vs. `Append to draft` choice, `mammoth` `.docx` conversion, rich Markdown parsing (headings, lists, code blocks, inline code, blockquotes, safe links), and visible UI limits.
- Sharing with `owner`, `editor`, and `viewer` roles, separate **My Documents** and **Shared with Me** sections, collaborator list with role badges, and server-side `403` enforcement.
- Allow-list backend HTML sanitization preventing stored XSS.
- Document search filter, **Logs** tab (persisted audit log + live API request monitor), dismissible error/success banners, responsive mobile sidebar, and 12 passing backend API tests.

### What Is Partial or Incomplete
- Authentication is simulated via a seeded user selector (`X-User-Email` header) rather than full login/OAuth.
- No UI control yet for revoking an existing share (sharing roles can be updated between `editor` and `viewer`).
- No real-time multi-user editing/presence indicators (debounced autosave + manual save instead).
- Free-tier SQLite hosting can reset on redeploy unless backed by managed Postgres via `DATABASE_URL`.

### What I Would Build Next (With 2–4 More Hours)
1. Replace header-based demo auth with real session/JWT authentication.
2. Add share revocation and optimistic conflict handling (`updated_at` check / `409 Conflict`).
3. Move production storage to managed Postgres with Alembic migrations and add CI (`pytest`, `oxlint`, `vite build`).
4. Add lightweight document version history and Markdown/PDF export.
