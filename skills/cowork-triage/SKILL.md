---
name: cowork-triage
description: Task sizing and routing gate for dev-cowork. Classifies incoming engineering tasks as Small, Medium, or Large so small changes take a lightweight fast-track while medium/large tasks run the full five-role pipeline.
---

# Cowork Triage (Task Sizing & Pipeline Routing)

Classify every incoming task before spinning up multiple agents so lightweight fixes stay fast and complex changes get full architectural rigor.

## 1. Classification Criteria

| Signal | `small` (Fast-Track) | `medium` (Standard Pipeline) | `large` (Full Pipeline + Cross-Design) |
| --- | --- | --- | --- |
| **Scope** | Single subsystem (only frontend, only backend, or only docs), <= 3 files | Cross-layer (frontend + backend) or 4–12 files | Multi-module architecture, > 12 files, schema/auth/security/migration changes |
| **API Contract** | No contract change | New or modified endpoints/DTOs | Breaking changes, new protocols, or cross-service contracts |
| **Risk** | Low, localized, easy rollback | Moderate, requires contract alignment | High blast radius, concurrency/security/data integrity risk |

## 2. Routing Decisions

### Tier: `small` (Lightweight Fast-Track)
1. Write a concise `.cowork/01_TASK_BRIEF.md` (acceptance criteria + target files + verification command).
2. Skip `cowork-design` ceremony and `.cowork/API_CONTRACT.json`.
3. Dispatch directly to the single matching role:
   - Backend-only fix -> `Operator-Backend` (Codex/GPT)
   - Frontend-only fix -> `Operator-Frontend` (Claude, quota-aware)
   - Docs-only edit -> `Writer` (Gemini `model-worker`)
4. Leader runs the deterministic test/build gate.
5. Run **one** read-only cross-family review (opposite model family from the implementer) before marking `done`.

### Tier: `medium` (Standard Five-Role Pipeline)
1. Write `.cowork/01_TASK_BRIEF.md`.
2. Run `cowork-design` (Claude primary Designer) -> freeze `.cowork/02_DESIGN_SPEC.md` & `.cowork/API_CONTRACT.json`.
3. Run `cowork-operate` (parallel Backend + Frontend in worktrees if both sides change) + Leader deterministic gates.
4. Run `cowork-write` (Gemini Writer) if user-facing behavior/docs changed + Leader diff audit.
5. Run `cowork-review` (independent Claude + GPT dual-review) -> route rework by tag until approved.

### Tier: `large` (Full Pipeline + Cross-Planning)
Same as `medium`, plus:
1. Enable **GPT cross-planning** during `cowork-design` before freezing the spec.
2. Require explicit human sign-off on `.cowork/02_DESIGN_SPEC.md` and `.cowork/API_CONTRACT.json` before entering `cowork-operate` (unless continuous approval is active).
3. Enforce isolated Git Worktrees for Backend and Frontend operators and full integration/E2E gates before dual-review.

## 3. State Output
Record the classification in `.cowork/STATE.json` (`triage_tier: "small" | "medium" | "large"`, `phase: "design"` or `"implement"`), and initialize `.cowork/01_TASK_BRIEF.md` from `templates/01_TASK_BRIEF.md`.
