# 02 Design Specification

- **Task ID**: `<task-id>`
- **Spec Status**: `<DRAFT | FROZEN>`
- **Primary Designer**: `<Claude (agy/claude-review) / Host>`
- **Cross-Review Designer (optional)**: `<GPT (codex) / None>`
- **API Contract File**: `.cowork/API_CONTRACT.json`

## 1. Architecture Overview
Summarize the architectural approach, key modules, data flow, and trade-offs.

## 2. File Ownership Map (Conflict-Free Boundary)
> **Rule**: Operators may ONLY edit files listed under their own section. Shared contract files are frozen and owned solely by the Leader.

### 2.1 Frontend Files (`Operator-Frontend` — Claude)
| Path | Action (`create`/`modify`) | Responsibility |
| --- | --- | --- |
| `frontend/...` | `modify` | UI component / state / API client |

### 2.2 Backend Files (`Operator-Backend` — Codex/GPT)
| Path | Action (`create`/`modify`) | Responsibility |
| --- | --- | --- |
| `backend/...` | `modify` | Route / service / persistence / unit tests |

### 2.3 Documentation Files (`Writer` — Gemini)
| Path | Action (`create`/`modify`) | Responsibility |
| --- | --- | --- |
| `README.md` / `docs/...` | `modify` | User guide / API docs / changelog |

### 2.4 Frozen Contract & Shared Files (`Leader-Only`)
| Path | Purpose |
| --- | --- |
| `.cowork/API_CONTRACT.json` | Frozen request/response schemas & error codes |
| `.cowork/02_DESIGN_SPEC.md` | Frozen design & ownership table |

## 3. API Contract Summary
(Authoritative machine-readable schema lives in `.cowork/API_CONTRACT.json`.)

| Endpoint | Method | Request Schema | Response Schema | Error Codes |
| --- | --- | --- | --- | --- |
| `/api/v1/...` | `POST` | `{ ... }` | `{ ... }` | `400`, `401`, `409`, `500` |

## 4. State, Data Model & Edge Cases
- Persistence / migrations: `<details>`
- Error handling & empty/loading states: `<details>`
- Security & validation rules: `<details>`

## 5. Deterministic Verification Gates (Leader-Executed)
| Gate | Command | Pass Condition |
| --- | --- | --- |
| Backend Tests | `<cmd>` | Exit 0 |
| Frontend Build / Typecheck | `<cmd>` | Exit 0 |
| Lint / Format | `<cmd>` | Exit 0 |
| Integration / E2E | `<cmd>` | Exit 0 |
