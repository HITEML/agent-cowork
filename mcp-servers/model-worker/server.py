#!/usr/bin/env python3
"""model-worker: Pure-stdlib file-authoring MCP server for technical writing & docs.

Supports `antigravity` (default model `gemini-4-neon-high`, default agent
`cowork-writer`), `gemini-api` (stdlib urllib REST backend with optional
`MODEL_WORKER_GEMINI_API_FALLBACK=1` auto-fallback), and `claude-code`
(file-only tools, no shell or inherited MCPs). Enforces `MODEL_WORKER_ALLOWED_ROOTS`.
"""

from __future__ import annotations

import importlib.util
import json
import math
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, BinaryIO

SERVER_NAME = "model-worker"
SERVER_VERSION = "1.0.0"
STATE_DIR = (
    Path(
        os.environ.get(
            "MODEL_WORKER_STATE_DIR",
            str(Path.home() / ".cowork" / "state" / SERVER_NAME),
        )
    )
    .expanduser()
    .resolve()
)
BACKENDS = {"antigravity", "gemini-api", "claude-code"}
EFFORTS = {
    "antigravity": {"low", "medium", "high", "xhigh", "max"},
    "gemini-api": {"low", "medium", "high", "xhigh", "max"},
    "claude-code": {"low", "medium", "high", "max"},
}
DEFAULT_EFFORT = {
    "antigravity": "high",
    "gemini-api": "high",
    "claude-code": "high",
}
DEFAULT_AGY_MODEL = "gemini-4-neon-high"
DEFAULT_AGY_AGENT = "cowork-writer"
DEFAULT_GEMINI_API_MODEL = "gemini-2.5-pro"
AGENT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

_stdout_lock = threading.Lock()
_helpers: dict[str, Any] = {}
_mcp_stdout: BinaryIO
_mcp_stdin: BinaryIO
_framing_mode = "ndjson"


# ─── UTF-8 binary stdio framing (Windows GBK/CRLF safe) ──────────────────────


def _configure_stdio_for_mcp() -> None:
    global _mcp_stdout, _mcp_stdin
    _mcp_stdout = os.fdopen(sys.stdout.fileno(), "wb", buffering=0)
    _mcp_stdin = os.fdopen(sys.stdin.fileno(), "rb", buffering=0)


def send_message(message: dict[str, Any]) -> None:
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    with _stdout_lock:
        if _framing_mode == "lsp":
            header = f"Content-Length: {len(payload)}\r\n\r\n".encode("ascii")
            _mcp_stdout.write(header + payload)
        else:
            _mcp_stdout.write(payload + b"\n")
        _mcp_stdout.flush()


def read_message() -> dict[str, Any] | None:
    global _framing_mode

    line = _mcp_stdin.readline()
    if not line:
        return None
    text = line.decode("utf-8", errors="replace").strip()
    if not text:
        return {}

    if text.lower().startswith("content-length:"):
        _framing_mode = "lsp"
        try:
            content_length = int(text.split(":", 1)[1].strip())
        except ValueError:
            return {}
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

    _framing_mode = "ndjson"
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


# ─── CLI resolution & sibling parser reuse ───────────────────────────────────


def _resolve_cli_bin(env_var: str, default_name: str) -> str:
    explicit = os.environ.get(env_var, "").strip()
    if explicit:
        if Path(explicit).is_file():
            return explicit
        return shutil.which(explicit) or explicit

    if sys.platform == "win32":
        exe = shutil.which(f"{default_name}.exe")
        if exe:
            return exe
        if default_name == "agy":
            local_appdata = os.environ.get("LOCALAPPDATA")
            if local_appdata:
                candidate = Path(local_appdata) / "agy" / "bin" / "agy.exe"
                if candidate.is_file():
                    return str(candidate)
        elif default_name == "claude":
            appdata = os.environ.get("APPDATA")
            if appdata:
                candidate = (
                    Path(appdata)
                    / "npm"
                    / "node_modules"
                    / "@anthropic-ai"
                    / "claude-code"
                    / "bin"
                    / "claude.exe"
                )
                if candidate.is_file():
                    return str(candidate)
        return shutil.which(f"{default_name}.cmd") or shutil.which(default_name) or default_name

    return shutil.which(default_name) or default_name


