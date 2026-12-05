#!/usr/bin/env python3
"""codex-exec: Pure-stdlib MCP server wrapping `codex exec` / `codex exec resume`.

Exposes `codex` and `codex_reply` (with `codex-reply` alias) over UTF-8 binary
stdio (supporting both NDJSON and Content-Length MCP framing), enabling
Antigravity and Claude Code hosts to invoke Codex CLI as a worker or reviewer.
"""

from __future__ import annotations

import json
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, BinaryIO

SERVER_NAME = "codex-exec"
SERVER_VERSION = "1.0.0"
CODEX_BIN = os.environ.get("CODEX_BIN", "codex")
DEFAULT_MODEL = os.environ.get("CODEX_EXEC_MODEL", "")
DEFAULT_EFFORT = os.environ.get("CODEX_EXEC_REASONING_EFFORT", "")
DEFAULT_SANDBOX = os.environ.get("CODEX_EXEC_SANDBOX", "workspace-write")
TIMEOUT_SEC = float(os.environ.get("CODEX_EXEC_TIMEOUT_SEC", "1800"))
PROGRESS_INTERVAL_SEC = float(os.environ.get("CODEX_EXEC_PROGRESS_INTERVAL_SEC", "15"))
STATE_DIR = Path(
    os.environ.get(
        "CODEX_EXEC_STATE_DIR",
        str(Path.home() / ".cowork" / "state" / SERVER_NAME),
    )
)
THREADS_DIR = STATE_DIR / "threads"
DEBUG_LOG = os.environ.get("CODEX_EXEC_DEBUG_LOG", "")

SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"]
EFFORTS = ["low", "medium", "high", "xhigh"]
THREAD_ID_RE = re.compile(r"^[0-9A-Za-z_-]{1,128}$")

_stdout_lock = threading.Lock()
_mcp_stdout: BinaryIO
_mcp_stdin: BinaryIO
_framing_mode = "ndjson"  # switched to "lsp" if Content-Length header is seen


# ─── UTF-8 binary stdio framing ──────────────────────────────────────────────


def _configure_stdio_for_mcp() -> None:
    global _mcp_stdout, _mcp_stdin
    _mcp_stdout = os.fdopen(sys.stdout.fileno(), "wb", buffering=0)
    _mcp_stdin = os.fdopen(sys.stdin.fileno(), "rb", buffering=0)


def debug_log(message: str) -> None:
    if not DEBUG_LOG:
        return
    try:
        log_path = Path(DEBUG_LOG)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(message + "\n")
    except OSError:
        pass


def send_message(message: dict[str, Any]) -> None:
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    debug_log(
        f"SEND id={message.get('id')!r} method={message.get('method')!r}"
    )
    with _stdout_lock:
        if _framing_mode == "lsp":
            header = f"Content-Length: {len(payload)}\r\n\r\n".encode("ascii")
            _mcp_stdout.write(header + payload)
        else:
            _mcp_stdout.write(payload + b"\n")
        _mcp_stdout.flush()


def read_message() -> dict[str, Any] | None:
    """Read one JSON-RPC message (supports both NDJSON and Content-Length framing)."""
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


# ─── binary resolution (prefer native codex.exe on Windows) ──────────────────


def _find_native_windows_codex(npm_hint_dir: Path | None = None) -> str | None:
    """Locate native @openai/codex-win32-x64 codex.exe to bypass cmd.exe."""
    roots: list[Path] = []
    if npm_hint_dir:
        roots.append(npm_hint_dir / "node_modules" / "@openai")
    appdata = os.environ.get("APPDATA")
    if appdata:
        roots.append(Path(appdata) / "npm" / "node_modules" / "@openai")

    relative_candidates = (
        Path("codex")
        / "node_modules"
        / "@openai"
        / "codex-win32-x64"
        / "vendor"
        / "x86_64-pc-windows-msvc"
        / "bin"
        / "codex.exe",
        Path("codex")
        / "node_modules"
        / "@openai"
        / "codex-win32-x64"
        / "vendor"
        / "x86_64-pc-windows-msvc"
        / "codex"
        / "codex.exe",
        Path("codex-win32-x64")
        / "vendor"
        / "x86_64-pc-windows-msvc"
        / "bin"
        / "codex.exe",
        Path("codex-win32-x64")
        / "vendor"
        / "x86_64-pc-windows-msvc"
        / "codex"
        / "codex.exe",
    )
    for root in roots:
        if not root.is_dir():
            continue
        for rel in relative_candidates:
            candidate = root / rel
            if candidate.is_file():
                return str(candidate)
        try:
            for found in root.rglob("codex.exe"):
                if found.is_file():
                    return str(found)
        except OSError:
            continue
    return None


