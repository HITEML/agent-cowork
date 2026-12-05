---
name: cowork-review
description: Cross-family zero-context independent dual-review phase (Reviewer role). Runs Claude and GPT reviewers in parallel with zero shared context and mutually blind outputs, produces .cowork/05_REVIEW_REPORT.md, and routes rework strictly by [FRONTEND], [BACKEND], [DOC], and [DESIGN] tags.
---

# Cowork Review (Cross-Family Zero-Context Independent Dual-Review)

Prevent same-model blind spots by running two independent, fresh, read-only reviewers from **different model families** (**Claude** + **GPT/Codex**) who cannot see each other's outputs.

## 1. Independence & Zero-Context Rules
1. **Fresh sessions**: Every review round starts new reviewer sessions (do NOT reuse Designer or Operator threads for the initial independent pass).
2. **Mutually blind**: Launch Reviewer A (Claude) and Reviewer B (GPT) with the **same** review packet (diff/branch, `.cowork/01_TASK_BRIEF.md`, `.cowork/02_DESIGN_SPEC.md`, `.cowork/API_CONTRACT.json`, and Leader gate logs). Neither reviewer may see the other's findings before completing its own report.
3. **Read-only**: Both reviewers run strictly read-only.

## 2. Host-Adaptive Dual-Review Dispatch
1. **Reviewer A — Claude (read-only)**:
   - Resolve `claude_transport` (`auto` -> check `agy usage`; if 5h & Weekly > 0%, use `antigravity-exec`; else `claude-review`).
   - **Via `antigravity-exec`**: `antigravity(prompt=..., agent="cowork-readonly", model="claude-opus-5-5-high", effort="high", cwd="<project-root>")`.
   - **Via `claude-review`**: `review(prompt=..., mode="review", cwd="<project-root>")` (or `review_start` + `review_status` for large diffs).
2. **Reviewer B — GPT / Codex (read-only)**:
   - **If host is Antigravity or Claude Code**: `codex-exec` tool `codex(prompt=..., read_only=true, sandbox="read-only", cwd="<project-root>")`.
   - **If host is Codex**: Run an isolated zero-context read-only review pass (or invoke `codex-exec` if configured) ensuring no operator conversation history is leaked.

## 3. Mandatory Reviewer Output Schema
Instruct both reviewers to return:
- **Verdict**: `APPROVE` or `REQUEST_CHANGES`
- **Findings list**, each item containing:
  - Routing tag: exactly one of `[FRONTEND]`, `[BACKEND]`, `[DOC]`, or `[DESIGN]`
  - Severity: `BLOCKER`, `MAJOR`, `MINOR`, or `NIT`
  - Location: `relative/path:line`
  - Evidence & concrete fix instruction

## 4. Leader Synthesis & Tagged Rework Routing
After BOTH reviewers complete:
1. Deduplicate and merge findings into `.cowork/05_REVIEW_REPORT.md` (using `templates/05_REVIEW_REPORT.md`), preserving provenance (`Claude`, `GPT`, or `Both`).
2. Compute overall verdict:
   - `APPROVE` only if BOTH reviewers approve and zero `BLOCKER` / `MAJOR` items remain.
   - Otherwise `REQUEST_CHANGES`.
3. Route open `BLOCKER` / `MAJOR` items strictly by tag:
   - `[DESIGN]` -> Re-open `cowork-design` first, re-freeze `.cowork/02_DESIGN_SPEC.md` / `API_CONTRACT.json`, then dispatch affected operators.
   - `[BACKEND]` -> Route exclusively to `Operator-Backend` (Codex/GPT), then re-run backend gate.
   - `[FRONTEND]` -> Route exclusively to `Operator-Frontend` (Claude / configured fallback), then re-run frontend gate.
   - `[DOC]` -> Route exclusively to `Writer` (Gemini `model-worker`), then re-run Leader diff guardrail audit.
4. Update `.cowork/STATE.json` (`review.round`, `review.verdict`, `review.open_tags`) and run a targeted verification review round after rework completes.
