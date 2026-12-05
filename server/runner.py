"""Binary discovery, Antigravity quota parsing, transport routing, and async JobManager."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from server.state import (
    STANDARD_ROLES,
    VALID_TRANSPORTS,
    init_or_load_state,
    update_state,
    utc_now,
)

FRAMEWORK_ROOT = Path(__file__).resolve().parent.parent
ATTACH_SCRIPT_PATH = FRAMEWORK_ROOT / "tools" / "attach_cowork.ps1"

CLAUDE_AGY_DEFAULT_MODEL = "claude-opus-5-5-high"
GEMINI_NEON_MODEL = "gemini-4-neon-high"
DEFAULT_EFFORT = "high"

MAX_LOG_LINES = 2000
TERMINAL_JOB_STATUSES = frozenset({"completed", "failed", "cancelled"})

_ISO_TS_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z")
_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_THREAD_ID_RE = re.compile(
    r'"(?:thread_id|conversation_id|session_id)"\s*:\s*"([^"]+)"'
)


# ─── Local binary auto-discovery (zero hardcoded personal paths) ──────────────


def _is_windows_apps_stub(path_str: str) -> bool:
    return "microsoft\\windowsapps" in path_str.replace("/", "\\").lower()


def find_python_bin() -> str | None:
    """Discover a real Python executable, filtering out WindowsApps stubs."""
    env_bin = os.environ.get("COWORK_PYTHON_BIN", "").strip()
    if env_bin and Path(env_bin).is_file() and not _is_windows_apps_stub(env_bin):
        return str(Path(env_bin).resolve())

    if sys.executable and Path(sys.executable).is_file() and not _is_windows_apps_stub(sys.executable):
        return str(Path(sys.executable).resolve())

    candidates: list[str] = []
    for name in ("python.exe", "python", "python3"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    conda_prefix = os.environ.get("CONDA_PREFIX", "").strip()
    if conda_prefix:
        candidates.append(str(Path(conda_prefix) / "python.exe"))

    for cand in candidates:
        if Path(cand).is_file() and not _is_windows_apps_stub(cand):
            return str(Path(cand).resolve())
    return None


def _find_native_windows_codex(npm_hint_dir: Path | None = None) -> str | None:
    roots: list[Path] = []
    if npm_hint_dir:
        roots.append(npm_hint_dir / "node_modules" / "@openai")
    appdata = os.environ.get("APPDATA", "").strip()
    if appdata:
        roots.append(Path(appdata) / "npm" / "node_modules" / "@openai")

    rel_candidates = (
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
    )
    for root in roots:
        if not root.is_dir():
            continue
        for rel in rel_candidates:
            cand = root / rel
            if cand.is_file():
                return str(cand.resolve())
        try:
            for found in root.rglob("codex.exe"):
                if found.is_file():
                    return str(found.resolve())
        except OSError:
            continue
    return None


def find_codex_bin() -> str | None:
    """Discover native codex.exe (preferred) or codex.cmd on Windows / codex on POSIX."""
    explicit = os.environ.get("CODEX_BIN", "").strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())

    if sys.platform == "win32":
        exe = shutil.which("codex.exe")
        if exe:
            return str(Path(exe).resolve())
        cmd = shutil.which("codex.cmd") or shutil.which("codex")
        hint = Path(cmd).parent if cmd else None
        native = _find_native_windows_codex(hint)
        if native:
            return native
        return str(Path(cmd).resolve()) if cmd else None

    found = shutil.which("codex")
    return str(Path(found).resolve()) if found else None


def find_agy_bin() -> str | None:
    """Discover Antigravity CLI (`agy.exe` / `agy`)."""
    explicit = os.environ.get("AGY_BIN", "").strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())

    if sys.platform == "win32":
        exe = shutil.which("agy.exe")
        if exe:
            return str(Path(exe).resolve())
        candidates: list[Path] = []
        local_appdata = os.environ.get("LOCALAPPDATA", "").strip()
        userprofile = os.environ.get("USERPROFILE", "").strip()
        if local_appdata:
            candidates.append(Path(local_appdata) / "agy" / "bin" / "agy.exe")
            candidates.append(
                Path(local_appdata) / "Programs" / "Antigravity" / "bin" / "agy.exe"
            )
        if userprofile:
            candidates.append(Path(userprofile) / ".antigravity" / "bin" / "agy.exe")
        for cand in candidates:
            if cand.is_file():
                return str(cand.resolve())
        any_agy = shutil.which("agy")
        return str(Path(any_agy).resolve()) if any_agy else None

    found = shutil.which("agy")
    return str(Path(found).resolve()) if found else None


def find_claude_bin() -> str | None:
    """Discover native Claude Code CLI (`claude.exe` preferred, then `claude.cmd`)."""
    explicit = os.environ.get("CLAUDE_BIN", "").strip()
    if explicit and Path(explicit).is_file():
        return str(Path(explicit).resolve())

    if sys.platform == "win32":
        exe = shutil.which("claude.exe")
        if exe:
            return str(Path(exe).resolve())
        candidates: list[Path] = []
        appdata = os.environ.get("APPDATA", "").strip()
        local_appdata = os.environ.get("LOCALAPPDATA", "").strip()
        userprofile = os.environ.get("USERPROFILE", "").strip()
        if appdata:
            base = Path(appdata) / "npm" / "node_modules" / "@anthropic-ai" / "claude-code"
            candidates.append(base / "bin" / "claude.exe")
            candidates.append(
                base / "node_modules" / "@anthropic-ai" / "claude-code-win32-x64" / "claude.exe"
            )
        if userprofile:
            candidates.append(Path(userprofile) / ".local" / "bin" / "claude.exe")
            candidates.append(Path(userprofile) / ".claude" / "local" / "claude.exe")
        if local_appdata:
            candidates.append(Path(local_appdata) / "Programs" / "claude" / "claude.exe")
        for cand in candidates:
            if cand.is_file():
                return str(cand.resolve())
        cmd = shutil.which("claude.cmd") or shutil.which("claude")
        return str(Path(cmd).resolve()) if cmd else None

    found = shutil.which("claude")
    return str(Path(found).resolve()) if found else None


def detect_binaries() -> dict[str, str | None]:
    return {
        "python": find_python_bin(),
        "codex": find_codex_bin(),
        "agy": find_agy_bin(),
        "claude": find_claude_bin(),
    }


# ─── Antigravity quota parsing & transport routing ───────────────────────────


def _empty_pool() -> dict[str, Any]:
    return {
        "5h_pct": None,
        "5h_reset": None,
        "weekly_pct": None,
        "weekly_reset": None,
    }


def empty_usage_snapshot(*, error: str | None = None, raw: str = "") -> dict[str, Any]:
    return {
        "available": False,
        "checked_at": None,
        "gemini": _empty_pool(),
        "claude_gpt": _empty_pool(),
        "raw": raw,
        "error": error,
    }


def _parse_pct(text: str) -> int | float | None:
    match = _PCT_RE.search(text)
    if not match:
        return None
    val = float(match.group(1))
    return int(val) if val.is_integer() else val


def parse_agy_usage(text: str) -> dict[str, Any]:
    """Parse `agy usage` metadata output into structured `gemini` & `claude_gpt` pools.

    Supports official TSV output:
        Gemini Models\tWeekly Limit Remaining\t67%\t2026-12-11T16:12:44Z
        Gemini Models\tFive Hour Limit Remaining\t50%\t2026-12-05T11:23:02Z
        Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-12T05:25:30Z
        Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-05T10:25:30Z
    as well as space/colon-separated variants.
    """
    gemini = _empty_pool()
    claude_gpt = _empty_pool()
    parsed_any = False

    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lower = line.lower()

        pool: dict[str, Any] | None = None
        if "gemini" in lower:
            pool = gemini
        elif "claude" in lower or "gpt" in lower:
            pool = claude_gpt
        if pool is None:
            continue

        pct = _parse_pct(line)
        if pct is None:
            continue

        ts_match = _ISO_TS_RE.search(line)
        reset_ts = ts_match.group(0) if ts_match else None

        if any(tok in lower for tok in ("five hour", "five-hour", "5h", "5-hour", "5 hour")):
            pool["5h_pct"] = pct
            pool["5h_reset"] = reset_ts
            parsed_any = True
        elif "weekly" in lower or "week" in lower:
            pool["weekly_pct"] = pct
            pool["weekly_reset"] = reset_ts
            parsed_any = True

    return {
        "available": parsed_any,
        "checked_at": utc_now(),
        "gemini": gemini,
        "claude_gpt": claude_gpt,
        "raw": text or "",
        "error": None if parsed_any else "Unable to parse quota entries from agy usage output",
    }


def check_agy_usage(
    agy_bin: str | None = None,
    *,
    timeout: float = 15.0,
    runner: Callable[..., subprocess.CompletedProcess[str]] | None = None,
) -> dict[str, Any]:
    """Run zero-token metadata command `agy usage` and parse remaining pools."""
    resolved_bin = agy_bin or find_agy_bin()
    if not resolved_bin:
        snap = empty_usage_snapshot(error="agy CLI executable not found")
        snap["checked_at"] = utc_now()
        return snap

    exec_fn = runner or subprocess.run
    try:
        proc = exec_fn(
            [resolved_bin, "usage"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError:
        snap = empty_usage_snapshot(error=f"agy CLI not found: {resolved_bin}")
        snap["checked_at"] = utc_now()
        return snap
    except subprocess.TimeoutExpired:
        snap = empty_usage_snapshot(error=f"agy usage timed out after {timeout:g}s")
        snap["checked_at"] = utc_now()
        return snap
    except OSError as exc:
        snap = empty_usage_snapshot(error=f"Failed to run agy usage: {exc}")
        snap["checked_at"] = utc_now()
        return snap

    combined = (proc.stdout or "").strip()
    stderr_text = (proc.stderr or "").strip()
    if proc.returncode != 0:
        snap = empty_usage_snapshot(
            error=stderr_text or combined or f"agy usage exited with code {proc.returncode}",
            raw=combined,
        )
        snap["checked_at"] = utc_now()
        return snap

    return parse_agy_usage(combined)


def _pool_has_quota(pool: dict[str, Any] | None) -> bool:
    if not isinstance(pool, dict):
        return False
    p5 = pool.get("5h_pct")
    pw = pool.get("weekly_pct")
    return (
        isinstance(p5, (int, float))
        and isinstance(pw, (int, float))
        and p5 > 0
        and pw > 0
    )


def resolve_claude_transport(
    mode: str,
    usage: dict[str, Any] | None,
    allow_neon_fallback: bool = False,
    *,
    role: str = "operator_frontend",
) -> dict[str, Any]:
    """Resolve effective Claude transport & model according to mode and quota snapshot.

    Rules:
    - `agy`: strictly use `antigravity-exec` (`claude-opus-5-5-high`).
    - `claude-review`: strictly use `claude-review`.
    - `auto`:
      1. If `claude_gpt` has `5h_pct > 0` and `weekly_pct > 0`:
         -> `antigravity-exec` (`claude-opus-5-5-high`).
      2. Else if `role == "operator_frontend"` and `allow_neon_fallback` is True
         and `gemini` pool has `5h_pct > 0` and `weekly_pct > 0`:
         -> `antigravity-exec` (`gemini-4-neon-high`).
      3. Else:
         -> `claude-review` with explicit fallback reason.
    """
    normalized = (mode or "auto").strip().lower()
    if normalized not in VALID_TRANSPORTS:
        raise ValueError(
            f"Unsupported claude_transport mode {mode!r}; expected one of: {', '.join(VALID_TRANSPORTS)}"
        )

    claude_pool = (usage or {}).get("claude_gpt") if isinstance(usage, dict) else None
    gemini_pool = (usage or {}).get("gemini") if isinstance(usage, dict) else None
    claude_ok = _pool_has_quota(claude_pool)
    gemini_ok = _pool_has_quota(gemini_pool)

    c5 = claude_pool.get("5h_pct") if isinstance(claude_pool, dict) else None
    cw = claude_pool.get("weekly_pct") if isinstance(claude_pool, dict) else None
    g5 = gemini_pool.get("5h_pct") if isinstance(gemini_pool, dict) else None
    gw = gemini_pool.get("weekly_pct") if isinstance(gemini_pool, dict) else None

    if normalized == "agy":
        return {
            "mode": "agy",
            "transport": "antigravity-exec",
            "model": CLAUDE_AGY_DEFAULT_MODEL,
            "fallback_used": False,
            "quota_ok": claude_ok,
            "reason": (
                f"Forced by claude_transport='agy' (claude_gpt 5h={c5}%, weekly={cw}%)"
            ),
        }

    if normalized == "claude-review":
        return {
            "mode": "claude-review",
            "transport": "claude-review",
            "model": "claude-cli",
            "fallback_used": False,
            "quota_ok": True,
            "reason": "Forced by claude_transport='claude-review'",
        }

    # auto mode
    if claude_ok:
        return {
            "mode": "auto",
            "transport": "antigravity-exec",
            "model": CLAUDE_AGY_DEFAULT_MODEL,
            "fallback_used": False,
            "quota_ok": True,
            "reason": (
                f"Antigravity claude_gpt quota available (5h={c5}%, weekly={cw}%)"
            ),
        }

    if role == "operator_frontend" and allow_neon_fallback and gemini_ok:
        return {
            "mode": "auto",
            "transport": "antigravity-exec",
            "model": GEMINI_NEON_MODEL,
            "fallback_used": True,
            "quota_ok": True,
            "reason": (
                f"Antigravity claude_gpt quota exhausted/unavailable (5h={c5}%, weekly={cw}%); "
                f"falling back to {GEMINI_NEON_MODEL} for operator_frontend "
                f"(gemini 5h={g5}%, weekly={gw}%)"
            ),
        }

    if c5 == 0:
        detail = f"claude_gpt 5h quota exhausted (0%, reset={claude_pool.get('5h_reset')})"
    elif cw == 0:
        detail = f"claude_gpt weekly quota exhausted (0%, reset={claude_pool.get('weekly_reset')})"
    else:
        detail = f"claude_gpt quota unavailable (5h={c5}, weekly={cw})"

    return {
        "mode": "auto",
        "transport": "claude-review",
        "model": "claude-cli",
        "fallback_used": True,
        "quota_ok": False,
        "reason": f"Fallback to claude-review because {detail}",
    }


# ─── Role CLI command construction ───────────────────────────────────────────


@dataclass
class CommandSpec:
    label: str
    argv: list[str]
    stdin_text: str
    cwd: str
    transport: str
    model: str
    fallback_used: bool = False
    fallback_reason: str = ""
    env: dict[str, str] | None = None


def _build_codex_argv(
    project_root: Path,
    *,
    sandbox: str,
    model: str | None = None,
    codex_bin: str | None = None,
) -> list[str]:
    bin_path = codex_bin or find_codex_bin() or "codex"
    argv = [
        bin_path,
        "exec",
        "--skip-git-repo-check",
        "--json",
        "--cd",
        str(project_root),
        "--sandbox",
        sandbox,
    ]
    if model:
        argv.extend(["-m", model])
    argv.append("-")
    return argv


def _build_agy_argv(
    *,
    agent: str,
    model: str,
    effort: str = DEFAULT_EFFORT,
    accept_edits: bool = False,
    agy_bin: str | None = None,
) -> list[str]:
    bin_path = agy_bin or find_agy_bin() or "agy"
    argv = [
        bin_path,
        "-p",
        "--agent",
        agent,
        "--model",
        model,
        "--effort",
        effort,
        "--sandbox",
        "--disable-slash-commands",
    ]
    if accept_edits:
        argv.extend(["--mode", "accept-edits"])
    return argv


def _build_claude_argv(
    *,
    mode: str = "review",
    model: str | None = None,
    claude_bin: str | None = None,
) -> list[str]:
    bin_path = claude_bin or find_claude_bin() or "claude"
    if mode == "edit":
        edit_tools = "Read,Edit,Write,Grep,Glob"
        argv = [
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
        argv = [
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
    if model and model != "claude-cli":
        argv.extend(["--model", model])
    return argv


def build_role_commands(
    role: str,
    prompt: str,
    project_root: Path,
    *,
    active_leader: str = "codex",
    claude_transport: str = "auto",
    allow_neon_fallback: bool = False,
    usage: dict[str, Any] | None = None,
    model_override: str | None = None,
    binaries: dict[str, str | None] | None = None,
) -> list[CommandSpec]:
    """Assemble one (or two for `reviewer_dual`) native CLI CommandSpec(s) for a role."""
    if role not in STANDARD_ROLES:
        raise ValueError(
            f"Unsupported role {role!r}; expected one of: {', '.join(STANDARD_ROLES)}"
        )

    bins = binaries or detect_binaries()
    cwd = str(project_root.resolve())

    if role == "leader":
        if active_leader == "antigravity":
            decision = resolve_claude_transport(
                claude_transport, usage, allow_neon_fallback=False, role="leader"
            )
            chosen_model = model_override or decision["model"]
            if decision["transport"] == "antigravity-exec":
                argv = _build_agy_argv(
                    agent="cowork-readonly",
                    model=chosen_model,
                    agy_bin=bins.get("agy"),
                )
            else:
                argv = _build_claude_argv(
                    mode="review",
                    model=model_override,
                    claude_bin=bins.get("claude"),
                )
            return [
                CommandSpec(
                    label="leader",
                    argv=argv,
                    stdin_text=prompt,
                    cwd=cwd,
                    transport=decision["transport"],
                    model=chosen_model,
                    fallback_used=decision["fallback_used"],
                    fallback_reason=decision["reason"],
                )
            ]
        if active_leader == "claude":
            argv = _build_claude_argv(
                mode="review",
                model=model_override,
                claude_bin=bins.get("claude"),
            )
            return [
                CommandSpec(
                    label="leader",
                    argv=argv,
                    stdin_text=prompt,
                    cwd=cwd,
                    transport="claude-review",
                    model=model_override or "claude-cli",
                    fallback_used=False,
                    fallback_reason="Leader host set to claude",
                )
            ]
        # Default: codex leader
        argv = _build_codex_argv(
            project_root,
            sandbox="workspace-write",
            model=model_override,
            codex_bin=bins.get("codex"),
        )
        return [
            CommandSpec(
                label="leader",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport="codex-exec",
                model=model_override or "codex-default",
                fallback_used=False,
                fallback_reason="Leader host set to codex",
            )
        ]

    if role == "designer":
        decision = resolve_claude_transport(
            claude_transport, usage, allow_neon_fallback=False, role="designer"
        )
        chosen_model = model_override or decision["model"]
        if decision["transport"] == "antigravity-exec":
            argv = _build_agy_argv(
                agent="cowork-readonly",
                model=chosen_model,
                accept_edits=False,
                agy_bin=bins.get("agy"),
            )
        else:
            argv = _build_claude_argv(
                mode="review",
                model=model_override,
                claude_bin=bins.get("claude"),
            )
        return [
            CommandSpec(
                label="designer",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport=decision["transport"],
                model=chosen_model,
                fallback_used=decision["fallback_used"],
                fallback_reason=decision["reason"],
            )
        ]

    if role == "operator_backend":
        argv = _build_codex_argv(
            project_root,
            sandbox="workspace-write",
            model=model_override,
            codex_bin=bins.get("codex"),
        )
        return [
            CommandSpec(
                label="operator_backend",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport="codex-exec",
                model=model_override or "codex-default",
                fallback_used=False,
                fallback_reason="Backend operator routes to codex exec (workspace-write)",
            )
        ]

    if role == "operator_frontend":
        decision = resolve_claude_transport(
            claude_transport,
            usage,
            allow_neon_fallback=allow_neon_fallback,
            role="operator_frontend",
        )
        chosen_model = model_override or decision["model"]
        if decision["transport"] == "antigravity-exec":
            argv = _build_agy_argv(
                agent="cowork-frontend-op",
                model=chosen_model,
                accept_edits=True,
                agy_bin=bins.get("agy"),
            )
        else:
            argv = _build_claude_argv(
                mode="edit",
                model=model_override,
                claude_bin=bins.get("claude"),
            )
        return [
            CommandSpec(
                label="operator_frontend",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport=decision["transport"],
                model=chosen_model,
                fallback_used=decision["fallback_used"],
                fallback_reason=decision["reason"],
            )
        ]

    if role == "writer":
        chosen_model = model_override or GEMINI_NEON_MODEL
        argv = _build_agy_argv(
            agent="cowork-writer",
            model=chosen_model,
            accept_edits=True,
            agy_bin=bins.get("agy"),
        )
        return [
            CommandSpec(
                label="writer",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport="antigravity-exec",
                model=chosen_model,
                fallback_used=False,
                fallback_reason="Writer routes to Gemini via cowork-writer agent",
            )
        ]

    if role == "reviewer_claude":
        decision = resolve_claude_transport(
            claude_transport, usage, allow_neon_fallback=False, role="reviewer_claude"
        )
        chosen_model = model_override or decision["model"]
        if decision["transport"] == "antigravity-exec":
            argv = _build_agy_argv(
                agent="cowork-readonly",
                model=chosen_model,
                accept_edits=False,
                agy_bin=bins.get("agy"),
            )
        else:
            argv = _build_claude_argv(
                mode="review",
                model=model_override,
                claude_bin=bins.get("claude"),
            )
        return [
            CommandSpec(
                label="reviewer_claude",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport=decision["transport"],
                model=chosen_model,
                fallback_used=decision["fallback_used"],
                fallback_reason=decision["reason"],
            )
        ]

    if role == "reviewer_gpt":
        argv = _build_codex_argv(
            project_root,
            sandbox="read-only",
            model=model_override,
            codex_bin=bins.get("codex"),
        )
        return [
            CommandSpec(
                label="reviewer_gpt",
                argv=argv,
                stdin_text=prompt,
                cwd=cwd,
                transport="codex-exec",
                model=model_override or "codex-default",
                fallback_used=False,
                fallback_reason="GPT reviewer routes to codex exec (read-only)",
            )
        ]

    # reviewer_dual: parallel zero-context Claude + GPT reviewers
    claude_spec = build_role_commands(
        "reviewer_claude",
        prompt,
        project_root,
        active_leader=active_leader,
        claude_transport=claude_transport,
        allow_neon_fallback=False,
        usage=usage,
        model_override=model_override,
        binaries=bins,
    )[0]
    gpt_spec = build_role_commands(
        "reviewer_gpt",
        prompt,
        project_root,
        active_leader=active_leader,
        claude_transport=claude_transport,
        allow_neon_fallback=False,
        usage=usage,
        model_override=None,
        binaries=bins,
    )[0]
    return [claude_spec, gpt_spec]


# ─── Global SSE Event Bus ────────────────────────────────────────────────────


class EventBus:
    """Thread-safe pub/sub event bus bridging worker threads to asyncio SSE clients."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]] = set()

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=256)
        with self._lock:
            self._subscribers.add((loop, q))
        return q

    def unsubscribe(
        self, loop: asyncio.AbstractEventLoop, q: asyncio.Queue[dict[str, Any]]
    ) -> None:
        with self._lock:
            self._subscribers.discard((loop, q))

    def publish(self, event_type: str, data: dict[str, Any]) -> None:
        payload = {"event": event_type, "data": data, "ts": utc_now()}
        with self._lock:
            targets = list(self._subscribers)
        for loop, q in targets:
            if loop.is_closed():
                continue

            def _put(queue_ref: asyncio.Queue[dict[str, Any]] = q, item: dict[str, Any] = payload) -> None:
                try:
                    queue_ref.put_nowait(item)
                except asyncio.QueueFull:
                    try:
                        queue_ref.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                    try:
                        queue_ref.put_nowait(item)
                    except asyncio.QueueFull:
                        pass

            try:
                loop.call_soon_threadsafe(_put)
            except RuntimeError:
                pass


