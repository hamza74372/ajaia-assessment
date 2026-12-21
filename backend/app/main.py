from contextlib import asynccontextmanager
import html
from html.parser import HTMLParser
import io
import os
import re
from pathlib import Path
from urllib.parse import urlparse
import zipfile
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
import mammoth
from sqlalchemy.orm import Session
from . import models, schemas
from .database import Base, SessionLocal, engine, get_db

_tables_ready = False


def _ensure_tables(bind=None) -> None:
    global _tables_ready
    target = bind or engine
    if bind is None and _tables_ready:
        return
    Base.metadata.create_all(bind=target)
    if bind is None:
        _tables_ready = True


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        _ensure_tables()
        db = SessionLocal()
        try:
            seed_users(db)
        finally:
            db.close()
    except Exception:
        # Defer DB initialization to the first DB-backed request so /health stays up.
        pass
    yield


app = FastAPI(title="Ajaia Collaborative Docs API", version="0.1.0", lifespan=lifespan)

raw_origins = os.getenv("ALLOWED_ORIGINS", "*")
ALLOWED_ORIGINS = [origin.strip() for origin in raw_origins.split(",") if origin.strip()] or ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

ALLOWED_UPLOAD_EXTENSIONS = {".txt", ".md", ".docx"}
MAX_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MB
ALLOWED_HTML_TAGS = {
    "p",
    "br",
    "h1",
    "h2",
    "h3",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "ol",
    "ul",
    "li",
    "blockquote",
    "pre",
    "code",
    "a",
    "span",
}
VOID_HTML_TAGS = {"br"}
SKIP_CONTENT_TAGS = {"script", "style", "iframe", "object", "embed", "noscript"}


