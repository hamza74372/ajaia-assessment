import { useEffect, useRef, useState } from "react";
import Quill from "quill";
import "quill/dist/quill.snow.css";
import "./App.css";

const API_URL = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";
const ALLOWED_UPLOAD_EXTENSIONS = [".txt", ".md", ".docx"];
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function validateUploadFile(file) {
  if (!file) return "No file selected.";
  const lower = (file.name || "").toLowerCase();
  const hasAllowedExt = ALLOWED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext));
  if (!hasAllowedExt) {
    return "Unsupported file type. Only .txt, .md, and .docx files are supported.";
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return "File exceeds 2 MB limit.";
  }
  return null;
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const TOOLBAR_OPTIONS = [
  [{ header: [1, 2, 3, false] }],
  ["bold", "italic", "underline", "strike"],
  [{ list: "ordered" }, { list: "bullet" }],
  ["blockquote", "code-block"],
  ["link", "clean"],
];

function extractErrorMessage(body, fallback) {
  if (!body) return fallback;
  if (typeof body.detail === "string" && body.detail.trim()) {
    return body.detail;
  }
  if (Array.isArray(body.detail) && body.detail.length > 0) {
    return body.detail
      .map((item) => (typeof item === "string" ? item : item?.msg || ""))
      .filter(Boolean)
      .join(" · ") || fallback;
  }
  return fallback;
}

function normalizeEmptyHtml(html) {
  const value = (html || "").trim();
  if (!value || value === "<p><br></p>" || value === "<p></p>") return "<p></p>";
  return value;
}

function getInitials(nameOrEmail = "") {
  const base = nameOrEmail.includes("@") ? nameOrEmail.split("@")[0] : nameOrEmail;
  const parts = base.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || "?").slice(0, 2).toUpperCase();
}

function getAvatarTone(email = "") {
  const lower = email.toLowerCase();
  if (lower.startsWith("alice")) return "avatar-blue";
  if (lower.startsWith("bob")) return "avatar-emerald";
  if (lower.startsWith("carol")) return "avatar-amber";
  return "avatar-slate";
}