def resolve_codex_bin() -> str:
    explicit = os.environ.get("CODEX_BIN", "").strip() or CODEX_BIN
    if explicit and Path(explicit).is_file():
        return str(Path(explicit))

    if sys.platform == "win32":
        exe_on_path = shutil.which("codex.exe")
        if exe_on_path:
            return exe_on_path
        cmd_on_path = shutil.which("codex.cmd") or shutil.which(explicit)
        hint_dir = Path(cmd_on_path).parent if cmd_on_path else None
        native = _find_native_windows_codex(hint_dir)
        if native:
            return native
        if cmd_on_path:
            return cmd_on_path
        return explicit

    return shutil.which(explicit) or explicit


# ─── thread memory ───────────────────────────────────────────────────────────


def thread_file(thread_id: str) -> Path:
    if not isinstance(thread_id, str) or not THREAD_ID_RE.fullmatch(thread_id):
        raise ValueError("threadId must match ^[0-9A-Za-z_-]{1,128}$")
    return THREADS_DIR / f"{thread_id}.json"


def recall_thread(thread_id: str) -> dict[str, Any]:
    path = thread_file(thread_id)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def remember_thread(thread_id: str, opts: dict[str, Any]) -> None:
    try:
        path = thread_file(thread_id)
        THREADS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(opts, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    except (OSError, ValueError):
        pass


# ─── argv construction ───────────────────────────────────────────────────────


def toml_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(v) for v in value) + "]"
    raise ValueError(f"unsupported config value: {value!r}")


def config_flags(config: dict[str, Any] | None, prefix: str = "") -> list[str]:
    flags: list[str] = []
    for key, value in (config or {}).items():
        dotted = f"{prefix}{key}"
        if isinstance(value, dict):
            flags.extend(config_flags(value, dotted + "."))
        else:
            flags.extend(["-c", f"{dotted}={toml_value(value)}"])
    return flags


def normalize_options(args: dict[str, Any]) -> dict[str, Any]:
    read_only = bool(args.get("read_only", False))
    sandbox = "read-only" if read_only else str(args.get("sandbox") or DEFAULT_SANDBOX)
    if sandbox not in SANDBOX_MODES:
        raise ValueError(f"sandbox must be one of: {', '.join(SANDBOX_MODES)}")

    model = args.get("model")
    if model is None or (isinstance(model, str) and not model.strip()):
        model = DEFAULT_MODEL or None
    elif not isinstance(model, str):
        raise ValueError("model must be a string")

    effort = args.get("reasoning_effort")
    if effort is None or (isinstance(effort, str) and not effort.strip()):
        effort = DEFAULT_EFFORT or None
    elif not isinstance(effort, str) or effort not in EFFORTS:
        raise ValueError(f"reasoning_effort must be one of: {', '.join(EFFORTS)}")

    raw_cwd = args.get("cwd")
    if raw_cwd is not None:
        if not isinstance(raw_cwd, str) or not raw_cwd.strip():
            raise ValueError("cwd must be a nonempty directory path")
        cwd_path = Path(raw_cwd).expanduser().resolve()
    else:
        cwd_path = Path.cwd().resolve()
    if not cwd_path.is_dir():
        raise ValueError(f"cwd must be an existing directory: {cwd_path}")

    extra_config = args.get("config")
    if extra_config is not None and not isinstance(extra_config, dict):
        raise ValueError("config must be a JSON object")
    merged_config: dict[str, Any] = dict(extra_config or {})
    if effort and "model_reasoning_effort" not in merged_config:
        merged_config["model_reasoning_effort"] = effort

    return {
        "model": model,
        "reasoning_effort": effort,
        "sandbox": sandbox,
        "read_only": read_only,
        "cwd": str(cwd_path),
        "config": merged_config,
    }