class _SafeHTMLSanitizer(HTMLParser):
    """Allow-list sanitizer matching the formatting tags produced by Quill."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._open_tags: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in SKIP_CONTENT_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0 or tag not in ALLOWED_HTML_TAGS:
            return
        safe_attrs: list[str] = []
        if tag == "a":
            href = dict(attrs).get("href") or ""
            parsed = urlparse(href.strip())
            if parsed.scheme in ("", "http", "https", "mailto"):
                safe_attrs.append(f'href="{html.escape(href.strip(), quote=True)}"')
                safe_attrs.append('rel="noopener noreferrer"')
        attr_str = (" " + " ".join(safe_attrs)) if safe_attrs else ""
        if tag in VOID_HTML_TAGS:
            self._parts.append(f"<{tag}>")
        else:
            self._parts.append(f"<{tag}{attr_str}>")
            self._open_tags.append(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in SKIP_CONTENT_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0 or tag not in ALLOWED_HTML_TAGS or tag in VOID_HTML_TAGS:
            return
        if tag in self._open_tags:
            while self._open_tags:
                closed = self._open_tags.pop()
                self._parts.append(f"</{closed}>")
                if closed == tag:
                    break

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(html.escape(data))

    def get_html(self) -> str:
        while self._open_tags:
            self._parts.append(f"</{self._open_tags.pop()}>")
        return "".join(self._parts) or "<p></p>"


def sanitize_html(raw_html: str) -> str:
    sanitizer = _SafeHTMLSanitizer()
    sanitizer.feed(raw_html or "")
    sanitizer.close()
    return sanitizer.get_html()


def seed_users(db: Session) -> None:
    if not _tables_ready:
        _ensure_tables(db.get_bind())
    defaults = [
        ("Alice Demo", "alice@ajaia.dev"),
        ("Bob Demo", "bob@ajaia.dev"),
        ("Carol Demo", "carol@ajaia.dev"),
    ]
    created = False
    for name, email in defaults:
        if not db.query(models.User).filter(models.User.email == email).first():
            db.add(models.User(name=name, email=email))
            created = True
    if created:
        db.commit()



def get_current_user(
    x_user_email: str = Header(default="alice@ajaia.dev"),
    db: Session = Depends(get_db),
) -> models.User:
    seed_users(db)
    normalized = x_user_email.strip().lower()
    user = db.query(models.User).filter(models.User.email == normalized).first()
    if not user:
        raise HTTPException(status_code=401, detail="Unknown user header X-User-Email")
    return user


def _get_doc_or_404(db: Session, doc_id: int) -> models.Document:
    doc = db.query(models.Document).filter(models.Document.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


def _user_role_for_doc(db: Session, doc: models.Document, user: models.User) -> str | None:
    if doc.owner_id == user.id:
        return "owner"
    share = (
        db.query(models.DocumentShare)
        .filter(
            models.DocumentShare.document_id == doc.id,
            models.DocumentShare.user_id == user.id,
        )
        .first()
    )
    return share.role if share else None


def _last_edited_by(db: Session, doc: models.Document) -> str:
    latest = (
        db.query(models.ActivityLog)
        .filter(
            models.ActivityLog.document_id == doc.id,
            models.ActivityLog.action.in_(("updated", "appended", "imported", "created")),
        )
        .order_by(models.ActivityLog.id.desc())
        .first()
    )
    return latest.actor_email if latest else doc.owner.email


def _serialize_detail(db: Session, doc: models.Document, role: str) -> schemas.DocumentDetail:
    shares = []
    for s in doc.shares:
        shares.append(
            schemas.ShareOut(
                user_id=s.user.id,
                email=s.user.email,
                name=s.user.name,
                role=s.role,
            )
        )
    return schemas.DocumentDetail(
        id=doc.id,
        title=doc.title,
        owner_id=doc.owner_id,
        owner_name=doc.owner.name,
        owner_email=doc.owner.email,
        access_type="owner" if role == "owner" else "shared",
        role=role,
        last_edited_by_email=_last_edited_by(db, doc),
        updated_at=doc.updated_at,
        content_html=doc.content_html,
        shares=shares,
    )


def _is_empty_html(value: str | None) -> bool:
    cleaned = (value or "").strip()
    return cleaned in ("", "<p></p>", "<p><br></p>")


def _format_inline_markdown(text: str, is_markdown: bool) -> str:
    escaped = html.escape(text)
    if not is_markdown:
        return escaped

    code_tokens: list[str] = []

    def stash_code(match: re.Match[str]) -> str:
        idx = len(code_tokens)
        code_tokens.append(f"<code>{match.group(1)}</code>")
        return f"\x00CODE{idx}\x00"

    escaped = re.sub(r"`([^`]+?)`", stash_code, escaped)

    def replace_link(match: re.Match[str]) -> str:
        label = match.group(1)
        raw_url = html.unescape(match.group(2)).strip()
        parsed = urlparse(raw_url)
        if parsed.scheme in ("http", "https", "mailto"):
            safe_url = html.escape(raw_url, quote=True)
            return f'<a href="{safe_url}" rel="noopener noreferrer">{label}</a>'
        return label

    escaped = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", replace_link, escaped)
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"\*(.+?)\*", r"<em>\1</em>", escaped)

    for idx, token in enumerate(code_tokens):
        escaped = escaped.replace(f"\x00CODE{idx}\x00", token)
    return escaped


def _text_to_html(text: str, is_markdown: bool) -> str:
    lines = text.splitlines()
    blocks: list[str] = []
    list_tag: str | None = None
    in_code_block = False
    code_lines: list[str] = []

    def close_list() -> None:
        nonlocal list_tag
        if list_tag:
            blocks.append(f"</{list_tag}>")
            list_tag = None

    def flush_code_block() -> None:
        nonlocal in_code_block, code_lines
        if in_code_block:
            blocks.append(f"<pre><code>{html.escape(chr(10).join(code_lines))}</code></pre>")
            in_code_block = False
            code_lines = []

    for line in lines:
        stripped = line.strip()
        if is_markdown and stripped.startswith("```"):
            close_list()
            if in_code_block:
                flush_code_block()
            else:
                in_code_block = True
                code_lines = []
            continue

        if in_code_block:
            code_lines.append(line)
            continue

        if not stripped:
            close_list()
            continue
        if is_markdown and stripped.startswith("### "):
            close_list()
            blocks.append(f"<h3>{_format_inline_markdown(stripped[4:], is_markdown)}</h3>")
        elif is_markdown and stripped.startswith("## "):
            close_list()
            blocks.append(f"<h2>{_format_inline_markdown(stripped[3:], is_markdown)}</h2>")
        elif is_markdown and stripped.startswith("# "):
            close_list()
            blocks.append(f"<h1>{_format_inline_markdown(stripped[2:], is_markdown)}</h1>")
        elif is_markdown and (stripped.startswith("> ") or stripped == ">"):
            close_list()
            quote_text = stripped[2:] if stripped.startswith("> ") else ""
            blocks.append(f"<blockquote>{_format_inline_markdown(quote_text, is_markdown)}</blockquote>")
        elif is_markdown and re.match(r"^[-*]\s+", stripped):
            if list_tag != "ul":
                close_list()
                blocks.append("<ul>")
                list_tag = "ul"
            item = re.sub(r"^[-*]\s+", "", stripped)
            blocks.append(f"<li>{_format_inline_markdown(item, is_markdown)}</li>")
        elif is_markdown and re.match(r"^\d+\.\s+", stripped):
            if list_tag != "ol":
                close_list()
                blocks.append("<ol>")
                list_tag = "ol"
            item = re.sub(r"^\d+\.\s+", "", stripped)
            blocks.append(f"<li>{_format_inline_markdown(item, is_markdown)}</li>")
        else:
            close_list()
            blocks.append(f"<p>{_format_inline_markdown(stripped, is_markdown)}</p>")

    close_list()
    flush_code_block()
    return sanitize_html("".join(blocks) or "<p></p>")


def _docx_to_html(raw: bytes) -> str:
    try:
        result = mammoth.convert_to_html(io.BytesIO(raw))
    except (zipfile.BadZipFile, KeyError, ValueError, Exception):
        raise HTTPException(
            status_code=400,
            detail="Could not read .docx file. Please upload a valid Word document.",
        )
    return sanitize_html(result.value or "<p></p>")


@app.get("/")
def root():
    return {
        "service": "Ajaia Collaborative Docs API",
        "status": "ok",
        "health": "/health",
        "docs": "/docs",
    }


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/users", response_model=list[schemas.UserOut])
def list_users(db: Session = Depends(get_db)):
    seed_users(db)
    return db.query(models.User).order_by(models.User.id).all()


@app.get("/documents", response_model=list[schemas.DocumentSummary])
def list_documents(
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    owned = db.query(models.Document).filter(models.Document.owner_id == user.id).all()
    shared_rows = (
        db.query(models.DocumentShare)
        .filter(models.DocumentShare.user_id == user.id)
        .all()
    )
    items: list[schemas.DocumentSummary] = []
    for doc in owned:
        items.append(
            schemas.DocumentSummary(
                id=doc.id,
                title=doc.title,
                owner_id=doc.owner_id,
                owner_name=doc.owner.name,
                owner_email=doc.owner.email,
                access_type="owner",
                role="owner",
                last_edited_by_email=_last_edited_by(db, doc),
                updated_at=doc.updated_at,
            )
        )
    for row in shared_rows:
        doc = row.document
        items.append(
            schemas.DocumentSummary(
                id=doc.id,
                title=doc.title,
                owner_id=doc.owner_id,
                owner_name=doc.owner.name,
                owner_email=doc.owner.email,
                access_type="shared",
                role=row.role,
                last_edited_by_email=_last_edited_by(db, doc),
                updated_at=doc.updated_at,
            )
        )
    items.sort(key=lambda d: d.updated_at, reverse=True)
    return items


def _log_activity(
    db: Session,
    *,
    doc_id: int | None,
    doc_title: str,
    actor_email: str,
    action: str,
    details: str = "",
) -> None:
    db.add(
        models.ActivityLog(
            document_id=doc_id,
            document_title=doc_title[:255],
            actor_email=actor_email,
            action=action,
            details=details[:500],
        )
    )


@app.post("/documents", response_model=schemas.DocumentDetail, status_code=201)
def create_document(
    payload: schemas.DocumentCreate,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = models.Document(
        title=payload.title.strip() or "Untitled Document",
        content_html=sanitize_html(payload.content_html),
        owner_id=user.id,
    )
    db.add(doc)
    db.flush()
    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="created",
        details="Created blank document",
    )
    db.commit()
    db.refresh(doc)
    return _serialize_detail(db, doc, "owner")


@app.get("/documents/{doc_id}", response_model=schemas.DocumentDetail)
def get_document(
    doc_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_404(db, doc_id)
    role = _user_role_for_doc(db, doc, user)
    if not role:
        raise HTTPException(status_code=403, detail="You do not have access to this document")
    return _serialize_detail(db, doc, role)


@app.patch("/documents/{doc_id}", response_model=schemas.DocumentDetail)
def update_document(
    doc_id: int,
    payload: schemas.DocumentUpdate,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_404(db, doc_id)
    role = _user_role_for_doc(db, doc, user)
    if role not in ("owner", "editor"):
        raise HTTPException(status_code=403, detail="Read-only access; cannot edit this document")
    if payload.title is not None:
        cleaned = payload.title.strip()
        if not cleaned:
            raise HTTPException(status_code=400, detail="Title cannot be empty")
        doc.title = cleaned
    if payload.content_html is not None:
        doc.content_html = sanitize_html(payload.content_html)
    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="updated",
        details="Saved changes",
    )
    db.commit()
    db.refresh(doc)
    return _serialize_detail(db, doc, role)


@app.delete("/documents/{doc_id}", status_code=204)
def delete_document(
    doc_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_404(db, doc_id)
    if doc.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Only the document owner can delete it")
    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="deleted",
        details="Permanently deleted document",
    )
    db.delete(doc)
    db.commit()
    return Response(status_code=204)


@app.post("/documents/{doc_id}/share", response_model=schemas.DocumentDetail)
def share_document(
    doc_id: int,
    payload: schemas.ShareCreate,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_404(db, doc_id)
    if doc.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Only the document owner can share it")

    target_email = payload.user_email.strip().lower()
    target = db.query(models.User).filter(models.User.email == target_email).first()
    if not target:
        raise HTTPException(status_code=404, detail="Target user not found")
    if target.id == user.id:
        raise HTTPException(status_code=400, detail="Cannot share a document with yourself")

    existing = (
        db.query(models.DocumentShare)
        .filter(
            models.DocumentShare.document_id == doc.id,
            models.DocumentShare.user_id == target.id,
        )
        .first()
    )
    if existing:
        existing.role = payload.role
    else:
        db.add(models.DocumentShare(document_id=doc.id, user_id=target.id, role=payload.role))

    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="shared",
        details=f"Granted {payload.role} access to {target.email}",
    )
    db.commit()
    db.refresh(doc)
    return _serialize_detail(db, doc, "owner")


@app.delete("/documents/{doc_id}/share/{target_user_id}", response_model=schemas.DocumentDetail)
def revoke_share(
    doc_id: int,
    target_user_id: int,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_doc_or_404(db, doc_id)
    if doc.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Only the document owner can revoke access")

    share = (
        db.query(models.DocumentShare)
        .filter(
            models.DocumentShare.document_id == doc.id,
            models.DocumentShare.user_id == target_user_id,
        )
        .first()
    )
    if not share:
        raise HTTPException(status_code=404, detail="Share entry not found")

    target_email = share.user.email
    db.delete(share)
    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="revoked",
        details=f"Removed access for {target_email}",
    )
    db.commit()
    db.refresh(doc)
    return _serialize_detail(db, doc, "owner")


@app.post("/documents/upload", response_model=schemas.DocumentDetail, status_code=201)
async def upload_document(
    response: Response,
    file: UploadFile = File(...),
    target_doc_id: str | None = Form(default=None),
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    target_doc: models.Document | None = None
    target_role = "owner"
    if target_doc_id is not None and target_doc_id.strip():
        try:
            parsed_id = int(target_doc_id.strip())
        except ValueError:
            raise HTTPException(status_code=400, detail="target_doc_id must be an integer")
        target_doc = _get_doc_or_404(db, parsed_id)
        role = _user_role_for_doc(db, target_doc, user)
        if role not in ("owner", "editor"):
            raise HTTPException(
                status_code=403,
                detail="Read-only access; cannot import into this document",
            )
        target_role = role

    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type. Only .txt, .md, and .docx files are supported.",
        )

    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 2 MB limit")

    if ext == ".docx":
        imported_html = _docx_to_html(raw)
    else:
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(status_code=400, detail="File must be UTF-8 encoded text")
        imported_html = _text_to_html(text, is_markdown=(ext == ".md"))

    if target_doc is not None:
        if _is_empty_html(target_doc.content_html):
            target_doc.content_html = imported_html
        else:
            target_doc.content_html = sanitize_html(f"{target_doc.content_html}{imported_html}")
        _log_activity(
            db,
            doc_id=target_doc.id,
            doc_title=target_doc.title,
            actor_email=user.email,
            action="appended",
            details=f"Appended {file.filename or 'file'} ({ext})",
        )
        db.commit()
        db.refresh(target_doc)
        response.status_code = 200
        return _serialize_detail(db, target_doc, target_role)

    title = (Path(file.filename or "").stem.strip() or "Imported Document")[:255]
    doc = models.Document(
        title=title,
        content_html=imported_html,
        owner_id=user.id,
    )
    db.add(doc)
    db.flush()
    _log_activity(
        db,
        doc_id=doc.id,
        doc_title=doc.title,
        actor_email=user.email,
        action="imported",
        details=f"Imported {file.filename or 'file'} ({ext})",
    )
    db.commit()
    db.refresh(doc)
    return _serialize_detail(db, doc, "owner")


@app.get("/activity", response_model=list[schemas.ActivityLogOut])
def list_activity(
    limit: int = 100,
    user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    clamped = max(1, min(limit, 200))
    owned_ids = [
        row[0]
        for row in db.query(models.Document.id)
        .filter(models.Document.owner_id == user.id)
        .all()
    ]
    shared_ids = [
        row[0]
        for row in db.query(models.DocumentShare.document_id)
        .filter(models.DocumentShare.user_id == user.id)
        .all()
    ]
    accessible_ids = set(owned_ids) | set(shared_ids)

    query = db.query(models.ActivityLog)
    if accessible_ids:
        query = query.filter(
            (models.ActivityLog.actor_email == user.email)
            | (models.ActivityLog.document_id.in_(accessible_ids))
        )
    else:
        query = query.filter(models.ActivityLog.actor_email == user.email)

    return query.order_by(models.ActivityLog.id.desc()).limit(clamped).all()