# dev-cowork

**dev-cowork** 是一个面向通用软件工程开发的**五角色（六专岗）宿主自适应多 Agent 协作框架**与本地 **Web 控制面**。它支持在 **Codex**、**Antigravity** 或 **Claude Code** 任意一端作为 Leader 运行，零全局配置污染地挂载到任意目标项目，并通过统一本地 Web 控制面（`127.0.0.1:8765`）可视化编排任务、实时查看流式日志、读写 `.cowork/` 产物与分流审查问题。

---

## 1. 核心特性

- **宿主自适应（Host-Adaptive）**：无论在 Codex、Antigravity 还是 Claude Code 中打开项目，同一套 `.cowork/` 状态机与产物规范无缝衔接，自动通过项目级 MCP / 本地 CLI 调度其余模型家族。
- **五角色（六专岗）工程流水线**：前后端并行双轨、文档与代码解耦、双模型零上下文独立盲审。
- **零全局污染一键挂载**：`tools/attach_cowork.ps1` 一次性写入三端项目级配置（`.codex/config.toml`、`.agents/mcp_config.json`、`.mcp.json`、`.agents/skills/*`、`.agents/agents/*`、`.cowork/config.json`），默认不触碰用户全局配置。
- **智能额度路由与回退（`claude_transport=auto`）**：结合 `agy usage`（零模型 token 元数据检查）实时识别 Antigravity `claude_gpt` 与 `gemini` 池的 `5h` / `Weekly` 余量，自动在 `antigravity-exec`、`claude-review` 与可选 `gemini-4-neon-high` 之间切换并透明展示回退原因。
- **本地安全 Web 控制面**：仅绑定 `127.0.0.1`，严格白名单化 `.cowork/` 产物访问并拦截目录穿越攻击，提供完整 OpenAPI 3.1 契约与 SSE 实时事件流。

---

## 2. 五角色（六专岗）分工

| 角色 | 专岗 | 默认模型家族 | 执行通道 / 权限边界 |
| :--- | :--- | :--- | :--- |
| **Leader** | 需求拆解、契约冻结、确定性门禁、Git 集成 | 当前宿主（`codex` / `antigravity` / `claude`） | 原生宿主会话 |
| **Designer** | 架构方案、接口契约（`API_CONTRACT.json`）、文件归属表 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → 回退 `claude-review` (plan) |
| **Operator-Backend** | 服务端 API、数据模型、CLI、单测 | GPT / Codex | `codex exec --sandbox workspace-write` |
| **Operator-Frontend** | Web UI、组件、样式、交互 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-frontend-op`, `accept-edits`) → 回退 `claude-review` (`edit`) 或 `gemini-4-neon-high` |
| **Writer** | README、使用文档、变更日志 | Gemini (`gemini-4-neon-high`) | `antigravity-exec` (`cowork-writer`) / `model-worker` |
| **Reviewer** | 零上下文跨家族独立双审（互不可见） | Claude + GPT 并行双审 | `reviewer_claude` (`cowork-readonly` / `claude-review`) + `reviewer_gpt` (`codex exec --sandbox read-only`) |

标准作业产物统一保存在目标项目 `<project>/.cowork/` 下（白名单严格限定）：
- `01_TASK_BRIEF.md` — 需求分诊与范围界定
- `02_DESIGN_SPEC.md` — 架构设计与前后端文件归属表
- `API_CONTRACT.json` — 前后端冻结接口契约
- `03_IMPL_BACKEND.md` / `03_IMPL_FRONTEND.md` — 前后端实施与门禁记录
- `04_DOCS_LOG.md` — 文档更新与零代码越界核对记录
- `05_REVIEW_REPORT.md` — 双审报告（带 `[FRONTEND]` / `[BACKEND]` / `[DOC]` / `[DESIGN]` 标签）
- `STATE.json` — 机器可读断点续传状态（`active_leader`、`claude_transport`、`frontend_fallback_neon`、`stage_status`、`threads`、`history`）

---

## 3. 快速开始

### 3.1 三端一键挂载到目标项目

在 PowerShell 5.1 中运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\attach_cowork.ps1 -ProjectPath "D:\path\to\your-project"
```

