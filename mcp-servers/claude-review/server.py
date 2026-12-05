#!/usr/bin/env python3
"""claude-review: Pure-stdlib MCP server wrapping Claude Code CLI (`claude`).

Supports isolated `CLAUDE_AUTH_MODE` (`api` vs `subscription`), synchronous and
background async review jobs, read-only `mode="review"` (default,
`--permission-mode plan`), and explicit opt-in `mode="edit"` restricted to
file-only tools (`Read,Edit,Write,Grep,Glob`) for Frontend Operator fallback.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, BinaryIO

SERVER_NAME = os.environ.get("CLAUDE_REVIEW_SERVER_NAME", "claude-review")
SERVER_VERSION = "1.0.0"
CLAUDE_BIN = os.environ.get("CLAUDE_BIN", "claude")
DEFAULT_MODEL = os.environ.get("CLAUDE_REVIEW_MODEL", "")
DEFAULT_SYSTEM = os.environ.get("CLAUDE_REVIEW_SYSTEM", "")
DEFAULT_TOOLS = os.environ.get("CLAUDE_REVIEW_TOOLS", "")
DEFAULT_TIMEOUT_SEC = int(os.environ.get("CLAUDE_REVIEW_TIMEOUT_SEC", "600"))
_default_debug_dir = os.environ.get("TEMP", "/tmp") if sys.platform == "win32" else "/tmp"
DEBUG_LOG = Path(
    os.environ.get(
        "CLAUDE_REVIEW_DEBUG_LOG",
        f"{_default_debug_dir}/{SERVER_NAME}-mcp-debug.log",
    )
)
STATE_DIR = Path(
    os.environ.get(
        "CLAUDE_REVIEW_STATE_DIR",
        str(Path.home() / ".cowork" / "state" / SERVER_NAME),
    )
)
JOBS_DIR = STATE_DIR / "jobs"

MODES = ("review", "edit")
EDIT_ALLOWED_TOOLS = ("Read", "Edit", "Write", "Grep", "Glob")
EDIT_ALLOWED_TOOLS_CSV = ",".join(EDIT_ALLOWED_TOOLS)
TERMINAL_JOB_STATES = {"completed", "failed"}
JOB_ID_RE = re.compile(r"[0-9A-Za-z_-]{1,128}")

_mcp_stdout: BinaryIO
_mcp_stdin: BinaryIO
_use_ndjson = False


# ─── UTF-8 binary stdio framing ──────────────────────────────────────────────


def _configure_stdio_for_mcp() -> None:
    """Re-bind stdio as raw binary streams inside main() (safe for unit-test imports)."""
    global _mcp_stdout, _mcp_stdin
    _mcp_stdout = os.fdopen(sys.stdout.fileno(), "wb", buffering=0)
    _mcp_stdin = os.fdopen(sys.stdin.fileno(), "rb", buffering=0)


def debug_log(message: str) -> None:
    try:
        DEBUG_LOG.parent.mkdir(parents=True, exist_ok=True)
        with DEBUG_LOG.open("a", encoding="utf-8") as fh:
            fh.write(f"{message}\n")
    except OSError:
        pass


def send_response(response: dict[str, Any]) -> None:
    payload = json.dumps(response, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    debug_log(f"SEND id={response.get('id')!r}")
    if _use_ndjson:
        _mcp_stdout.write(payload + b"\n")
    else:
        header = f"Content-Length: {len(payload)}\r\n\r\n".encode("ascii")
        _mcp_stdout.write(header + payload)
    _mcp_stdout.flush()


def read_message() -> dict[str, Any] | None:
    global _use_ndjson

    line = _mcp_stdin.readline()
    if not line:
        return None

    line_text = line.decode("utf-8", errors="replace").rstrip("\r\n")
    if not line_text:
        return {}

    if line_text.lower().startswith("content-length:"):
        _use_ndjson = False
        try:
            content_length = int(line_text.split(":", 1)[1].strip())
        except ValueError:
            return None

        while True:
            header_line = _mcp_stdin.readline()
            if not header_line:
                return None
            if header_line in {b"\r\n", b"\n"}:
                break

        body = _mcp_stdin.read(content_length)
        if not body:
            return None
        try:
            parsed = json.loads(body.decode("utf-8", errors="replace"))
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}

    if line_text.startswith("{") or line_text.startswith("["):
        _use_ndjson = True
        try:
            parsed = json.loads(line_text)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}

    return {}


# ─── binary & environment resolution ─────────────────────────────────────────


def find_claude_bin() -> str | None:
    candidate = os.environ.get("CLAUDE_BIN", "").strip() or CLAUDE_BIN
    if Path(candidate).is_file():
        return candidate

    if sys.platform == "win32":
        exe = shutil.which("claude.exe")
        if exe:
            return exe
        appdata = os.environ.get("APPDATA")
        local_appdata = os.environ.get("LOCALAPPDATA")
        userprofile = os.environ.get("USERPROFILE")
        candidates: list[Path] = []
        if appdata:
            base = Path(appdata) / "npm" / "node_modules" / "@anthropic-ai" / "claude-code"
            candidates.extend(
                [
                    base / "bin" / "claude.exe",
                    base / "node_modules" / "@anthropic-ai" / "claude-code-win32-x64" / "claude.exe",
                ]
            )
        if userprofile:
            candidates.extend(
                [
                    Path(userprofile) / ".local" / "bin" / "claude.exe",
                    Path(userprofile) / ".claude" / "local" / "claude.exe",
                ]
            )
        if local_appdata:
            candidates.append(Path(local_appdata) / "Programs" / "claude" / "claude.exe")
        for path in candidates:
            if path.is_file():
                return str(path)
        return shutil.which("claude.cmd") or shutil.which(candidate)

    return shutil.which(candidate)


def build_claude_env() -> dict[str, str]:
    """Build child env supporting isolated API profile vs official subscription login."""
    env = os.environ.copy()
    auth_mode = env.get("CLAUDE_AUTH_MODE", "api").strip().lower() or "api"
    if auth_mode == "subscription":
        sub_dir = env.get("CLAUDE_SUB_CONFIG_DIR", "").strip() or str(
            Path.home() / ".claude-sub"
        )
        env["CLAUDE_CONFIG_DIR"] = str(Path(sub_dir).expanduser())
        for key in list(env.keys()):
            if key in {
                "ANTHROPIC_BASE_URL",
                "ANTHROPIC_AUTH_TOKEN",
                "ANTHROPIC_API_KEY",
            } or (key.startswith("ANTHROPIC_") and "MODEL" in key):
                env.pop(key, None)
    elif auth_mode == "api":
        config_dir = env.get("CLAUDE_CONFIG_DIR", "").strip()
        if config_dir:
            env["CLAUDE_CONFIG_DIR"] = str(Path(config_dir).expanduser())
    else:
        raise ValueError(
            f"Unsupported CLAUDE_AUTH_MODE: {auth_mode!r} (expected 'api' or 'subscription')"
        )
    return env


# ─── CLI JSON output parsing ─────────────────────────────────────────────────


def parse_claude_json(raw_stdout: str) -> tuple[dict[str, Any] | None, str | None]:
    stripped = raw_stdout.strip()
    if not stripped:
        return None, "Claude CLI returned empty output"

    try:
        payload = json.loads(stripped)
    except json.JSONDecodeError:
        payload = None

    if isinstance(payload, dict):
        return payload, None
    if isinstance(payload, list):
        for item in reversed(payload):
            if isinstance(item, dict) and item.get("type") == "result":
                return item, None
        return None, "Claude CLI returned a JSON array without a 'result' event"

    saw_array_without_result = False
    for candidate in reversed(stripped.splitlines()):
        candidate = candidate.strip()
        if not candidate:
            continue
        try:
            line_payload = json.loads(candidate)
        except json.JSONDecodeError:
            continue
        if isinstance(line_payload, dict):
            if line_payload.get("type") not in {None, "result"}:
                continue
            if saw_array_without_result and line_payload.get("type") != "result":
                continue
            return line_payload, None
        if isinstance(line_payload, list):
            for item in reversed(line_payload):
                if isinstance(item, dict) and item.get("type") == "result":
                    return item, None
            saw_array_without_result = True

    if saw_array_without_result:
        return None, "Claude CLI returned a JSON array without a 'result' event"
    return None, "Claude CLI did not return JSON output"


def reported_model(payload: dict[str, Any]) -> tuple[str | None, str | None, list[str]]:
    usage = payload.get("modelUsage")
    models = sorted(usage) if isinstance(usage, dict) else []
    model = payload.get("model")
    if isinstance(model, str) and model:
        return model, "cli_result", models or [model]
    if len(models) == 1:
        return models[0], "cli_model_usage", models
    return None, None, models


# ─── job state helpers ───────────────────────────────────────────────────────


def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_suffix(path.suffix + ".tmp")
    temp_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    temp_path.replace(path)


def read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def job_state_path(job_id: str) -> Path:
    if not JOB_ID_RE.fullmatch(job_id):
        raise ValueError("jobId must match ^[0-9A-Za-z_-]{1,128}$")
    return JOBS_DIR / f"{job_id}.json"


def is_pid_alive(pid: int | None) -> bool:
    if not pid or pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        SYNCHRONIZE = 0x00100000
        handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
        if handle:
            kernel32.CloseHandle(handle)
            return True
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def serialize_job(job: dict[str, Any]) -> dict[str, Any]:
    result = job.get("result") or {}
    return {
        "jobId": job.get("jobId"),
        "status": job.get("status"),
        "done": job.get("status") in TERMINAL_JOB_STATES,
        "threadId": result.get("threadId"),
        "response": result.get("response"),
        "model": result.get("model"),
        "requestedModel": result.get("requestedModel"),
        "modelSource": result.get("modelSource"),
        "reportedModels": result.get("reportedModels"),
        "mode": result.get("mode") or (job.get("request") or {}).get("mode", "review"),
        "cwd": result.get("cwd") or (job.get("request") or {}).get("cwd"),
        "duration_ms": result.get("duration_ms"),
        "stop_reason": result.get("stop_reason"),
        "error": job.get("error"),
        "createdAt": job.get("createdAt"),
        "startedAt": job.get("startedAt"),
        "completedAt": job.get("completedAt"),
        "updatedAt": job.get("updatedAt"),
        "resumeHint": "Call review_status with this jobId until done=true.",
    }


# ─── command construction & execution ────────────────────────────────────────


def normalize_mode(mode: str | None) -> str:
    value = (mode or "review").strip().lower()
    if value not in MODES:
        raise ValueError(f"mode must be one of: {', '.join(MODES)}")
    return value


def _sanitize_edit_tools(tools: str | None) -> str:
    if tools is None or not tools.strip():
        return EDIT_ALLOWED_TOOLS_CSV
    requested = [t.strip() for t in tools.split(",") if t.strip()]
    invalid = [t for t in requested if t not in EDIT_ALLOWED_TOOLS]
    if invalid:
        raise ValueError(
            "mode='edit' only permits file tools "
            f"({EDIT_ALLOWED_TOOLS_CSV}); rejected: {', '.join(invalid)}"
        )
    return ",".join(requested)


def build_command(
    *,
    session_id: str | None = None,
    model: str | None = None,
    system: str | None = None,
    tools: str | None = None,
    mode: str = "review",
) -> list[str]:
    bin_path = find_claude_bin()
    if not bin_path:
        raise FileNotFoundError(f"Claude CLI not found: {CLAUDE_BIN}")

    selected_mode = normalize_mode(mode)

    if selected_mode == "edit":
        edit_tools = _sanitize_edit_tools(tools)
        cmd = [
            bin_path,
            "-p",
            "--output-format",
            "json",
            "--permission-mode",
            "acceptEdits",
            "--strict-mcp-config",
            "--mcp-config",
            '{"mcpServers":{}}',
            "--tools",
            edit_tools,
            "--allowedTools",
            edit_tools,
        ]
    else:
        cmd = [
            bin_path,
            "-p",
            "--output-format",
            "json",
            "--permission-mode",
            "plan",
            "--strict-mcp-config",
            "--mcp-config",
            '{"mcpServers":{}}',
        ]
        selected_tools = DEFAULT_TOOLS if tools is None else tools
        cmd.extend(["--tools", selected_tools])

    if session_id:
        cmd.extend(["--resume", session_id])

    selected_model = model or DEFAULT_MODEL
    if selected_model:
        cmd.extend(["--model", selected_model])

    selected_system = system or DEFAULT_SYSTEM
    if selected_system:
        cmd.extend(["--system-prompt", selected_system])

    return cmd


def resolve_cwd(cwd: str | None) -> str:
    if cwd is not None and (not isinstance(cwd, str) or not cwd.strip()):
        raise ValueError("cwd must be a nonempty directory path")
    path = Path(cwd or os.getcwd()).expanduser().resolve()
    if not path.is_dir():
        raise ValueError(f"cwd must be an existing directory: {path}")
    return str(path)


def run_claude_review(
    prompt: str,
    *,
    session_id: str | None = None,
    model: str | None = None,
    system: str | None = None,
    tools: str | None = None,
    cwd: str | None = None,
    mode: str | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(prompt, str) or not prompt.strip():
        return None, "prompt must be a nonempty string"
    try:
        working_dir = resolve_cwd(cwd)
        selected_mode = normalize_mode(mode)
        child_env = build_claude_env()
        cmd = build_command(
            session_id=session_id,
            model=model,
            system=system,
            tools=tools,
            mode=selected_mode,
        )
    except (OSError, ValueError) as exc:
        return None, str(exc)

    debug_log(f"RUN mode={selected_mode} {' '.join(cmd)}")
    try:
        result = subprocess.run(
            cmd,
            input=prompt,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=working_dir,
            env=child_env,
            timeout=DEFAULT_TIMEOUT_SEC,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, f"Claude execution timed out after {DEFAULT_TIMEOUT_SEC} seconds"
    except OSError as exc:
        return None, f"Failed to launch Claude CLI: {exc}"

    payload, parse_error = parse_claude_json(result.stdout or "")
    if parse_error:
        stderr = (result.stderr or "").strip()
        message = parse_error if not stderr else f"{parse_error}. stderr: {stderr}"
        return None, message

    if payload is None:
        return None, "Failed to parse Claude CLI output"

    subtype = payload.get("subtype", "")
    if result.returncode != 0 or payload.get("is_error") or str(subtype).startswith("error"):
        errors_list = payload.get("errors")
        if isinstance(errors_list, list) and errors_list:
            errors_text = "; ".join(str(e) for e in errors_list)
        elif isinstance(errors_list, str):
            errors_text = errors_list
        else:
            errors_text = ""
        message = str(
            payload.get("result")
            or payload.get("error")
            or errors_text
            or (result.stderr or "").strip()
            or "Claude execution failed"
        )
        return None, message

    if payload.get("type") not in {None, "result"}:
        return None, "Claude CLI did not return a terminal result event"
    response_text = payload.get("result")
    if not isinstance(response_text, str) or not response_text.strip():
        return None, "Claude CLI returned an empty response"
    if payload.get("stop_reason") in {"max_tokens", "tool_use", "pause_turn"}:
        return None, f"Claude execution did not finish: stop_reason={payload['stop_reason']}"

    thread_id = payload.get("session_id")
    model_name, model_source, reported_models = reported_model(payload)
    return {
        "threadId": thread_id,
        "response": response_text.strip(),
        "model": model_name,
        "requestedModel": model or DEFAULT_MODEL or None,
        "modelSource": model_source,
        "reportedModels": reported_models,
        "mode": selected_mode,
        "cwd": working_dir,
        "duration_ms": payload.get("duration_ms"),
        "stop_reason": payload.get("stop_reason"),
    }, None


def start_async_review(
    prompt: str,
    *,
    session_id: str | None = None,
    model: str | None = None,
    system: str | None = None,
    tools: str | None = None,
    cwd: str | None = None,
    mode: str | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(prompt, str) or not prompt.strip():
        return None, "prompt must be a nonempty string"
    try:
        working_dir = resolve_cwd(cwd)
        selected_mode = normalize_mode(mode)
        if selected_mode == "edit":
            _sanitize_edit_tools(tools)
    except (OSError, ValueError) as exc:
        return None, str(exc)

    job_id = uuid.uuid4().hex
    created_at = utc_now()
    job = {
        "jobId": job_id,
        "status": "queued",
        "createdAt": created_at,
        "startedAt": None,
        "completedAt": None,
        "updatedAt": created_at,
        "error": None,
        "result": None,
        "workerPid": None,
        "request": {
            "prompt": prompt,
            "threadId": session_id,
            "model": model,
            "system": system,
            "tools": tools,
            "cwd": working_dir,
            "mode": selected_mode,
        },
    }

    job_path = job_state_path(job_id)
    write_json(job_path, job)

    worker_out_path = JOBS_DIR / f"{job_id}.worker.out.log"
    worker_err_path = JOBS_DIR / f"{job_id}.worker.err.log"
    stdout_fh = None
    stderr_fh = None
    try:
        stdout_fh = open(worker_out_path, "w", encoding="utf-8")
        stderr_fh = open(worker_err_path, "w", encoding="utf-8")
        popen_kwargs: dict[str, Any] = {
            "stdin": subprocess.DEVNULL,
            "stdout": stdout_fh,
            "stderr": stderr_fh,
            "cwd": os.getcwd(),
        }
        if sys.platform == "win32":
            popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            popen_kwargs["close_fds"] = True
            popen_kwargs["start_new_session"] = True

        worker = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--run-job", job_id],
            **popen_kwargs,
        )
    except OSError as exc:
        job["status"] = "failed"
        job["completedAt"] = utc_now()
        job["updatedAt"] = job["completedAt"]
        job["error"] = f"Failed to launch background worker: {exc}"
        write_json(job_path, job)
        return None, job["error"]
    finally:
        if stdout_fh:
            stdout_fh.close()
        if stderr_fh:
            stderr_fh.close()

    job["workerPid"] = worker.pid
    job["updatedAt"] = utc_now()
    write_json(job_path, job)
    debug_log(f"JOB_START job_id={job_id} worker_pid={worker.pid}")
    return serialize_job(job), None


def get_review_status(
    job_id: str, *, wait_seconds: int = 0
) -> tuple[dict[str, Any] | None, str | None]:
    try:
        job_path = job_state_path(job_id)
    except ValueError as exc:
        return None, str(exc)
    if not job_path.exists():
        return None, f"Unknown jobId: {job_id}"

    deadline = time.monotonic() + max(wait_seconds, 0)
    while True:
        job = read_json(job_path)
        if job.get("status") in {"queued", "running"} and not is_pid_alive(
            job.get("workerPid")
        ):
            job["status"] = "failed"
            job["error"] = "Background worker exited before writing a final result"
            job["completedAt"] = utc_now()
            job["updatedAt"] = job["completedAt"]
            write_json(job_path, job)
        if job.get("status") in TERMINAL_JOB_STATES:
            return serialize_job(job), None
        if time.monotonic() >= deadline:
            return serialize_job(job), None
        time.sleep(min(0.5, max(deadline - time.monotonic(), 0.0)))


def run_async_job(job_id: str) -> int:
    job_path = job_state_path(job_id)
    if not job_path.exists():
        debug_log(f"JOB_MISSING job_id={job_id}")
        return 1

    job = read_json(job_path)
    job["status"] = "running"
    job["startedAt"] = utc_now()
    job["updatedAt"] = job["startedAt"]
    job["workerPid"] = os.getpid()
    write_json(job_path, job)
    debug_log(f"JOB_RUNNING job_id={job_id} worker_pid={os.getpid()}")

    request = job.get("request") or {}
    try:
        payload, error = run_claude_review(
            str(request.get("prompt", "")),
            session_id=request.get("threadId"),
            model=request.get("model"),
            system=request.get("system"),
            tools=request.get("tools"),
            cwd=request.get("cwd"),
            mode=request.get("mode", "review"),
        )
    except Exception as exc:
        payload = None
        error = f"Background worker crashed: {exc}"
        debug_log(traceback.format_exc())

    finished_at = utc_now()
    job = read_json(job_path)
    job["updatedAt"] = finished_at
    job["completedAt"] = finished_at
    if error:
        job["status"] = "failed"
        job["error"] = error
        job["result"] = None
        debug_log(f"JOB_FAILED job_id={job_id} error={error}")
        write_json(job_path, job)
        return 1

    job["status"] = "completed"
    job["error"] = None
    job["result"] = payload
    debug_log(
        f"JOB_COMPLETED job_id={job_id} thread_id={(payload or {}).get('threadId')}"
    )
    write_json(job_path, job)
    return 0


# ─── MCP surface ─────────────────────────────────────────────────────────────


def tool_success(request_id: Any, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "result": {
            "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
        },
    }


def tool_error(request_id: Any, message: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "result": {
            "content": [
                {"type": "text", "text": json.dumps({"error": message}, ensure_ascii=False)}
            ],
            "isError": True,
        },
    }


_COMMON_PROPS: dict[str, Any] = {
    "prompt": {"type": "string", "description": "Prompt to send to Claude CLI"},
    "cwd": {
        "type": "string",
        "description": "Working directory; defaults to the MCP server directory. Repeat on replies.",
    },
    "system": {"type": "string", "description": "Optional system prompt"},
    "model": {"type": "string", "description": "Optional Claude model override"},
    "mode": {
        "type": "string",
        "enum": list(MODES),
        "default": "review",
        "description": (
            "'review' (default, read-only --permission-mode plan) or 'edit' "
            "(explicit opt-in for frontend fallback, restricted to Read,Edit,Write,Grep,Glob)."
        ),
    },
    "tools": {
        "type": "string",
        "description": (
            "Optional Claude tools override. In mode='review', empty string disables tools; "
            "in mode='edit', must be a subset of Read,Edit,Write,Grep,Glob."
        ),
    },
}

_REPLY_PROPS: dict[str, Any] = {
    "threadId": {
        "type": "string",
        "description": "Claude session id from a previous call",
    },
    "thread_id": {"type": "string", "description": "Alias of threadId"},
    **_COMMON_PROPS,
}

TOOLS = [
    {
        "name": "review",
        "description": (
            "Run a fresh Claude Code CLI turn and return JSON with threadId and response. "
            "Defaults to read-only mode='review'; pass mode='edit' only for explicit frontend edit fallback."
        ),
        "inputSchema": {
            "type": "object",
            "properties": _COMMON_PROPS,
            "required": ["prompt"],
        },
    },
    {
        "name": "review_reply",
        "description": "Continue a previous Claude Code session using threadId/session_id.",
        "inputSchema": {
            "type": "object",
            "properties": _REPLY_PROPS,
            "required": ["prompt"],
        },
    },
    {
        "name": "review_start",
        "description": "Start a background Claude Code job and return a resumable jobId immediately.",
        "inputSchema": {
            "type": "object",
            "properties": _COMMON_PROPS,
            "required": ["prompt"],
        },
    },
    {
        "name": "review_reply_start",
        "description": "Start a background follow-up job in an existing Claude thread and return a resumable jobId immediately.",
        "inputSchema": {
            "type": "object",
            "properties": _REPLY_PROPS,
            "required": ["prompt"],
        },
    },
    {
        "name": "review_status",
        "description": "Check whether a background job has finished and fetch the final result when available.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "jobId": {"type": "string", "description": "Background job id"},
                "job_id": {"type": "string", "description": "Alias of jobId"},
                "waitSeconds": {
                    "type": "integer",
                    "description": "Optional bounded wait before returning status",
                },
            },
            "required": ["jobId"],
        },
    },
]


def handle_request(request: dict[str, Any]) -> dict[str, Any] | None:
    request_id = request.get("id")
    method = request.get("method", "")
    params = request.get("params", {}) or {}
    debug_log(f"REQUEST id={request_id!r} method={method}")

    if request_id is None:
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": params.get("protocolVersion") or "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": request_id, "result": {}}
    if method == "resources/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"resources": []}}
    if method == "resources/templates/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"resourceTemplates": []}}
    if method in {"notifications/initialized", "initialized"}:
        return {"jsonrpc": "2.0", "id": request_id, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"tools": TOOLS}}

    if method == "tools/call":
        name = params.get("name", "")
        args = params.get("arguments", {}) or {}

        if name == "review":
            payload, error = run_claude_review(
                str(args.get("prompt", "")),
                model=args.get("model"),
                system=args.get("system"),
                tools=args.get("tools"),
                cwd=args.get("cwd"),
                mode=args.get("mode"),
            )
            return (
                tool_error(request_id, error)
                if error
                else tool_success(request_id, payload or {})
            )

        if name == "review_reply":
            thread_id = args.get("threadId") or args.get("thread_id")
            if not thread_id:
                return tool_error(request_id, "threadId or thread_id is required")
            payload, error = run_claude_review(
                str(args.get("prompt", "")),
                session_id=str(thread_id),
                model=args.get("model"),
                system=args.get("system"),
                tools=args.get("tools"),
                cwd=args.get("cwd"),
                mode=args.get("mode"),
            )
            return (
                tool_error(request_id, error)
                if error
                else tool_success(request_id, payload or {})
            )

        if name == "review_start":
            payload, error = start_async_review(
                str(args.get("prompt", "")),
                model=args.get("model"),
                system=args.get("system"),
                tools=args.get("tools"),
                cwd=args.get("cwd"),
                mode=args.get("mode"),
            )
            return (
                tool_error(request_id, error)
                if error
                else tool_success(request_id, payload or {})
            )

        if name == "review_reply_start":
            thread_id = args.get("threadId") or args.get("thread_id")
            if not thread_id:
                return tool_error(request_id, "threadId or thread_id is required")
            payload, error = start_async_review(
                str(args.get("prompt", "")),
                session_id=str(thread_id),
                model=args.get("model"),
                system=args.get("system"),
                tools=args.get("tools"),
                cwd=args.get("cwd"),
                mode=args.get("mode"),
            )
            return (
                tool_error(request_id, error)
                if error
                else tool_success(request_id, payload or {})
            )

        if name == "review_status":
            job_id = args.get("jobId") or args.get("job_id")
            if not job_id:
                return tool_error(request_id, "jobId or job_id is required")
            wait_seconds_raw = args.get("waitSeconds", 0)
            try:
                wait_seconds = int(wait_seconds_raw)
            except (TypeError, ValueError):
                return tool_error(request_id, "waitSeconds must be an integer")
            payload, error = get_review_status(
                str(job_id), wait_seconds=max(wait_seconds, 0)
            )
            return (
                tool_error(request_id, error)
                if error
                else tool_success(request_id, payload or {})
            )

        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {"code": -32601, "message": f"Unknown tool: {name}"},
        }

    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": -32601, "message": f"Unknown method: {method}"},
    }


def main() -> None:
    _configure_stdio_for_mcp()

    if len(sys.argv) == 3 and sys.argv[1] == "--run-job":
        raise SystemExit(run_async_job(sys.argv[2]))

    debug_log(f"=== {SERVER_NAME} starting (bin={find_claude_bin()}) ===")
    while True:
        try:
            request = read_message()
            if request is None:
                debug_log("EOF")
                break
            if not request:
                continue
            response = handle_request(request)
            if response is not None:
                send_response(response)
        except Exception:
            debug_log(traceback.format_exc())
            break


if __name__ == "__main__":
    main()
