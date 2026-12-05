"""Offline unit tests for dev-cowork local Web Control Plane (zero LLM calls)."""

from __future__ import annotations

import io
import json
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any

from starlette.routing import Route
from starlette.testclient import TestClient

from server.app import OPENAPI_CONTRACT_PATH, create_app
from server.runner import (
    CommandSpec,
    build_role_commands,
    check_agy_usage,
    extract_assistant_output,
    parse_agy_usage,
    resolve_claude_transport,
)
from server.state import (
    ARTIFACT_WHITELIST,
    DEFAULT_STAGE_MODELS,
    MODEL_PRESETS,
    STAGE_MODEL_ROLES,
    VALID_EFFORTS,
    ArtifactValidationError,
    PathSecurityError,
    build_stage_routing_prompt_block,
    extract_routing_snapshot,
    init_or_load_state,
    parse_review_tags,
    resolve_cowork_artifact,
    validate_chat_id,
)

SAMPLE_AGY_USAGE_EXHAUSTED = (
    "Gemini Models\tWeekly Limit Remaining\t67%\t2026-12-11T16:12:44Z\n"
    "Gemini Models\tFive Hour Limit Remaining\t50%\t2026-12-05T11:23:02Z\n"
    "Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-12T05:25:30Z\n"
    "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-05T10:25:30Z\n"
)

SAMPLE_AGY_USAGE_HEALTHY = (
    "Gemini Models\tWeekly Limit Remaining\t80%\t2026-12-11T16:12:44Z\n"
    "Gemini Models\tFive Hour Limit Remaining\t90%\t2026-12-05T11:23:02Z\n"
    "Claude and GPT models\tWeekly Limit Remaining\t75%\t2026-12-12T05:25:30Z\n"
    "Claude and GPT models\tFive Hour Limit Remaining\t45%\t2026-12-05T10:25:30Z\n"
)

SAMPLE_REVIEW_MD = """# 05 Independent Cross-Family Review Report

> Tag every finding with exactly one routing label: `[FRONTEND]`, `[BACKEND]`, `[DOC]`, or `[DESIGN]`.

## 2. Routed Findings

| ID | Tag | Severity | Source Reviewer | File & Line | Finding & Required Fix | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `R1` | `[BACKEND]` | `MAJOR` | `Claude` | `server/state.py:42` | Enforce symlink boundary check | `OPEN` |
| `R2` | `[FRONTEND]` | `MINOR` | `GPT` | `web/app.js:18` | Close previous EventSource on job switch | `OPEN` |
| `R3` | `[DOC]` | `MINOR` | `Both` | `README.md:10` | Document -Port flag in start_web.ps1 | `OPEN` |
| `R4` | `[DESIGN]` | `BLOCKER` | `Claude` | `.cowork/API_CONTRACT.json` | Add cancel response schema | `OPEN` |

- [FRONTEND] (MAJOR) Fix dark mode badge contrast in topbar

## 3. Routing & Rework Plan (Leader)
- `[DESIGN]` items -> Re-open `cowork-design` and re-freeze spec/contract before coding rework.
- `[BACKEND]` items -> Route to `Operator-Backend` (Codex/GPT) + re-run backend gate.
- `[FRONTEND]` items -> Route to `Operator-Frontend` (Claude) + re-run frontend gate.
- `[DOC]` items -> Route to `Writer` (Gemini) + Leader diff check.
"""


class FakeStreamingProcess:
    """In-memory fake subprocess for deterministic offline JobManager testing."""

    def __init__(
        self,
        *,
        stdout_lines: list[str] | None = None,
        stderr_lines: list[str] | None = None,
        returncode: int = 0,
        block_until_cancelled: bool = False,
        line_delay: float = 0.01,
    ) -> None:
        self._stdout_lines = list(stdout_lines or [])
        self._stderr_lines = list(stderr_lines or [])
        self._returncode = returncode
        self._block = block_until_cancelled
        self._line_delay = line_delay
        self._done_event = threading.Event()
        self._cancelled_event = threading.Event()
        self._exit_code: int | None = None

        self.stdin = io.BytesIO()
        self.stdout = _QueueByteStream()
        self.stderr = _QueueByteStream()

        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self) -> None:
        for line in self._stdout_lines:
            if self._cancelled_event.is_set():
                break
            self.stdout.push((line + "\n").encode("utf-8"))
            if self._line_delay:
                time.sleep(self._line_delay)

        for line in self._stderr_lines:
            if self._cancelled_event.is_set():
                break
            self.stderr.push((line + "\n").encode("utf-8"))

        if self._block:
            self._cancelled_event.wait(timeout=10.0)
            self._exit_code = -15 if self._cancelled_event.is_set() else self._returncode
        else:
            self._exit_code = -15 if self._cancelled_event.is_set() else self._returncode

        self.stdout.close_write()
        self.stderr.close_write()
        self._done_event.set()

    def poll(self) -> int | None:
        return self._exit_code

    def wait(self, timeout: float | None = None) -> int:
        self._done_event.wait(timeout=timeout)
        return int(self._exit_code if self._exit_code is not None else 0)

    def terminate(self) -> None:
        self._cancelled_event.set()

    def kill(self) -> None:
        self._cancelled_event.set()