def build_argv(opts: dict[str, Any], resume_thread: str | None = None) -> list[str]:
    codex_bin = resolve_codex_bin()
    argv = [codex_bin, "exec"]
    if resume_thread:
        argv += ["resume", resume_thread]
    argv += ["--skip-git-repo-check", "--json"]
    if resume_thread:
        if opts.get("sandbox"):
            argv += ["-c", f"sandbox_mode={toml_value(str(opts['sandbox']))}"]
    else:
        if opts.get("cwd"):
            argv += ["--cd", str(opts["cwd"])]
        if opts.get("sandbox"):
            argv += ["--sandbox", str(opts["sandbox"])]
    if opts.get("model"):
        argv += ["-m", str(opts["model"])]
    argv += config_flags(opts.get("config"))
    argv.append("-")  # prompt delivered via stdin
    return argv


# ─── subprocess execution ────────────────────────────────────────────────────


class CallOutcome:
    def __init__(self) -> None:
        self.thread_id: str | None = None
        self.last_message: str | None = None
        self.error: str | None = None
        self.completed = False
        self.failed = False
        self.cancelled = False
        self.cancel_reason: str | None = None


def run_codex(
    argv: list[str],
    prompt: str,
    request_id: Any,
    progress_token: Any,
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
    cwd: str | None = None,
) -> CallOutcome:
    outcome = CallOutcome()
    debug_log("EXEC " + " ".join(argv))
    try:
        proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd or None,
            start_new_session=(os.name == "posix"),
        )
    except OSError as exc:
        outcome.error = f"could not start {argv[0]}: {exc}"
        return outcome

    stderr_chunks: list[bytes] = []

    def drain_stderr() -> None:
        if proc.stderr is None:
            return
        for chunk in iter(proc.stderr.readline, b""):
            stderr_chunks.append(chunk)

    def feed_stdin() -> None:
        if proc.stdin is None:
            return
        try:
            proc.stdin.write(prompt.encode("utf-8"))
        except (BrokenPipeError, OSError):
            pass
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass

    def terminate_child(force: bool = False) -> None:
        if proc.poll() is not None:
            return
        try:
            if os.name == "posix":
                os.killpg(proc.pid, signal.SIGKILL if force else signal.SIGTERM)
            elif force:
                proc.kill()
            else:
                proc.terminate()
        except OSError:
            pass

    stderr_thread = threading.Thread(target=drain_stderr, daemon=True)
    stderr_thread.start()
    threading.Thread(target=feed_stdin, daemon=True).start()

    started = time.monotonic()
    progress_count = 0

    def progress(kind: str) -> None:
        nonlocal progress_count
        if progress_token is None:
            return
        progress_count += 1
        send_message(
            {
                "jsonrpc": "2.0",
                "method": "notifications/progress",
                "params": {
                    "progressToken": progress_token,
                    "progress": progress_count,
                    "message": f"{kind} ({int(time.monotonic() - started)}s)",
                },
            }
        )

    def service_inbox() -> None:
        while True:
            try:
                msg = inbox.get_nowait()
            except queue.Empty:
                return
            method = msg.get("method", "")
            if method == "ping" and msg.get("id") is not None:
                send_message({"jsonrpc": "2.0", "id": msg["id"], "result": {}})
            elif (
                method == "notifications/cancelled"
                and msg.get("params", {}).get("requestId") == request_id
            ):
                outcome.cancelled = True
                outcome.cancel_reason = "cancelled by client"
                terminate_child()
            elif msg.get("__eof__"):
                outcome.cancelled = True
                outcome.cancel_reason = "MCP client disconnected"
                terminate_child()
                deferred.append(msg)
            else:
                deferred.append(msg)

    stop_ticker = threading.Event()

    def ticker() -> None:
        last_progress = time.monotonic()
        stopped_at: float | None = None
        while not stop_ticker.wait(min(1.0, PROGRESS_INTERVAL_SEC)):
            service_inbox()
            now = time.monotonic()
            if now - started >= TIMEOUT_SEC and not outcome.cancelled:
                outcome.cancelled = True
                outcome.cancel_reason = f"codex timed out after {TIMEOUT_SEC:g}s"
                terminate_child()
            if outcome.cancelled:
                if stopped_at is None:
                    stopped_at = now
                elif now - stopped_at >= 2.0:
                    terminate_child(force=True)
            if now - last_progress >= PROGRESS_INTERVAL_SEC:
                progress("working")
                last_progress = now

    ticker_thread = threading.Thread(target=ticker, daemon=True)
    ticker_thread.start()

    assert proc.stdout is not None
    try:
        for raw in iter(proc.stdout.readline, b""):
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(event, dict):
                continue
            etype = event.get("type", "")
            if etype == "thread.started":
                outcome.thread_id = event.get("thread_id") or outcome.thread_id
            elif etype == "item.completed":
                item = event.get("item") or {}
                if item.get("type") == "agent_message":
                    outcome.last_message = item.get("text", "")
            elif etype == "turn.completed":
                outcome.completed = True
            elif etype == "turn.failed":
                outcome.failed = True
                outcome.error = (
                    (event.get("error") or {}).get("message")
                    or outcome.error
                    or "turn failed"
                )
            elif etype == "error" and not outcome.failed:
                outcome.error = event.get("message") or outcome.error
            progress(etype)
            service_inbox()
    finally:
        stop_ticker.set()
        proc.wait()
        ticker_thread.join()
        stderr_thread.join()

    if outcome.cancelled:
        outcome.error = outcome.cancel_reason or "cancelled by client"
    elif outcome.failed:
        pass
    elif outcome.completed:
        outcome.error = None
    elif not outcome.error:
        stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
        tail = stderr_text[-2000:] if stderr_text else ""
        outcome.error = (
            f"codex exec exited with status {proc.returncode} before completing the turn"
            + (f"\n{tail}" if tail else "")
        )
    return outcome