# ─── Async Background JobManager ─────────────────────────────────────────────


@dataclass
class JobRecord:
    job_id: str
    role: str
    project_path: str
    prompt: str
    transport: str
    model: str
    fallback_used: bool
    fallback_reason: str
    commands: list[list[str]]
    status: str = "queued"
    created_at: str = field(default_factory=utc_now)
    started_at: str | None = None
    finished_at: str | None = None
    exit_code: int | None = None
    thread_id: str | None = None
    error: str | None = None
    review_tag_id: str | None = None
    logs: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=MAX_LOG_LINES))
    next_seq: int = 1
    cancel_requested: bool = False
    procs: list[Any] = field(default_factory=list)
    subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]] = field(
        default_factory=list
    )
    lock: threading.Lock = field(default_factory=threading.Lock)

    def to_summary(self) -> dict[str, Any]:
        with self.lock:
            return {
                "job_id": self.job_id,
                "role": self.role,
                "status": self.status,
                "project_path": self.project_path,
                "prompt_preview": self.prompt[:200],
                "transport": self.transport,
                "model": self.model,
                "fallback_used": self.fallback_used,
                "fallback_reason": self.fallback_reason,
                "commands": self.commands,
                "created_at": self.created_at,
                "started_at": self.started_at,
                "finished_at": self.finished_at,
                "exit_code": self.exit_code,
                "thread_id": self.thread_id,
                "error": self.error,
                "review_tag_id": self.review_tag_id,
                "log_count": len(self.logs),
                "stream_url": f"/api/jobs/{self.job_id}/stream",
            }


