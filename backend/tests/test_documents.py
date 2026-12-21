import io
import zipfile
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from backend.app.database import Base, get_db
from backend.app.main import app, seed_users

SQLALCHEMY_TEST_URL = "sqlite:///./test_ajaia_docs.db"
engine = create_engine(SQLALCHEMY_TEST_URL, connect_args={"check_same_thread": False})
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


app.dependency_overrides[get_db] = override_get_db
client = TestClient(app)


def setup_function():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()
    seed_users(db)
    db.close()


def test_share_access_and_non_shared_forbidden():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}
    headers_carol = {"X-User-Email": "carol@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Q1 Roadmap", "content_html": "<p>Initial draft</p>"},
    )
    assert created.status_code == 201
    doc_id = created.json()["id"]

    # Carol has no access yet -> 403
    assert client.get(f"/documents/{doc_id}", headers=headers_carol).status_code == 403

    # Alice shares read-only with Bob
    shared = client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "viewer"},
    )
    assert shared.status_code == 200

    # Bob can read, cannot edit
    assert client.get(f"/documents/{doc_id}", headers=headers_bob).status_code == 200
    assert (
        client.patch(
            f"/documents/{doc_id}",
            headers=headers_bob,
            json={"title": "Hacked"},
        ).status_code
        == 403
    )


def test_upload_rejects_unsupported_file_type():
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={"file": ("notes.pdf", b"%PDF-1.4", "application/pdf")},
    )
    assert res.status_code == 400


def test_content_html_sanitizes_xss():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    created = client.post(
        "/documents",
        headers=headers_alice,
        json={
            "title": "Safe Doc",
            "content_html": (
                "<p>Hello <strong>world</strong></p>"
                "<script>alert(1)</script>"
                '<img src="x" onerror="alert(2)">'
                '<a href="javascript:alert(3)">bad</a>'
                '<a href="https://example.com">good</a>'
            ),
        },
    )
    assert created.status_code == 201
    html = created.json()["content_html"]
    assert "<script" not in html
    assert "onerror" not in html
    assert "javascript:" not in html
    assert "<strong>world</strong>" in html
    assert 'href="https://example.com"' in html


def test_upload_markdown_lists_and_headings():
    md = b"# Roadmap\n\n- Alpha\n- Beta\n\n1. First\n2. Second\n"
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={"file": ("roadmap.md", md, "text/markdown")},
    )
    assert res.status_code == 201
    html = res.json()["content_html"]
    assert "<h1>Roadmap</h1>" in html
    assert "<ul><li>Alpha</li><li>Beta</li></ul>" in html
    assert "<ol><li>First</li><li>Second</li></ol>" in html


def test_upload_rejects_oversized_file():
    oversized = b"a" * (2 * 1024 * 1024 + 1)
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={"file": ("big.txt", oversized, "text/plain")},
    )
    assert res.status_code == 400


def _build_minimal_docx(paragraph_text: str) -> bytes:
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/>'
        "</Relationships>"
    )
    document_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        "<w:body>"
        f"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{paragraph_text}</w:t></w:r></w:p>"
        "</w:body></w:document>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("word/document.xml", document_xml)
    return buf.getvalue()


def test_update_rejects_whitespace_title():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Original", "content_html": "<p>Body</p>"},
    )
    doc_id = created.json()["id"]
    res = client.patch(
        f"/documents/{doc_id}",
        headers=headers_alice,
        json={"title": "   "},
    )
    assert res.status_code == 400


def test_upload_docx_converts_to_html():
    docx_bytes = _build_minimal_docx("Hello from Word")
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={
            "file": (
                "brief.docx",
                docx_bytes,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert res.status_code == 201
    data = res.json()
    assert data["title"] == "brief"
    assert "Hello from Word" in data["content_html"]
    assert "<strong>" in data["content_html"]


def test_upload_rejects_corrupt_docx():
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={"file": ("broken.docx", b"not a zip archive", "application/octet-stream")},
    )
    assert res.status_code == 400


def test_upload_rich_markdown_blocks_and_safe_links():
    md = (
        b"> Important note\n\n"
        b"Use `npm run dev` and visit [Docs](https://example.com) or [Bad](javascript:alert(1)).\n\n"
        b"```python\nprint('hi')\n```\n"
    )
    res = client.post(
        "/documents/upload",
        headers={"X-User-Email": "alice@ajaia.dev"},
        files={"file": ("guide.md", md, "text/markdown")},
    )
    assert res.status_code == 201
    html = res.json()["content_html"]
    assert "<blockquote>Important note</blockquote>" in html
    assert "<code>npm run dev</code>" in html
    assert 'href="https://example.com"' in html
    assert "javascript:" not in html
    assert "<pre><code>print(&#x27;hi&#x27;)</code></pre>" in html


def test_upload_append_to_existing_draft_and_enforces_roles():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Sprint Notes", "content_html": "<p>Initial</p>"},
    )
    doc_id = created.json()["id"]

    # Share read-only with Bob
    client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "viewer"},
    )

    # Bob (viewer) cannot append -> 403
    denied = client.post(
        "/documents/upload",
        headers=headers_bob,
        data={"target_doc_id": str(doc_id)},
        files={"file": ("extra.txt", b"Sneaky line", "text/plain")},
    )
    assert denied.status_code == 403

    # Alice (owner) can append -> 200
    appended = client.post(
        "/documents/upload",
        headers=headers_alice,
        data={"target_doc_id": str(doc_id)},
        files={"file": ("extra.txt", b"Appended line", "text/plain")},
    )
    assert appended.status_code == 200
    html = appended.json()["content_html"]
    assert "<p>Initial</p>" in html
    assert "<p>Appended line</p>" in html