def helper(name: str) -> Any:
    """Reuse parsers from sibling MCP server modules without touching their stdio."""
    if name not in _helpers:
        path = Path(__file__).resolve().parent.parent / name / "server.py"
        spec = importlib.util.spec_from_file_location(
            "model_worker_" + name.replace("-", "_"), path
        )
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load sibling parser: {name}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _helpers[name] = module
    return _helpers[name]


def error_response(request_id: Any, message: str, code: int = -32602) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


# ─── allowlist & options validation ──────────────────────────────────────────


def validate_cwd(value: Any) -> str:
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValueError("cwd must be an absolute existing directory")
    cwd = Path(value).resolve()
    if not cwd.is_dir():
        raise ValueError("cwd must be an absolute existing directory")
    try:
        roots = json.loads(os.environ.get("MODEL_WORKER_ALLOWED_ROOTS", "[]"))
    except ValueError:
        raise ValueError(
            "MODEL_WORKER_ALLOWED_ROOTS must be a JSON array of absolute directories"
        ) from None
    if (
        not isinstance(roots, list)
        or not roots
        or any(
            not isinstance(p, str) or not Path(p).is_absolute() or not Path(p).is_dir()
            for p in roots
        )
    ):
        raise ValueError(
            "MODEL_WORKER_ALLOWED_ROOTS must contain existing absolute directories"
        )
    if not any(cwd.is_relative_to(Path(root).resolve()) for root in roots):
        raise ValueError("cwd is outside MODEL_WORKER_ALLOWED_ROOTS")
    if cwd.is_relative_to(STATE_DIR) or STATE_DIR.is_relative_to(cwd):
        raise ValueError("worker state must not overlap cwd")
    return str(cwd)


