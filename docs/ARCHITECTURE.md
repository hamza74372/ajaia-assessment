# Architecture Note — Ajaia Docs

## Goal & Prioritization
Under a 4–6 hour timebox, I prioritized delivering a **complete, reliable core slice** rather than shallowly mimicking every Google Docs feature:

1. **Coherent rich-text editing** (Quill Snow with headings, formatting, lists, blockquotes, code blocks, links, sticky toolbar, `Ctrl+S` save, and dirty-state tracking).
2. **Product-relevant file import** (`.txt`, `.md`, and `.docx` via `mammoth` → create a new editable document or append into an open draft, with drag-and-drop, visible UI limits, and strict client + server validation).
3. **Real server-enforced sharing** (owner vs. shared visibility, `editor`/`viewer` permissions, `403` enforcement on unauthorized reads/writes).
4. **Durable persistence & basic security** (SQLite via SQLAlchemy, server-side allow-list HTML sanitization).

## System Architecture

```text
React + Vite + Quill (frontend/)
        │  REST / JSON + X-User-Email header
        ▼
FastAPI + Pydantic v2 (backend/app/main.py)
        │  Allow-list HTML sanitizer + Markdown-to-HTML converter
        ▼
SQLAlchemy ORM (models.py / database.py)
        │  DATABASE_URL (SQLite default; Postgres-compatible)
        ▼
ajaia_docs.db (users, documents, document_shares)
```

### Data Model (`backend/app/models.py`)
- **`users`**: `id`, `name`, `email` (unique, indexed). Three demo accounts are seeded idempotently on startup (`lifespan`) and when listing/authenticating users.
- **`documents`**: `id`, `title`, `content_html`, `owner_id` (FK → `users.id`), `created_at`, `updated_at`.
- **`document_shares`**: `id`, `document_id` (FK), `user_id` (FK), `role` (`"viewer"` | `"editor"`), `created_at`, with a unique constraint `uq_doc_user_share` on `(document_id, user_id)` so re-sharing updates the existing role instead of creating duplicates.

### API Surface (`backend/app/main.py`)
| Method & Path | Purpose | Access Check |
| :--- | :--- | :--- |
| `GET /health` | Liveness check for deployment | Public |
| `GET /users` | Lists seeded demo accounts | Public |
| `GET /documents` | Lists owned and shared docs sorted by `updated_at` desc | `X-User-Email` |
| `POST /documents` | Creates a new document (sanitizes `content_html`) | `X-User-Email` |
| `GET /documents/{doc_id}` | Returns document detail + `shares` list | Owner or shared |
| `PATCH /documents/{doc_id}` | Updates title and/or sanitized `content_html` | Owner or editor (`403` for viewer/non-shared) |
| `DELETE /documents/{doc_id}` | Permanently deletes a document and cascades shares | Owner only (`403` otherwise) |
| `POST /documents/{doc_id}/share` | Grants or updates collaborator role | Owner only (`403` otherwise) |
| `POST /documents/upload` | Imports `.txt`/`.md` (UTF-8) or `.docx` (≤ 2 MB) as a new doc (`201`) or appends to `target_doc_id` (`200`) | `X-User-Email` (owner/editor for append) |
| `GET /activity` | Returns persisted audit log entries visible to the current user | `X-User-Email` |

### Key Technical Decisions & Tradeoffs
- **Quill over a custom `contenteditable` editor:** Avoided brittle selection/range bugs and shipped reliable formatting, undo/redo history, and clean HTML output quickly. Quill is mounted in a dynamically created child `<div>` so React 19 `StrictMode` and document switching tear down both `.ql-toolbar` and `.ql-container` without duplicate toolbars.
- **Debounced autosave (1.2s) + explicit Save (`Ctrl+S`):** Automatically persists edits after 1.2s of inactivity while still supporting immediate manual save, keeping concurrency logic simple without CRDT overhead and preserving unsaved edits when sharing.
- **Allow-list HTML sanitization on the backend:** Uses Python's standard library `HTMLParser` (`_SafeHTMLSanitizer`) to keep only Quill formatting tags and safe URL schemes (`http`, `https`, `mailto`), stripping `<script>`, event handlers, and `javascript:` URIs with zero extra dependencies.
- **Simulated header-based auth (`X-User-Email`):** Lets reviewers test Alice → Bob/Carol sharing flows in seconds without sign-up friction, while keeping the backend role checks structured identically to real session/JWT auth.
- **SQLite default with env-configurable `DATABASE_URL`:** Zero-setup local development while remaining one environment variable away from managed Postgres in production (`postgres://` URL normalization and SQLite-only `check_same_thread` args).
- **HTML conversion over binary file attachments:** Converting `.txt`, `.md`, and `.docx` into sanitized HTML stores everything inside the database with zero blob-storage infrastructure (avoiding broken download links on ephemeral free-tier hosting like Render).
- **Bounded file import:** Reads at most `MAX_UPLOAD_BYTES + 1` bytes before checking the 2 MB cap, validates UTF-8 decoding (for `.txt`/`.md`) and `.docx` ZIP/XML parsing (via `mammoth`), clamps/defaults filename stems, checks `owner`/`editor` permissions before parsing when `target_doc_id` is provided, and escapes/sanitizes all output (headings, lists, blockquotes, fenced/inline code, and `http`/`https`/`mailto` links only).

## Deliberate Scope Cuts (What I Would Build Next)
- **Authentication & authorization:** Replace `X-User-Email` with real session/JWT auth (e.g., OAuth or hashed passwords).
- **Document lifecycle:** Add share revocation and optimistic conflict detection (`updated_at` check / `409 Conflict`).
- **Real-time collaboration & history:** Add WebSocket presence indicators or Yjs CRDT sync and lightweight version snapshots.
- **Database migrations & CI:** Add Alembic migrations and a GitHub Actions workflow running `pytest`, `oxlint`, and `vite build`.
- **Additional formats & attachments:** Support Markdown/PDF export and S3/R2-backed binary attachments.