def test_delete_document_owner_only_and_cascades_shares():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}
    headers_carol = {"X-User-Email": "carol@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Temp Doc", "content_html": "<p>Delete me</p>"},
    )
    doc_id = created.json()["id"]

    # Share as editor with Bob
    client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "editor"},
    )

    # Editor (Bob) and non-shared user (Carol) cannot delete -> 403
    assert client.delete(f"/documents/{doc_id}", headers=headers_bob).status_code == 403
    assert client.delete(f"/documents/{doc_id}", headers=headers_carol).status_code == 403

    # Owner (Alice) deletes -> 204
    deleted = client.delete(f"/documents/{doc_id}", headers=headers_alice)
    assert deleted.status_code == 204

    # Subsequent reads/deletes return 404 for everyone
    assert client.get(f"/documents/{doc_id}", headers=headers_alice).status_code == 404
    assert client.get(f"/documents/{doc_id}", headers=headers_bob).status_code == 404
    assert client.delete(f"/documents/{doc_id}", headers=headers_alice).status_code == 404


def test_activity_log_records_events_and_respects_access():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}
    headers_carol = {"X-User-Email": "carol@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Audit Doc", "content_html": "<p>v1</p>"},
    )
    doc_id = created.json()["id"]

    client.patch(
        f"/documents/{doc_id}",
        headers=headers_alice,
        json={"content_html": "<p>v2</p>"},
    )
    client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "viewer"},
    )

    alice_logs = client.get("/activity", headers=headers_alice).json()
    actions = [entry["action"] for entry in alice_logs]
    assert actions[:3] == ["shared", "updated", "created"]

    # Bob has shared access -> sees the document's activity
    bob_logs = client.get("/activity", headers=headers_bob).json()
    assert any(entry["document_id"] == doc_id for entry in bob_logs)

    # Carol has no access -> does not see Alice's private document activity
    carol_logs = client.get("/activity", headers=headers_carol).json()
    assert all(entry["document_id"] != doc_id for entry in carol_logs)

    # Deleting preserves the deleted audit entry for Alice
    assert client.delete(f"/documents/{doc_id}", headers=headers_alice).status_code == 204
    alice_after = client.get("/activity", headers=headers_alice).json()
    assert alice_after[0]["action"] == "deleted"
    assert alice_after[0]["document_title"] == "Audit Doc"


def test_last_edited_by_and_owner_name_in_detail():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Team Spec", "content_html": "<p>Start</p>"},
    )
    assert created.status_code == 201
    doc_id = created.json()["id"]
    assert created.json()["owner_name"] == "Alice Demo"
    assert created.json()["last_edited_by_email"] == "alice@ajaia.dev"

    client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "editor"},
    )
    updated = client.patch(
        f"/documents/{doc_id}",
        headers=headers_bob,
        json={"content_html": "<p>Updated by Bob</p>"},
    )
    assert updated.status_code == 200
    assert updated.json()["owner_name"] == "Alice Demo"
    assert updated.json()["last_edited_by_email"] == "bob@ajaia.dev"


def test_owner_can_update_and_revoke_share_access():
    headers_alice = {"X-User-Email": "alice@ajaia.dev"}
    headers_bob = {"X-User-Email": "bob@ajaia.dev"}

    created = client.post(
        "/documents",
        headers=headers_alice,
        json={"title": "Access Test", "content_html": "<p>Body</p>"},
    )
    doc_id = created.json()["id"]

    # Grant editor access to Bob
    shared = client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "editor"},
    )
    assert shared.status_code == 200
    bob_id = shared.json()["shares"][0]["user_id"]

    # Downgrade Bob to viewer
    downgraded = client.post(
        f"/documents/{doc_id}/share",
        headers=headers_alice,
        json={"user_email": "bob@ajaia.dev", "role": "viewer"},
    )
    assert downgraded.status_code == 200
    assert downgraded.json()["shares"][0]["role"] == "viewer"
    assert client.patch(f"/documents/{doc_id}", headers=headers_bob, json={"title": "No"}).status_code == 403

    # Bob cannot revoke access -> 403
    assert client.delete(f"/documents/{doc_id}/share/{bob_id}", headers=headers_bob).status_code == 403

    # Owner revokes Bob's access -> 200, shares empty, Bob gets 403 on read
    revoked = client.delete(f"/documents/{doc_id}/share/{bob_id}", headers=headers_alice)
    assert revoked.status_code == 200
    assert revoked.json()["shares"] == []
    assert client.get(f"/documents/{doc_id}", headers=headers_bob).status_code == 403