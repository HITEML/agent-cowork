"""Project state, safe .cowork artifact I/O, review tag parsing, and git inspection."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ARTIFACT_WHITELIST: tuple[str, ...] = (
    "01_TASK_BRIEF.md",
    "02_DESIGN_SPEC.md",
    "API_CONTRACT.json",
    "03_IMPL_BACKEND.md",
    "03_IMPL_FRONTEND.md",
    "04_DOCS_LOG.md",
    "05_REVIEW_REPORT.md",
    "STATE.json",
)
ARTIFACT_WHITELIST_SET: frozenset[str] = frozenset(ARTIFACT_WHITELIST)

VALID_LEADERS: tuple[str, ...] = ("codex", "antigravity", "claude")
VALID_TRANSPORTS: tuple[str, ...] = ("auto", "agy", "claude-review")
STANDARD_ROLES: tuple[str, ...] = (
    "leader",
    "designer",
    "operator_backend",
    "operator_frontend",
    "writer",
    "reviewer_claude",
    "reviewer_gpt",
    "reviewer_dual",
)
VALID_STAGE_STATUSES: frozenset[str] = frozenset(
    {"idle", "pending", "running", "passed", "failed", "cancelled", "rework", "skipped"}
)

TAG_TO_ROLE: dict[str, str] = {
    "FRONTEND": "operator_frontend",
    "BACKEND": "operator_backend",
    "DOC": "writer",
    "DESIGN": "designer",
}

MAX_HISTORY_ENTRIES = 100

_state_locks_guard = threading.Lock()
_state_locks: dict[str, threading.RLock] = {}

_TRAVERSAL_RE = re.compile(r"(?:^|[\\/])\.\.(?:[\\/]|$)|[\\/:]|\x00")
_TAG_TOKEN_RE = re.compile(r"\[(FRONTEND|BACKEND|DOC|DESIGN)\]", re.IGNORECASE)
_SEVERITY_RE = re.compile(
    r"\b(BLOCKER|CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|LOW|INFO)\b", re.IGNORECASE
)
_CODE_WRAP_RE = re.compile(r"^`(.+)`$")


class PathSecurityError(ValueError):
    """Raised when a path escapes the allowed project/.cowork boundary."""

    def __init__(self, message: str, *, code: str = "path_traversal_blocked") -> None:
        super().__init__(message)
        self.code = code


class ArtifactValidationError(ValueError):
    """Raised when an artifact name or payload fails validation."""

    def __init__(self, message: str, *, code: str = "invalid_artifact") -> None:
        super().__init__(message)
        self.code = code


def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _get_lock(project_root: Path) -> threading.RLock:
    key = str(project_root.resolve()).lower()
    with _state_locks_guard:
        lock = _state_locks.get(key)
        if lock is None:
            lock = threading.RLock()
            _state_locks[key] = lock
        return lock


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def validate_project_dir(raw_path: str) -> Path:
    """Validate and resolve a project root directory."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise PathSecurityError("project_path must be a non-empty directory path", code="invalid_project_path")
    if "\x00" in raw_path:
        raise PathSecurityError("project_path contains null byte", code="path_traversal_blocked")
    resolved = Path(raw_path).expanduser().resolve()
    if not resolved.exists() or not resolved.is_dir():
        raise FileNotFoundError(f"Project directory does not exist: {resolved}")
    return resolved


def resolve_cowork_dir(project_root: Path, *, create: bool = False) -> Path:
    """Resolve `<project_root>/.cowork` ensuring it stays strictly inside `project_root`."""
    root_resolved = project_root.resolve()
    cowork_dir = root_resolved / ".cowork"
    if cowork_dir.is_symlink():
        target = cowork_dir.resolve()
        if not _is_within(target, root_resolved):
            raise PathSecurityError(
                "Symlinked .cowork directory escapes project root",
                code="path_traversal_blocked",
            )
    if create:
        cowork_dir.mkdir(parents=True, exist_ok=True)
    resolved_cowork = cowork_dir.resolve()
    if not _is_within(resolved_cowork, root_resolved):
        raise PathSecurityError(
            ".cowork directory escapes project root",
            code="path_traversal_blocked",
        )
    return resolved_cowork