# Type for pluggable process runner used in offline tests
ProcessSpawner = Callable[[CommandSpec], Any]


def _default_spawn(spec: CommandSpec) -> subprocess.Popen[bytes]:
    env = os.environ.copy()
    env.setdefault("PYTHONUTF8", "1")
    if spec.env:
        env.update(spec.env)
    popen_kwargs: dict[str, Any] = {
        "stdin": subprocess.PIPE,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "cwd": spec.cwd,
        "env": env,
    }
    if sys.platform == "win32":
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        popen_kwargs["start_new_session"] = True
    return subprocess.Popen(spec.argv, **popen_kwargs)


def _terminate_proc(proc: Any, *, force: bool = False) -> None:
    try:
        if proc.poll() is not None:
            return
        if force:
            proc.kill()
        else:
            proc.terminate()
    except OSError:
        pass


class JobManager:
    """Manages async role CLI jobs with ring-buffered SSE logs, cancel, and STATE.json writeback."""

    def __init__(
        self,
        *,
        event_bus: EventBus | None = None,
        process_spawner: ProcessSpawner | None = None,
        attach_runner: Callable[..., dict[str, Any]] | None = None,
    ) -> None:
        self._event_bus = event_bus or EventBus()
        self._spawner = process_spawner or _default_spawn
        self._attach_runner = attach_runner
        self._jobs: dict[str, JobRecord] = {}
        self._lock = threading.RLock()

    @property
    def event_bus(self) -> EventBus:
        return self._event_bus

    def list_jobs(self, *, project_path: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            records = list(self._jobs.values())
        if project_path:
            norm = str(Path(project_path).resolve()).lower()
            records = [r for r in records if r.project_path.lower() == norm]
        records.sort(key=lambda r: r.created_at, reverse=True)
        return [r.to_summary() for r in records]

    def get_job(self, job_id: str) -> JobRecord | None:
        with self._lock:
            return self._jobs.get(job_id)

    def _emit_job_event(self, job: JobRecord, event_type: str, data: dict[str, Any]) -> None:
        payload = {"event": event_type, "data": data}
        with job.lock:
            subs = list(job.subscribers)
        for loop, q in subs:
            if loop.is_closed():
                continue

            def _push(queue_ref: asyncio.Queue[dict[str, Any]] = q, item: dict[str, Any] = payload) -> None:
                try:
                    queue_ref.put_nowait(item)
                except asyncio.QueueFull:
                    try:
                        queue_ref.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                    try:
                        queue_ref.put_nowait(item)
                    except asyncio.QueueFull:
                        pass

            try:
                loop.call_soon_threadsafe(_push)
            except RuntimeError:
                pass

    def _append_log(self, job: JobRecord, stream: str, text: str) -> None:
        with job.lock:
            entry = {
                "seq": job.next_seq,
                "ts": utc_now(),
                "stream": stream,
                "text": text,
            }
            job.next_seq += 1
            job.logs.append(entry)
            if not job.thread_id:
                match = _THREAD_ID_RE.search(text)
                if match:
                    job.thread_id = match.group(1)
        self._emit_job_event(job, "log", entry)

    def start_job(
        self,
        *,
        role: str,
        prompt: str,
        project_root: Path,
        usage: dict[str, Any] | None = None,
        claude_transport: str | None = None,
        allow_neon_fallback: bool | None = None,
        model_override: str | None = None,
        review_tag_id: str | None = None,
    ) -> dict[str, Any]:
        if role not in STANDARD_ROLES:
            raise ValueError(
                f"Unsupported role {role!r}; expected one of: {', '.join(STANDARD_ROLES)}"
            )
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("prompt must be a non-empty string")

        root = project_root.resolve()
        state = init_or_load_state(root, persist_if_missing=True)

        eff_transport = claude_transport or state.get("claude_transport", "auto")
        eff_neon = (
            allow_neon_fallback
            if allow_neon_fallback is not None
            else bool(state.get("frontend_fallback_neon", False))
        )
        active_leader = str(state.get("active_leader", "codex"))

        specs = build_role_commands(
            role,
            prompt,
            root,
            active_leader=active_leader,
            claude_transport=eff_transport,
            allow_neon_fallback=eff_neon,
            usage=usage,
            model_override=model_override,
        )

        transport_label = "+".join(dict.fromkeys(s.transport for s in specs))
        model_label = "+".join(dict.fromkeys(s.model for s in specs))
        fallback_used = any(s.fallback_used for s in specs)
        fallback_reason = "; ".join(
            dict.fromkeys(s.fallback_reason for s in specs if s.fallback_reason)
        )

        job_id = uuid.uuid4().hex[:12]
        job = JobRecord(
            job_id=job_id,
            role=role,
            project_path=str(root),
            prompt=prompt,
            transport=transport_label,
            model=model_label,
            fallback_used=fallback_used,
            fallback_reason=fallback_reason,
            commands=[s.argv for s in specs],
            status="running",
            started_at=utc_now(),
            review_tag_id=review_tag_id,
        )
        with self._lock:
            self._jobs[job_id] = job

        # Update STATE.json stage status immediately
        try:
            update_state(root, stage_updates={role: "running"})
        except Exception:
            pass

        summary = job.to_summary()
        self._event_bus.publish("job_started", summary)

        worker = threading.Thread(
            target=self._run_job_worker,
            args=(job, specs, root),
            name=f"cowork-job-{job_id}",
            daemon=True,
        )
        worker.start()
        return summary

    def _run_single_spec(
        self,
        job: JobRecord,
        spec: CommandSpec,
        *,
        prefix: str = "",
    ) -> int:
        try:
            proc = self._spawner(spec)
        except OSError as exc:
            self._append_log(job, "stderr", f"{prefix}Failed to spawn {spec.argv[0]}: {exc}")
            return 127

        with job.lock:
            job.procs.append(proc)
            already_cancelled = job.cancel_requested

        if already_cancelled:
            _terminate_proc(proc, force=True)
            return -1

        def _feed_stdin() -> None:
            if proc.stdin is None:
                return
            try:
                proc.stdin.write(spec.stdin_text.encode("utf-8"))
                proc.stdin.flush()
            except OSError:
                pass
            finally:
                try:
                    proc.stdin.close()
                except OSError:
                    pass

        def _drain(pipe: Any, stream_name: str) -> None:
            if pipe is None:
                return
            try:
                for raw in iter(pipe.readline, b""):
                    if isinstance(raw, bytes):
                        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                    else:
                        line = str(raw).rstrip("\r\n")
                    self._append_log(job, stream_name, f"{prefix}{line}")
            except OSError:
                pass
            finally:
                try:
                    pipe.close()
                except OSError:
                    pass

        t_in = threading.Thread(target=_feed_stdin, daemon=True)
        t_out = threading.Thread(target=_drain, args=(proc.stdout, "stdout"), daemon=True)
        t_err = threading.Thread(target=_drain, args=(proc.stderr, "stderr"), daemon=True)
        t_in.start()
        t_out.start()
        t_err.start()

        rc = proc.wait()
        t_in.join(timeout=2.0)
        t_out.join(timeout=2.0)
        t_err.join(timeout=2.0)
        return int(rc)

    def _run_job_worker(
        self, job: JobRecord, specs: list[CommandSpec], project_root: Path
    ) -> None:
        self._append_log(
            job,
            "system",
            f"Starting role={job.role} transport={job.transport} model={job.model} ({job.fallback_reason})",
        )

        exit_codes: list[int] = []
        if len(specs) == 1:
            exit_codes.append(self._run_single_spec(job, specs[0]))
        else:
            # Dual parallel execution (e.g. reviewer_dual: Claude + GPT)
            results: list[int] = [1] * len(specs)
            threads: list[threading.Thread] = []

            def _worker(idx: int, spec: CommandSpec) -> None:
                results[idx] = self._run_single_spec(job, spec, prefix=f"[{spec.label}] ")

            for idx, spec in enumerate(specs):
                th = threading.Thread(target=_worker, args=(idx, spec), daemon=True)
                threads.append(th)
                th.start()
            for th in threads:
                th.join()
            exit_codes = results

        with job.lock:
            cancelled = job.cancel_requested
            final_rc = 0 if all(code == 0 for code in exit_codes) else next(
                (c for c in exit_codes if c != 0), 1
            )
            job.exit_code = final_rc
            job.finished_at = utc_now()
            if cancelled:
                job.status = "cancelled"
                job.error = job.error or "Cancelled by user"
                stage_val = "cancelled"
            elif final_rc == 0:
                job.status = "completed"
                stage_val = "passed"
            else:
                job.status = "failed"
                job.error = job.error or f"Process exited with code {final_rc}"
                stage_val = "failed"
            thread_id = job.thread_id

        summary = job.to_summary()

        # Write back to .cowork/STATE.json
        try:
            thread_updates = {job.role: thread_id} if thread_id else None
            history_entry = {
                "job_id": job.job_id,
                "role": job.role,
                "status": job.status,
                "transport": job.transport,
                "model": job.model,
                "fallback_used": job.fallback_used,
                "exit_code": job.exit_code,
                "started_at": job.started_at,
                "finished_at": job.finished_at,
                "review_tag_id": job.review_tag_id,
            }
            updated_state = update_state(
                project_root,
                stage_updates={job.role: stage_val},
                thread_updates=thread_updates,
                history_entry=history_entry,
            )
            self._event_bus.publish("state_updated", updated_state)
        except Exception as exc:
            self._append_log(job, "stderr", f"Warning: failed to update STATE.json: {exc}")

        self._emit_job_event(job, "done", summary)
        self._event_bus.publish("job_finished", summary)

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        job = self.get_job(job_id)
        if job is None:
            return None

        procs_to_stop: list[Any] = []
        with job.lock:
            if job.status in TERMINAL_JOB_STATUSES:
                return job.to_summary()
            job.cancel_requested = True
            job.error = "Cancelled by user"
            procs_to_stop = list(job.procs)

        self._append_log(job, "system", "Cancellation requested; terminating process(es)...")
        for proc in procs_to_stop:
            _terminate_proc(proc, force=False)

        # Escalate to kill in a short background timer if process does not exit gracefully
        def _escalate() -> None:
            time.sleep(1.5)
            for proc in procs_to_stop:
                _terminate_proc(proc, force=True)

        threading.Thread(target=_escalate, daemon=True).start()
        summary = job.to_summary()
        self._emit_job_event(job, "status", summary)
        self._event_bus.publish("job_updated", summary)
        return summary

    def cancel_all(self) -> None:
        with self._lock:
            job_ids = list(self._jobs.keys())
        for jid in job_ids:
            self.cancel(jid)

    async def stream_job(
        self, job_id: str, *, since_seq: int = 0
    ):
        """Async generator yielding SSE-formatted chunks for a job's logs & terminal event."""
        job = self.get_job(job_id)
        if job is None:
            return

        loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=512)

        with job.lock:
            backlog = [entry for entry in job.logs if entry["seq"] > since_seq]
            already_done = job.status in TERMINAL_JOB_STATUSES
            if not already_done:
                job.subscribers.append((loop, q))

        try:
            yield _format_sse("status", job.to_summary())
            last_seq = since_seq
            for entry in backlog:
                last_seq = max(last_seq, int(entry["seq"]))
                yield _format_sse("log", entry)

            if already_done:
                yield _format_sse("done", job.to_summary())
                return

            while True:
                try:
                    item = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    with job.lock:
                        if job.status in TERMINAL_JOB_STATUSES:
                            yield _format_sse("done", job.to_summary())
                            return
                    continue

                ev_type = item["event"]
                data = item["data"]
                if ev_type == "log":
                    seq = int(data.get("seq", 0))
                    if seq <= last_seq:
                        continue
                    last_seq = seq
                yield _format_sse(ev_type, data)
                if ev_type == "done":
                    return
        finally:
            with job.lock:
                job.subscribers = [pair for pair in job.subscribers if pair != (loop, q)]

    def attach_project(
        self,
        project_path: str,
        *,
        default_leader: str = "auto",
        force_config: bool = False,
        trust_in_codex: bool = False,
        timeout: float = 60.0,
    ) -> dict[str, Any]:
        """Invoke `tools/attach_cowork.ps1` to mount dev-cowork onto a project directory."""
        if self._attach_runner is not None:
            return self._attach_runner(
                project_path=project_path,
                default_leader=default_leader,
                force_config=force_config,
                trust_in_codex=trust_in_codex,
            )

        if not ATTACH_SCRIPT_PATH.is_file():
            return {
                "ok": False,
                "project_path": project_path,
                "returncode": 1,
                "stdout": "",
                "stderr": f"attach_cowork.ps1 not found at {ATTACH_SCRIPT_PATH}",
            }

        pwsh = shutil.which("powershell.exe") or shutil.which("pwsh") or "powershell.exe"
        cmd = [
            pwsh,
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(ATTACH_SCRIPT_PATH),
            "-ProjectPath",
            project_path,
            "-DefaultLeader",
            default_leader,
        ]
        if force_config:
            cmd.append("-ForceConfig")
        if trust_in_codex:
            cmd.append("-TrustInCodex")

        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                check=False,
            )
            return {
                "ok": proc.returncode == 0,
                "project_path": str(Path(project_path).expanduser().resolve()),
                "returncode": proc.returncode,
                "stdout": proc.stdout or "",
                "stderr": proc.stderr or "",
            }
        except (OSError, subprocess.TimeoutExpired) as exc:
            return {
                "ok": False,
                "project_path": project_path,
                "returncode": 1,
                "stdout": "",
                "stderr": str(exc),
            }


def _format_sse(event_name: str, data: Any) -> str:
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event_name}\ndata: {body}\n\n"