class _QueueByteStream:
    """Thread-safe blocking byte stream supporting readline() -> b'' on EOF."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._chunks: list[bytes] = []
        self._closed = False

    def push(self, data: bytes) -> None:
        with self._cond:
            if not self._closed:
                self._chunks.append(data)
                self._cond.notify_all()

    def close_write(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

    def readline(self) -> bytes:
        with self._cond:
            while not self._chunks and not self._closed:
                self._cond.wait(timeout=0.5)
            if self._chunks:
                return self._chunks.pop(0)
            return b""

    def close(self) -> None:
        self.close_write()


def _parse_sse_events(raw_text: str) -> list[tuple[str, Any]]:
    events: list[tuple[str, Any]] = []
    cur_event = "message"
    cur_data: list[str] = []
    for line in raw_text.splitlines():
        if line.startswith(":"):
            continue
        if line == "":
            if cur_data:
                joined = "\n".join(cur_data)
                try:
                    parsed = json.loads(joined)
                except json.JSONDecodeError:
                    parsed = joined
                events.append((cur_event, parsed))
                cur_event = "message"
                cur_data = []
            continue
        if line.startswith("event:"):
            cur_event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            cur_data.append(line.split(":", 1)[1].strip())
    if cur_data:
        joined = "\n".join(cur_data)
        try:
            parsed = json.loads(joined)
        except json.JSONDecodeError:
            parsed = joined
        events.append((cur_event, parsed))
    return events


# ─── Pure unit tests (state & runner) ────────────────────────────────────────


class TestStateAndParsing(unittest.TestCase):
    def test_resolve_cowork_artifact_blocks_traversal_and_non_whitelist(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for bad in ("../secret.txt", "..\\secret.txt", "sub/file.md", "C:drive.md", "bad\x00.md"):
                with self.assertRaises(PathSecurityError):
                    resolve_cowork_artifact(root, bad)

            with self.assertRaises(ArtifactValidationError):
                resolve_cowork_artifact(root, "not_allowed.md")

            for valid in ARTIFACT_WHITELIST:
                resolved = resolve_cowork_artifact(root, valid)
                self.assertEqual(resolved.name, valid)
                self.assertEqual(resolved.parent, (root / ".cowork").resolve())

    def test_parse_agy_usage_tsv_and_alt_formats(self) -> None:
        parsed = parse_agy_usage(SAMPLE_AGY_USAGE_EXHAUSTED)
        self.assertTrue(parsed["available"])
        self.assertIsNone(parsed["error"])
        self.assertEqual(parsed["gemini"]["5h_pct"], 50)
        self.assertEqual(parsed["gemini"]["5h_reset"], "2026-12-05T11:23:02Z")
        self.assertEqual(parsed["gemini"]["weekly_pct"], 67)
        self.assertEqual(parsed["gemini"]["weekly_reset"], "2026-12-11T16:12:44Z")
        self.assertEqual(parsed["claude_gpt"]["5h_pct"], 0)
        self.assertEqual(parsed["claude_gpt"]["5h_reset"], "2026-12-05T10:25:30Z")
        self.assertEqual(parsed["claude_gpt"]["weekly_pct"], 50)
        self.assertEqual(parsed["claude_gpt"]["weekly_reset"], "2026-12-12T05:25:30Z")

        alt_text = (
            "Gemini 5h: 82% resets 2026-12-05T12:00:00Z\n"
            "Gemini weekly: 91% resets 2026-12-11T12:00:00Z\n"
            "Claude/GPT 5-hour: 15% resets 2026-12-05T12:00:00Z\n"
            "Claude/GPT weekly: 40% resets 2026-12-11T12:00:00Z\n"
        )
        alt = parse_agy_usage(alt_text)
        self.assertTrue(alt["available"])
        self.assertEqual(alt["gemini"]["5h_pct"], 82)
        self.assertFalse(alt["gemini"]["5h_disabled"])
        self.assertFalse(alt["gemini"]["weekly_disabled"])
        self.assertEqual(alt["claude_gpt"]["5h_pct"], 15)
        self.assertFalse(alt["claude_gpt"]["5h_disabled"])

    def test_parse_agy_usage_disabled_and_unparsed_and_fallback(self) -> None:
        disabled_output = (
            "Gemini Models\tWeekly Limit Remaining\t67%\t2026-12-11T16:12:44Z\n"
            "Gemini Models\tFive Hour Limit Remaining\t50%\t2026-12-05T11:23:02Z\n"
            "Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-12T05:25:30Z\n"
            "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\n"
        )
        parsed = parse_agy_usage(disabled_output)
        self.assertTrue(parsed["available"])
        self.assertIsNone(parsed["error"])
        self.assertEqual(parsed["gemini"]["5h_pct"], 50)
        self.assertFalse(parsed["gemini"]["5h_disabled"])
        self.assertFalse(parsed["gemini"]["weekly_disabled"])

        self.assertEqual(parsed["claude_gpt"]["5h_pct"], 0)
        self.assertTrue(parsed["claude_gpt"]["5h_disabled"])
        self.assertIsNone(parsed["claude_gpt"]["5h_reset"])
        self.assertEqual(parsed["claude_gpt"]["weekly_pct"], 50)
        self.assertFalse(parsed["claude_gpt"]["weekly_disabled"])

        # Truly unparsed lines remain None with disabled=False
        partial = parse_agy_usage("Gemini Models\tWeekly Limit Remaining\t70%\t2026-12-11T16:12:44Z\n")
        self.assertTrue(partial["available"])
        self.assertIsNone(partial["gemini"]["5h_pct"])
        self.assertFalse(partial["gemini"]["5h_disabled"])
        self.assertIsNone(partial["claude_gpt"]["5h_pct"])
        self.assertFalse(partial["claude_gpt"]["5h_disabled"])

        # resolve_claude_transport triggers fallback with explicit disabled reason
        d_review = resolve_claude_transport("auto", parsed, allow_neon_fallback=False, role="designer")
        self.assertEqual(d_review["transport"], "claude-review")
        self.assertTrue(d_review["fallback_used"])
        self.assertFalse(d_review["quota_ok"])
        self.assertIn("disabled", d_review["reason"].lower())

        d_neon = resolve_claude_transport(
            "auto", parsed, allow_neon_fallback=True, role="operator_frontend"
        )
        self.assertEqual(d_neon["transport"], "antigravity-exec")
        self.assertEqual(d_neon["model"], "gemini-4-neon-high")
        self.assertTrue(d_neon["fallback_used"])
        self.assertIn("disabled", d_neon["reason"].lower())

    def test_check_agy_usage_mocked(self) -> None:
        def fake_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
            self.assertEqual(cmd[1], "usage")
            return subprocess.CompletedProcess(
                cmd, 0, stdout=SAMPLE_AGY_USAGE_HEALTHY, stderr=""
            )

        res = check_agy_usage("fake-agy.exe", runner=fake_run)
        self.assertTrue(res["available"])
        self.assertEqual(res["claude_gpt"]["5h_pct"], 45)
        self.assertEqual(res["gemini"]["weekly_pct"], 80)

        def fake_fail(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="not logged in")

        fail_res = check_agy_usage("fake-agy.exe", runner=fake_fail)
        self.assertFalse(fail_res["available"])
        self.assertIn("not logged in", fail_res["error"])

    def test_resolve_claude_transport_routing_rules(self) -> None:
        healthy = parse_agy_usage(SAMPLE_AGY_USAGE_HEALTHY)
        exhausted = parse_agy_usage(SAMPLE_AGY_USAGE_EXHAUSTED)
        all_zero = parse_agy_usage(
            "Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-05T11:23:02Z\n"
            "Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-11T16:12:44Z\n"
            "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-05T10:25:30Z\n"
            "Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-12T05:25:30Z\n"
        )

        # 1. auto + healthy -> antigravity-exec (claude-opus-5-5-high)
        d1 = resolve_claude_transport("auto", healthy, allow_neon_fallback=False)
        self.assertEqual(d1["transport"], "antigravity-exec")
        self.assertEqual(d1["model"], "claude-opus-5-5-high")
        self.assertFalse(d1["fallback_used"])

        # 2. auto + 5h=0 + no neon fallback -> claude-review with explicit reason
        d2 = resolve_claude_transport("auto", exhausted, allow_neon_fallback=False)
        self.assertEqual(d2["transport"], "claude-review")
        self.assertTrue(d2["fallback_used"])
        self.assertIn("5h quota exhausted", d2["reason"])

        # 3. auto + 5h=0 + neon fallback enabled + operator_frontend -> gemini-4-neon-high
        d3 = resolve_claude_transport(
            "auto", exhausted, allow_neon_fallback=True, role="operator_frontend"
        )
        self.assertEqual(d3["transport"], "antigravity-exec")
        self.assertEqual(d3["model"], "gemini-4-neon-high")
        self.assertTrue(d3["fallback_used"])
        self.assertIn("gemini-4-neon-high", d3["reason"])

        # 4. auto + 5h=0 + neon fallback enabled + designer -> still claude-review (never neon)
        d4 = resolve_claude_transport(
            "auto", exhausted, allow_neon_fallback=True, role="designer"
        )
        self.assertEqual(d4["transport"], "claude-review")
        self.assertTrue(d4["fallback_used"])

        # 5. auto + both pools exhausted + neon fallback -> claude-review
        d5 = resolve_claude_transport(
            "auto", all_zero, allow_neon_fallback=True, role="operator_frontend"
        )
        self.assertEqual(d5["transport"], "claude-review")
        self.assertTrue(d5["fallback_used"])

        # 6. forced agy strictly obeyed even at 0%
        d6 = resolve_claude_transport("agy", exhausted, allow_neon_fallback=True)
        self.assertEqual(d6["transport"], "antigravity-exec")
        self.assertEqual(d6["model"], "claude-opus-5-5-high")
        self.assertFalse(d6["fallback_used"])

        # 7. forced claude-review strictly obeyed even when healthy
        d7 = resolve_claude_transport("claude-review", healthy, allow_neon_fallback=True)
        self.assertEqual(d7["transport"], "claude-review")
        self.assertFalse(d7["fallback_used"])

    def test_parse_review_tags_extracts_items_and_skips_legends(self) -> None:
        items = parse_review_tags(SAMPLE_REVIEW_MD)
        self.assertEqual(len(items), 5)

        by_id = {item["id"]: item for item in items}
        self.assertEqual(by_id["R1"]["tag"], "BACKEND")
        self.assertEqual(by_id["R1"]["severity"], "MAJOR")
        self.assertEqual(by_id["R1"]["target_role"], "operator_backend")
        self.assertIn("symlink", by_id["R1"]["summary"].lower())
        self.assertIsInstance(by_id["R1"]["line"], int)

        self.assertEqual(by_id["R2"]["tag"], "FRONTEND")
        self.assertEqual(by_id["R2"]["severity"], "MINOR")
        self.assertEqual(by_id["R2"]["target_role"], "operator_frontend")

        self.assertEqual(by_id["R3"]["tag"], "DOC")
        self.assertEqual(by_id["R3"]["target_role"], "writer")

        self.assertEqual(by_id["R4"]["tag"], "DESIGN")
        self.assertEqual(by_id["R4"]["severity"], "BLOCKER")
        self.assertEqual(by_id["R4"]["target_role"], "designer")

        bullet = [item for item in items if item["id"] not in {"R1", "R2", "R3", "R4"}][0]
        self.assertEqual(bullet["tag"], "FRONTEND")
        self.assertEqual(bullet["severity"], "MAJOR")
        self.assertIn("dark mode", bullet["summary"].lower())

    def test_stage_models_backward_compat_and_strategy_a_diff(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cowork = root / ".cowork"
            cowork.mkdir(parents=True, exist_ok=True)
            # Legacy STATE.json without stage_models
            (cowork / "STATE.json").write_text(
                json.dumps(
                    {
                        "schema_version": "1.0",
                        "active_leader": "codex",
                        "claude_transport": "auto",
                        "frontend_fallback_neon": False,
                        "stage_status": {"leader": "idle"},
                    }
                ),
                encoding="utf-8",
            )
            state = init_or_load_state(root)
            self.assertEqual(set(state["stage_models"].keys()), set(STAGE_MODEL_ROLES))
            self.assertEqual(state["stage_models"]["leader"], DEFAULT_STAGE_MODELS["leader"])
            self.assertEqual(
                state["stage_models"]["reviewer_gpt"], DEFAULT_STAGE_MODELS["reviewer_gpt"]
            )

            # Strategy A: Turn 1 full -> Turn 2 unchanged empty -> Turn 3 writer delta only
            full_block = build_stage_routing_prompt_block(state, previous_snapshot=None)
            self.assertIn("Stage Model & Reasoning Effort Routing Policy", full_block)
            for role in STAGE_MODEL_ROLES:
                self.assertIn(f"- {role}:", full_block)

            snap1 = extract_routing_snapshot(state)
            self.assertEqual(
                build_stage_routing_prompt_block(state, previous_snapshot=snap1), ""
            )

            state_mod = dict(state)
            state_mod["stage_models"] = {
                **state["stage_models"],
                "writer": {"model": "gemini-4-neon-xhigh", "effort": "xhigh"},
            }
            delta_block = build_stage_routing_prompt_block(
                state_mod, previous_snapshot=snap1
            )
            self.assertIn("Stage Routing Policy Delta", delta_block)
            self.assertIn("writer: model=gemini-4-neon-xhigh, effort=xhigh", delta_block)
            for unchanged in (
                "leader",
                "designer",
                "operator_frontend",
                "operator_backend",
                "reviewer_claude",
                "reviewer_gpt",
            ):
                self.assertNotIn(f"- {unchanged}:", delta_block)

    def test_build_role_commands_stage_models_efforts_resume_and_dual_reviewer(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            healthy = parse_agy_usage(SAMPLE_AGY_USAGE_HEALTHY)
            bins = {
                "python": "mock-python.exe",
                "codex": "mock-codex.exe",
                "agy": "mock-agy.exe",
                "claude": "mock-claude.exe",
            }
            custom_stage_models = {
                "leader": {"model": "gpt-5.4", "effort": "high"},
                "designer": {"model": "claude-sonnet-5-5-high", "effort": "medium"},
                "operator_frontend": {"model": "claude-opus-5-5-medium", "effort": "low"},
                "operator_backend": {"model": "o3", "effort": "max"},
                "writer": {"model": "gemini-4-neon-xhigh", "effort": "xhigh"},
                "reviewer_claude": {"model": "claude-sonnet-5-5-medium", "effort": "medium"},
                "reviewer_gpt": {"model": "gpt-6-astra", "effort": "xhigh"},
            }

            # 1. Codex CLI (-m + -c model_reasoning_effort=... + resume)
            backend_spec = build_role_commands(
                "operator_backend",
                "build api",
                root,
                stage_models=custom_stage_models,
                binaries=bins,
            )[0]
            self.assertEqual(backend_spec.model, "o3")
            self.assertEqual(backend_spec.effort, "max")
            self.assertIn("-m", backend_spec.argv)
            self.assertIn("o3", backend_spec.argv)
            self.assertIn("model_reasoning_effort=max", backend_spec.argv)

            codex_resume = build_role_commands(
                "leader",
                "follow up",
                root,
                active_leader="codex",
                stage_models=custom_stage_models,
                resume_thread_id="thr-codex-99",
                binaries=bins,
            )[0]
            self.assertEqual(codex_resume.argv[1:3], ["exec", "resume"])
            self.assertIn("thr-codex-99", codex_resume.argv)
            self.assertIn("model_reasoning_effort=high", codex_resume.argv)
            self.assertEqual(codex_resume.argv[-1], "-")

            # 2. Antigravity CLI (--model + --effort + --conversation)
            writer_spec = build_role_commands(
                "writer",
                "update readme",
                root,
                stage_models=custom_stage_models,
                resume_thread_id="conv-agy-42",
                binaries=bins,
            )[0]
            self.assertIn("--model", writer_spec.argv)
            self.assertIn("gemini-4-neon-xhigh", writer_spec.argv)
            self.assertIn("--effort", writer_spec.argv)
            self.assertIn("xhigh", writer_spec.argv)
            self.assertIn("--conversation", writer_spec.argv)
            self.assertIn("conv-agy-42", writer_spec.argv)

            # 3. Claude CLI (--model + --effort + --resume)
            claude_spec = build_role_commands(
                "designer",
                "design spec",
                root,
                claude_transport="claude-review",
                stage_models={
                    **custom_stage_models,
                    "designer": {"model": "claude-sonnet-5", "effort": "max"},
                },
                resume_thread_id="sess-claude-77",
                binaries=bins,
            )[0]
            self.assertEqual(claude_spec.transport, "claude-review")
            self.assertIn("--model", claude_spec.argv)
            self.assertIn("claude-sonnet-5", claude_spec.argv)
            self.assertIn("--effort", claude_spec.argv)
            self.assertIn("max", claude_spec.argv)
            self.assertIn("--resume", claude_spec.argv)
            self.assertIn("sess-claude-77", claude_spec.argv)

            # 4. reviewer_dual independently reads reviewer_claude & reviewer_gpt
            dual_specs = build_role_commands(
                "reviewer_dual",
                "audit code",
                root,
                claude_transport="auto",
                usage=healthy,
                stage_models=custom_stage_models,
                binaries=bins,
            )
            self.assertEqual(len(dual_specs), 2)
            rc_spec, rg_spec = dual_specs
            self.assertEqual(rc_spec.label, "reviewer_claude")
            self.assertEqual(rc_spec.model, "claude-sonnet-5-5-medium")
            self.assertEqual(rc_spec.effort, "medium")
            self.assertIn("claude-sonnet-5-5-medium", rc_spec.argv)
            self.assertIn("--effort", rc_spec.argv)
            self.assertIn("medium", rc_spec.argv)

            self.assertEqual(rg_spec.label, "reviewer_gpt")
            self.assertEqual(rg_spec.model, "gpt-6-astra")
            self.assertEqual(rg_spec.effort, "xhigh")
            self.assertIn("gpt-6-astra", rg_spec.argv)
            self.assertIn("model_reasoning_effort=xhigh", rg_spec.argv)

            # 5. Request-level model_override & effort_override take precedence
            override_spec = build_role_commands(
                "operator_backend",
                "quick fix",
                root,
                stage_models=custom_stage_models,
                model_override="gpt-6.2-sol",
                effort_override="low",
                binaries=bins,
            )[0]
            self.assertEqual(override_spec.model, "gpt-6.2-sol")
            self.assertEqual(override_spec.effort, "low")
            self.assertIn("model_reasoning_effort=low", override_spec.argv)

    def test_extract_assistant_output_strips_control_noise_and_keeps_markdown(self) -> None:
        logs = [
            {"seq": 1, "stream": "system", "text": "Starting role=leader ..."},
            {"seq": 2, "stream": "stdout", "text": '{"type":"thread.started","thread_id":"thr-1"}'},
            {"seq": 3, "stream": "stdout", "text": '{"type":"turn.started"}'},
            {
                "seq": 4,
                "stream": "stdout",
                "text": json.dumps(
                    {
                        "type": "item.completed",
                        "item": {
                            "type": "agent_message",
                            "text": "## Plan\n\n- Step 1\n- Step 2",
                        },
                    }
                ),
            },
            {"seq": 5, "stream": "stdout", "text": '{"type":"turn.completed","usage":{"input_tokens":10}}'},
            {"seq": 6, "stream": "stderr", "text": "debug trace"},
        ]
        extracted = extract_assistant_output(logs, status="completed")
        self.assertEqual(extracted, "## Plan\n\n- Step 1\n- Step 2")

        # Validate chat_id traversal guards directly
        for bad_id in ("../evil", "..\\evil", "abc", "bad/id", "bad.id", "x" * 65, "bad id"):
            with self.assertRaises(ArtifactValidationError):
                validate_chat_id(bad_id)
        self.assertEqual(validate_chat_id("chat_ab12-CD34"), "chat_ab12-CD34")


# ─── HTTP & SSE integration tests with Starlette TestClient ──────────────────


class TestControlPlaneAPI(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.project_dir = Path(self._tmp.name) / "demo-project"
        self.project_dir.mkdir(parents=True, exist_ok=True)
        self.quota_calls = 0
        self.quota_payload = parse_agy_usage(SAMPLE_AGY_USAGE_EXHAUSTED)
        self.spawned_specs: list[CommandSpec] = []
        self.next_block_cancel = False

        def mock_usage() -> dict[str, Any]:
            self.quota_calls += 1
            return dict(self.quota_payload)

        def mock_spawner(spec: CommandSpec) -> FakeStreamingProcess:
            self.spawned_specs.append(spec)
            if self.next_block_cancel:
                return FakeStreamingProcess(
                    stdout_lines=["booting long task..."],
                    block_until_cancelled=True,
                    line_delay=0.01,
                )
            return FakeStreamingProcess(
                stdout_lines=[
                    f'{{"type":"thread.started","thread_id":"thr-{spec.label}-001"}}',
                    f"hello from {spec.label}",
                ],
                stderr_lines=[f"diag:{spec.label}"],
                returncode=0,
                line_delay=0.005,
            )

        def mock_attach(**kwargs: Any) -> dict[str, Any]:
            target = Path(kwargs["project_path"]).resolve()
            (target / ".cowork").mkdir(parents=True, exist_ok=True)
            (target / ".cowork" / "config.json").write_text(
                json.dumps({"default_leader": kwargs.get("default_leader", "auto")}),
                encoding="utf-8",
            )
            return {
                "ok": True,
                "project_path": str(target),
                "returncode": 0,
                "stdout": "=== dev-cowork attached successfully ===\n",
                "stderr": "",
            }

        self.app = create_app(
            usage_checker=mock_usage,
            process_spawner=mock_spawner,
            attach_runner=mock_attach,
            binaries_detector=lambda: {
                "python": "mock-python.exe",
                "codex": "mock-codex.exe",
                "agy": "mock-agy.exe",
                "claude": "mock-claude.exe",
            },
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self._tmp.cleanup()

    def test_health_and_static_index(self) -> None:
        resp = self.client.get("/api/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["host_binding"], "127.0.0.1:8765")
        self.assertIsNone(data["active_project"])
        self.assertEqual(set(data["binaries"].keys()), {"python", "codex", "agy", "claude"})

        index_resp = self.client.get("/")
        self.assertEqual(index_resp.status_code, 200)
        self.assertIn("text/html", index_resp.headers.get("content-type", ""))
        self.assertIn("dev-cowork", index_resp.text)

        not_found = self.client.get("/api/does-not-exist")
        self.assertEqual(not_found.status_code, 404)
        self.assertEqual(not_found.json()["error"], "not_found")

    def test_project_select_attach_and_no_project_guard(self) -> None:
        # Before selecting a project
        self.assertEqual(self.client.get("/api/state").status_code, 409)

        # Missing directory
        missing = self.client.post(
            "/api/projects/select",
            json={"project_path": str(self.project_dir / "nonexistent")},
        )
        self.assertEqual(missing.status_code, 404)

        # Valid selection
        sel = self.client.post(
            "/api/projects/select",
            json={"project_path": str(self.project_dir)},
        )
        self.assertEqual(sel.status_code, 200)
        body = sel.json()
        self.assertEqual(body["active_project"], str(self.project_dir.resolve()))
        self.assertTrue((self.project_dir / ".cowork" / "STATE.json").is_file())

        listed = self.client.get("/api/projects").json()
        self.assertEqual(listed["active_project"], str(self.project_dir.resolve()))
        self.assertEqual(len(listed["projects"]), 1)

        # Mock attach
        attach_resp = self.client.post(
            "/api/projects/attach",
            json={"project_path": str(self.project_dir), "default_leader": "codex"},
        )
        self.assertEqual(attach_resp.status_code, 200)
        self.assertTrue(attach_resp.json()["attached"])
        self.assertIn("attached successfully", attach_resp.json()["stdout"])

    def test_artifact_rw_and_path_traversal_blocked(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})

        # Traversal attempts blocked with 403
        for bad_url in (
            "/api/artifacts/..%2Fsecret.txt",
            "/api/artifacts/..%2F..%2FWindows%2Fwin.ini",
            "/api/artifacts/foo%5Cbar.md",
        ):
            r_get = self.client.get(bad_url)
            self.assertEqual(r_get.status_code, 403, f"Expected 403 for GET {bad_url}")
            self.assertEqual(r_get.json()["error"], "path_traversal_blocked")

            r_put = self.client.put(bad_url, json={"content": "pwned"})
            self.assertEqual(r_put.status_code, 403, f"Expected 403 for PUT {bad_url}")

        # Non-whitelisted filename blocked with 400
        bad_name = self.client.get("/api/artifacts/evil.py")
        self.assertEqual(bad_name.status_code, 400)
        self.assertEqual(bad_name.json()["error"], "artifact_not_whitelisted")

        # List whitelisted artifacts
        listing = self.client.get("/api/artifacts")
        self.assertEqual(listing.status_code, 200)
        names = [a["name"] for a in listing.json()["artifacts"]]
        self.assertEqual(tuple(names), ARTIFACT_WHITELIST)

        # Write & read markdown artifact
        put_md = self.client.put(
            "/api/artifacts/01_TASK_BRIEF.md",
            json={"content": "# Task Brief\nBuild control plane\n"},
        )
        self.assertEqual(put_md.status_code, 200)
        self.assertTrue(put_md.json()["exists"])

        get_md = self.client.get("/api/artifacts/01_TASK_BRIEF.md")
        self.assertEqual(get_md.status_code, 200)
        self.assertIn("Build control plane", get_md.json()["content"])

        # JSON validation on API_CONTRACT.json
        bad_json = self.client.put(
            "/api/artifacts/API_CONTRACT.json", json={"content": "{not valid json"}
        )
        self.assertEqual(bad_json.status_code, 400)
        self.assertEqual(bad_json.json()["error"], "invalid_json")

        good_json = self.client.put(
            "/api/artifacts/API_CONTRACT.json", json={"content": '{"openapi": "3.1.0"}\n'}
        )
        self.assertEqual(good_json.status_code, 200)

    def test_state_config_patch_and_quota_cache_refresh(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})

        # Default GET /api/quota uses cache without calling agy usage
        q0 = self.client.get("/api/quota").json()
        self.assertEqual(self.quota_calls, 0)
        self.assertFalse(q0["available"])
        self.assertEqual(set(q0["cli_status"].keys()), {"codex", "agy", "claude"})
        for cli_key, cli_info in q0["cli_status"].items():
            self.assertEqual(set(cli_info.keys()), {"name", "available"}, f"Unexpected keys in cli_status[{cli_key}]")
            self.assertTrue(cli_info["available"])
            self.assertNotIn("mock-", cli_info["name"])

        # Refresh invokes checker once
        q1 = self.client.get("/api/quota?refresh=1").json()
        self.assertEqual(self.quota_calls, 1)
        self.assertTrue(q1["available"])
        self.assertEqual(q1["claude_gpt"]["5h_pct"], 0)
        self.assertFalse(q1["claude_gpt"]["5h_disabled"])
        self.assertFalse(q1["claude_gpt"]["weekly_disabled"])
        self.assertEqual(q1["routing"]["operator_frontend"]["transport"], "claude-review")
        self.assertEqual(set(q1["cli_status"].keys()), {"codex", "agy", "claude"})
        self.assertTrue(q1["cli_status"]["agy"]["available"])

        # Subsequent GET /api/quota serves cache
        q2 = self.client.get("/api/quota").json()
        self.assertEqual(self.quota_calls, 1)
        self.assertTrue(q2["cached"])

        # Enable frontend_fallback_neon & switch active_leader
        patch = self.client.patch(
            "/api/state/config",
            json={
                "active_leader": "antigravity",
                "claude_transport": "auto",
                "frontend_fallback_neon": True,
            },
        )
        self.assertEqual(patch.status_code, 200)
        patched = patch.json()
        self.assertEqual(patched["active_leader"], "antigravity")
        self.assertTrue(patched["frontend_fallback_neon"])
        self.assertEqual(patched["routing"]["operator_frontend"]["model"], "gemini-4-neon-high")
        self.assertEqual(patched["routing"]["designer"]["transport"], "claude-review")

        # Invalid config rejected
        bad_patch = self.client.patch("/api/state/config", json={"active_leader": "unknown"})
        self.assertEqual(bad_patch.status_code, 400)

    def test_review_tags_endpoint_and_git_status(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})

        # Empty before report exists
        empty_tags = self.client.get("/api/review/tags").json()
        self.assertFalse(empty_tags["exists"])
        self.assertEqual(empty_tags["total"], 0)

        # Write report & inspect tags
        self.client.put(
            "/api/artifacts/05_REVIEW_REPORT.md", json={"content": SAMPLE_REVIEW_MD}
        )
        tags = self.client.get("/api/review/tags").json()
        self.assertTrue(tags["exists"])
        self.assertEqual(tags["total"], 5)
        self.assertEqual(tags["counts"]["FRONTEND"], 2)
        self.assertEqual(tags["counts"]["BACKEND"], 1)
        self.assertEqual(tags["counts"]["DOC"], 1)
        self.assertEqual(tags["counts"]["DESIGN"], 1)

        # Non-git dir status
        git0 = self.client.get("/api/git/status").json()
        self.assertFalse(git0["is_git_repo"])

        # Initialize git repo & verify read-only status
        subprocess.run(
            ["git", "init", "-b", "main"],
            cwd=str(self.project_dir),
            capture_output=True,
            check=True,
        )
        (self.project_dir / "hello.txt").write_text("hi\n", encoding="utf-8")
        git1 = self.client.get("/api/git/status").json()
        self.assertTrue(git1["is_git_repo"])
        self.assertEqual(git1["branch"], "main")
        self.assertTrue(git1["dirty"])
        self.assertTrue(any(e["path"] == "hello.txt" for e in git1["entries"]))

    def test_mock_job_run_stream_state_writeback_and_dual_reviewer(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})
        self.client.get("/api/quota?refresh=1")

        # 1. Run backend job & stream SSE until done
        run_resp = self.client.post(
            "/api/jobs/run",
            json={"role": "operator_backend", "prompt": "implement endpoint"},
        )
        self.assertEqual(run_resp.status_code, 202)
        job = run_resp.json()
        job_id = job["job_id"]
        self.assertEqual(job["transport"], "codex-exec")

        stream_resp = self.client.get(f"/api/jobs/{job_id}/stream")
        self.assertEqual(stream_resp.status_code, 200)
        self.assertIn("text/event-stream", stream_resp.headers.get("content-type", ""))
        events = _parse_sse_events(stream_resp.text)
        event_names = [e[0] for e in events]
        self.assertIn("status", event_names)
        self.assertIn("log", event_names)
        self.assertEqual(event_names[-1], "done")

        done_payload = events[-1][1]
        self.assertEqual(done_payload["status"], "completed")
        self.assertEqual(done_payload["exit_code"], 0)
        self.assertEqual(done_payload["thread_id"], "thr-operator_backend-001")

        # Verify STATE.json automatic writeback
        state = self.client.get("/api/state").json()
        self.assertEqual(state["stage_status"]["operator_backend"], "passed")
        self.assertEqual(state["threads"]["operator_backend"], "thr-operator_backend-001")
        self.assertEqual(len(state["history"]), 1)
        self.assertEqual(state["history"][0]["job_id"], job_id)

        # 2. Run reviewer_dual (spawns 2 parallel specs)
        dual_resp = self.client.post(
            "/api/jobs/run",
            json={"role": "reviewer_dual", "prompt": "review diff independently"},
        )
        self.assertEqual(dual_resp.status_code, 202)
        dual_id = dual_resp.json()["job_id"]
        dual_stream = self.client.get(f"/api/jobs/{dual_id}/stream")
        dual_events = _parse_sse_events(dual_stream.text)
        log_texts = [d["text"] for name, d in dual_events if name == "log"]
        self.assertTrue(any("[reviewer_claude]" in t for t in log_texts))
        self.assertTrue(any("[reviewer_gpt]" in t for t in log_texts))
        self.assertEqual(dual_events[-1][1]["status"], "completed")

    def test_mock_job_cancel(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})
        self.next_block_cancel = True

        run_resp = self.client.post(
            "/api/jobs/run",
            json={"role": "writer", "prompt": "write long docs"},
        )
        self.assertEqual(run_resp.status_code, 202)
        job_id = run_resp.json()["job_id"]

        # Wait briefly so fake process starts
        time.sleep(0.05)

        cancel_resp = self.client.post(f"/api/jobs/{job_id}/cancel")
        self.assertEqual(cancel_resp.status_code, 200)

        stream_resp = self.client.get(f"/api/jobs/{job_id}/stream")
        events = _parse_sse_events(stream_resp.text)
        self.assertEqual(events[-1][0], "done")
        self.assertEqual(events[-1][1]["status"], "cancelled")

        state = self.client.get("/api/state").json()
        self.assertEqual(state["stage_status"]["writer"], "cancelled")

    def test_global_events_sse_and_openapi_contract_alignment(self) -> None:
        ev_resp = self.client.get("/api/events?once=1")
        self.assertEqual(ev_resp.status_code, 200)
        self.assertIn("text/event-stream", ev_resp.headers.get("content-type", ""))
        events = _parse_sse_events(ev_resp.text)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0][0], "connected")

        # Validate OpenAPI JSON endpoint & exact alignment with Starlette routes
        oa_resp = self.client.get("/api/openapi.json")
        self.assertEqual(oa_resp.status_code, 200)
        spec = oa_resp.json()
        self.assertEqual(spec["openapi"], "3.1.0")
        self.assertEqual(spec, json.loads(OPENAPI_CONTRACT_PATH.read_text(encoding="utf-8")))

        # Check every registered /api/* route (except catch-all {rest:path}) is documented in openapi_contract.json
        documented_paths = spec["paths"]
        for route in self.app.routes:
            if not isinstance(route, Route):
                continue
            if not route.path.startswith("/api/") or "{rest:path}" in route.path:
                continue
            normalized_path = route.path.replace(":path}", "}")
            self.assertIn(
                normalized_path,
                documented_paths,
                f"Route {normalized_path} missing from openapi_contract.json",
            )
            for method in route.methods or set():
                if method == "HEAD":
                    continue
                self.assertIn(
                    method.lower(),
                    documented_paths[normalized_path],
                    f"Method {method} for {normalized_path} missing from openapi_contract.json",
                )

        # Also verify every documented OpenAPI path/method is backed by a registered Starlette route
        registered_routes: dict[str, set[str]] = {}
        for route in self.app.routes:
            if isinstance(route, Route) and route.path.startswith("/api/") and "{rest:path}" not in route.path:
                norm = route.path.replace(":path}", "}")
                registered_routes.setdefault(norm, set()).update(
                    m.lower() for m in (route.methods or set()) if m != "HEAD"
                )
        for doc_path, ops in documented_paths.items():
            self.assertIn(doc_path, registered_routes, f"OpenAPI path {doc_path} not registered")
            for method in ops:
                self.assertIn(
                    method.lower(),
                    registered_routes[doc_path],
                    f"OpenAPI method {method} for {doc_path} not registered",
                )

        # Verify chat_updated SSE event is documented
        sse_events = spec["paths"]["/api/events"]["get"]["x-sse-events"]
        self.assertIn("chat_updated", sse_events)

    def test_models_endpoint_and_stage_models_config_patch(self) -> None:
        # Works before project selection (returns defaults)
        pre = self.client.get("/api/models")
        self.assertEqual(pre.status_code, 200)
        pre_data = pre.json()
        self.assertEqual(pre_data["presets"], MODEL_PRESETS)
        self.assertEqual(tuple(pre_data["efforts"]), VALID_EFFORTS)
        self.assertEqual(pre_data["default_stage_models"], DEFAULT_STAGE_MODELS)
        self.assertEqual(pre_data["stage_models"], DEFAULT_STAGE_MODELS)
        self.assertIn("Stage Model & Reasoning Effort Routing Policy", pre_data["leader_prompt_preview"])

        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})

        # Partial update of writer & reviewer_gpt
        patch_resp = self.client.patch(
            "/api/state/config",
            json={
                "stage_models": {
                    "writer": {"model": "gemini-4-neon-xhigh", "effort": "xhigh"},
                    "reviewer_gpt": {"effort": "max"},
                }
            },
        )
        self.assertEqual(patch_resp.status_code, 200)
        patched = patch_resp.json()
        self.assertEqual(
            patched["stage_models"]["writer"],
            {"model": "gemini-4-neon-xhigh", "effort": "xhigh"},
        )
        self.assertEqual(
            patched["stage_models"]["reviewer_gpt"],
            {"model": DEFAULT_STAGE_MODELS["reviewer_gpt"]["model"], "effort": "max"},
        )
        self.assertEqual(patched["state"]["stage_models"], patched["stage_models"])
        self.assertIn("writer: model=gemini-4-neon-xhigh, effort=xhigh", patched["leader_prompt_preview"])

        # GET /api/models reflects updated project stage_models
        models_now = self.client.get("/api/models").json()
        self.assertEqual(models_now["stage_models"]["writer"]["model"], "gemini-4-neon-xhigh")
        self.assertEqual(models_now["stage_models"]["reviewer_gpt"]["effort"], "max")

        # Invalid effort rejected with 400
        bad_effort = self.client.patch(
            "/api/state/config",
            json={"stage_models": {"writer": {"effort": "ultra"}}},
        )
        self.assertEqual(bad_effort.status_code, 400)

        # Empty model rejected with 400
        bad_model = self.client.patch(
            "/api/state/config",
            json={"stage_models": {"leader": {"model": "   "}}},
        )
        self.assertEqual(bad_model.status_code, 400)

        # Unknown stage role rejected with 400
        bad_role = self.client.patch(
            "/api/state/config",
            json={"stage_models": {"unknown_role": {"model": "o3"}}},
        )
        self.assertEqual(bad_role.status_code, 400)

        # reset_stage_models restores all 7 roles to defaults
        reset_resp = self.client.patch(
            "/api/state/config",
            json={"reset_stage_models": True},
        )
        self.assertEqual(reset_resp.status_code, 200)
        self.assertEqual(reset_resp.json()["stage_models"], DEFAULT_STAGE_MODELS)

    def test_single_step_leader_job_auto_injects_routing_and_dual_reviewer_uses_stage_models(self) -> None:
        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})
        self.quota_payload = parse_agy_usage(SAMPLE_AGY_USAGE_HEALTHY)
        self.client.get("/api/quota?refresh=1")

        self.client.patch(
            "/api/state/config",
            json={
                "stage_models": {
                    "leader": {"model": "gpt-5.4", "effort": "high"},
                    "reviewer_claude": {"model": "claude-sonnet-5-5-high", "effort": "medium"},
                    "reviewer_gpt": {"model": "o3", "effort": "max"},
                }
            },
        )

        # 1. Leader single-step job automatically injects full routing block
        self.spawned_specs.clear()
        run_leader = self.client.post(
            "/api/jobs/run",
            json={"role": "leader", "prompt": "Plan the v3 release"},
        )
        self.assertEqual(run_leader.status_code, 202)
        leader_job = run_leader.json()
        self.assertTrue(leader_job["injected_routing"])
        self.assertEqual(leader_job["effort"], "high")
        self.assertEqual(leader_job["model"], "gpt-5.4")
        # Wait for stream completion so spawned_specs is guaranteed populated
        self.client.get(f"/api/jobs/{leader_job['job_id']}/stream")
        self.assertEqual(len(self.spawned_specs), 1)
        spec = self.spawned_specs[0]
        self.assertIn("Stage Model & Reasoning Effort Routing Policy", spec.stdin_text)
        self.assertIn("Plan the v3 release", spec.stdin_text)
        self.assertIn("model_reasoning_effort=high", spec.argv)

        # 2. reviewer_dual launches 2 independent specs with their respective stage_models
        self.spawned_specs.clear()
        run_dual = self.client.post(
            "/api/jobs/run",
            json={"role": "reviewer_dual", "prompt": "Review everything"},
        )
        self.assertEqual(run_dual.status_code, 202)
        dual_job = run_dual.json()
        self.assertFalse(dual_job["injected_routing"])
        self.assertEqual(dual_job["effort"], "medium+max")
        self.client.get(f"/api/jobs/{dual_job['job_id']}/stream")
        by_label = {s.label: s for s in self.spawned_specs}
        self.assertEqual(by_label["reviewer_claude"].model, "claude-sonnet-5-5-high")
        self.assertEqual(by_label["reviewer_claude"].effort, "medium")
        self.assertIn("--effort", by_label["reviewer_claude"].argv)
        self.assertIn("medium", by_label["reviewer_claude"].argv)
        self.assertEqual(by_label["reviewer_gpt"].model, "o3")
        self.assertEqual(by_label["reviewer_gpt"].effort, "max")
        self.assertIn("model_reasoning_effort=max", by_label["reviewer_gpt"].argv)

    def test_chats_crud_traversal_guard_and_strategy_a_three_turn_flow(self) -> None:
        # 409 before project selected
        self.assertEqual(self.client.get("/api/chats").status_code, 409)
        self.assertEqual(self.client.get("/api/chats").json()["error"], "no_project_selected")

        self.client.post("/api/projects/select", json={"project_path": str(self.project_dir)})

        # Traversal / invalid chat_id blocked with 400 across all endpoints
        for bad_url in (
            "/api/chats/..%2Fsecret",
            "/api/chats/..%5Csecret",
            "/api/chats/abc",
            "/api/chats/bad..id",
        ):
            self.assertEqual(self.client.get(bad_url).status_code, 400)
            self.assertEqual(
                self.client.patch(bad_url, json={"title": "x"}).status_code, 400
            )
            self.assertEqual(self.client.delete(bad_url).status_code, 400)
            self.assertEqual(
                self.client.post(f"{bad_url}/messages", json={"content": "hi"}).status_code,
                400,
            )

        # Create chat
        created = self.client.post("/api/chats", json={"title": "Sprint 3 Leader", "role": "leader"})
        self.assertEqual(created.status_code, 201)
        chat = created.json()
        chat_id = chat["chat_id"]
        self.assertEqual(chat["title"], "Sprint 3 Leader")
        self.assertEqual(chat["role"], "leader")
        self.assertEqual(chat["messages"], [])
        self.assertIsNone(chat["last_injected_routing"])
        self.assertTrue((self.project_dir / ".cowork" / "chats" / f"{chat_id}.json").is_file())

        # List chats
        listed = self.client.get("/api/chats").json()
        self.assertEqual(len(listed["chats"]), 1)
        self.assertEqual(listed["chats"][0]["chat_id"], chat_id)

        # Rename & switch role, then switch back to leader
        patched_chat = self.client.patch(
            f"/api/chats/{chat_id}", json={"title": "Release v3", "role": "designer"}
        )
        self.assertEqual(patched_chat.status_code, 200)
        self.assertEqual(patched_chat.json()["title"], "Release v3")
        self.assertEqual(patched_chat.json()["role"], "designer")
        self.client.patch(f"/api/chats/{chat_id}", json={"role": "leader"})

        # Subscribe to global SSE event bus queue directly to verify `chat_updated` events
        chat_events: list[dict[str, Any]] = []
        orig_publish = self.app.state.ctx.event_bus.publish

        def _spy_publish(event_type: str, data: dict[str, Any]) -> None:
            if event_type == "chat_updated":
                chat_events.append(data)
            orig_publish(event_type, data)

        self.app.state.ctx.event_bus.publish = _spy_publish

        # === Turn 1: full Strategy A injection ===
        self.spawned_specs.clear()
        m1 = self.client.post(
            f"/api/chats/{chat_id}/messages",
            json={"content": "Draft architecture plan"},
        )
        self.assertEqual(m1.status_code, 202)
        d1 = m1.json()
        self.assertEqual(d1["injected_routing_mode"], "full")
        self.assertIn("Stage Model & Reasoning Effort Routing Policy", d1["injected_routing_preview"])
        self.assertEqual(d1["assistant_message"]["status"], "running")
        self.assertEqual(d1["assistant_message"]["injected_routing_mode"], "full")
        self.assertEqual(d1["assistant_message"]["effort"], DEFAULT_STAGE_MODELS["leader"]["effort"])

        # Wait for job completion via SSE stream
        s1 = self.client.get(f"/api/jobs/{d1['job']['job_id']}/stream")
        self.assertEqual(_parse_sse_events(s1.text)[-1][1]["status"], "completed")

        # Verify Turn 1 stdin had full routing block
        self.assertEqual(len(self.spawned_specs), 1)
        self.assertIn("Stage Model & Reasoning Effort Routing Policy", self.spawned_specs[0].stdin_text)
        self.assertIn("Draft architecture plan", self.spawned_specs[0].stdin_text)

        # Verify persisted chat writeback (control JSON stripped, Markdown kept, thread_id saved)
        chat_after_1 = self.client.get(f"/api/chats/{chat_id}").json()
        self.assertEqual(len(chat_after_1["messages"]), 2)
        self.assertEqual(chat_after_1["thread_id"], "thr-leader-001")
        self.assertIsNone(chat_after_1["active_job_id"])
        asst_1 = chat_after_1["messages"][1]
        self.assertEqual(asst_1["status"], "completed")
        self.assertEqual(asst_1["content"], "hello from leader")
        self.assertGreater(asst_1["log_count"], 0)
        self.assertEqual(asst_1["thread_id"], "thr-leader-001")
        self.assertTrue(any(e.get("action") == "message_finished" for e in chat_events))

        # === Turn 2: unchanged config -> zero extra tokens (none) + thread resume ===
        self.spawned_specs.clear()
        m2 = self.client.post(
            f"/api/chats/{chat_id}/messages",
            json={"content": "Now break down phase 1 tasks"},
        )
        self.assertEqual(m2.status_code, 202)
        d2 = m2.json()
        self.assertEqual(d2["injected_routing_mode"], "none")
        self.assertEqual(d2["injected_routing_preview"], "")
        self.client.get(f"/api/jobs/{d2['job']['job_id']}/stream")
        self.assertEqual(len(self.spawned_specs), 1)
        self.assertEqual(self.spawned_specs[0].stdin_text, "Now break down phase 1 tasks")
        self.assertEqual(self.spawned_specs[0].argv[1:3], ["exec", "resume"])
        self.assertIn("thr-leader-001", self.spawned_specs[0].argv)

        # === Turn 3: modify writer model + effort -> delta injection containing ONLY writer ===
        self.client.patch(
            "/api/state/config",
            json={
                "stage_models": {
                    "writer": {"model": "gemini-4-neon-xhigh", "effort": "xhigh"}
                }
            },
        )
        self.spawned_specs.clear()
        m3 = self.client.post(
            f"/api/chats/{chat_id}/messages",
            json={"content": "Delegate docs update to writer"},
        )
        self.assertEqual(m3.status_code, 202)
        d3 = m3.json()
        self.assertEqual(d3["injected_routing_mode"], "delta")
        self.assertIn("Stage Routing Policy Delta", d3["injected_routing_preview"])
        self.assertIn("writer: model=gemini-4-neon-xhigh, effort=xhigh", d3["injected_routing_preview"])
        for unchanged in (
            "leader",
            "designer",
            "operator_frontend",
            "operator_backend",
            "reviewer_claude",
            "reviewer_gpt",
        ):
            self.assertNotIn(f"- {unchanged}:", d3["injected_routing_preview"])
        self.client.get(f"/api/jobs/{d3['job']['job_id']}/stream")
        self.assertIn("Stage Routing Policy Delta", self.spawned_specs[0].stdin_text)
        self.assertIn("Delegate docs update to writer", self.spawned_specs[0].stdin_text)

        # Delete chat & confirm 404 afterwards
        del_resp = self.client.delete(f"/api/chats/{chat_id}")
        self.assertEqual(del_resp.status_code, 200)
        self.assertTrue(del_resp.json()["deleted"])
        self.assertEqual(self.client.get(f"/api/chats/{chat_id}").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/chats/{chat_id}").status_code, 404)


if __name__ == "__main__":
    unittest.main()
