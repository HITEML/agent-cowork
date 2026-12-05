---
name: cowork-design
description: Architecture and API contract planning phase (Designer role). Uses Claude as primary Designer with optional GPT cross-planning, and freezes .cowork/02_DESIGN_SPEC.md, .cowork/API_CONTRACT.json, and disjoint Frontend/Backend/Doc file ownership maps.
---

# Cowork Design (Designer Phase)

Produce a frozen, unambiguous engineering specification and machine-readable API contract so Frontend and Backend operators can execute in parallel with zero merge conflicts.

## 1. Prerequisites
- `.cowork/01_TASK_BRIEF.md` exists and open questions are resolved (or flagged for user decision).
- `.cowork/STATE.json` is initialized with `phase: "design"`.

## 2. Host-Adaptive Designer Routing
1. **Primary Designer (Claude — strictly read-only)**:
   - Resolve `claude_transport` (`auto` -> check `agy usage`; if 5h & Weekly > 0%, use `antigravity-exec`; otherwise `claude-review`).
   - **Via `antigravity-exec`**: Call `antigravity` with `agent="cowork-readonly"`, `model="claude-opus-5-5-high"`, `effort="high"`, `cwd="<project-root>"`.
   - **Via `claude-review`**: Call `review` with `mode="review"`, `cwd="<project-root>"`.
   - **If host is Antigravity or Claude Code**: You may alternatively invoke a read-only Claude subagent when `claude_transport` allows.
2. **Optional Cross-Planning Designer (GPT/Codex — strictly read-only, recommended for `large` tasks)**:
   - Call `codex-exec` tool `codex` with `read_only=true`, `cwd="<project-root>"` (or read-only Codex subagent if Codex is host).
   - Ask GPT to independently critique the draft architecture for concurrency hazards, API edge cases, schema evolution, and testability.

## 3. Required Frozen Deliverables
The Leader writes and freezes two artifacts from the Designer output:

1. **`.cowork/02_DESIGN_SPEC.md`** (based on `templates/02_DESIGN_SPEC.md`):
   - Architecture overview & data flow.
   - **Disjoint File Ownership Map**:
     - `Frontend Files` (`Operator-Frontend` — Claude)
     - `Backend Files` (`Operator-Backend` — Codex/GPT)
     - `Documentation Files` (`Writer` — Gemini)
     - `Frozen Contract & Shared Files` (`Leader-Only`)
   - Verification gates table (exact shell commands & exit-0 criteria for backend tests, frontend build/typecheck, lint, integration).
2. **`.cowork/API_CONTRACT.json`**:
   - Versioned JSON defining every shared endpoint/event/DTO: method, path, auth, request schema, response schema, status codes, and concrete error payload examples.

## 4. Disjoint Ownership Check (Mandatory Before Freeze)
Before setting `design.frozen = true` in `.cowork/STATE.json`:
- Verify the intersection of `Frontend Files`, `Backend Files`, and `Documentation Files` is **empty**.
- If any shared file (e.g. root `package.json`, shared schema, router registry) must change, assign it to `Leader-Only` and apply it deterministically before launching parallel operators.
- Present the frozen plan to the user for approval (unless the user has granted continuous approval).