def normalize_options(args: dict[str, Any]) -> dict[str, Any]:
    allowed = {"prompt", "cwd", "backend", "model", "effort", "timeout_sec", "agent"}
    if set(args) - allowed:
        raise ValueError("unsupported worker arguments")
    backend = args.get("backend", "antigravity")
    model = args.get("model")
    if not isinstance(backend, str) or backend not in BACKENDS:
        raise ValueError("backend must be antigravity, gemini-api, or claude-code")
    if model is None or (isinstance(model, str) and not model.strip()):
        if backend == "antigravity":
            model = os.environ.get(
                "MODEL_WORKER_DEFAULT_AGY_MODEL", DEFAULT_AGY_MODEL
            ).strip()
        elif backend == "gemini-api":
            model = os.environ.get(
                "MODEL_WORKER_DEFAULT_GEMINI_API_MODEL", DEFAULT_GEMINI_API_MODEL
            ).strip()
    if not isinstance(model, str) or not model.strip():
        raise ValueError("model must be a nonempty string")
    effort = args.get("effort", DEFAULT_EFFORT[backend])
    if not isinstance(effort, str) or effort not in EFFORTS[backend]:
        raise ValueError("unsupported effort for " + backend)
    timeout = args.get("timeout_sec", 3600)
    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not math.isfinite(timeout)
        or timeout <= 0
    ):
        raise ValueError("timeout_sec must be a positive finite number")
    default_agent = (
        os.environ.get("MODEL_WORKER_AGY_AGENT")
        or os.environ.get("AGY_AGENT")
        or DEFAULT_AGY_AGENT
    ).strip() or DEFAULT_AGY_AGENT
    agent = args.get("agent", default_agent)
    if not isinstance(agent, str) or not AGENT_NAME_RE.fullmatch(agent.strip()):
        raise ValueError("agent must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
    return {
        "backend": backend,
        "model": model,
        "effort": effort,
        "agent": agent.strip(),
        "cwd": validate_cwd(args.get("cwd")),
        "timeout_sec": timeout,
    }


def thread_file(thread_id: Any) -> Path:
    try:
        if not isinstance(thread_id, str) or str(uuid.UUID(thread_id)) != thread_id:
            raise ValueError
    except (ValueError, AttributeError):
        raise ValueError("threadId must be a canonical UUID") from None
    return STATE_DIR / "threads" / (thread_id + ".json")


def remember_thread(thread_id: str, options: dict[str, Any]) -> None:
    path = thread_file(thread_id)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="thread-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(options, stream, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def recall_thread(thread_id: Any) -> dict[str, Any]:
    path = thread_file(thread_id)
    if path.is_symlink():
        raise ValueError("invalid saved worker settings")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError("unknown worker thread; start with worker") from None
    if not isinstance(data, dict):
        raise ValueError("invalid saved worker settings")
    return normalize_options(data)


def claude_environment() -> dict[str, str]:
    """Load only provider authentication at child-exec time, never into state."""
    env = os.environ.copy()
    explicit = os.environ.get("MODEL_WORKER_CLAUDE_SETTINGS")
    path = (
        Path(explicit).expanduser()
        if explicit
        else Path.home() / ".claude" / "settings.json"
    )
    if not path.is_file() and not explicit:
        return env
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
        provider = settings.get("env", {})
        if not isinstance(provider, dict):
            raise TypeError
        for key in (
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_CUSTOM_HEADERS",
        ):
            if key in provider:
                if not isinstance(provider[key], str):
                    raise ValueError
                env[key] = provider[key]
    except (OSError, ValueError, TypeError, AttributeError):
        raise ValueError("could not load Claude provider settings") from None
    return env


def build_argv(
    opts: dict[str, Any], log_path: Path, thread_id: str | None
) -> list[str]:
    backend = opts["backend"]
    if backend == "antigravity":
        argv = [
            _resolve_cli_bin("AGY_BIN", "agy"),
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--model",
            opts["model"],
            "--agent",
            opts["agent"],
            "--sandbox",
            "--mode",
            "accept-edits",
            "--disable-slash-commands",
            "--print-timeout",
            f"{opts['timeout_sec']:g}s",
            "--log-file",
            str(log_path),
        ]
        if thread_id:
            argv += ["--conversation", thread_id]
        effort_flag = "--effort"
    else:
        argv = [
            _resolve_cli_bin("CLAUDE_BIN", "claude"),
            "-p",
            "--output-format",
            "json",
            "--restricted",
            "--bare",
            "--disable-slash-commands",
            "--setting-sources",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            '{"mcpServers":{}}',
            "--permission-mode",
            "acceptEdits",
            "--tools",
            "Read,Glob,Grep,Edit,Write",
            "--allowedTools",
            "Read,Glob,Grep,Edit,Write",
            "--model",
            opts["model"],
            "--resume" if thread_id else "--session-id",
            thread_id or str(uuid.uuid4()),
        ]
        effort_flag = "--effort"
    if opts["effort"] is not None:
        argv += [effort_flag, opts["effort"]]
    return argv


# ─── Gemini REST API backend (stdlib urllib only) ────────────────────────────


def _gemini_api_history_file(thread_id: str) -> Path:
    base = thread_file(thread_id)
    return base.with_name(thread_id + ".history.json")


def _load_gemini_api_history(thread_id: str) -> list[dict[str, Any]]:
    path = _gemini_api_history_file(thread_id)
    if not path.is_file() or path.is_symlink():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save_gemini_api_history(thread_id: str, history: list[dict[str, Any]]) -> None:
    path = _gemini_api_history_file(thread_id)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="history-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(history, stream, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _load_worker_system_instruction() -> str:
    agent_md = (
        Path(__file__).resolve().parent.parent.parent / "agents" / "cowork-writer.md"
    )
    try:
        text = agent_md.read_text(encoding="utf-8")
        if text.startswith("---"):
            parts = text.split("---", 2)
            if len(parts) == 3:
                return parts[2].strip()
        return text.strip()
    except OSError:
        return (
            "Write clear, accurate technical documentation strictly grounded in the "
            "supplied code, design specs, and facts. Do not invent APIs or metrics."
        )


def execute_gemini_api(
    prompt: str, opts: dict[str, Any], thread_id: str | None
) -> dict[str, Any]:
    """Call Google Gemini generateContent REST API using stdlib urllib only."""
    outcome: dict[str, Any] = {
        "threadId": thread_id,
        "content": "",
        "model": opts["model"],
        "modelSource": "gemini_api_requested",
        "effort": opts["effort"],
        "effortSource": "requested",
        "status": None,
        "error": None,
        "executionMode": "api_text_only",
    }
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        outcome["error"] = "GEMINI_API_KEY is required for backend='gemini-api'"
        return outcome

    base_url = (
        os.environ.get(
            "GEMINI_API_BASE_URL", "https://generativelanguage.googleapis.com"
        )
        .strip()
        .rstrip("/")
    )
    model_id = urllib.parse.quote(opts["model"], safe="")
    url = f"{base_url}/v1beta/models/{model_id}:generateContent"

    active_id = thread_id or str(uuid.uuid4())
    history = _load_gemini_api_history(active_id) if thread_id else []
    contents = history + [{"role": "user", "parts": [{"text": prompt}]}]
    payload: dict[str, Any] = {
        "contents": contents,
        "systemInstruction": {"parts": [{"text": _load_worker_system_instruction()}]},
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    def _redact(text: str) -> str:
        return text.replace(api_key, "[redacted]") if api_key else text

    try:
        with urllib.request.urlopen(req, timeout=opts["timeout_sec"]) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="replace")[-1000:]
        except OSError:
            pass
        detail = _redact(err_body.strip())
        outcome["error"] = f"Gemini API HTTP {exc.code}" + (
            f": {detail}" if detail else ""
        )
        return outcome
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        outcome["error"] = f"Gemini API request failed: {_redact(str(exc))}"
        return outcome

    try:
        data = json.loads(raw)
    except ValueError:
        outcome["error"] = "Gemini API returned invalid JSON"
        return outcome

    candidates = data.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        outcome["error"] = "Gemini API returned no candidates"
        return outcome
    first = candidates[0] if isinstance(candidates[0], dict) else {}
    parts = ((first.get("content") or {}).get("parts")) or []
    text_chunks = [
        p.get("text", "")
        for p in parts
        if isinstance(p, dict) and isinstance(p.get("text"), str)
    ]
    text = "".join(text_chunks).strip()
    if not text:
        outcome["error"] = "Gemini API returned an empty response"
        return outcome

    model_version = data.get("modelVersion")
    if isinstance(model_version, str) and model_version.strip():
        outcome["model"] = model_version.strip()
        outcome["modelSource"] = "gemini_api_response"
    outcome["threadId"] = active_id
    outcome["content"] = text
    outcome["status"] = first.get("finishReason") or "STOP"
    updated_history = contents + [{"role": "model", "parts": [{"text": text}]}]
    _save_gemini_api_history(active_id, updated_history)
    remember_thread(active_id, opts)
    return outcome


# ─── native CLI execution & parsing ──────────────────────────────────────────


def execute(
    argv: list[str],
    opts: dict[str, Any],
    prompt_path: Path,
    request_id: Any,
    token: Any,
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
) -> tuple[str, int | None, str | None, str]:
    env = (
        claude_environment() if opts["backend"] == "claude-code" else os.environ.copy()
    )
    try:
        with prompt_path.open("rb") as stream:
            proc = subprocess.Popen(
                argv,
                cwd=opts["cwd"],
                env=env,
                stdin=stream,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=(os.name == "posix"),
            )
    except OSError as exc:
        return "", None, "could not start " + opts["backend"] + " CLI: " + str(exc), ""

    output: list[bytes] = []
    diagnostics: list[bytes] = []

    def collect() -> None:
        stdout, stderr = proc.communicate()
        output.append(stdout)
        diagnostics.append(stderr)

    collector = threading.Thread(target=collect, daemon=True)
    collector.start()
    started, last_progress, count = time.monotonic(), time.monotonic(), 0
    failure, stopped_at = None, None
    while collector.is_alive():
        try:
            msg = inbox.get(timeout=0.05)
        except queue.Empty:
            msg = {}
        method = msg.get("method")
        if method == "ping" and msg.get("id") is not None:
            send_message({"jsonrpc": "2.0", "id": msg["id"], "result": {}})
        elif (
            method == "notifications/cancelled"
            and msg.get("params", {}).get("requestId") == request_id
        ):
            failure = failure or "cancelled by client; no automatic retry"
        elif msg.get("__eof__"):
            failure = failure or "MCP client disconnected; no automatic retry"
            deferred.append(msg)
        elif msg:
            deferred.append(msg)
        now = time.monotonic()
        if now - started >= opts["timeout_sec"]:
            failure = (
                failure
                or f"{opts['backend']} timed out after {opts['timeout_sec']:g}s; no automatic retry"
            )
        if failure:
            try:
                force = stopped_at is not None and now - stopped_at >= 2
                if os.name == "posix":
                    os.killpg(proc.pid, signal.SIGKILL if force else signal.SIGTERM)
                elif force:
                    proc.kill()
                else:
                    proc.terminate()
                stopped_at = stopped_at or now
            except OSError:
                pass
        if token is not None and now - last_progress >= 15:
            count += 1
            send_message(
                {
                    "jsonrpc": "2.0",
                    "method": "notifications/progress",
                    "params": {
                        "progressToken": token,
                        "progress": count,
                        "message": f"working ({int(now - started)}s)",
                    },
                }
            )
            last_progress = now
    collector.join()
    stderr_tail = (
        diagnostics[0].decode("utf-8", errors="replace")[-2000:] if diagnostics else ""
    )
    for key, value in env.items():
        if value and any(
            secret in key for secret in ("API_KEY", "AUTH_TOKEN", "CUSTOM_HEADERS")
        ):
            stderr_tail = stderr_tail.replace(value, "[redacted]")
    if diagnostics and any(
        marker in diagnostics[0].lower()
        for marker in (b"unknown tool", b"unrecognized tool")
    ):
        failure = (
            failure
            or "CLI reported an unknown tool; file-only configuration was not accepted"
        )
    return (
        (output[0].decode("utf-8", errors="replace") if output else ""),
        proc.returncode,
        failure,
        stderr_tail,
    )


def parse_outcome(backend: str, raw: str, log_path: Path) -> dict[str, Any]:
    outcome: dict[str, Any] = {
        "threadId": None,
        "content": "",
        "model": None,
        "modelSource": None,
        "effort": None,
        "effortSource": None,
        "status": None,
        "error": None,
    }
    if backend == "claude-code":
        parser = helper("claude-review")
        result, error = parser.parse_claude_json(raw)
        if error or not result:
            outcome["error"] = error or "missing terminal result"
            return outcome
        outcome.update(
            threadId=result.get("session_id"),
            content=result.get("result"),
            status=result.get("stop_reason"),
        )
        outcome["model"], outcome["modelSource"], outcome["reportedModels"] = (
            parser.reported_model(result)
        )
        if "permission_denials" in result:
            outcome["permissionDenials"] = result["permission_denials"]
        if (
            result.get("type") != "result"
            or result.get("is_error")
            or result.get("subtype") != "success"
            or outcome["status"] != "end_turn"
        ):
            outcome["error"] = "Claude CLI did not complete a successful end_turn"
    else:
        completed, failed, seen_id = False, False, None
        for line in raw.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            kind = event.get("event")
            native: str | None = None
            if kind == "init":
                native = event.get("conversation_id")
                outcome["model"] = (event.get("init") or {}).get("model")
                outcome["modelSource"] = "cli_init" if outcome["model"] else None
            elif kind == "result":
                result = event.get("result") or {}
                native = result.get("conversation_id")
                outcome.update(
                    content=result.get("response"), status=result.get("status")
                )
                completed = (
                    bool(native)
                    and outcome["status"] == "SUCCESS"
                    and not result.get("error")
                )
                failed = failed or not completed
            elif kind == "error":
                failed = True
            if native:
                failed = failed or (seen_id is not None and native != seen_id)
                seen_id = native
                outcome["threadId"] = native
        outcome["selectedModelLabel"], outcome["effort"] = helper(
            "antigravity-exec"
        ).selected_variant(log_path)
        if outcome["effort"]:
            outcome["effortSource"] = "cli_selected_model_variant"
        if failed or not completed:
            outcome["error"] = (
                backend + " CLI did not complete a successful terminal result"
            )
    if not isinstance(outcome["content"], str) or not outcome["content"].strip():
        outcome["error"] = outcome["error"] or "CLI returned an empty final response"
    return outcome


# ─── MCP surface ─────────────────────────────────────────────────────────────

TOOLS = [
    {
        "name": "worker",
        "description": (
            "Start a bounded file-authoring session (default backend='antigravity', "
            "model='gemini-4-neon-high', agent='cowork-writer'). No shell or inherited "
            "MCP tools. Enforces MODEL_WORKER_ALLOWED_ROOTS. Supports gemini-api fallback."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "prompt": {"type": "string"},
                "cwd": {"type": "string"},
                "backend": {
                    "type": "string",
                    "enum": sorted(BACKENDS),
                    "default": "antigravity",
                },
                "model": {
                    "type": "string",
                    "description": "Optional for antigravity (defaults to MODEL_WORKER_DEFAULT_AGY_MODEL) and gemini-api; required for claude-code.",
                },
                "effort": {"type": "string"},
                "agent": {
                    "type": "string",
                    "description": "Antigravity agent persona name (default: cowork-writer).",
                },
                "timeout_sec": {"type": "number", "exclusiveMinimum": 0},
            },
            "required": ["prompt", "cwd"],
        },
    },
    {
        "name": "worker_reply",
        "description": "Continue a bridge-created worker session by threadId, preserving backend, model, effort, agent, and cwd.",
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "threadId": {"type": "string"},
                "prompt": {"type": "string"},
            },
            "required": ["threadId", "prompt"],
        },
    },
]