常用可选参数：
- `-DefaultLeader auto|codex|antigravity|claude`：默认 Leader（默认 `auto`）。
- `-ForceConfig`：覆盖已存在的项目级配置文件。
- `-TrustInCodex`：显式 opt-in；先自动备份 `~/.codex/config.toml`，再追加项目 trusted 条目（默认不修改任何全局配置）。
- `-ClaudeConfigDir <path>`：为 `claude-review` 指定独立的 `CLAUDE_CONFIG_DIR`。

挂载后会在目标项目生成并自动追加到 `.gitignore`：
- `.agents/skills/*`（Junction 链接 6 个 cowork Skills）
- `.agents/agents/*`（3 个 Antigravity Agent Persona）
- `.codex/config.toml`（Codex 宿主 MCP 配置）
- `.agents/mcp_config.json`（Antigravity 宿主 MCP 配置）
- `.mcp.json`（Claude Code 宿主 MCP 配置）
- `.cowork/config.json`（角色路由与额度策略配置）

### 3.2 启动本地 Web 控制面

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\start_web.ps1 -Port 8765 -ProjectPath "D:\path\to\your-project"
```

启动后访问：`http://127.0.0.1:8765/`

- 健康检查：`GET http://127.0.0.1:8765/api/health`
- 冻结 OpenAPI 3.1 契约：`GET http://127.0.0.1:8765/api/openapi.json`（源文件：`server/openapi_contract.json`）
- 前端工程规范：`web/FRONTEND_SPEC.md`

---

## 4. Claude 通道与额度回退策略

通过 `.cowork/STATE.json` 或 Web 控制面 `PATCH /api/state/config` 控制 `claude_transport` 与 `frontend_fallback_neon`：

| 模式 | 行为 |
| :--- | :--- |
| **`auto`（默认）** | 检查 `agy usage` 的 `claude_gpt` 池：当 `5h_pct > 0` 且 `weekly_pct > 0` 时走 `antigravity-exec` (`claude-opus-5-5-high`)；一旦 `5h == 0` 或 `weekly == 0`：<br>• `designer` / `reviewer_claude` 自动回退至 `claude-review`；<br>• `operator_frontend` 若开启 `frontend_fallback_neon=true` 且 `gemini` 池仍有余量，则可选回退至 `gemini-4-neon-high`，否则回退至 `claude-review` (`edit`)。所有回退都会在 API 与日志中显式记录 `fallback_reason`。 |
| **`agy`** | 严格使用 `antigravity-exec` (`claude-opus-5-5-high`)，不做静默切换。 |
| **`claude-review`** | 严格使用原生 `claude` CLI (`claude-review`)，绕过 Antigravity 通道。 |

---

## 5. 目录结构

```text
dev-cowork/
├── agents/                  # Antigravity agent personas (cowork-readonly / cowork-frontend-op / cowork-writer)
├── mcp-servers/             # 纯 stdlib MCP 服务器 (antigravity-exec / claude-review / codex-exec / model-worker)
├── server/                  # Starlette + Uvicorn 本地 Web 控制面后端
│   ├── app.py               # REST + SSE 路由与静态托管（默认 127.0.0.1:8765）
│   ├── runner.py            # 二进制探测、agy usage 解析、传输路由与异步 JobManager
│   ├── state.py             # 安全路径校验、STATE.json 原子读写、审查标签解析、只读 Git 采集
│   └── openapi_contract.json# 冻结的 OpenAPI 3.1 契约
├── skills/                  # 6 个 cowork 工程流程 Skills
├── templates/               # 01~05 产物模板与 STATE.schema.json
├── tests/                   # 离线单元测试（零在线 LLM 调用）
├── tools/                   # attach_cowork.ps1 与 start_web.ps1
└── web/                     # 静态前端目录与 FRONTEND_SPEC.md
```

---

## 6. 运行离线测试

所有单元测试完全离线运行（使用 Mock Runner 与 `starlette.testclient.TestClient`，**零在线 LLM 调用、零额度消耗**）：

```powershell
python -m unittest discover -s tests -v
```