function formatUpdatedAt(isoString) {
  if (!isoString) return "";
  const hasZone = /[zZ]|[+-]\d{2}:\d{2}$/.test(isoString);
  const date = new Date(hasZone ? isoString : `${isoString}Z`);
  if (Number.isNaN(date.getTime())) return "";
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatExactTime(isoString) {
  if (!isoString) return "";
  const hasZone = /[zZ]|[+-]\d{2}:\d{2}$/.test(isoString);
  const date = new Date(hasZone ? isoString : `${isoString}Z`);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function roleLabel(role) {
  if (role === "owner") return "Owner";
  if (role === "editor") return "Editor";
  return "Viewer";
}

export default function App() {
  const [users, setUsers] = useState([]);
  const [currentUser, setCurrentUser] = useState("alice@ajaia.dev");
  const [docs, setDocs] = useState([]);
  const [activeDoc, setActiveDoc] = useState(null);
  const [title, setTitle] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [shareEmail, setShareEmail] = useState("bob@ajaia.dev");
  const [shareRole, setShareRole] = useState("editor");
  const [isLoadingDocs, setIsLoadingDocs] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState(null);
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState(null);
  const [isDirty, setIsDirty] = useState(false);
  const [editVersion, setEditVersion] = useState(0);
  const [autosaveEnabled, setAutosaveEnabled] = useState(() => {
    try {
      return window.localStorage.getItem("ajaia_autosave") !== "false";
    } catch {
      return true;
    }
  });
  const [editorStats, setEditorStats] = useState({ words: 0, chars: 0 });
  const [activeTab, setActiveTab] = useState("editor");
  const [activityLogs, setActivityLogs] = useState([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [logActionFilter, setLogActionFilter] = useState("all");
  const [apiLogs, setApiLogs] = useState([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const editorContainerRef = useRef(null);
  const quillRef = useRef(null);
  const titleInputRef = useRef(null);
  const loadedDocIdRef = useRef(null);
  const requestIdRef = useRef(0);
  const saveActionRef = useRef(null);
  const dragDepthRef = useRef(0);
  const apiFetchRef = useRef(null);
  const fetchActivityLogsRef = useRef(null);

  const headers = { "X-User-Email": currentUser };
  const isEditorMounted = Boolean(!isLoadingDocs && activeDoc);
  const canEdit = activeDoc?.role === "owner" || activeDoc?.role === "editor";

  async function apiFetch(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const startedAt = performance.now();
    const reqUser = options.headers?.["X-User-Email"] || currentUser;
    try {
      const res = await fetch(`${API_URL}${path}`, options);
      const durationMs = Math.round(performance.now() - startedAt);
      setApiLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
          method,
          path,
          status: res.status,
          durationMs,
          user: reqUser,
        },
        ...prev.slice(0, 99),
      ]);
      return res;
    } catch (err) {
      const durationMs = Math.round(performance.now() - startedAt);
      setApiLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
          method,
          path,
          status: "ERR",
          durationMs,
          user: reqUser,
        },
        ...prev.slice(0, 99),
      ]);
      throw err;
    }
  }

  async function fetchActivityLogs(userEmail = currentUser) {
    setIsLoadingLogs(true);
    try {
      const res = await apiFetch("/activity", { headers: { "X-User-Email": userEmail } });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setActivityLogs(data);
      }
    } catch {
      // Errors are visible in the Live API Monitor.
    } finally {
      setIsLoadingLogs(false);
    }
  }

  function updateEditorStats(q) {
    if (!q) {
      setEditorStats({ words: 0, chars: 0 });
      return;
    }
    const rawText = q.getText().replace(/\n$/, "");
    const trimmed = rawText.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    setEditorStats({ words, chars: rawText.length });
  }

  // Mount Quill inside a child div so React StrictMode & doc/loading unmounts cleanly remove toolbar + editor.
  useEffect(() => {
    const container = editorContainerRef.current;
    if (!isEditorMounted || !container) return;

    container.innerHTML = "";
    const editorEl = document.createElement("div");
    container.appendChild(editorEl);

    const q = new Quill(editorEl, {
      theme: "snow",
      placeholder: "Start writing your document...",
      modules: { toolbar: TOOLBAR_OPTIONS },
    });
    q.on("text-change", (_delta, _oldDelta, source) => {
      updateEditorStats(q);
      if (source === "user") {
        setIsDirty(true);
        setEditVersion((v) => v + 1);
      }
    });
    quillRef.current = q;

    return () => {
      quillRef.current = null;
      loadedDocIdRef.current = null;
      container.innerHTML = "";
    };
  }, [isEditorMounted]);

  // Sync editor HTML only when switching to a different document; sync editability whenever role changes.
  useEffect(() => {
    if (!isEditorMounted || !activeDoc || !quillRef.current) return;
    const q = quillRef.current;
    if (loadedDocIdRef.current !== activeDoc.id) {
      const normalized = normalizeEmptyHtml(activeDoc.content_html);
      q.clipboard.dangerouslyPasteHTML(normalized, "silent");
      q.root.classList.toggle("ql-blank", q.getText().trim().length === 0);
      loadedDocIdRef.current = activeDoc.id;
      q.history?.clear();
      updateEditorStats(q);
    }
    q.enable(activeDoc.role === "owner" || activeDoc.role === "editor");
  }, [activeDoc, isEditorMounted]);

  // Auto-dismiss success banners after 3.2s; errors stay until dismissed.
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(""), 3200);
    return () => window.clearTimeout(timer);
  }, [status]);

  // Keyboard shortcut: Ctrl+S / Cmd+S to save, Escape to close modals.
  useEffect(() => {
    apiFetchRef.current = apiFetch;
    fetchActivityLogsRef.current = fetchActivityLogs;
    saveActionRef.current = handleSave;
  });

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") {
        setPendingImportFile(null);
        setPendingDeleteDoc(null);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveActionRef.current?.({ isAuto: false });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Debounced autosave (1.2s after last user edit) when enabled.
  useEffect(() => {
    if (!autosaveEnabled || !activeDoc || !canEdit || !isDirty || isSaving || isDeleting) return;
    if (!title.trim()) return;
    const timer = window.setTimeout(() => {
      saveActionRef.current?.({ isAuto: true });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [autosaveEnabled, activeDoc, canEdit, isDirty, isSaving, isDeleting, title, editVersion]);

  // Load demo users once.
  useEffect(() => {
    let cancelled = false;
    fetch(`${API_URL}/users`)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load users");
        return res.json();
      })
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setUsers(data);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Could not connect to the backend API at " + API_URL + ". Make sure uvicorn is running.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load documents when switching active user.
  useEffect(() => {
    let cancelled = false;
    const reqId = ++requestIdRef.current;
    const reqHeaders = { "X-User-Email": currentUser };

    const doFetch = apiFetchRef.current;
    doFetch("/documents", { headers: reqHeaders })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(extractErrorMessage(body, "Failed to load documents"));
        }
        return res.json();
      })
      .then(async (list) => {
        if (cancelled || reqId !== requestIdRef.current) return;
        setError("");
        setStatus("");
        setDocs(list);
        fetchActivityLogsRef.current?.(currentUser);
        const firstId = list[0]?.id;
        if (!firstId) {
          loadedDocIdRef.current = null;
          setActiveDoc(null);
          setTitle("");
          setIsDirty(false);
          setIsLoadingDocs(false);
          return;
        }
        const detailRes = await apiFetchRef.current(`/documents/${firstId}`, { headers: reqHeaders });
        if (!detailRes.ok) {
          const body = await detailRes.json().catch(() => null);
          throw new Error(extractErrorMessage(body, "Unable to open document"));
        }
        const detail = await detailRes.json();
        if (cancelled || reqId !== requestIdRef.current) return;
        loadedDocIdRef.current = null;
        setActiveDoc(detail);
        setTitle(detail.title);
        setIsDirty(false);
        setIsLoadingDocs(false);
      })
      .catch((err) => {
        if (!cancelled && reqId === requestIdRef.current) {
          setError(err.message || "Failed to load documents");
          setIsLoadingDocs(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  async function refreshDocList(selectId = null) {
    const reqId = ++requestIdRef.current;
    try {
      const res = await apiFetch("/documents", { headers });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Failed to load documents"));
        return;
      }
      const list = await res.json();
      if (reqId !== requestIdRef.current) return;
      setDocs(list);
      const targetId = selectId ?? activeDoc?.id ?? list[0]?.id;
      if (targetId && list.some((d) => d.id === targetId)) {
        await openDoc(targetId, { preserveStatus: true, forceReloadContent: true });
      } else {
        loadedDocIdRef.current = null;
        setActiveDoc(null);
        setTitle("");
        setIsDirty(false);
      }
    } catch {
      if (reqId === requestIdRef.current) {
        setError("Network error while refreshing documents.");
      }
    }
  }

  async function flushPendingSaveIfNeeded() {
    if (!autosaveEnabled || !activeDoc || !canEdit || !isDirty || isSaving || isDeleting) return;
    if (!title.trim()) return;
    await handleSave({ isAuto: true });
  }

  async function openDoc(id, { preserveStatus = false, forceReloadContent = false } = {}) {
    if (activeDoc && activeDoc.id !== id) {
      await flushPendingSaveIfNeeded();
    }
    const reqId = ++requestIdRef.current;
    setError("");
    if (!preserveStatus) setStatus("");
    setSidebarOpen(false);
    setActiveTab("editor");
    try {
      const res = await apiFetch(`/documents/${id}`, { headers });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Unable to open document"));
        return;
      }
      const detail = await res.json();
      if (reqId !== requestIdRef.current) return;
      if (forceReloadContent) {
        loadedDocIdRef.current = null;
      }
      setActiveDoc(detail);
      setTitle(detail.title);
      setIsDirty(false);
    } catch {
      if (reqId === requestIdRef.current) {
        setError("Network error while opening document.");
      }
    }
  }

  async function handleCreate() {
    setError("");
    setActiveTab("editor");
    try {
      const res = await apiFetch("/documents", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Untitled Document", content_html: "<p></p>" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Could not create document"));
        return;
      }
      const created = await res.json();
      setStatus("Created a new document.");
      setDocs((prev) => [created, ...prev.filter((d) => d.id !== created.id)]);
      loadedDocIdRef.current = null;
      setActiveDoc(created);
      setTitle(created.title);
      setIsDirty(false);
      setSidebarOpen(false);
      fetchActivityLogs();
      window.requestAnimationFrame(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      });
    } catch {
      setError("Network error while creating document.");
    }
  }

  async function handleSave({ isAuto = false } = {}) {
    if (!activeDoc || !canEdit || isSaving || isDeleting) return;
    const cleanedTitle = title.trim();
    if (!cleanedTitle) {
      if (!isAuto) setError("Document title cannot be empty.");
      return;
    }
    const docId = activeDoc.id;
    setError("");
    setIsSaving(true);
    const htmlContent = quillRef.current ? normalizeEmptyHtml(quillRef.current.root.innerHTML) : "<p></p>";
    try {
      const res = await apiFetch(`/documents/${docId}`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: cleanedTitle, content_html: htmlContent }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Save failed"));
        return;
      }
      const updated = await res.json();
      loadedDocIdRef.current = updated.id;
      setActiveDoc((prev) => (prev?.id === updated.id ? updated : prev));
      setTitle((prev) => (prev.trim() === cleanedTitle ? updated.title : prev));
      setIsDirty(false);
      if (!isAuto) setStatus("Changes saved.");
      setDocs((prev) => {
        const next = prev.map((d) =>
          d.id === updated.id
            ? {
                ...d,
                title: updated.title,
                updated_at: updated.updated_at,
                role: updated.role,
              }
            : d,
        );
        return [...next].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
      });
      fetchActivityLogs();
    } catch {
      setError("Network error while saving document.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDeleteConfirmed() {
    if (!pendingDeleteDoc || isDeleting) return;
    const target = pendingDeleteDoc;
    setError("");
    setIsDeleting(true);
    try {
      const res = await apiFetch(`/documents/${target.id}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Could not delete document"));
        setPendingDeleteDoc(null);
        return;
      }
      setPendingDeleteDoc(null);
      setStatus(`Deleted "${target.title}".`);
      const remaining = docs.filter((d) => d.id !== target.id);
      setDocs(remaining);
      if (activeDoc?.id === target.id) {
        loadedDocIdRef.current = null;
        setIsDirty(false);
        if (remaining.length > 0) {
          await openDoc(remaining[0].id, { preserveStatus: true, forceReloadContent: true });
        } else {
          setActiveDoc(null);
          setTitle("");
        }
      }
      fetchActivityLogs();
    } catch {
      setError("Network error while deleting document.");
    } finally {
      setIsDeleting(false);
    }
  }

  async function shareWithUser(userEmail, role) {
    if (!activeDoc || !userEmail) return;
    setError("");
    try {
      const res = await apiFetch(`/documents/${activeDoc.id}/share`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ user_email: userEmail, role }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Share failed"));
        return;
      }
      const updated = await res.json();
      // Keep loadedDocIdRef intact so sharing never overwrites unsaved edits in Quill.
      setActiveDoc(updated);
      setStatus(`Updated ${userEmail} access to ${roleLabel(role)}.`);
      fetchActivityLogs();
    } catch {
      setError("Network error while sharing document.");
    }
  }

  async function handleShare(e) {
    e.preventDefault();
    await shareWithUser(effectiveShareEmail, shareRole);
  }

  async function handleRevokeShare(targetUserId, targetEmail) {
    if (!activeDoc) return;
    setError("");
    try {
      const res = await apiFetch(`/documents/${activeDoc.id}/share/${targetUserId}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Could not revoke access"));
        return;
      }
      const updated = await res.json();
      setActiveDoc(updated);
      setStatus(`Removed access for ${targetEmail}.`);
      fetchActivityLogs();
    } catch {
      setError("Network error while revoking access.");
    }
  }

  async function performImport(file, { targetDocId = null } = {}) {
    if (!file || isImporting) return;
    setError("");
    setPendingImportFile(null);
    setIsImporting(true);
    setActiveTab("editor");
    const form = new FormData();
    form.append("file", file);
    if (targetDocId != null) {
      form.append("target_doc_id", String(targetDocId));
    }
    try {
      const res = await apiFetch("/documents/upload", {
        method: "POST",
        headers,
        body: form,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractErrorMessage(body, "Upload failed (.txt, .md, and .docx only)"));
        return;
      }
      const resultDoc = await res.json();
      if (targetDocId != null) {
        setStatus(`Appended "${file.name}" into this document.`);
        loadedDocIdRef.current = null;
        setActiveDoc(resultDoc);
        setTitle(resultDoc.title);
        setIsDirty(false);
        setDocs((prev) => {
          const next = prev.map((d) =>
            d.id === resultDoc.id
              ? { ...d, title: resultDoc.title, updated_at: resultDoc.updated_at, role: resultDoc.role }
              : d,
          );
          return [...next].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
        });
        fetchActivityLogs();
      } else {
        setStatus(`Imported "${file.name}" as a new document.`);
        await refreshDocList(resultDoc.id);
        fetchActivityLogs();
      }
    } catch {
      setError("Network error while uploading file.");
    } finally {
      setIsImporting(false);
    }
  }

  function queueImportFile(file) {
    if (!file || isImporting) return;
    const validationError = validateUploadFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError("");
    if (activeDoc && canEdit) {
      setPendingImportFile(file);
    } else {
      performImport(file, { targetDocId: null });
    }
  }

  function handleUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    queueImportFile(file);
  }

  function handleDragEnter(e) {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFile(true);
  }

  function handleDragOver(e) {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  function handleDragLeave(e) {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFile(false);
    }
  }

  function handleDrop(e) {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    queueImportFile(file);
  }

  async function handleUserChange(nextUser) {
    await flushPendingSaveIfNeeded();
    setIsLoadingDocs(true);
    setCurrentUser(nextUser);
  }

  function toggleAutosave() {
    setAutosaveEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("ajaia_autosave", String(next));
      } catch {
        // ignore storage errors
      }
      setStatus(next ? "Autosave turned on." : "Autosave turned off (use Save or Ctrl+S).");
      return next;
    });
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredDocs = normalizedQuery
    ? docs.filter(
        (d) =>
          d.title.toLowerCase().includes(normalizedQuery) ||
          d.owner_email.toLowerCase().includes(normalizedQuery),
      )
    : docs;

  const ownedDocs = filteredDocs.filter((d) => d.access_type === "owner");
  const sharedDocs = filteredDocs.filter((d) => d.access_type === "shared");
  const shareCandidates = users.filter((u) => u.email !== currentUser);
  const effectiveShareEmail = shareCandidates.some((u) => u.email === shareEmail)
    ? shareEmail
    : shareCandidates[0]?.email || "";
  const activeUserObj = users.find((u) => u.email === currentUser);
  const existingShare = activeDoc?.shares?.find((s) => s.email === effectiveShareEmail);
  const filteredActivityLogs =
    logActionFilter === "all"
      ? activityLogs
      : activityLogs.filter((entry) => entry.action === logActionFilter);

  return (
    <div
      className="app-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFile && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-card">
            <div className="empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <h3>Drop file to import</h3>
            <p>Supports .txt, .md (UTF-8), and .docx files up to 2 MB.</p>
          </div>
        </div>
      )}

      {pendingImportFile && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-modal-title"
          onClick={() => setPendingImportFile(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3 id="import-modal-title" className="modal-title">Import file</h3>
                <p className="modal-subtitle">
                  Choose whether to create a new document or append to the open draft.
                </p>
              </div>
              <button
                type="button"
                className="alert-close"
                onClick={() => setPendingImportFile(null)}
                aria-label="Close import dialog"
              >
                ×
              </button>
            </div>

            <div className="file-pill">
              <span className="file-pill-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                </svg>
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="file-pill-name">{pendingImportFile.name}</div>
                <div className="file-pill-meta">{formatFileSize(pendingImportFile.size)}</div>
              </div>
            </div>

            {isDirty && (
              <div className="modal-warning">
                You have unsaved changes in this document. Save first to keep them before appending.
              </div>
            )}

            <div className="modal-actions">
              <div className="modal-actions-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isImporting}
                  onClick={() => performImport(pendingImportFile, { targetDocId: null })}
                >
                  Create new doc
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={isImporting || !activeDoc}
                  onClick={() => performImport(pendingImportFile, { targetDocId: activeDoc.id })}
                >
                  Append to draft
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPendingImportFile(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteDoc && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
          onClick={() => !isDeleting && setPendingDeleteDoc(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3 id="delete-modal-title" className="modal-title">Delete document?</h3>
                <p className="modal-subtitle">
                  &ldquo;{pendingDeleteDoc.title}&rdquo; and all of its sharing permissions will be permanently deleted.
                </p>
              </div>
              <button
                type="button"
                className="alert-close"
                disabled={isDeleting}
                onClick={() => setPendingDeleteDoc(null)}
                aria-label="Close delete dialog"
              >
                ×
              </button>
            </div>

            <div className="modal-actions-row">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isDeleting}
                onClick={() => setPendingDeleteDoc(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={isDeleting}
                onClick={handleDeleteConfirmed}
              >
                {isDeleting ? "Deleting..." : "Delete document"}
              </button>
            </div>
          </div>
        </div>
      )}
      <div
        className={`sidebar-backdrop ${sidebarOpen ? "open" : ""}`}
        onClick={() => setSidebarOpen(false)}
      />

      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
            </svg>
          </div>
          <div>
            <div className="brand-title">Ajaia Docs</div>
            <div className="brand-subtitle">Collaborative Workspace</div>
          </div>
        </div>

        <div className="sidebar-controls">
          <div className="user-card">
            <div className={`avatar ${getAvatarTone(currentUser)}`}>
              {getInitials(activeUserObj?.name || currentUser)}
            </div>
            <div className="user-switcher">
              <label htmlFor="active-user-select" className="user-switcher-label">
                Active User
              </label>
              <select
                id="active-user-select"
                className="user-select"
                value={currentUser}
                onChange={(e) => handleUserChange(e.target.value)}
              >
                {users.length === 0 ? (
                  <option value={currentUser}>{currentUser}</option>
                ) : (
                  users.map((u) => (
                    <option key={u.email} value={u.email}>
                      {u.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="action-row">
            <button type="button" className="btn btn-primary" onClick={handleCreate}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              New Doc
            </button>
            <label
              className={`btn btn-secondary upload-label ${isImporting ? "disabled" : ""}`}
              title="Import a .txt, .md (UTF-8), or .docx file (max 2 MB)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              {isImporting ? "Importing..." : "Import"}
              <input type="file" accept=".txt,.md,.docx" onChange={handleUpload} disabled={isImporting} hidden />
            </label>
          </div>
          <p className="import-hint">Supports .txt, .md (UTF-8), and .docx · max 2 MB · drag &amp; drop enabled.</p>

          <div className="search-box">
            <span className="search-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </span>
            <input
              type="search"
              className="search-input"
              placeholder="Search documents..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Documents">
          <div className="nav-section">
            <div className="nav-section-header">
              <span>My Documents</span>
              <span className="count-pill">{ownedDocs.length}</span>
            </div>
            {ownedDocs.length === 0 ? (
              <div className="nav-empty">
                {normalizedQuery ? "No matching owned docs." : "No documents yet."}
              </div>
            ) : (
              ownedDocs.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`doc-item ${activeDoc?.id === d.id ? "active" : ""}`}
                  onClick={() => openDoc(d.id)}
                >
                  <span className="doc-item-icon" aria-hidden="true">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                    </svg>
                  </span>
                  <div className="doc-item-body">
                    <div className="doc-item-title">{d.title}</div>
                    <div className="doc-item-meta">
                      <span>{formatUpdatedAt(d.updated_at)}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="nav-section">
            <div className="nav-section-header">
              <span>Shared with Me</span>
              <span className="count-pill">{sharedDocs.length}</span>
            </div>
            {sharedDocs.length === 0 ? (
              <div className="nav-empty">
                {normalizedQuery ? "No matching shared docs." : "Nothing shared yet."}
              </div>
            ) : (
              sharedDocs.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`doc-item ${activeDoc?.id === d.id ? "active" : ""}`}
                  onClick={() => openDoc(d.id)}
                >
                  <span className="doc-item-icon" aria-hidden="true">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                    </svg>
                  </span>
                  <div className="doc-item-body">
                    <div className="doc-item-title">{d.title}</div>
                    <div className="doc-item-meta">
                      <span className={`badge badge-sm badge-${d.role}`}>{roleLabel(d.role)}</span>
                      <span>{d.owner_email.split("@")[0]}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </nav>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open documents menu"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>

            {activeDoc ? (
              <input
                ref={titleInputRef}
                className="title-input"
                aria-label="Document title"
                value={title}
                maxLength={255}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setIsDirty(true);
                  setEditVersion((v) => v + 1);
                }}
                disabled={!canEdit}
                placeholder="Untitled Document"
              />
            ) : (
              <span className="topbar-placeholder">Workspace</span>
            )}
          </div>

          <div className="topbar-right">
            <div className="view-tabs" role="tablist" aria-label="Workspace view">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "editor"}
                className={`view-tab ${activeTab === "editor" ? "active" : ""}`}
                onClick={() => setActiveTab("editor")}
              >
                Editor
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "logs"}
                className={`view-tab ${activeTab === "logs" ? "active" : ""}`}
                onClick={() => {
                  setActiveTab("logs");
                  fetchActivityLogs();
                }}
              >
                Logs
                <span className="count-pill">{activityLogs.length}</span>
              </button>
            </div>

            {activeDoc && activeTab === "editor" && (
              <>
                <span className={`badge badge-${activeDoc.role}`}>
                  {roleLabel(activeDoc.role)}
                </span>

                {canEdit && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleSave({ isAuto: false })}
                    disabled={isSaving || !isDirty}
                  >
                    {isSaving ? "Saving..." : "Save"}
                    {!isSaving && isDirty && <span className="kbd-hint">Ctrl+S</span>}
                  </button>
                )}

                {activeDoc.role === "owner" && (
                  <button
                    type="button"
                    className="btn btn-danger-ghost"
                    onClick={() => setPendingDeleteDoc(activeDoc)}
                    disabled={isDeleting}
                    title="Delete document"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6" />
                      <path d="M14 11v6" />
                      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                    </svg>
                    Delete
                  </button>
                )}
              </>
            )}
          </div>
        </header>

        <main className="workspace-content">
          {error && (
            <div className="alert alert-error" role="alert">
              <div className="alert-body">
                <span>{error}</span>
              </div>
              <button type="button" className="alert-close" onClick={() => setError("")} aria-label="Dismiss error">
                ×
              </button>
            </div>
          )}

          {!error && status && (
            <div className="alert alert-success" role="status">
              <div className="alert-body">
                <span>{status}</span>
              </div>
              <button type="button" className="alert-close" onClick={() => setStatus("")} aria-label="Dismiss message">
                ×
              </button>
            </div>
          )}

          {activeTab === "logs" && (
            <div className="logs-stack">
              <section className="logs-card" aria-label="Persisted activity log">
                <div className="logs-card-header">
                  <div>
                    <h3 className="logs-card-title">Activity &amp; Audit Log</h3>
                    <p className="logs-card-subtitle">
                      Persisted history of document creations, edits, imports, shares, and deletions.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => fetchActivityLogs()}
                    disabled={isLoadingLogs}
                  >
                    {isLoadingLogs ? "Refreshing..." : "Refresh"}
                  </button>
                </div>

                <div className="filter-pills">
                  {["all", "created", "updated", "imported", "appended", "shared", "revoked", "deleted"].map((actionKey) => (
                    <button
                      key={actionKey}
                      type="button"
                      className={`filter-pill ${logActionFilter === actionKey ? "active" : ""}`}
                      onClick={() => setLogActionFilter(actionKey)}
                    >
                      {actionKey === "all" ? "All" : actionKey.charAt(0).toUpperCase() + actionKey.slice(1)}
                    </button>
                  ))}
                </div>

                {filteredActivityLogs.length === 0 ? (
                  <div className="logs-empty">No activity recorded for this filter yet.</div>
                ) : (
                  <div className="logs-table-wrap">
                    <table className="logs-table">
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>User</th>
                          <th>Action</th>
                          <th>Document</th>
                          <th>Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredActivityLogs.map((entry) => {
                          const canJump =
                            entry.document_id != null && docs.some((d) => d.id === entry.document_id);
                          return (
                            <tr key={entry.id}>
                              <td className="log-time" title={entry.created_at}>
                                {formatExactTime(entry.created_at)} · {formatUpdatedAt(entry.created_at)}
                              </td>
                              <td>{entry.actor_email}</td>
                              <td>
                                <span className={`badge badge-sm badge-action-${entry.action}`}>
                                  {entry.action}
                                </span>
                              </td>
                              <td>
                                {canJump ? (
                                  <button
                                    type="button"
                                    className="log-link-btn"
                                    onClick={() => openDoc(entry.document_id)}
                                  >
                                    {entry.document_title}
                                  </button>
                                ) : (
                                  <span>{entry.document_title}</span>
                                )}
                              </td>
                              <td>{entry.details}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="logs-card" aria-label="Live API request monitor">
                <div className="logs-card-header">
                  <div>
                    <h3 className="logs-card-title">Live API Monitor</h3>
                    <p className="logs-card-subtitle">
                      Real-time trace of requests sent from this browser session (including autosave &amp; errors).
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setApiLogs([])}
                    disabled={apiLogs.length === 0}
                  >
                    Clear
                  </button>
                </div>

                {apiLogs.length === 0 ? (
                  <div className="logs-empty">No API requests recorded in this session yet.</div>
                ) : (
                  <div className="logs-table-wrap">
                    <table className="logs-table">
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Method</th>
                          <th>Endpoint</th>
                          <th>Status</th>
                          <th>Latency</th>
                          <th>User</th>
                        </tr>
                      </thead>
                      <tbody>
                        {apiLogs.map((req) => {
                          const statusClass =
                            typeof req.status === "number" && req.status < 300
                              ? "status-ok"
                              : typeof req.status === "number" && req.status < 500
                                ? "status-warn"
                                : "status-err";
                          return (
                            <tr key={req.id}>
                              <td className="log-time">{req.time}</td>
                              <td className="log-mono">{req.method}</td>
                              <td className="log-mono">{req.path}</td>
                              <td>
                                <span className={`badge badge-sm ${statusClass}`}>{req.status}</span>
                              </td>
                              <td className="log-mono">{req.durationMs} ms</td>
                              <td>{req.user}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          <div hidden={activeTab !== "editor"}>

          {isLoadingDocs ? (
            <div className="loading-state">Loading documents...</div>
          ) : activeDoc ? (
            <>
              <div className="doc-meta-bar">
                <div className="doc-meta-group">
                  {activeDoc.role === "owner" ? (
                    <span>
                      Owner: <strong>{activeDoc.owner_name || activeDoc.owner_email}</strong>
                    </span>
                  ) : (
                    <span>
                      Shared by <strong>{activeDoc.owner_name || activeDoc.owner_email}</strong> ({activeDoc.owner_email})
                    </span>
                  )}
                  {activeDoc.last_edited_by_email && (
                    <>
                      <span>·</span>
                      <span>
                        Last edited by <strong>{activeDoc.last_edited_by_email}</strong>
                      </span>
                    </>
                  )}
                  <span>·</span>
                  <span>Updated {formatUpdatedAt(activeDoc.updated_at)}</span>
                </div>
                <div className="doc-meta-group">
                  {canEdit ? (
                    <>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autosaveEnabled}
                        className={`autosave-toggle ${autosaveEnabled ? "on" : ""}`}
                        onClick={toggleAutosave}
                        title="Toggle automatic saving after 1.2s of inactivity"
                      >
                        <span className="autosave-track" aria-hidden="true">
                          <span className="autosave-thumb" />
                        </span>
                        Autosave {autosaveEnabled ? "On" : "Off"}
                      </button>
                      <span className={`badge ${isDirty ? "badge-dirty" : "badge-saved"}`}>
                        <span className="badge-dot" />
                        {isSaving ? "Saving..." : isDirty ? "Unsaved changes" : "All changes saved"}
                      </span>
                    </>
                  ) : (
                    <span className="badge badge-viewer">Read-only access</span>
                  )}
                </div>
              </div>

              <div className={`editor-card ${!canEdit ? "readonly" : ""}`}>
                {!canEdit && (
                  <div className="readonly-banner">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                    You have viewer access (shared by {activeDoc.owner_name || activeDoc.owner_email}). Ask the owner for editor access to make changes.
                  </div>
                )}
                <div
                  ref={editorContainerRef}
                  className="editor-mount"
                  tabIndex={canEdit ? undefined : 0}
                  onKeyDown={(e) => {
                    if (canEdit) return;
                    if (
                      e.metaKey ||
                      e.ctrlKey ||
                      e.altKey ||
                      ["Tab", "Escape", "Shift", "Control", "Alt", "Meta", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
                    ) {
                      return;
                    }
                    e.preventDefault();
                    setError("You don't have editor access. Ask the owner to grant you Editor permission.");
                  }}
                />
                <div className="editor-footer">
                  <span>
                    {editorStats.words} {editorStats.words === 1 ? "word" : "words"} · {editorStats.chars}{" "}
                    {editorStats.chars === 1 ? "character" : "characters"}
                  </span>
                  <span>
                    {canEdit
                      ? autosaveEnabled
                        ? "Autosave enabled"
                        : "Manual save (Ctrl+S)"
                      : "View only"}
                  </span>
                </div>
              </div>

              {(activeDoc.role === "owner" || (activeDoc.shares && activeDoc.shares.length > 0)) && (
                <section className="share-card" aria-label="Sharing and collaborators">
                  <div className="share-card-header">
                    <div>
                      <h3 className="share-card-title">Sharing &amp; Access</h3>
                      <p className="share-card-subtitle">
                        {activeDoc.role === "owner"
                          ? "Grant or update collaborator permissions for this document."
                          : "People with access to this document."}
                      </p>
                    </div>
                  </div>

                  {activeDoc.role === "owner" && shareCandidates.length > 0 && (
                    <form onSubmit={handleShare} className="share-form">
                      <select
                        className="select-field select-field-grow"
                        aria-label="Collaborator email"
                        value={effectiveShareEmail}
                        onChange={(e) => setShareEmail(e.target.value)}
                      >
                        {shareCandidates.map((u) => (
                          <option key={u.email} value={u.email}>
                            {u.name} ({u.email})
                          </option>
                        ))}
                      </select>
                      <select
                        className="select-field"
                        aria-label="Permission role"
                        value={shareRole}
                        onChange={(e) => setShareRole(e.target.value)}
                      >
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button type="submit" className="btn btn-primary">
                        {existingShare ? "Update access" : "Share"}
                      </button>
                    </form>
                  )}

                  <div className="collaborators-list">
                    <div className="collaborator-row">
                      <div className="collaborator-info">
                        <div className={`avatar avatar-sm ${getAvatarTone(activeDoc.owner_email)}`}>
                          {getInitials(activeDoc.owner_name || activeDoc.owner_email)}
                        </div>
                        <div>
                          <div className="collaborator-name">
                            {activeDoc.owner_name || activeDoc.owner_email}
                          </div>
                          <div className="collaborator-email">{activeDoc.owner_email}</div>
                        </div>
                      </div>
                      <span className="badge badge-owner">Owner</span>
                    </div>

                    {activeDoc.shares?.map((s) => (
                      <div key={s.user_id} className="collaborator-row">
                        <div className="collaborator-info">
                          <div className={`avatar avatar-sm ${getAvatarTone(s.email)}`}>
                            {getInitials(s.name || s.email)}
                          </div>
                          <div>
                            <div className="collaborator-name">{s.name}</div>
                            <div className="collaborator-email">{s.email}</div>
                          </div>
                        </div>
                        {activeDoc.role === "owner" ? (
                          <div className="collaborator-actions">
                            <select
                              className="select-field select-field-sm"
                              aria-label={`Access role for ${s.email}`}
                              value={s.role}
                              onChange={(e) => shareWithUser(s.email, e.target.value)}
                            >
                              <option value="editor">Editor</option>
                              <option value="viewer">Viewer</option>
                            </select>
                            <button
                              type="button"
                              className="btn btn-danger-ghost btn-sm"
                              onClick={() => handleRevokeShare(s.user_id, s.email)}
                              title={`Remove access for ${s.email}`}
                            >
                              Remove
                            </button>
                          </div>
                        ) : (
                          <span className={`badge badge-${s.role}`}>{roleLabel(s.role)}</span>
                        )}
                      </div>
                    ))}
                  </div>

                  {(!activeDoc.shares || activeDoc.shares.length === 0) && (
                    <p className="share-empty" style={{ marginTop: 10 }}>
                      Only you can access this document right now.
                    </p>
                  )}
                </section>
              )}
            </>
          ) : (
            <div className="empty-state">
              <div className="empty-icon" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="12" y1="18" x2="12" y2="12" />
                  <line x1="9" y1="15" x2="15" y2="15" />
                </svg>
              </div>
              <h3>No document selected</h3>
              <p>Create a fresh document, drop a file anywhere, or import a .txt, .md (UTF-8), or .docx file (max 2 MB).</p>
              <div className="empty-actions">
                <button type="button" className="btn btn-primary" onClick={handleCreate}>
                  + Create Document
                </button>
                <label className={`btn btn-secondary upload-label ${isImporting ? "disabled" : ""}`}>
                  {isImporting ? "Importing..." : "Import .txt / .md / .docx"}
                  <input type="file" accept=".txt,.md,.docx" onChange={handleUpload} disabled={isImporting} hidden />
                </label>
              </div>
            </div>
          )}
          </div>
        </main>
      </div>
    </div>
  );
}
