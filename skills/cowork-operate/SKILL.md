---
name: cowork-operate
description: Split Frontend/Backend implementation phase (Operator-Backend via Codex/GPT, Operator-Frontend via Claude). Enforces disjoint file ownership, Git Worktree isolation for parallel execution, quota-aware Frontend fallback, and Leader-executed deterministic build/test gates.
---

# Cowork Operate (Split Frontend / Backend Implementation Phase)

Execute backend and frontend implementation cleanly in parallel against the frozen `.cowork/02_DESIGN_SPEC.md` and `.cowork/API_CONTRACT.json`.

## 1. Pre-Flight Checklist
- Confirm `design.frozen == true` in `.cowork/STATE.json`.
- If both Frontend and Backend changes are required, create isolated **Git Worktrees** (e.g., `git worktree add ../<repo>-wt-be -b cowork/<task-id>-be` and `../<repo>-wt-fe -b cowork/<task-id>-fe`) so both operators work in full filesystem isolation. For single-side tasks, working directly on a feature branch is sufficient.

## 2. Operator-Backend (GPT / Codex)
- **Role**: Implement all files listed under `2.2 Backend Files` in `.cowork/02_DESIGN_SPEC.md` plus backend unit/integration tests.
- **Host-Adaptive Dispatch**:
  - **If host is Antigravity or Claude Code**: Call `codex-exec` tool `codex` with `sandbox="workspace-write"`, `read_only=false`, `cwd="<backend-worktree-or-repo>"`, passing `.cowork/02_DESIGN_SPEC.md` and `.cowork/API_CONTRACT.json`. Use `codex_reply` for follow-up fixes.
  - **If host is Codex**: Execute directly in the backend worktree (or via Codex worker subagent).
- **Hard Boundary**: Must NOT edit any Frontend-owned files or `.cowork/API_CONTRACT.json`.
- **Log**: Update `.cowork/03_IMPL_BACKEND.md`.

## 3. Operator-Frontend (Claude — with Quota-Aware Fallback)
- **Role**: Implement all files listed under `2.1 Frontend Files` in `.cowork/02_DESIGN_SPEC.md` (HTML/CSS/JS/TS/TSX/UI components, API client bindings, loading/empty/error states).
- **Host-Adaptive Dispatch (following `claude_transport`)**:
  1. **Primary (`agy` subscription, when `agy usage` 5h & Weekly > 0%)**:
     - Call `antigravity-exec` tool `antigravity` with `agent="cowork-frontend-op"`, `model="claude-opus-5-5-high"`, `effort="high"`, `mode="accept-edits"`, `cwd="<frontend-worktree-or-repo>"`. Use `antigravity_reply` for revisions.
  2. **Fallback A (`claude-review` API/CLI fallback when `agy` 5h/Weekly == 0%)**:
     - Call `claude-review` tool `review` with `mode="edit"`, `tools="Read,Edit,Write,Grep,Glob"`, `cwd="<frontend-worktree-or-repo>"`. (Shell & MCP remain disabled.)
  3. **Fallback B (Gemini frontend handoff when user/config opts to conserve Claude API quota upon `agy` depletion)**:
     - Call `model-worker` tool `worker` with `backend="antigravity"`, `model="gemini-4-neon-high"`, `agent="cowork-frontend-op"`, `cwd="<frontend-worktree-or-repo>"`.
  - **If host is Antigravity or Claude Code**: Native host subagent may be used if matching the active `claude_transport` policy.
- **Hard Boundary**: Must NOT edit Backend-owned files, server schemas, or `.cowork/API_CONTRACT.json`.
- **Log**: Update `.cowork/03_IMPL_FRONTEND.md`.

## 4. Leader Integration & Deterministic Verification Gates
After each Operator finishes (never trust self-reported pass claims):
1. **Ownership Diff Audit**: Run `git status --short` and `git diff --name-only` in each worktree. Reject or revert any out-of-scope edits immediately.
2. **Merge Worktrees**: Integrate clean backend and frontend branches into the task integration branch.
3. **Deterministic Gates**: Execute every command listed in Section 5 of `.cowork/02_DESIGN_SPEC.md` (backend test suite, frontend build/typecheck, linter, integration tests).
4. **Update State**:
   - Record exact command exit codes and summaries in `.cowork/03_IMPL_BACKEND.md` and `.cowork/03_IMPL_FRONTEND.md`.
   - Set `operators.backend.gate_passed` and `operators.frontend.gate_passed` in `.cowork/STATE.json`.
   - If a gate fails, resume the responsible Operator via `codex_reply` / `antigravity_reply` / `review_reply` with the exact error log.
