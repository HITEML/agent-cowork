# agent-cowork · Multi-Agent Software Engineering Control Plane

[中文](./README.md) | **English**

---

## Overview / 简介

**English Overview**: **agent-cowork** is a host-adaptive **multi-agent control plane** for full-stack software engineering (start locally by double-clicking `start.bat`). It coordinates a structured 5-step workflow — **Leader Planning → Designer Architecture & Frozen Contract → Parallel Frontend (Claude) & Backend (Codex) Implementation → Writer Docs (Gemini) → Independent Dual Review (Claude + GPT blind audit)** — inside a modern desktop-agent **Chat** UI and a switchable **Pipeline & Control** board. It supports **7-stage independent model & reasoning effort routing** (auto-injected into Leader prompts via **Strategy A**), **zero-token quota lookup** with a dedicated **Quota & Transport** detail modal, and one-click project attachment across **Codex**, **Antigravity**, and **Claude Code**.

**中文简介**：**agent-cowork** 是面向软件工程与前后端项目的**多 Agent 协同控制面**（本地目录直接双击 `start.bat` 一键启动），提供默认桌面 Agent 风格 **「💬 对话」** 工作台与可切换 **「⚡ 流水线与控制」** 看板，支持 **7 阶段独立模型/思考强度配置（策略 A 自动注入 Leader 提示词）**、**首屏自动与顶部一键「↻ 查额度」及专属额度弹窗**、**前端 Claude / 后端 Codex 专业分工**，以及 **Codex / Antigravity / Claude Code** 三端一键挂载。

> **Simple Rule**: Choose **Option A (Local Web Control Plane)** or **Option B (Native Host Client Chat)** — you don't need to keep multiple apps open at once. Both share the exact same `.cowork/` state and artifacts.

---

## Key Features

- **One-Click Launch (`start.bat`)**: Double-click `start.bat` on Windows to start the loopback-only server (`127.0.0.1:8765`) and open your browser automatically. Re-running `start.bat` probes `/api/health` and opens the existing session without port conflicts.
- **Desktop Agent Chat UI (Default Landing View)**: Three-column workspace featuring multi-session chat history, real-time Markdown responses with collapsible live execution logs, and a slide-out **Artifacts / Diff** drawer — plus a one-click toggle to the **Pipeline & Control** view with stage cards, artifact workbench, and review triage board.
- **Zero-Token Quota Query & Dedicated Modal**:
  - Automatically queries Antigravity quota once on initial page load (`agy usage` metadata lookup, **zero LLM token cost**);
  - One-click **Refresh Quota (`↻ 查额度`)** button sits right beside the topbar quota pill, with spinning indicator and toast feedback;
  - Accurately parses `disabled` and `0%` quota states (showing a red indicator and `0% (disabled)` instead of `--`), with a 5h + weekly hover tooltip;
  - Clicking the quota pill opens a dedicated **Quota & Transport Query** modal showing **Gemini** and **Claude & GPT** 5h/weekly progress bars, local reset timestamps & relative countdowns, live effective routing & fallback reasons for all 3 Claude-controlled roles, sanitized local CLI readiness badges (`Codex CLI`, `Antigravity agy`, `Claude CLI`), and collapsible raw `agy usage` diagnostics.
- **7-Stage Independent Model & Effort Routing + Strategy A Injection**: Configure custom or preset model names and reasoning efforts (`low` / `medium` / `high` / `xhigh` / `max`) for all 7 stages (`leader`, `designer`, `operator_frontend`, `operator_backend`, `writer`, `reviewer_claude`, `reviewer_gpt`). When chatting with the Leader, **Strategy A** automatically injects the full policy on turn 1, zero extra tokens when unchanged, and a concise delta whenever stage settings change.
- **Frontend / Backend Specialization & Quota-Aware Fallback**: By default, **Frontend = Claude** (`operator_frontend`), **Backend = Codex / GPT** (`operator_backend`), and **Docs = Gemini** (`writer`). Under `claude_transport=auto`, if the Antigravity `claude_gpt` pool is `disabled` or `0%`, `designer` and `reviewer_claude` transparently fall back to `claude-review`, while `operator_frontend` can optionally fall back to `gemini-4-neon-high` (`frontend_fallback_neon=true`) with an explicit amber badge — never switching silently.
- **Three-Host One-Click Attachment (Zero Global Pollution)**: Works with **Codex**, **Antigravity**, or **Claude Code** as the active Leader. Attachment writes only project-scoped files (`.cowork/`, `.agents/`, `.codex/config.toml`, `.mcp.json`) and updates the project's `.gitignore`. Global `~/.codex/config.toml` is only touched if you explicitly opt in to `trust_in_codex` (with an automatic timestamped backup).

---

## 30-Second Quick Start

### Option A: Local Web Control Plane (Recommended, Zero CLI)

1. **Launch**: Double-click **`start.bat`** in this directory. Your browser opens `http://127.0.0.1:8765/` and runs an automatic zero-token quota check in the background.
2. **Attach Your Project**: Click **`+ Attach / Open`** in the top bar, paste your local project's absolute path (e.g., `D:\projects\my-app`), and run one-click attachment.
3. **Chat, Route & Ship**:
   - Send your requirement directly to **Leader** in the default **Chat** view (or pick any specialist role per session), expand execution logs inline, and inspect changed files via the right **Artifacts / Diff** drawer;
   - Click the topbar quota pill for the full **Quota & Transport** modal, or click **`↻`** beside it to refresh quota on demand;
   - Open **Model & Transport Settings** to customize all 7 stage models & reasoning efforts and preview the live **Strategy A** Leader prompt block;
   - Switch to **Pipeline & Control** whenever you want visual stage orchestration, artifact editing, live SSE terminal streaming, or tag-based review triage (`[FRONTEND]` / `[BACKEND]` / `[DOC]` / `[DESIGN]`).

