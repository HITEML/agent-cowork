# 05 Independent Cross-Family Review Report

- **Task ID**: `<task-id>`
- **Review Round**: `<1>`
- **Overall Verdict**: `<APPROVE | REQUEST_CHANGES | BLOCKED>`
- **Reviewer A (Claude — zero-context independent)**: `<model / transport / threadId>`
- **Reviewer B (GPT/Codex — zero-context independent)**: `<model / transport / threadId>`

> **Independence Rule**: Reviewer A and Reviewer B ran with fresh zero-context sessions and could NOT see each other's output prior to synthesis by the Leader.

## 1. Verdict Summary
| Reviewer | Verdict | Blockers | Majors | Minors |
| --- | --- | --- | --- | --- |
| Claude | `<APPROVE / REQUEST_CHANGES>` | `0` | `0` | `0` |
| GPT/Codex | `<APPROVE / REQUEST_CHANGES>` | `0` | `0` | `0` |

## 2. Routed Findings
> Tag every finding with exactly one routing label: `[FRONTEND]`, `[BACKEND]`, `[DOC]`, or `[DESIGN]`.

| ID | Tag | Severity | Source Reviewer | File & Line | Finding & Required Fix | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `R1` | `[BACKEND]` | `MAJOR` | `Claude` | `path/to/file.py:42` | Describe defect & exact fix | `OPEN` |
| `R2` | `[FRONTEND]` | `MINOR` | `GPT` | `web/app.tsx:18` | Describe defect & exact fix | `OPEN` |
| `R3` | `[DOC]` | `MINOR` | `Both` | `README.md:10` | Describe doc drift & fix | `OPEN` |
| `R4` | `[DESIGN]` | `BLOCKER` | `Claude` | `.cowork/API_CONTRACT.json` | Contract gap requiring design amendment | `OPEN` |

## 3. Routing & Rework Plan (Leader)
- `[DESIGN]` items -> Re-open `cowork-design` and re-freeze spec/contract before coding rework.
- `[BACKEND]` items -> Route to `Operator-Backend` (Codex/GPT) + re-run backend gate.
- `[FRONTEND]` items -> Route to `Operator-Frontend` (Claude) + re-run frontend gate.
- `[DOC]` items -> Route to `Writer` (Gemini) + Leader diff check.