def handle_call(
    request: dict[str, Any],
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
) -> dict[str, Any]:
    request_id = request.get("id")
    params = request.get("params") or {}
    args = params.get("arguments") or {}
    try:
        if (
            not isinstance(args, dict)
            or not isinstance(args.get("prompt"), str)
            or not args["prompt"].strip()
        ):
            raise ValueError("prompt must be a nonempty string")
        if params.get("name") == "worker":
            opts, thread_id = normalize_options(args), None
        elif params.get("name") == "worker_reply":
            if set(args) != {"prompt", "threadId"}:
                raise ValueError("worker_reply accepts only threadId and prompt")
            thread_id = args["threadId"]
            opts = recall_thread(thread_id)
        else:
            return error_response(request_id, "unknown tool", -32601)

        STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        if opts["backend"] == "gemini-api":
            outcome = execute_gemini_api(args["prompt"], opts, thread_id)
            code: int | None = 0 if not outcome["error"] else 1
            returned_id = outcome["threadId"]
        else:
            with tempfile.TemporaryDirectory(prefix="call-", dir=STATE_DIR) as temporary:
                prompt_path = Path(temporary) / "prompt"
                log_path = Path(temporary) / "cli.log"
                prompt = args["prompt"]
                if opts["backend"] == "antigravity":
                    prompt = (
                        json.dumps(
                            {"event": "user", "message": {"content": prompt}},
                            ensure_ascii=False,
                        )
                        + "\n"
                    )
                prompt_path.write_text(prompt, encoding="utf-8")
                prompt_path.chmod(0o600)
                argv = build_argv(opts, log_path, thread_id)
                expected_id = thread_id
                if "--session-id" in argv:
                    expected_id = argv[argv.index("--session-id") + 1]
                raw, code, failure, diagnostics = execute(
                    argv,
                    opts,
                    prompt_path,
                    request_id,
                    (params.get("_meta") or {}).get("progressToken"),
                    inbox,
                    deferred,
                )
                outcome = parse_outcome(opts["backend"], raw, log_path)
            outcome["error"] = (
                failure
                or (
                    f"{opts['backend']} CLI exited with status {code}"
                    if code != 0
                    else None
                )
                or outcome["error"]
            )
            if outcome["error"] and diagnostics.strip():
                outcome["error"] += "\n" + diagnostics.strip()
            if outcome["effort"] is not None and outcome["effort"] != opts["effort"]:
                outcome["error"] = (
                    outcome["error"] or "CLI reported a different effort than requested"
                )
            if (
                opts["backend"] == "antigravity"
                and outcome["model"] is not None
                and outcome["model"] != opts["model"]
            ):
                outcome["error"] = (
                    outcome["error"]
                    or "Antigravity CLI reported a different model than requested"
                )
            returned_id = outcome["threadId"]
            if returned_id:
                try:
                    thread_file(returned_id)
                    valid_id = True
                except ValueError:
                    valid_id = False
                    outcome["error"] = "CLI did not return a valid native session UUID"
                if valid_id and expected_id and expected_id != returned_id:
                    outcome["error"] = "CLI returned a different native session ID"
                elif valid_id:
                    remember_thread(returned_id, opts)
            elif not outcome["error"]:
                outcome["error"] = "CLI did not return a native session ID"

            # Optional automatic fallback: antigravity -> gemini-api when explicitly enabled.
            if (
                opts["backend"] == "antigravity"
                and outcome["error"]
                and not (
                    isinstance(failure, str)
                    and (
                        failure.startswith("cancelled by client")
                        or failure.startswith("MCP client disconnected")
                    )
                )
                and os.environ.get("MODEL_WORKER_GEMINI_API_FALLBACK") == "1"
                and os.environ.get("GEMINI_API_KEY", "").strip()
            ):
                orig_error = outcome["error"]
                api_model = (
                    os.environ.get("MODEL_WORKER_GEMINI_API_MODEL", "").strip()
                    or os.environ.get(
                        "MODEL_WORKER_DEFAULT_GEMINI_API_MODEL",
                        DEFAULT_GEMINI_API_MODEL,
                    ).strip()
                )
                api_opts = {
                    **opts,
                    "backend": "gemini-api",
                    "model": api_model,
                }
                fb_outcome = execute_gemini_api(args["prompt"], api_opts, None)
                if not fb_outcome["error"]:
                    fb_outcome["fallbackFrom"] = "antigravity"
                    fb_outcome["fallbackReason"] = orig_error
                    outcome = fb_outcome
                    opts = api_opts
                    code = 0
                    returned_id = outcome["threadId"]
                else:
                    outcome["error"] = (
                        f"{orig_error}\n[gemini-api fallback failed: {fb_outcome['error']}]"
                    )

        outcome.update(
            backend=opts["backend"],
            requestedModel=opts["model"],
            requestedEffort=opts["effort"],
            agent=opts["agent"],
            cwd=opts["cwd"],
            exitCode=code,
        )
        message = outcome["error"] or outcome["content"]
        if isinstance(returned_id, str):
            message = "threadId: " + returned_id + "\n\n" + message
        result: dict[str, Any] = {
            "content": [{"type": "text", "text": message}],
            "structuredContent": outcome,
        }
        if outcome["error"]:
            result["isError"] = True
        return {"jsonrpc": "2.0", "id": request_id, "result": result}
    except ValueError as exc:
        return error_response(request_id, str(exc))