def tool_result(request_id: Any, outcome: CallOutcome, opts: dict[str, Any]) -> dict[str, Any]:
    if outcome.error:
        text = outcome.error
        result: dict[str, Any] = {
            "isError": True,
            "content": [{"type": "text", "text": text}],
            "structuredContent": {
                "threadId": outcome.thread_id,
                "content": text,
                "sandbox": opts.get("sandbox"),
                "cwd": opts.get("cwd"),
                "requestedModel": opts.get("model"),
                "requestedEffort": opts.get("reasoning_effort"),
            },
        }
    else:
        text = outcome.last_message or ""
        display = f"threadId: {outcome.thread_id}\n\n{text}" if outcome.thread_id else text
        result = {
            "content": [{"type": "text", "text": display}],
            "structuredContent": {
                "threadId": outcome.thread_id,
                "content": text,
                "sandbox": opts.get("sandbox"),
                "cwd": opts.get("cwd"),
                "requestedModel": opts.get("model"),
                "requestedEffort": opts.get("reasoning_effort"),
            },
        }
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


# ─── MCP surface ─────────────────────────────────────────────────────────────

TOOLS = [
    {
        "name": "codex",
        "description": (
            "Start a Codex CLI session via `codex exec`. Defaults to workspace-write "
            "sandbox; set read_only=true for read-only review/design tasks. Returns "
            "threadId for codex_reply."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {
                    "type": "string",
                    "description": "Initial prompt for the Codex session.",
                },
                "cwd": {
                    "type": "string",
                    "description": "Working directory for the session.",
                },
                "model": {
                    "type": "string",
                    "description": "Optional model override.",
                },
                "reasoning_effort": {
                    "type": "string",
                    "enum": EFFORTS,
                    "description": "Optional reasoning effort override (low/medium/high/xhigh).",
                },
                "sandbox": {
                    "type": "string",
                    "enum": SANDBOX_MODES,
                    "default": "workspace-write",
                    "description": "Sandbox mode: read-only, workspace-write (default), or danger-full-access.",
                },
                "read_only": {
                    "type": "boolean",
                    "default": False,
                    "description": "When true, forces sandbox='read-only' regardless of sandbox parameter.",
                },
                "config": {
                    "type": "object",
                    "additionalProperties": True,
                    "description": "Additional Codex `-c key=value` overrides.",
                },
            },
            "required": ["prompt"],
        },
    },
    {
        "name": "codex_reply",
        "description": (
            "Continue an existing Codex session by threadId, preserving its model, "
            "reasoning effort, sandbox, and working directory."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "threadId": {
                    "type": "string",
                    "description": "Thread id returned by a previous `codex` call.",
                },
                "prompt": {
                    "type": "string",
                    "description": "Follow-up prompt for the Codex session.",
                },
            },
            "required": ["threadId", "prompt"],
        },
    },
]


