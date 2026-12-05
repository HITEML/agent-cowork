# dev-cowork Web Control Plane — Frontend Specification (`web/FRONTEND_SPEC.md`)

> **Target Executor**: Antigravity `claude-opus-5-5-high` (primary) or `gemini-4-neon-high` (fallback if Claude 5h quota is exhausted).
> **Frozen API Contract**: `../server/openapi_contract.json` (also served live at `GET /api/openapi.json`).

---

## 1. Strict Scope & Non-Negotiable Rules

1. **Allowed Write Scope**: You may **ONLY** create, edit, or delete files inside `dev-cowork/web/`.
2. **Forbidden Modifications**: **NEVER** modify any file in:
   - `dev-cowork/server/` (including `server/openapi_contract.json`, `app.py`, `runner.py`, `state.py`)
   - `dev-cowork/mcp-servers/`
   - `dev-cowork/tools/`
   - `dev-cowork/skills/`, `dev-cowork/agents/`, `dev-cowork/templates/`, `dev-cowork/tests/`
3. **Zero Build / Zero Package Install**:
   - Pure modern **HTML5 + CSS3 + Native ES Modules** (`<script type="module" src="/app.js"></script>`).
   - **No** `npm install`, **no** bundler (Vite/Webpack/esbuild), **no** external CDN dependencies required for core functionality (must work 100% offline on `http://127.0.0.1:8765/`).
4. **Security & Hygiene**:
   - Escape all untrusted text (logs, filenames, git output, review summaries) before inserting into DOM — never use raw `innerHTML` on unescaped backend strings.
   - No hardcoded personal filesystem paths, tokens, or secrets.

---

## 2. Recommended File Layout (`dev-cowork/web/`)

```text
dev-cowork/web/
├── index.html                   # App shell (replaces temporary placeholder)
├── styles.css                   # Design tokens (dark/light themes), layout grid, components
├── app.js                       # Application state store, EventSource wiring, view coordinator
├── api.js                       # Typed fetch + SSE wrapper strictly matching openapi_contract.json
├── markdown.js                  # Lightweight safe Markdown renderer (headings, lists, tables, code blocks, inline code)
└── components/
    ├── topbar.js                # Project selector, Attach modal, Leader switcher, Quota gauges, Routing badge
    ├── pipeline.js              # Five-Role (Six-Specialty) interactive pipeline board + Prompt modal
    ├── terminal.js              # Live SSE log stream viewer, job switcher, cancel control, job history
    ├── workbench.js             # .cowork/ artifact browser, preview/edit split view, Git status/diff panel
    └── triage.js                # Review tag board ([FRONTEND]/[BACKEND]/[DOC]/[DESIGN]) + one-click dispatch
```

---

## 3. Visual & Interaction Standards

- **Aesthetic Direction**: Refined, dense yet breathable **Mission-Control / Engineering Operations Console** (inspired by Linear, Vercel DevTools, and Datadog — crisp 1px structural hairlines, subtle surface elevation, monospace telemetry for metrics/logs/paths, zero generic unstyled forms).
- **Theme Support**:
  - Default **Dark Mode** (`[data-theme="dark"]`) + one-click **Light Mode** (`[data-theme="light"]`), persisted in `localStorage`.
  - Use CSS custom properties (`--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--border-subtle`, `--text-primary`, `--text-muted`, `--accent-primary`, `--status-idle`, `--status-running`, `--status-passed`, `--status-failed`, `--status-warning`).
- **Typography**:
  - UI Sans: `"Inter", "Segoe UI", system-ui, sans-serif`
  - Telemetry / Logs / Paths / JSON: `"JetBrains Mono", "Cascadia Code", Consolas, monospace`
- **Status Semantics**:
  - `idle` / `pending`: Slate neutral
  - `running`: Animated pulsing cyan/blue indicator
  - `passed` / `completed`: Emerald green
  - `failed` / `BLOCKER`: Crimson red
  - `rework` / `MAJOR` / `fallback_used`: Amber warning
  - `cancelled` / `skipped` / `MINOR`: Muted gray
- **Responsive Layout**:
  - Desktop (`>= 1280px`): Sticky Top Bar + Pipeline Strip + 2-column workspace (Left: Workbench / Triage Tabs; Right: Live SSE Terminal & Job History) or clean switchable primary tabs with persistent bottom/side terminal drawer.
  - Narrower viewports (`< 1024px`): Graceful vertical stack with zero horizontal overflow.
- **Empty & Error States**:
  - When `active_project === null` (backend returns `409 no_project_selected`), display an inviting onboarding banner prompting the user to select or attach a local project directory.
  - Non-blocking toast notifications for saves, config patches, job dispatches, and API errors (`error` + `detail`).

---

## 4. Five Core Functional Modules & Exact API Bindings

Every request/response field MUST match `server/openapi_contract.json`.

