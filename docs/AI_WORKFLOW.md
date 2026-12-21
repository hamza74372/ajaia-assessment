# AI-Native Workflow Note — Ajaia Docs

## Tools Used
- **Gemini (in-browser collaborator):** Initial task breakdown, architecture outline, and early FastAPI/React scaffolding drafts.
- **Antigravity (AI coding assistant in workspace):** Dependency troubleshooting, code audit, bug fixes, UI redesign, automated regression tests, and documentation drafting.
- **Local terminal & editor (VS Code / PowerShell):** Running `uvicorn`, `vite`, `oxlint`, `pytest`, and manual UI verification at `localhost:5173`.

## Where AI Materially Sped Up Work
- **Scaffolding & boilerplate:** Quickly stood up the collaborative workspace layout, FastAPI CRUD/share/upload routes, SQLAlchemy models, and Pydantic schemas so I could spend time reviewing behavior instead of writing repetitive glue code.
- **Bug auditing & hardening:** Systematically audited both frontend and backend for subtle failure modes (security, React lifecycle issues, FastAPI validation responses, and CSS layout conflicts) and added targeted regression tests.
- **UI polish & sticky layout:** Converted cluttered inline styles into a structured CSS design system (`App.css` / `index.css`) with responsive layout, role badges, collaborator display, and a sticky Quill toolbar.
- **Deliverable documentation:** Structured `README.md`, `ARCHITECTURE.md`, `SUBMISSION.md`, and `render.yaml` accurately against the actual codebase.

## What I Changed, Caught, or Rejected
AI-generated scaffolding rarely works perfectly on the first pass. Specific issues caught and corrected:

1. **Missing dependencies (`quill`, `sqlalchemy`, `python-multipart`):** Initial `frontend/package.json` and `backend/requirements.txt` omitted packages directly imported by the generated code. Added and locked them properly.
2. **Quill initialization bug under React 19 `StrictMode`:** The generated `useEffect(..., [])` ran before `activeDoc` existed, so `editorContainerRef.current` was `null` and Quill never mounted. Refactored it to mount on `hasActiveDoc` inside a dedicated child `<div>` so unmount cleanup removes both `.ql-toolbar` and `.ql-container`.
3. **React crash on FastAPI `422` validation responses:** Clearing the title input returned a `422` where `detail` is an array of error objects, which crashed React when rendered directly. Added `extractErrorMessage()` and client-side empty-title validation.
4. **Stored XSS in `content_html`:** The initial backend saved arbitrary HTML verbatim. Added an allow-list HTML sanitizer (`_SafeHTMLSanitizer`) using Python's stdlib `HTMLParser` and blocked `javascript:` links.
5. **Sharing wiped unsaved edits:** Setting `activeDoc` after `POST /share` re-ran the editor sync effect and discarded unsaved text. Added `loadedDocIdRef` so content only reloads when switching documents.
6. **File upload hardening, `.docx` & richer Markdown:** Changed `file.read()` to bounded `file.read(MAX_UPLOAD_BYTES + 1)`, clamped empty/long titles, added `mammoth`-powered `.docx` import with corrupt-file handling, added `target_doc_id` append mode with `403` enforcement, and expanded Markdown conversion to cover lists, blockquotes, fenced/inline code, and safe links.
   - *Design choice:* Explicitly skipped binary file attachments to avoid requiring paid/external blob storage on free-tier hosts.
7. **Default Vite CSS & sticky toolbar:** Vite's template `index.css` centered `#root` and forced dark-mode text inside a white editor. Replaced it with explicit light tokens and fixed the sticky toolbar so formatting controls stay visible while scrolling.
8. **Deprecated APIs & test path mismatch:** Replaced Pydantic v2 `class Config:` with `ConfigDict(from_attributes=True)`, migrated `@app.on_event("startup")` to `lifespan`, and moved `test_documents.py` into `backend/tests/`.
9. **Kept scope disciplined:** Rejected adding WebSockets, CRDT sync, or full auth flows under the 4–6 hour limit to keep core flows solid and easy to review.

## How I Verified Correctness, UX & Reliability
- **Automated backend tests (`pytest backend/tests/test_documents.py -v`):** 10 passing tests covering sharing/403 enforcement, unsupported file rejection, XSS HTML sanitization, `.docx` import & corrupt `.docx` rejection, Markdown headings/lists/code/blockquotes/safe links, append-to-draft role checks, oversized upload rejection, and whitespace-only title rejection.
- **Frontend build & lint:** Verified `npm --prefix frontend run build` and `npm --prefix frontend run lint` pass with **0 warnings and 0 errors**.
- **Manual UX checks:** Checked user switching (`alice@ajaia.dev`, `bob@ajaia.dev`, `carol@ajaia.dev`), sticky formatting toolbar on scroll, unsaved-changes badge, `Ctrl+S` save flow, empty-state messaging, and visible `.txt`/`.md` import limits.
- **Deployment readiness:** Updated `database.py` and `main.py` to support environment variables (`DATABASE_URL`, `ALLOWED_ORIGINS`) and kept `*.db` out of version control.