def resolve_cowork_artifact(project_root: Path, name: str, *, create_dir: bool = False) -> Path:
    """Safely resolve a whitelisted artifact inside `<project_root>/.cowork/`."""
    if not isinstance(name, str) or not name.strip():
        raise ArtifactValidationError("Artifact name must be non-empty", code="invalid_artifact_name")

    if "\x00" in name or ".." in name or "/" in name or "\\" in name or ":" in name or _TRAVERSAL_RE.search(name):
        raise PathSecurityError(
            f"Blocked unsafe artifact path: {name!r}",
            code="path_traversal_blocked",
        )

    if name not in ARTIFACT_WHITELIST_SET:
        raise ArtifactValidationError(
            f"Artifact {name!r} is not in the allowed whitelist: {', '.join(ARTIFACT_WHITELIST)}",
            code="artifact_not_whitelisted",
        )

    root_resolved = project_root.resolve()
    cowork_dir = resolve_cowork_dir(root_resolved, create=create_dir)
    candidate = cowork_dir / name

    if candidate.is_symlink():
        target = candidate.resolve()
        if target.parent != cowork_dir or not _is_within(target, root_resolved):
            raise PathSecurityError(
                f"Symlinked artifact escapes .cowork boundary: {name!r}",
                code="path_traversal_blocked",
            )

    resolved_candidate = candidate.resolve()
    if resolved_candidate.parent != cowork_dir or not _is_within(resolved_candidate, root_resolved):
        raise PathSecurityError(
            f"Resolved artifact path escapes .cowork boundary: {name!r}",
            code="path_traversal_blocked",
        )
    return resolved_candidate