### Option B: Directly Inside Codex / Antigravity / Claude Code

1. Attach your target repo once via the Web UI or PowerShell (`tools/attach_cowork.ps1`).
2. Open the target repo in **Codex**, **Antigravity**, or **Claude Code**.
3. Prompt:
   ```text
   $cowork-leader Add a CSV export endpoint and frontend download button to the user module with unit tests
   ```
4. The active host acts as **Leader**, delegating architecture, parallel frontend/backend coding, docs, and blind dual review while persisting all artifacts under `.cowork/`. You can jump into the Web Control Plane at any time to monitor progress or triage review items.

---

## Five-Role (Seven-Stage) Routing Matrix

| Stage / Role (`role`) | Responsibility | Default Model Family | Transport / Sandbox Boundary |
| :--- | :--- | :--- | :--- |
| `leader` | Triage, contract freeze, deterministic gates, git integration | Active host (`codex` / `antigravity` / `claude`) | Native host session + Strategy A routing injection |
| `designer` | Architecture spec, `API_CONTRACT.json`, file ownership map | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → fallback `claude-review` (`plan`) |
| `operator_frontend` | Web UI, components, CSS, UX interactions | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-frontend-op`, `accept-edits`) → fallback `claude-review` (`edit`) or `gemini-4-neon-high` |
| `operator_backend` | Server APIs, data models, CLI, unit tests | GPT / Codex | `codex exec --sandbox workspace-write` |
| `writer` | README, user guides, changelogs | Gemini (`gemini-4-neon-high`) | `antigravity-exec` (`cowork-writer`) / `model-worker` |
| `reviewer_claude` | Zero-context blind code review (Claude) | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → fallback `claude-review` (`plan`) |
| `reviewer_gpt` | Zero-context blind code review (GPT) | GPT / Codex | `codex exec --sandbox read-only` |
| `reviewer_dual` | Runs `reviewer_claude` + `reviewer_gpt` in parallel | Claude + GPT blind dual audit | Isolated parallel runs writing routed tags to `05_REVIEW_REPORT.md` |

---

## Architecture & Repository Layout

```text
agent-cowork/
├── start.bat                  # One-click Windows launcher (health probe + browser auto-open)
├── README.md                  # Chinese README with bilingual overview
├── README.en.md               # English README
├── agents/                    # Antigravity agent personas (cowork-readonly / cowork-frontend-op / cowork-writer)
├── mcp-servers/               # Pure stdlib MCP servers (antigravity-exec / claude-review / codex-exec / model-worker)
├── server/                    # Loopback-only Starlette + Uvicorn control plane backend (127.0.0.1)
│   ├── app.py                 # REST + SSE routes, sanitized CLI status, and static asset serving
│   ├── runner.py              # Binary discovery, agy usage parser (incl. disabled), transport routing & JobManager
│   ├── state.py               # Path-traversal guard, atomic STATE.json I/O, Strategy A builder & review tag parser
│   └── openapi_contract.json  # Frozen OpenAPI 3.1 API specification
├── skills/                    # 6 engineering workflow skills (leader / design / operate / write / review / triage)
├── templates/                 # .cowork/ 01~05 artifact templates & STATE.schema.json
├── tests/                     # Offline unit & HTTP/SSE integration tests (zero live LLM calls)
├── tools/                     # PowerShell scripts (attach_cowork.ps1 & start_web.ps1)
└── web/                       # Zero-build pure HTML5 + CSS3 + ES Modules frontend
```

---

## CLI Scripts, API Contract & Offline Tests

**Attach a project via PowerShell**:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\attach_cowork.ps1 -ProjectPath "D:\projects\my-app"
```
Flags: `-DefaultLeader auto|codex|antigravity|claude`, `-ForceConfig`, `-TrustInCodex` (explicit opt-in with backup), `-ClaudeConfigDir <path>`.

**Start the Web Control Plane via PowerShell**:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\start_web.ps1 -Port 8765 -ProjectPath "D:\projects\my-app" -OpenBrowser
```

**Core REST & SSE Endpoints**:
- `GET /api/health` — Server health & local binary detection
- `GET /api/quota?refresh=1` — Zero-token Antigravity quota pools (`5h_disabled`, `weekly_disabled`), computed routing, and sanitized `cli_status`
- `GET /api/models` — Model presets, reasoning efforts, 7-stage config & Strategy A prompt preview
- `GET/POST /api/chats`, `GET/PATCH/DELETE /api/chats/{chat_id}`, `POST /api/chats/{chat_id}/messages` — Persisted multi-session desktop chat API
- `GET /api/events` & `GET /api/jobs/{job_id}/stream` — Global and per-job Server-Sent Events streams
- `GET /api/openapi.json` — Frozen OpenAPI 3.1 contract (`server/openapi_contract.json`)

**Run Offline Unit & Integration Tests (Zero LLM Calls)**:
```powershell
python -m unittest discover -s tests -v
```
