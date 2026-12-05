"""Project state, safe .cowork artifact I/O, review tag parsing, and git inspection."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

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
VALID_EFFORTS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
STAGE_MODEL_ROLES: tuple[str, ...] = (
    "leader",
    "designer",
    "operator_frontend",
    "operator_backend",
    "writer",
    "reviewer_claude",
    "reviewer_gpt",
)
DEFAULT_STAGE_MODELS: dict[str, dict[str, str]] = {
    "leader": {"model": "gpt-6.2-sol", "effort": "medium"},
    "designer": {"model": "claude-opus-5-5-high", "effort": "high"},
    "operator_frontend": {"model": "claude-opus-5-5-high", "effort": "high"},
    "operator_backend": {"model": "gpt-6.2-sol", "effort": "high"},
    "writer": {"model": "gemini-4-neon-high", "effort": "high"},
    "reviewer_claude": {"model": "claude-opus-5-5-high", "effort": "high"},
    "reviewer_gpt": {"model": "gpt-6-astra", "effort": "xhigh"},
}
MODEL_PRESETS: dict[str, list[str]] = {
    "codex_gpt": ["gpt-6.2-sol", "gpt-6-astra", "gpt-5.4", "o3"],
    "antigravity_claude": [
        "claude-opus-5-5-high",
        "claude-opus-5-5-medium",
        "claude-opus-5-5-low",
        "claude-sonnet-5-5-high",
        "claude-sonnet-5-5-medium",
    ],
    "antigravity_gemini": [
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
        "gemini-4-neon-medium",
        "gemini-4-hydrogen-high",
        "gemini-4-carbon-high",
    ],
    "claude_cli": [
        "claude-opus-5-5",
        "claude-sonnet-5",
        "claude-opus-4-7",
        "claude-haiku-4-5-20251001",
    ],
}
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
_CHAT_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")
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


def default_stage_models() -> dict[str, dict[str, str]]:
    return {
        role: {"model": cfg["model"], "effort": cfg["effort"]}
        for role, cfg in DEFAULT_STAGE_MODELS.items()
    }


def normalize_stage_models(raw: Any) -> dict[str, dict[str, str]]:
    """Return a complete stage_models mapping, backfilling any missing roles with defaults."""
    normalized = default_stage_models()
    if not isinstance(raw, dict):
        return normalized
    for role in STAGE_MODEL_ROLES:
        entry = raw.get(role)
        if not isinstance(entry, dict):
            continue
        model = entry.get("model")
        if isinstance(model, str) and model.strip():
            normalized[role]["model"] = model.strip()
        effort = entry.get("effort")
        if isinstance(effort, str) and effort in VALID_EFFORTS:
            normalized[role]["effort"] = effort
    return normalized


def extract_routing_snapshot(state: dict[str, Any]) -> dict[str, Any]:
    """Extract normalized stage routing configuration snapshot for Strategy A diffing."""
    active_leader = str(state.get("active_leader") or "codex")
    if active_leader not in VALID_LEADERS:
        active_leader = "codex"
    claude_transport = str(state.get("claude_transport") or "auto")
    if claude_transport not in VALID_TRANSPORTS:
        claude_transport = "auto"
    return {
        "active_leader": active_leader,
        "claude_transport": claude_transport,
        "frontend_fallback_neon": bool(state.get("frontend_fallback_neon", False)),
        "stage_models": normalize_stage_models(state.get("stage_models")),
    }


def build_stage_routing_prompt_block(
    state: dict[str, Any],
    *,
    previous_snapshot: dict[str, Any] | None = None,
) -> str:
    """Build Strategy A Leader prompt routing block (full on first turn, delta on change, empty if unchanged)."""
    current = extract_routing_snapshot(state)

    if previous_snapshot is None:
        lines = [
            "[各阶段模型与思考强度路由配置 / Stage Model & Reasoning Effort Routing Policy]",
            f"- active_leader: {current['active_leader']}",
            f"- claude_transport: {current['claude_transport']}",
            f"- frontend_fallback_neon: {str(current['frontend_fallback_neon']).lower()}",
        ]
        for role in STAGE_MODEL_ROLES:
            cfg = current["stage_models"][role]
            lines.append(f"- {role}: model={cfg['model']}, effort={cfg['effort']}")
        lines.append(
            "Instruction: When delegating to any sub-stage role, strictly pass the exact "
            "model and reasoning effort listed above (e.g. `codex exec -m <model> -c "
            "model_reasoning_effort=<effort>`, `agy -p --model <model> --effort <effort>`, "
            "`claude -p --model <model> --effort <effort>`) and obey the claude_transport "
            "and frontend_fallback_neon policies."
        )
        return "\n".join(lines)

    prev = extract_routing_snapshot(previous_snapshot)
    changes: list[str] = []

    if prev["active_leader"] != current["active_leader"]:
        changes.append(
            f"- active_leader: {current['active_leader']} (was: {prev['active_leader']})"
        )
    if prev["claude_transport"] != current["claude_transport"]:
        changes.append(
            f"- claude_transport: {current['claude_transport']} (was: {prev['claude_transport']})"
        )
    if prev["frontend_fallback_neon"] != current["frontend_fallback_neon"]:
        changes.append(
            f"- frontend_fallback_neon: {str(current['frontend_fallback_neon']).lower()} "
            f"(was: {str(prev['frontend_fallback_neon']).lower()})"
        )

    for role in STAGE_MODEL_ROLES:
        old_cfg = prev["stage_models"][role]
        new_cfg = current["stage_models"][role]
        if old_cfg != new_cfg:
            changes.append(
                f"- {role}: model={new_cfg['model']}, effort={new_cfg['effort']} "
                f"(was: model={old_cfg['model']}, effort={old_cfg['effort']})"
            )

    if not changes:
        return ""

    lines = [
        "[阶段模型与思考强度配置已更新 / Stage Routing Policy Delta]",
        *changes,
        "Instruction: Apply the updated routing parameters above for all subsequent sub-stage delegations.",
    ]
    return "\n".join(lines)


def default_state(project_root: Path) -> dict[str, Any]:
    now = utc_now()
    resolved = str(project_root.resolve())
    return {
        "schema_version": "1.0",
        "project_path": resolved,
        "active_leader": "codex",
        "claude_transport": "auto",
        "frontend_fallback_neon": False,
        "stage_models": default_stage_models(),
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

    stage_models = normalize_stage_models(merged.get("stage_models"))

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
    merged["stage_models"] = stage_models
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
    stage_models: dict[str, Any] | None = None,
    reset_stage_models: bool = False,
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

        if not isinstance(reset_stage_models, bool):
            raise ValueError("reset_stage_models must be a boolean")

        state["stage_models"] = (
            default_stage_models()
            if reset_stage_models
            else normalize_stage_models(state.get("stage_models"))
        )

        if stage_models is not None:
            if not isinstance(stage_models, dict):
                raise ValueError("stage_models must be an object")
            for role, cfg in stage_models.items():
                if role not in STAGE_MODEL_ROLES:
                    raise ValueError(
                        f"Unknown stage_models role {role!r}; expected one of: {', '.join(STAGE_MODEL_ROLES)}"
                    )
                if not isinstance(cfg, dict):
                    raise ValueError(f"stage_models.{role} must be an object")
                extra_keys = set(cfg.keys()) - {"model", "effort"}
                if extra_keys:
                    raise ValueError(
                        f"Unsupported keys in stage_models.{role}: {', '.join(sorted(extra_keys))}"
                    )
                if "model" in cfg:
                    raw_model = cfg["model"]
                    if not isinstance(raw_model, str) or not raw_model.strip():
                        raise ValueError(
                            f"stage_models.{role}.model must be a non-empty string"
                        )
                    state["stage_models"][role]["model"] = raw_model.strip()
                if "effort" in cfg:
                    raw_effort = cfg["effort"]
                    if not isinstance(raw_effort, str) or raw_effort not in VALID_EFFORTS:
                        raise ValueError(
                            f"stage_models.{role}.effort must be one of: {', '.join(VALID_EFFORTS)}"
                        )
                    state["stage_models"][role]["effort"] = raw_effort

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


# ─── Multi-session chat persistence (.cowork/chats/<chat_id>.json) ───────────


def validate_chat_id(chat_id: str) -> str:
    """Validate chat_id strictly against [a-zA-Z0-9_-]{4,64} to prevent path traversal."""
    if not isinstance(chat_id, str) or not _CHAT_ID_RE.fullmatch(chat_id):
        raise ArtifactValidationError(
            f"Invalid chat_id {chat_id!r}; must match [a-zA-Z0-9_-]{{4,64}}",
            code="invalid_chat_id",
        )
    return chat_id


def resolve_chats_dir(project_root: Path, *, create: bool = False) -> Path:
    """Resolve `<project_root>/.cowork/chats` ensuring it stays inside `project_root`."""
    root_resolved = project_root.resolve()
    cowork_dir = resolve_cowork_dir(root_resolved, create=create)
    chats_dir = cowork_dir / "chats"
    if chats_dir.is_symlink():
        target = chats_dir.resolve()
        if not _is_within(target, root_resolved):
            raise PathSecurityError(
                "Symlinked .cowork/chats directory escapes project root",
                code="path_traversal_blocked",
            )
    if create:
        chats_dir.mkdir(parents=True, exist_ok=True)
    resolved_chats = chats_dir.resolve()
    if not _is_within(resolved_chats, root_resolved):
        raise PathSecurityError(
            ".cowork/chats directory escapes project root",
            code="path_traversal_blocked",
        )
    return resolved_chats


def resolve_chat_file(
    project_root: Path, chat_id: str, *, create_dir: bool = False
) -> Path:
    """Safely resolve `<project_root>/.cowork/chats/<chat_id>.json`."""
    safe_id = validate_chat_id(chat_id)
    root_resolved = project_root.resolve()
    chats_dir = resolve_chats_dir(root_resolved, create=create_dir)
    candidate = chats_dir / f"{safe_id}.json"
    if candidate.is_symlink():
        target = candidate.resolve()
        if target.parent != chats_dir or not _is_within(target, root_resolved):
            raise PathSecurityError(
                f"Symlinked chat file escapes .cowork/chats boundary: {safe_id!r}",
                code="path_traversal_blocked",
            )
    resolved_candidate = candidate.resolve()
    if resolved_candidate.parent != chats_dir or not _is_within(
        resolved_candidate, root_resolved
    ):
        raise PathSecurityError(
            f"Resolved chat path escapes .cowork/chats boundary: {safe_id!r}",
            code="path_traversal_blocked",
        )
    return resolved_candidate


def _normalize_chat_data(raw: dict[str, Any], chat_id: str) -> dict[str, Any]:
    now = utc_now()
    role = str(raw.get("role") or "leader")
    if role not in STANDARD_ROLES:
        role = "leader"
    title = str(raw.get("title") or "").strip() or "New Chat"
    messages = raw.get("messages")
    if not isinstance(messages, list):
        messages = []
    thread_id = raw.get("thread_id")
    if thread_id is not None and not isinstance(thread_id, str):
        thread_id = str(thread_id)
    thread_role = raw.get("thread_role")
    if thread_role is not None and thread_role not in STANDARD_ROLES:
        thread_role = None
    active_job_id = raw.get("active_job_id")
    if active_job_id is not None and not isinstance(active_job_id, str):
        active_job_id = str(active_job_id)
    last_injected = raw.get("last_injected_routing")
    if last_injected is not None and not isinstance(last_injected, dict):
        last_injected = None

    return {
        "chat_id": chat_id,
        "title": title,
        "role": role,
        "created_at": str(raw.get("created_at") or now),
        "updated_at": str(raw.get("updated_at") or now),
        "thread_id": thread_id,
        "thread_role": thread_role,
        "active_job_id": active_job_id,
        "last_injected_routing": last_injected,
        "messages": messages,
    }


def chat_to_summary(chat_data: dict[str, Any]) -> dict[str, Any]:
    messages = chat_data.get("messages")
    msg_list = messages if isinstance(messages, list) else []
    last_preview = ""
    if msg_list:
        last_content = str(msg_list[-1].get("content") or "").strip()
        if not last_content and len(msg_list) >= 2:
            last_content = str(msg_list[-2].get("content") or "").strip()
        last_preview = " ".join(last_content.split())[:160]
    return {
        "chat_id": str(chat_data["chat_id"]),
        "title": str(chat_data.get("title") or "New Chat"),
        "role": str(chat_data.get("role") or "leader"),
        "created_at": str(chat_data.get("created_at") or ""),
        "updated_at": str(chat_data.get("updated_at") or ""),
        "message_count": len(msg_list),
        "thread_id": chat_data.get("thread_id"),
        "last_message_preview": last_preview,
        "active_job_id": chat_data.get("active_job_id"),
    }


def list_chats(project_root: Path) -> list[dict[str, Any]]:
    """List chat session summaries sorted by updated_at descending."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        chats_dir = resolve_chats_dir(root, create=False)
        if not chats_dir.is_dir():
            return []
        summaries: list[dict[str, Any]] = []
        for entry in chats_dir.iterdir():
            if not entry.is_file() or entry.suffix.lower() != ".json":
                continue
            stem = entry.stem
            if not _CHAT_ID_RE.fullmatch(stem):
                continue
            try:
                raw = json.loads(entry.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    continue
                normalized = _normalize_chat_data(raw, stem)
                summaries.append(chat_to_summary(normalized))
            except (OSError, json.JSONDecodeError):
                continue
        summaries.sort(key=lambda item: item.get("updated_at") or "", reverse=True)
        return summaries


def create_chat(
    project_root: Path,
    *,
    title: str | None = None,
    role: str = "leader",
) -> dict[str, Any]:
    """Create and atomically persist a new chat session."""
    if not isinstance(role, str) or role not in STANDARD_ROLES:
        raise ValueError(
            f"role must be one of: {', '.join(STANDARD_ROLES)}"
        )
    if title is not None and not isinstance(title, str):
        raise ValueError("title must be a string")

    clean_title = (title or "").strip() or "New Chat"
    now = utc_now()
    chat_id = f"chat_{uuid.uuid4().hex[:12]}"
    chat_data: dict[str, Any] = {
        "chat_id": chat_id,
        "title": clean_title,
        "role": role,
        "created_at": now,
        "updated_at": now,
        "thread_id": None,
        "thread_role": None,
        "active_job_id": None,
        "last_injected_routing": None,
        "messages": [],
    }
    return save_chat(project_root, chat_data)


def load_chat(project_root: Path, chat_id: str) -> dict[str, Any]:
    """Load one chat session by chat_id."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        path = resolve_chat_file(root, chat_id, create_dir=False)
        if not path.is_file():
            raise FileNotFoundError(f"Chat not found: {chat_id}")
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ArtifactValidationError(
                f"Corrupted chat file: {chat_id}", code="invalid_chat_file"
            )
        return _normalize_chat_data(raw, chat_id)


def save_chat(project_root: Path, chat_data: dict[str, Any]) -> dict[str, Any]:
    """Atomically save a chat session JSON file."""
    if not isinstance(chat_data, dict) or "chat_id" not in chat_data:
        raise ArtifactValidationError("chat_data must include chat_id", code="invalid_chat_id")
    safe_id = validate_chat_id(str(chat_data["chat_id"]))
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        normalized = _normalize_chat_data(chat_data, safe_id)
        normalized["updated_at"] = utc_now()
        path = resolve_chat_file(root, safe_id, create_dir=True)
        atomic_write_text(
            path, json.dumps(normalized, ensure_ascii=False, indent=2) + "\n"
        )
        return normalized


def mutate_chat(
    project_root: Path,
    chat_id: str,
    mutator: Callable[[dict[str, Any]], None],
) -> dict[str, Any]:
    """Atomically load, mutate in-place, and save a chat session under project lock."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        chat = load_chat(root, chat_id)
        mutator(chat)
        return save_chat(root, chat)


def delete_chat(project_root: Path, chat_id: str) -> bool:
    """Delete a chat session file; returns True if deleted, False if absent."""
    root = project_root.resolve()
    lock = _get_lock(root)
    with lock:
        path = resolve_chat_file(root, chat_id, create_dir=False)
        if not path.is_file():
            return False
        path.unlink()
        return True


def update_chat_meta(
    project_root: Path,
    chat_id: str,
    *,
    title: str | None = None,
    role: str | None = None,
) -> dict[str, Any]:
    """Update a chat session's title and/or default role atomically."""
    if title is not None and (not isinstance(title, str) or not title.strip()):
        raise ValueError("title must be a non-empty string")
    if role is not None and (not isinstance(role, str) or role not in STANDARD_ROLES):
        raise ValueError(f"role must be one of: {', '.join(STANDARD_ROLES)}")

    def _apply(chat: dict[str, Any]) -> None:
        if title is not None:
            chat["title"] = title.strip()
        if role is not None:
            chat["role"] = role

    return mutate_chat(project_root, chat_id, _apply)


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