### Module 1: Top Control Bar (`components/topbar.js`)
1. **Project Selector & One-Click Attach Modal**:
   - Load known projects via `GET /api/projects` (`{ active_project, projects }`).
   - Dropdown / quick-switcher calls `POST /api/projects/select` with `{ project_path }`.
   - **"Attach Project" Modal**: Input `project_path`, `default_leader` (`auto | codex | antigravity | claude`), checkboxes `force_config` and `trust_in_codex` (default `false` with warning tooltip that `trust_in_codex` backs up & edits global `~/.codex/config.toml`). Submits `POST /api/projects/attach` and displays script `stdout`/`stderr` feedback.
2. **Active Leader Switcher**:
   - Segmented control for `codex` | `antigravity` | `claude`.
   - Persists via `PATCH /api/state/config` with `{ active_leader }`.
3. **Claude Transport Policy & Neon Fallback Toggle**:
   - Selector for `claude_transport`: `auto` | `agy` | `claude-review`.
   - Toggle switch for `frontend_fallback_neon` (`boolean`, tooltip: "When Claude 5h/weekly quota is 0%, fall back `operator_frontend` to `gemini-4-neon-high` instead of `claude-review`").
   - Persists via `PATCH /api/state/config`.
4. **Live Quota Progress Bars & Auto-Routing Badge**:
   - Reads cached quota on startup via `GET /api/quota` (no automatic shell execution until user clicks **Refresh Quota**).
   - Refresh button calls `GET /api/quota?refresh=1` with loading spinner.
   - Displays two compact dual-bar gauges:
     - **Gemini Pool**: `gemini["5h_pct"]`% (with `5h_reset` countdown/tooltip) & `gemini["weekly_pct"]`%.
     - **Claude/GPT Pool**: `claude_gpt["5h_pct"]`% (with `5h_reset`) & `claude_gpt["weekly_pct"]`%.
   - **Auto-Routing Status Badge**: Renders `routing.operator_frontend` and `routing.designer` (`transport`, `model`, `fallback_used`, tooltip with `reason`). Highlight clearly in amber when `fallback_used === true`.
5. **Theme Toggle & Connection Pill**:
   - Live SSE indicator (`Connected` / `Reconnecting`) bound to `EventSource("/api/events")`.

---

### Module 2: Five-Role (Six-Specialty) Visual Pipeline Board (`components/pipeline.js`)
Render the orchestrated engineering flow with visual connectors and a **parallel dual-track split** at Operator and Dual-Review:

```text
[ 1. Leader ] ──▶ [ 2. Designer ] ──▶ ┌─ 3a. Operator-Frontend (Claude / Neon fallback) ─┐ ──▶ [ 4. Writer (Gemini) ] ──▶ [ 5. Reviewer (Claude + GPT Dual) ]
                                      └─ 3b. Operator-Backend  (Codex / GPT)           ─┘
```

- **Role Node Mapping** (must match `RoleName` enum in `openapi_contract.json`):
  1. `leader` — Active host (`state.active_leader`)
  2. `designer` — Primary Claude (`routing.designer.model` / `routing.designer.transport`)
  3. `operator_frontend` — Frontend UI (`routing.operator_frontend.model` / `routing.operator_frontend.transport`)
  4. `operator_backend` — Backend API/Tests (`codex-exec`, `workspace-write`)
  5. `writer` — Docs (`gemini-4-neon-high`, `cowork-writer`)
  6. `reviewer_dual` — Independent Claude + GPT dual-review (plus quick sub-actions to run `reviewer_claude` or `reviewer_gpt` individually)
- **Node Card Contents**:
  - Stage status pill from `state.stage_status[role]` (`idle`, `running`, `passed`, `failed`, `cancelled`, `rework`).
  - Effective transport & model chip (showing amber fallback badge if `fallback_used`).
  - Active `thread_id` (truncated with copy button) if present in `state.threads[role]`.
  - **Run Step** button -> opens **Role Dispatch Modal** pre-populated with a sensible role-specific starter prompt template, optional `model` override, optional `claude_transport` override, and submits `POST /api/jobs/run` (`202 Accepted`).
  - Immediately focuses the new job in the Live SSE Terminal upon dispatch.

---

### Module 3: Live SSE Log Terminal & Job History (`components/terminal.js`)
- **Job List**: Hydrated from `GET /api/jobs` and kept live via `/api/events` (`job_started`, `job_updated`, `job_finished`).
- **Active Job Stream**:
  - Connects `new EventSource("/api/jobs/" + encodeURIComponent(jobId) + "/stream")`.
  - Listens to named SSE events defined in `x-sse-events`:
    - `status`: updates job header metadata (`status`, `transport`, `model`, `fallback_reason`, `commands`).
    - `log`: appends `{ seq, ts, stream, text }` with distinct styling for `stdout`, `stderr` (red/amber tint), and `system` (muted italic).
    - `done`: updates final `exit_code`, `finished_at`, `thread_id`, and cleanly closes the `EventSource` to prevent infinite reconnect loops.
  - Always closes previous `EventSource` when switching selected jobs!