def error_response(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def handle_call(
    request: dict[str, Any],
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
) -> dict[str, Any]:
    request_id = request.get("id")
    params = request.get("params") or {}
    name = params.get("name")
    args = params.get("arguments") or {}
    progress_token = (params.get("_meta") or {}).get("progressToken")
    prompt = args.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        return error_response(request_id, -32602, "prompt must be a nonempty string")

    if name == "codex":
        try:
            opts = normalize_options(args)
            argv = build_argv(opts)
        except ValueError as exc:
            return error_response(request_id, -32602, str(exc))
        outcome = run_codex(
            argv, prompt, request_id, progress_token, inbox, deferred, cwd=opts["cwd"]
        )
        if outcome.thread_id:
            remember_thread(outcome.thread_id, opts)
        return tool_result(request_id, outcome, opts)

    if name in {"codex_reply", "codex-reply"}:
        thread_id = args.get("threadId") or args.get("thread_id") or args.get("conversationId")
        if not isinstance(thread_id, str) or not thread_id.strip():
            return error_response(request_id, -32602, "threadId is required")
        try:
            thread_file(thread_id)
            remembered = recall_thread(thread_id)
            opts = normalize_options(remembered) if remembered else normalize_options({})
            argv = build_argv(opts, resume_thread=thread_id)
        except ValueError as exc:
            return error_response(request_id, -32602, str(exc))
        outcome = run_codex(
            argv, prompt, request_id, progress_token, inbox, deferred, cwd=opts.get("cwd")
        )
        outcome.thread_id = outcome.thread_id or thread_id
        return tool_result(request_id, outcome, opts)

    return error_response(request_id, -32601, f"unknown tool: {name}")


def handle_request(
    request: dict[str, Any],
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
) -> dict[str, Any] | None:
    request_id = request.get("id")
    method = request.get("method", "")
    params = request.get("params") or {}
    debug_log(f"REQUEST id={request_id!r} method={method}")

    if request_id is None:
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": params.get("protocolVersion") or "2025-06-18",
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
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        return handle_call(request, inbox, deferred)
    return error_response(request_id, -32601, f"method not found: {method}")


def main() -> None:
    _configure_stdio_for_mcp()
    debug_log(f"=== {SERVER_NAME} starting (bin={resolve_codex_bin()}) ===")
    inbox: queue.Queue[dict[str, Any]] = queue.Queue()
    deferred: list[dict[str, Any]] = []
    pending_calls: set[Any] = set()
    pending_lock = threading.Lock()

    def reader() -> None:
        while True:
            msg = read_message()
            with pending_lock:
                if msg is None:
                    pending_calls.clear()
                    inbox.put({"__eof__": True})
                    return
                if msg.get("method") == "tools/call":
                    pending_calls.add(msg.get("id"))
                elif msg.get("method") == "notifications/cancelled":
                    pending_calls.discard(msg.get("params", {}).get("requestId"))
            if msg:
                inbox.put(msg)

    threading.Thread(target=reader, daemon=True).start()
    while True:
        request = deferred.pop(0) if deferred else inbox.get()
        if request.get("__eof__"):
            break
        if request.get("method") == "tools/call":
            rid = request.get("id")
            with pending_lock:
                queued = rid in pending_calls
                pending_calls.discard(rid)
            if not queued:
                cancelled = CallOutcome()
                cancelled.error = "cancelled before Codex started"
                send_message(tool_result(rid, cancelled, {}))
                continue
        try:
            response = handle_request(request, inbox, deferred)
        except Exception:
            debug_log(traceback.format_exc())
            response = error_response(
                request.get("id"), -32603, "internal error; see CODEX_EXEC_DEBUG_LOG"
            )
        if response is not None:
            send_message(response)


if __name__ == "__main__":
    main()