def atomic_write_text(path: Path, content: str) -> None:
    """Atomically write UTF-8 text to `path` using a sibling temp file + os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent)
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(str(tmp_path), str(path))
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _artifact_kind(name: str) -> str:
    return "json" if name.lower().endswith(".json") else "markdown"


def _file_mtime_iso(path: Path) -> str | None:
    try:
        ts = path.stat().st_mtime
    except OSError:
        return None
    return (
        datetime.fromtimestamp(ts, tz=timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def list_artifacts(project_root: Path) -> list[dict[str, Any]]:
    """Return metadata for all whitelisted .cowork artifacts."""
    root = project_root.resolve()
    items: list[dict[str, Any]] = []
    for name in ARTIFACT_WHITELIST:
        path = resolve_cowork_artifact(root, name, create_dir=False)
        exists = path.is_file()
        size_bytes = path.stat().st_size if exists else 0
        items.append(
            {
                "name": name,
                "exists": exists,
                "size_bytes": size_bytes,
                "updated_at": _file_mtime_iso(path) if exists else None,
                "kind": _artifact_kind(name),
            }
        )
    return items


def read_artifact(project_root: Path, name: str) -> dict[str, Any]:
    """Read a whitelisted .cowork artifact."""
    path = resolve_cowork_artifact(project_root, name, create_dir=False)
    exists = path.is_file()
    content = path.read_text(encoding="utf-8", errors="replace") if exists else ""
    size_bytes = path.stat().st_size if exists else 0
    return {
        "name": name,
        "exists": exists,
        "content": content,
        "size_bytes": size_bytes,
        "updated_at": _file_mtime_iso(path) if exists else None,
        "kind": _artifact_kind(name),
    }


def write_artifact(project_root: Path, name: str, content: str) -> dict[str, Any]:
    """Validate and atomically write a whitelisted .cowork artifact."""
    if not isinstance(content, str):
        raise ArtifactValidationError("content must be a string", code="invalid_content")
    path = resolve_cowork_artifact(project_root, name, create_dir=True)
    if name.lower().endswith(".json"):
        try:
            parsed = json.loads(content)
        except json.JSONDecodeError as exc:
            raise ArtifactValidationError(
                f"Invalid JSON content for {name}: {exc.msg}",
                code="invalid_json",
            ) from exc
        if name == "STATE.json" and not isinstance(parsed, dict):
            raise ArtifactValidationError(
                "STATE.json content must be a JSON object",
                code="invalid_json",
            )
    lock = _get_lock(project_root)
    with lock:
        atomic_write_text(path, content)
    return read_artifact(project_root, name)


# ─── STATE.json management ───────────────────────────────────────────────────


def default_stage_status() -> dict[str, str]:
    return {role: "idle" for role in STANDARD_ROLES}


def default_state(project_root: Path) -> dict[str, Any]:
    now = utc_now()
    resolved = str(project_root.resolve())
    return {
        "schema_version": "1.0",
        "project_path": resolved,
        "active_leader": "codex",
        "claude_transport": "auto",
        "frontend_fallback_neon": False,
        "stage_status": default_stage_status(),
        "threads": {},
        "history": [],
        "created_at": now,
        "updated_at": now,
    }


def _normalize_state(raw: dict[str, Any], project_root: Path) -> dict[str, Any]:
    """Normalize loaded STATE.json (backward compatible with skill-created state files)."""
    base = default_state(project_root)
    merged = dict(raw)

    # Map skill-created `host_leader` if `active_leader` not yet set
    active_leader = merged.get("active_leader") or merged.get("host_leader") or "codex"
    if active_leader not in VALID_LEADERS:
        active_leader = "codex"

    # Normalize claude_transport (may be string or nested object from skill)
    raw_transport = merged.get("claude_transport", "auto")
    if isinstance(raw_transport, dict):
        transport = str(raw_transport.get("policy") or "auto")
    else:
        transport = str(raw_transport or "auto")
    if transport not in VALID_TRANSPORTS:
        transport = "auto"

    fallback_neon = bool(merged.get("frontend_fallback_neon", False))

    stage_status = default_stage_status()
    raw_stages = merged.get("stage_status")
    if isinstance(raw_stages, dict):
        for role, status in raw_stages.items():
            if isinstance(role, str) and isinstance(status, str) and status in VALID_STAGE_STATUSES:
                stage_status[role] = status

    threads = merged.get("threads")
    if not isinstance(threads, dict):
        threads = {}
    else:
        threads = {str(k): v for k, v in threads.items()}

    history = merged.get("history")
    if not isinstance(history, list):
        history = []

    merged["schema_version"] = str(merged.get("schema_version") or "1.0")
    merged["project_path"] = str(project_root.resolve())
    merged["active_leader"] = active_leader
    merged["claude_transport"] = transport
    merged["frontend_fallback_neon"] = fallback_neon
    merged["stage_status"] = stage_status
    merged["threads"] = threads
    merged["history"] = history[-MAX_HISTORY_ENTRIES:]
    merged.setdefault("created_at", base["created_at"])
    merged.setdefault("updated_at", base["updated_at"])
    return merged


def _read_project_cowork_config(project_root: Path) -> dict[str, Any]:
    cfg_path = project_root.resolve() / ".cowork" / "config.json"
    if not cfg_path.is_file():
        return {}
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def init_or_load_state(project_root: Path, *, persist_if_missing: bool = True) -> dict[str, Any]:
    """Load `<project_root>/.cowork/STATE.json`, initializing it atomically if absent."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        state_path = resolve_cowork_artifact(root, "STATE.json", create_dir=persist_if_missing)
        if state_path.is_file():
            try:
                raw = json.loads(state_path.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    raw = {}
            except (OSError, json.JSONDecodeError):
                raw = {}
            return _normalize_state(raw, root)

        state = default_state(root)
        # Seed defaults from .cowork/config.json if present (e.g. attached project)
        cfg = _read_project_cowork_config(root)
        cfg_leader = cfg.get("default_leader")
        if cfg_leader in VALID_LEADERS:
            state["active_leader"] = cfg_leader
        cfg_transport = cfg.get("claude_transport")
        if cfg_transport in VALID_TRANSPORTS:
            state["claude_transport"] = cfg_transport

        if persist_if_missing:
            atomic_write_text(
                state_path, json.dumps(state, ensure_ascii=False, indent=2) + "\n"
            )
        return state


def update_state(
    project_root: Path,
    *,
    active_leader: str | None = None,
    claude_transport: str | None = None,
    frontend_fallback_neon: bool | None = None,
    stage_updates: dict[str, str] | None = None,
    thread_updates: dict[str, str] | None = None,
    history_entry: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Atomically validate and update `<project_root>/.cowork/STATE.json`."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        state = init_or_load_state(root, persist_if_missing=True)

        if active_leader is not None:
            if active_leader not in VALID_LEADERS:
                raise ValueError(
                    f"active_leader must be one of: {', '.join(VALID_LEADERS)}"
                )
            state["active_leader"] = active_leader

        if claude_transport is not None:
            if claude_transport not in VALID_TRANSPORTS:
                raise ValueError(
                    f"claude_transport must be one of: {', '.join(VALID_TRANSPORTS)}"
                )
            state["claude_transport"] = claude_transport

        if frontend_fallback_neon is not None:
            if not isinstance(frontend_fallback_neon, bool):
                raise ValueError("frontend_fallback_neon must be a boolean")
            state["frontend_fallback_neon"] = frontend_fallback_neon

        if stage_updates:
            for role, status in stage_updates.items():
                if role not in STANDARD_ROLES:
                    raise ValueError(
                        f"Unknown stage role {role!r}; expected one of: {', '.join(STANDARD_ROLES)}"
                    )
                if status not in VALID_STAGE_STATUSES:
                    raise ValueError(
                        f"Invalid status {status!r} for role {role!r}"
                    )
                state["stage_status"][role] = status

        if thread_updates:
            for role, thread_id in thread_updates.items():
                if thread_id:
                    state["threads"][str(role)] = str(thread_id)

        if history_entry:
            entry = dict(history_entry)
            entry.setdefault("timestamp", utc_now())
            state["history"].append(entry)
            if len(state["history"]) > MAX_HISTORY_ENTRIES:
                state["history"] = state["history"][-MAX_HISTORY_ENTRIES:]

        state["project_path"] = str(root)
        state["updated_at"] = utc_now()

        state_path = resolve_cowork_artifact(root, "STATE.json", create_dir=True)
        atomic_write_text(
            state_path, json.dumps(state, ensure_ascii=False, indent=2) + "\n"
        )
        return state


# ─── Review tag parsing (05_REVIEW_REPORT.md) ────────────────────────────────


def _strip_md_code(cell: str) -> str:
    text = cell.strip()
    match = _CODE_WRAP_RE.fullmatch(text)
    return match.group(1).strip() if match else text


def _normalize_severity(raw: str | None) -> str:
    if not raw:
        return "MAJOR"
    match = _SEVERITY_RE.search(raw)
    if not match:
        return "MAJOR"
    token = match.group(1).upper()
    if token == "CRITICAL":
        return "BLOCKER"
    if token == "HIGH":
        return "MAJOR"
    if token in {"MEDIUM", "LOW"}:
        return "MINOR"
    return token


def parse_review_tags(markdown_text: str) -> list[dict[str, Any]]:
    """Parse actionable [FRONTEND]/[BACKEND]/[DOC]/[DESIGN] entries from 05_REVIEW_REPORT.md."""
    if not markdown_text or not markdown_text.strip():
        return []

    items: list[dict[str, Any]] = []
    in_routing_legend = False
    auto_idx = 0

    for line_no, raw_line in enumerate(markdown_text.splitlines(), start=1):
        stripped = raw_line.strip()
        if not stripped:
            continue

        # Track section headers so legend lines under "## 3. Routing & Rework Plan" are skipped
        if stripped.startswith("#"):
            header_lower = stripped.lower()
            in_routing_legend = (
                "routing & rework" in header_lower
                or "routing plan" in header_lower
                or "rework plan" in header_lower
            )
            continue

        if in_routing_legend:
            continue

        # Skip blockquotes (instructions like "> Tag every finding with...")
        if stripped.startswith(">"):
            continue

        # Skip markdown table separator rows
        if re.fullmatch(r"\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?", stripped):
            continue

        tag_match = _TAG_TOKEN_RE.search(stripped)
        if not tag_match:
            continue

        tag = tag_match.group(1).upper()

        # Skip routing legend lines even outside section 3 (e.g., "- `[BACKEND]` items -> Route to ...")
        if re.search(r"\]`?\s+items?\s*(?:->|→)", stripped, re.IGNORECASE):
            continue

        # Case 1: Markdown table row
        if stripped.startswith("|") and stripped.count("|") >= 3:
            cells = [c.strip() for c in stripped.strip("|").split("|")]
            if not cells:
                continue
            # Skip table header row
            lower_cells = [c.lower() for c in cells]
            if "tag" in lower_cells and ("severity" in lower_cells or "id" in lower_cells):
                continue

            tag_col = -1
            for idx, cell in enumerate(cells):
                if _TAG_TOKEN_RE.search(cell):
                    tag_col = idx
                    break
            if tag_col == -1:
                continue

            item_id = _strip_md_code(cells[0]) if tag_col > 0 and cells[0] else ""
            severity = "MAJOR"
            source_reviewer: str | None = None
            location: str | None = None
            summary = ""
            status = "OPEN"

            # Standard 7-col template: ID | Tag | Severity | Source Reviewer | File & Line | Finding & Required Fix | Status
            if len(cells) >= 6 and tag_col == 1:
                severity = _normalize_severity(_strip_md_code(cells[2]))
                source_reviewer = _strip_md_code(cells[3]) or None
                location = _strip_md_code(cells[4]) or None
                summary = _strip_md_code(cells[5])
                if len(cells) >= 7 and cells[6].strip():
                    status = _strip_md_code(cells[6]).upper()
            else:
                # Flexible table layout
                remaining = [
                    _strip_md_code(c) for idx, c in enumerate(cells) if idx != tag_col and idx != 0
                ]
                for val in remaining:
                    if _SEVERITY_RE.fullmatch(val):
                        severity = _normalize_severity(val)
                    elif val.upper() in {"OPEN", "CLOSED", "FIXED", "RESOLVED", "IN_PROGRESS", "WONTFIX"}:
                        status = val.upper()
                    elif not summary or len(val) > len(summary):
                        summary = val

            if not item_id:
                auto_idx += 1
                item_id = f"REV-{auto_idx}"

            if not summary:
                summary = stripped

            items.append(
                {
                    "id": item_id,
                    "tag": tag,
                    "severity": severity,
                    "summary": summary,
                    "line": line_no,
                    "target_role": TAG_TO_ROLE[tag],
                    "status": status,
                    "location": location,
                    "source_reviewer": source_reviewer,
                }
            )
            continue

        # Case 2: Bullet / numbered / checkbox / inline tagged item
        cleaned = re.sub(r"^(?:[-*+]\s+|\d+[.)]\s+)", "", stripped)
        status = "OPEN"
        checkbox = re.match(r"^\[([ xX])\]\s+", cleaned)
        if checkbox:
            status = "RESOLVED" if checkbox.group(1).lower() == "x" else "OPEN"
            cleaned = cleaned[checkbox.end() :]

        # Optional explicit ID like "R1:" or "`R1`"
        item_id = ""
        id_match = re.match(r"^`?([A-Za-z]{1,6}-?\d+)`?\s*[:\-]?\s*", cleaned)
        if id_match:
            item_id = id_match.group(1)
            cleaned = cleaned[id_match.end() :]

        # Remove tag token from summary
        cleaned_no_tag = _TAG_TOKEN_RE.sub("", cleaned, count=1).strip()
        cleaned_no_tag = re.sub(r"^`+`*\s*", "", cleaned_no_tag)

        # Extract optional severity token
        sev_match = re.match(
            r"^[\(\[\*`]*\s*(BLOCKER|CRITICAL|HIGH|MAJOR|MEDIUM|MINOR|LOW|INFO)\s*[\)\]\*`]*\s*[:\-–—]?\s*",
            cleaned_no_tag,
            re.IGNORECASE,
        )
        if sev_match:
            severity = _normalize_severity(sev_match.group(1))
            summary = cleaned_no_tag[sev_match.end() :].strip()
        else:
            severity = _normalize_severity(cleaned_no_tag)
            summary = cleaned_no_tag.lstrip(":-–— ").strip()

        if not summary:
            summary = stripped

        if not item_id:
            auto_idx += 1
            item_id = f"REV-{auto_idx}"

        items.append(
            {
                "id": item_id,
                "tag": tag,
                "severity": severity,
                "summary": summary,
                "line": line_no,
                "target_role": TAG_TO_ROLE[tag],
                "status": status,
                "location": None,
                "source_reviewer": None,
            }
        )

    return items


# ─── Git read-only inspection ────────────────────────────────────────────────


def get_git_status(project_root: Path, *, timeout: float = 10.0) -> dict[str, Any]:
    """Collect read-only `git status --short --branch` and `git diff --stat`."""
    root = project_root.resolve()
    base_result: dict[str, Any] = {
        "project_path": str(root),
        "is_git_repo": False,
        "branch": None,
        "dirty": False,
        "entries": [],
        "status_raw": "",
        "diff_stat": "",
        "error": None,
    }

    try:
        status_proc = subprocess.run(
            ["git", "status", "--short", "--branch"],
            cwd=str(root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError:
        base_result["error"] = "git executable not found"
        return base_result
    except subprocess.TimeoutExpired:
        base_result["error"] = "git status timed out"
        return base_result
    except OSError as exc:
        base_result["error"] = f"git status failed: {exc}"
        return base_result

    if status_proc.returncode != 0:
        err = (status_proc.stderr or "").strip()
        if "not a git repository" in err.lower():
            return base_result
        base_result["error"] = err or f"git status exited with code {status_proc.returncode}"
        return base_result

    base_result["is_git_repo"] = True
    status_raw = (status_proc.stdout or "").rstrip("\r\n")
    base_result["status_raw"] = status_raw

    branch: str | None = None
    entries: list[dict[str, str]] = []
    for line in status_raw.splitlines():
        if line.startswith("## "):
            header = line[3:].strip()
            if header.startswith("No commits yet on "):
                branch = header[len("No commits yet on ") :].strip()
            elif "..." in header:
                branch = header.split("...", 1)[0].strip()
            else:
                branch = header.split(" ", 1)[0].strip()
        elif len(line) >= 3:
            code = line[:2].strip() or line[:2]
            file_path = line[3:].strip()
            entries.append({"code": code, "path": file_path})

    base_result["branch"] = branch
    base_result["entries"] = entries
    base_result["dirty"] = len(entries) > 0

    try:
        diff_proc = subprocess.run(
            ["git", "diff", "--stat"],
            cwd=str(root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
        if diff_proc.returncode == 0:
            base_result["diff_stat"] = (diff_proc.stdout or "").rstrip("\r\n")
    except (OSError, subprocess.TimeoutExpired):
        pass

    return base_result
