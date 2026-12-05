#!/usr/bin/env python3
"""antigravity-exec: Pure-stdlib MCP server wrapping Antigravity CLI (`agy`).

Supports per-call `agent` selection (default: `cowork-readonly`, or
`cowork-frontend-op` for frontend edits), model/effort overrides, and
conversation resumption via `antigravity_reply` (with `antigravity-reply` alias).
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
import tempfile
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any, BinaryIO

SERVER_NAME = "antigravity-exec"
SERVER_VERSION = "1.0.0"
AGY_BIN = os.environ.get("AGY_BIN", "agy")
STATE_DIR = Path(
    os.environ.get(
        "AGY_EXEC_STATE_DIR",
        str(Path.home() / ".cowork" / "state" / SERVER_NAME),
    )
)
THREADS_DIR = STATE_DIR / "threads"
PROGRESS_INTERVAL_SEC = float(os.environ.get("AGY_EXEC_PROGRESS_INTERVAL_SEC", "15"))
DEBUG_LOG = os.environ.get("AGY_EXEC_DEBUG_LOG", "")

DEFAULT_MODEL = os.environ.get("AGY_EXEC_MODEL", "claude-opus-5-5-high")
DEFAULT_EFFORT = os.environ.get("AGY_EXEC_EFFORT", "high")
DEFAULT_AGENT = os.environ.get("AGY_EXEC_AGENT", "cowork-readonly")
TIMEOUT_SEC = float(os.environ.get("AGY_EXEC_TIMEOUT_SEC", "3600"))
EFFORTS = ["low", "medium", "high", "xhigh", "max"]
EDIT_MODES = ["default", "accept-edits"]
EDITING_AGENTS = {"cowork-frontend-op", "cowork-writer"}
AGENT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

_stdout_lock = threading.Lock()
_mcp_stdout: BinaryIO
_mcp_stdin: BinaryIO
_framing_mode = "ndjson"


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


# ─── thread memory ───────────────────────────────────────────────────────────


def thread_file(thread_id: str) -> Path:
    try:
        if str(uuid.UUID(thread_id)) != thread_id.lower():
            raise ValueError("threadId must be a UUID")
    except (ValueError, TypeError, AttributeError):
        raise ValueError("threadId must be a UUID") from None
    return THREADS_DIR / (thread_id + ".json")


def recall_thread(thread_id: str) -> dict[str, Any]:
    try:
        data = json.loads(thread_file(thread_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise ValueError(
            "unknown bridge thread; create it with antigravity first"
        ) from None
    if not isinstance(data, dict):
        raise ValueError("invalid saved thread settings")
    return data


def remember_thread(thread_id: str, opts: dict[str, Any]) -> None:
    THREADS_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = thread_file(thread_id)
    temporary = path.with_suffix(".tmp")
    with os.fdopen(
        os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600),
        "w",
        encoding="utf-8",
    ) as stream:
        json.dump(opts, stream, ensure_ascii=False)
    temporary.replace(path)


def normalize_options(args: dict[str, Any]) -> dict[str, Any]:
    allowed = {"prompt", "model", "effort", "cwd", "agent", "mode"}
    extra = set(args) - allowed
    if extra:
        raise ValueError("unsupported arguments: " + ", ".join(sorted(extra)))

    default_agent = os.environ.get("AGY_EXEC_AGENT", DEFAULT_AGENT).strip() or "cowork-readonly"
    agent = args.get("agent", default_agent)
    if not isinstance(agent, str) or not AGENT_NAME_RE.fullmatch(agent.strip()):
        raise ValueError("agent must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
    agent = agent.strip()

    default_mode = "accept-edits" if agent in EDITING_AGENTS else "default"
    mode = args.get("mode", default_mode)
    if not isinstance(mode, str) or mode not in EDIT_MODES:
        raise ValueError("mode must be 'default' or 'accept-edits'")

    opts = {
        "model": args.get("model", DEFAULT_MODEL),
        "effort": args.get("effort", DEFAULT_EFFORT),
        "cwd": args.get("cwd", os.getcwd()),
        "agent": agent,
        "mode": mode,
    }
    if any(not isinstance(v, str) or not v.strip() for v in opts.values()):
        raise ValueError("model, effort, cwd, agent, and mode must be nonempty strings")
    if opts["effort"] not in EFFORTS:
        raise ValueError("effort must be low, medium, high, xhigh or max")
    opts["cwd"] = str(Path(opts["cwd"]).expanduser().resolve())
    if not Path(opts["cwd"]).is_dir():
        raise ValueError("cwd must be an existing directory")
    return opts


def resolve_agy_bin() -> str:
    candidate = os.environ.get("AGY_BIN", "").strip() or AGY_BIN
    if Path(candidate).is_file():
        return candidate
    if sys.platform == "win32":
        exe = shutil.which("agy.exe")
        if exe:
            return exe
        local_appdata = os.environ.get("LOCALAPPDATA")
        if local_appdata:
            for rel in (
                Path("agy") / "bin" / "agy.exe",
                Path("Programs") / "Antigravity" / "bin" / "agy.exe",
            ):
                p = Path(local_appdata) / rel
                if p.is_file():
                    return str(p)
    return shutil.which(candidate) or candidate


def build_argv(opts: dict[str, Any], log_path: str, thread_id: str | None) -> list[str]:
    argv = [
        resolve_agy_bin(),
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--model",
        opts["model"],
        "--effort",
        opts["effort"],
        "--agent",
        opts["agent"],
        "--sandbox",
    ]
    if opts.get("mode") == "accept-edits":
        argv += ["--mode", "accept-edits"]
    argv += [
        "--disable-slash-commands",
        "--print-timeout",
        f"{TIMEOUT_SEC:g}s",
        "--log-file",
        log_path,
    ]
    if thread_id:
        argv += ["--conversation", thread_id]
    return argv


def selected_variant(log_path: Path) -> tuple[str | None, str | None]:
    try:
        labels = re.findall(
            r'Propagating selected model override to backend: label="([^"\n]+)"',
            log_path.read_text(encoding="utf-8", errors="replace"),
        )
    except OSError:
        return None, None
    label = labels[-1] if labels else None
    match = re.search(r"\((Low|Medium|High|XHigh|Max)\)$", label or "", re.I)
    return label, match.group(1).lower() if match else None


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
        self.model: str | None = None
        self.actual_effort: str | None = None
        self.stop_reason: str | None = None
        self.selected_model_label: str | None = None


def run_antigravity(
    argv: list[str],
    request_id: Any,
    progress_token: Any,
    inbox: queue.Queue[dict[str, Any]],
    deferred: list[dict[str, Any]],
    cwd: str,
    input_path: Path,
) -> CallOutcome:
    outcome = CallOutcome()
    debug_log("EXEC " + " ".join(argv))
    try:
        with input_path.open("rb") as input_stream:
            proc = subprocess.Popen(
                argv,
                stdin=input_stream,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=cwd,
                start_new_session=(os.name == "posix"),
            )
    except OSError as exc:
        outcome.error = f"could not start {argv[0]}: {exc}"
        return outcome

    stderr_chunks: list[bytes] = []

    def drain_stderr() -> None:
        if proc.stderr is None:
            return
        stderr_chunks.extend(iter(proc.stderr.readline, b""))

    stderr_thread = threading.Thread(target=drain_stderr, daemon=True)
    stderr_thread.start()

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
                outcome.cancel_reason = (
                    f"antigravity timed out after {TIMEOUT_SEC:g}s; no automatic retry"
                )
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

    if proc.stdout is None:
        terminate_child(force=True)
        proc.wait()
        raise RuntimeError("Antigravity stdout pipe was not created")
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
            etype = event.get("event", "")
            if etype == "init":
                outcome.thread_id = event.get("conversation_id") or outcome.thread_id
                outcome.model = (event.get("init") or {}).get("model")
            elif etype == "result":
                result = event.get("result") or {}
                returned_id = result.get("conversation_id")
                if outcome.thread_id and returned_id != outcome.thread_id:
                    outcome.failed = True
                    outcome.error = "antigravity returned inconsistent conversation IDs"
                outcome.thread_id = returned_id or outcome.thread_id
                outcome.stop_reason = result.get("status")
                if result.get("status") != "SUCCESS" or result.get("error"):
                    outcome.failed = True
                    outcome.error = str(
                        result.get("error")
                        or "incomplete antigravity turn: " + str(result.get("status"))
                    )
                else:
                    outcome.completed = True
                    outcome.last_message = result.get("response")
            elif etype == "error":
                outcome.failed = True
                outcome.error = str(event.get("error") or "antigravity CLI error")
            progress(etype)
    finally:
        proc.wait()
        stop_ticker.set()
        ticker_thread.join()
        stderr_thread.join()

    if outcome.cancelled:
        outcome.error = outcome.cancel_reason
    elif outcome.failed:
        pass
    elif proc.returncode != 0:
        outcome.error = (
            "antigravity exited with status "
            + str(proc.returncode)
            + ": "
            + b"".join(stderr_chunks).decode("utf-8", errors="replace")[-2000:]
        )
    elif (
        outcome.completed
        and isinstance(outcome.last_message, str)
        and outcome.last_message.strip()
    ):
        outcome.error = None
    elif not outcome.error:
        stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()
        tail = stderr_text[-2000:] if stderr_text else ""
        outcome.error = (
            f"antigravity exited with status {proc.returncode} before completing the turn"
            + (f"\n{tail}" if tail else "")
        )
    return outcome


def tool_result(request_id: Any, outcome: CallOutcome) -> dict[str, Any]:
    if outcome.error:
        text = outcome.error
        result: dict[str, Any] = {
            "isError": True,
            "content": [{"type": "text", "text": text}],
            "structuredContent": {"threadId": outcome.thread_id, "content": text},
        }
    else:
        text = outcome.last_message or ""
        result = {
            "structuredContent": {"threadId": outcome.thread_id, "content": text},
            "content": [{"type": "text", "text": text}],
        }
    result["structuredContent"].update(
        {
            "model": outcome.model,
            "effort": outcome.actual_effort,
            "status": outcome.stop_reason,
            "selectedModelLabel": outcome.selected_model_label,
            "effortSource": "cli_selected_model_variant"
            if outcome.actual_effort
            else None,
        }
    )
    if outcome.thread_id:
        result["content"][0]["text"] = f"threadId: {outcome.thread_id}\n\n" + text
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


# ─── MCP surface ─────────────────────────────────────────────────────────────

TOOLS = [
    {
        "name": "antigravity",
        "description": (
            f"Run an Antigravity CLI session using {DEFAULT_MODEL}/{DEFAULT_EFFORT} "
            f"and agent '{DEFAULT_AGENT}' by default. Pass agent='cowork-readonly' "
            "for Designer/Reviewer or agent='cowork-frontend-op' for frontend editing. "
            "Returns threadId for antigravity_reply."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "prompt": {"type": "string"},
                "cwd": {"type": "string"},
                "model": {"type": "string", "default": DEFAULT_MODEL},
                "effort": {
                    "type": "string",
                    "enum": EFFORTS,
                    "default": DEFAULT_EFFORT,
                },
                "agent": {
                    "type": "string",
                    "default": DEFAULT_AGENT,
                    "description": "Project-local agent persona name (e.g. cowork-readonly, cowork-frontend-op).",
                },
                "mode": {
                    "type": "string",
                    "enum": EDIT_MODES,
                    "description": "Optional agy edit mode ('default' or 'accept-edits'). Auto-enabled for editing agents.",
                },
            },
            "required": ["prompt"],
        },
    },
    {
        "name": "antigravity_reply",
        "description": (
            "Continue a bridge-created Antigravity conversation; preserves its "
            "model, effort, working directory, agent persona, and edit mode."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "prompt": {"type": "string"},
                "threadId": {"type": "string"},
            },
            "required": ["prompt", "threadId"],
        },
    },
]


def error_response(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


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

    try:
        if name == "antigravity":
            opts = normalize_options(args)
            thread_id = None
        elif name in {"antigravity_reply", "antigravity-reply"}:
            if set(args) - {"prompt", "threadId"}:
                raise ValueError("antigravity_reply cannot change thread settings")
            thread_id = args.get("threadId")
            if not isinstance(thread_id, str):
                raise ValueError("threadId is required")
            opts = normalize_options(recall_thread(thread_id))
        else:
            return error_response(request_id, -32601, f"unknown tool: {name}")
    except ValueError as exc:
        return error_response(request_id, -32602, str(exc))

    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(prefix="prompt-", dir=STATE_DIR) as temporary:
        prompt_path = Path(temporary) / "prompt.jsonl"
        prompt_path.write_text(
            json.dumps(
                {"event": "user", "message": {"content": prompt}}, ensure_ascii=False
            )
            + "\n",
            encoding="utf-8",
        )
        prompt_path.chmod(0o600)
        log_path = Path(temporary) / "cli.log"
        argv = build_argv(opts, str(log_path), thread_id)
        outcome = run_antigravity(
            argv,
            request_id,
            progress_token,
            inbox,
            deferred,
            cwd=opts["cwd"],
            input_path=prompt_path,
        )
        outcome.selected_model_label, outcome.actual_effort = selected_variant(log_path)

    if thread_id and outcome.thread_id and outcome.thread_id != thread_id:
        outcome.error = "antigravity returned a different conversation ID"
    elif outcome.thread_id:
        try:
            remember_thread(outcome.thread_id, opts)
        except ValueError:
            outcome.error = "antigravity did not return a valid conversation UUID"
        if (
            outcome.actual_effort is not None
            and outcome.actual_effort != opts["effort"]
        ):
            outcome.error = "CLI selected effort differs from requested effort"
        if outcome.model is not None and outcome.model != opts["model"]:
            outcome.error = "CLI reported a different model than requested"
    elif not outcome.error:
        outcome.error = "antigravity did not return a conversation ID"

    result = tool_result(request_id, outcome)
    result["result"]["structuredContent"].update(
        {
            "requestedModel": opts["model"],
            "requestedEffort": opts["effort"],
            "agent": opts["agent"],
            "mode": opts["mode"],
        }
    )
    return result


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
    debug_log(f"=== {SERVER_NAME} starting (bin={resolve_agy_bin()}) ===")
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
                cancelled.error = "cancelled before Antigravity started"
                send_message(tool_result(rid, cancelled))
                continue
        try:
            response = handle_request(request, inbox, deferred)
        except Exception:
            debug_log(traceback.format_exc())
            response = error_response(
                request.get("id"), -32603, "internal error; see AGY_EXEC_DEBUG_LOG"
            )
        if response is not None:
            send_message(response)


if __name__ == "__main__":
    main()