- **Controls**:
  - **Cancel Job** button (visible when `status === "running"` or `"queued"`): calls `POST /api/jobs/{job_id}/cancel`.
  - **Auto-scroll** toggle, **Clear View** button, **Copy Logs** button, and stream filter (`all` / `stdout` / `stderr`).
  - Displays `commands` argv preview in collapsible metadata strip for full transparency.

---

### Module 4: `.cowork/` Artifact Workbench & Git Diff Summary (`components/workbench.js`)
- **Artifact List Sidebar**:
  - Fetches `GET /api/artifacts` for the 8 whitelisted files:
    `01_TASK_BRIEF.md`, `02_DESIGN_SPEC.md`, `API_CONTRACT.json`, `03_IMPL_BACKEND.md`, `03_IMPL_FRONTEND.md`, `04_DOCS_LOG.md`, `05_REVIEW_REPORT.md`, `STATE.json`.
  - Shows file existence dot (`exists`), byte size (`size_bytes`), and last updated timestamp (`updated_at`).
- **Reader / Editor Pane**:
  - Loads selected file via `GET /api/artifacts/{name}`.
  - Mode tabs: **Preview** (rendered via safe `markdown.js` for `.md` or syntax-formatted JSON for `.json`) | **Edit** (monospace textarea with dirty-state indicator & `Ctrl+S` shortcut) | **Split** (wide screens).
  - **Save** button calls `PUT /api/artifacts/{name}` with `{ content }`. Displays inline JSON validation errors (`400 invalid_json`) if saving malformed JSON.
- **Git Status & Diff Summary Drawer/Card**:
  - Fetches `GET /api/git/status` (with manual Refresh button).
  - Shows current `branch`, clean/dirty badge, changed file list (`entries: [{ code, path }]` with colored M/A/D/?? badges), and formatted `diff_stat` block.

---

### Module 5: Review Triage & One-Click Dispatch Board (`components/triage.js`)
- Fetches `GET /api/review/tags` (`{ exists, total, counts, items }`).
- Displays summary count pills for `[FRONTEND]`, `[BACKEND]`, `[DOC]`, `[DESIGN]` and filter tabs (`All` or by tag).
- Groups or lists items displaying:
  - `id` (e.g. `R1`), `tag` badge, `severity` badge (`BLOCKER` / `MAJOR` / `MINOR` / `INFO`), `status` (`OPEN` / `RESOLVED`), `location`, `source_reviewer`, line number (`05_REVIEW_REPORT.md:L<line>`), and `summary`.
- **One-Click Dispatch Fix**:
  - Each item has a **"Dispatch to `<target_role>`"** button (e.g. `[FRONTEND]` -> `operator_frontend`, `[BACKEND]` -> `operator_backend`, `[DOC]` -> `writer`, `[DESIGN]` -> `designer`).
  - Clicking either dispatches immediately or opens the pre-filled prompt modal with exact review context (`id`, `tag`, `severity`, `location`, `summary`) and sends:
    `POST /api/jobs/run` with `{ role: item.target_role, prompt, review_tag_id: item.id }`.
  - Also supports **"Dispatch All OPEN in Group"** for batch rework per tag.

---

## 5. Global SSE Synchronization (`/api/events`)

Maintain a single global `EventSource("/api/events")` in `app.js` with exponential backoff reconnect on network hiccup:
- `connected`: sync initial `active_project` and `state`.
- `project_changed`: refresh `state`, `artifacts`, `git/status`, `review/tags`, `jobs`.
- `state_updated`: update Top Bar controls and Pipeline node statuses/routing.
- `quota_updated`: update Top Bar Quota gauges and Routing badges.
- `artifact_updated`: refresh artifact list; if `05_REVIEW_REPORT.md` changed, refresh Review Triage board; if active open file is not dirty, offer/reload latest content.
- `job_started` / `job_updated` / `job_finished`: update Job History list and refresh `state` & `git/status` on completion.

---

## 6. Acceptance Checklist (Before Handing Off)

1. Start server via `tools/start_web.ps1` and open `http://127.0.0.1:8765/`.
2. Zero console errors, zero 404s on static assets, zero external network dependencies.
3. Verify both Dark and Light themes have crisp contrast and readable log colors.
4. Verify Project Select, Attach Modal, Leader Switch, `claude_transport` + `frontend_fallback_neon` toggle, and Quota Refresh (`?refresh=1`).
5. Verify Pipeline Board displays all 6 specialties (`Leader`, `Designer`, `Operator-Frontend`, `Operator-Backend`, `Writer`, `Reviewer Dual`) and can launch/stream/cancel a job.
6. Verify Artifact Preview/Edit/Save (including JSON validation error handling) and Git Status panel.
7. Verify Review Triage Board renders grouped `[FRONTEND]`/`[BACKEND]`/`[DOC]`/`[DESIGN]` tags and dispatches fix jobs with `review_tag_id`.
8. Confirm `git status` shows **ONLY** changes inside `dev-cowork/web/`.
