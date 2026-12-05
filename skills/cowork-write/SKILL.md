---
name: cowork-write
description: Documentation authoring phase (Writer role using Gemini via model-worker). Strictly constrained to allowlisted documentation paths with zero shell execution and mandatory Leader git-diff audit to prevent source-code modifications.
---

# Cowork Write (Gemini Documentation Writer Phase)

Keep project documentation synchronized with the verified implementation using Gemini (`model-worker`) under strict path guardrails.

## 1. Pre-Flight Checklist
- Implementation gates (`operators.backend.gate_passed` / `operators.frontend.gate_passed`) have passed, or the task is a docs-only task.
- Section `2.3 Documentation Files` in `.cowork/02_DESIGN_SPEC.md` enumerates the exact allowlisted doc paths (e.g., `README.md`, `docs/**`, `CHANGELOG.md`).
- Confirm `MODEL_WORKER_ALLOWED_ROOTS` includes the target project root (configured automatically by `attach_cowork.ps1`).

## 2. Dispatch Writer (Gemini via `model-worker`)
Invoke `model-worker` tool `worker` (works identically across Codex, Antigravity, and Claude Code hosts):
- `backend`: `"antigravity"` (defaults to `model="gemini-4-neon-high"`, `agent="cowork-writer"`, `effort="high"`).
- `cwd`: Absolute path to the target project root.
- `prompt`: Supply:
  1. Exact allowlisted target doc file paths,
  2. Summary of implemented behavior + pointers to `.cowork/02_DESIGN_SPEC.md`, `.cowork/API_CONTRACT.json`, and changed source files to read for ground truth,
  3. Explicit reminder: **edit ONLY allowlisted documentation files; never modify code, tests, or configs; flag any factual discrepancies instead of guessing.**

### Fallback Handling
- If `antigravity` fails due to quota/CLI outage and `MODEL_WORKER_GEMINI_API_FALLBACK=1` + `GEMINI_API_KEY` are configured, `model-worker` automatically falls back to `backend="gemini-api"` (returns text-only markdown in `content`; Leader writes the vetted text to the allowlisted doc paths).
- For follow-up revisions, use `worker_reply` with the returned `threadId`.

## 3. Mandatory Leader Diff Guardrail Audit
Before accepting Writer output:
1. Run `git status --short` and `git diff --name-only`.
2. **Verify strict path compliance**: Every modified/untracked file MUST belong to Section `2.3 Documentation Files` (or `.cowork/04_DOCS_LOG.md`).
3. If ANY non-documentation file was touched:
   - Immediately revert the unauthorized file (`git checkout -- <path>`),
   - Log the incident in `.cowork/04_DOCS_LOG.md`, and
   - Re-prompt Writer via `worker_reply` if doc work is incomplete.
4. Spot-check documented commands, flags, endpoints, and schemas against `.cowork/API_CONTRACT.json` and the actual source code.
5. Update `.cowork/04_DOCS_LOG.md` and set `writer.status = "passed"`, `writer.diff_guard_passed = true` in `.cowork/STATE.json`.
