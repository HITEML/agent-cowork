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
    check_agy_usage,
    parse_agy_usage,
    resolve_claude_transport,
)
from server.state import (
    ARTIFACT_WHITELIST,
    ArtifactValidationError,
    PathSecurityError,
    parse_review_tags,
    resolve_cowork_artifact,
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
        self.assertEqual(alt["claude_gpt"]["5h_pct"], 15)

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

        # Refresh invokes checker once
        q1 = self.client.get("/api/quota?refresh=1").json()
        self.assertEqual(self.quota_calls, 1)
        self.assertTrue(q1["available"])
        self.assertEqual(q1["claude_gpt"]["5h_pct"], 0)
        self.assertEqual(q1["routing"]["operator_frontend"]["transport"], "claude-review")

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


if __name__ == "__main__":
    unittest.main()