def handle_request(
    request: dict[str, Any],
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
) -> dict[str, Any] | None:
    request_id, method = request.get("id"), request.get("method")
    if request_id is None:
        return None
    if method == "initialize":
        result = {
            "protocolVersion": (request.get("params") or {}).get(
                "protocolVersion", "2025-06-18"
            ),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
        }
    elif method == "ping":
        result = {}
    elif method == "resources/list":
        result = {"resources": []}
    elif method == "resources/templates/list":
        result = {"resourceTemplates": []}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        return handle_call(request, inbox, deferred)
    else:
        return error_response(request_id, "method not found", -32601)
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def main() -> None:
    _configure_stdio_for_mcp()
    inbox: queue.Queue[dict[str, Any]] = queue.Queue()
    deferred: list[dict[str, Any]] = []
    pending_calls: set[Any] = set()
    pending_lock = threading.Lock()

    def reader() -> None:
        while True:
            message = read_message()
            if message is None:
                inbox.put({"__eof__": True})
                return
            if not message:
                continue
            method = message.get("method")
            if method == "tools/call":
                call_id = message.get("id")
                if type(call_id) not in (int, str):
                    send_message(error_response(None, "invalid request id", -32600))
                    continue
                with pending_lock:
                    pending_calls.add(call_id)
            elif method == "notifications/cancelled":
                params = message.get("params")
                if not isinstance(params, dict) or type(params.get("requestId")) not in (
                    int,
                    str,
                ):
                    continue
                with pending_lock:
                    pending_calls.discard(params["requestId"])
            inbox.put(message)

    threading.Thread(target=reader, daemon=True).start()
    while True:
        request = deferred.pop(0) if deferred else inbox.get()
        if request.get("__eof__"):
            return
        if request.get("method") == "tools/call" and request.get("id") is not None:
            with pending_lock:
                queued = request["id"] in pending_calls
                pending_calls.discard(request["id"])
            if not queued:
                text = "cancelled by client before the worker CLI started"
                send_message(
                    {
                        "jsonrpc": "2.0",
                        "id": request["id"],
                        "result": {
                            "content": [{"type": "text", "text": text}],
                            "isError": True,
                        },
                    }
                )
                continue
        try:
            response = handle_request(request, inbox, deferred)
        except Exception:
            response = error_response(
                request.get("id"), "internal worker error", -32603
            )
        if response is not None:
            send_message(response)


if __name__ == "__main__":
    main()
