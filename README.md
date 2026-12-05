# agent-cowork · 多 Agent 软件工程协同控制面

**中文** | [English](./README.en.md)

---

## 简介 / Overview

**中文简介**：**agent-cowork** 是一个面向软件工程与前后端项目的**多 Agent 协同控制面**（本地目录可直接双击 `start.bat` 一键启动）。它将需求拆解为 **Leader 统筹 → Designer 架构规划 → Operator 前端编码（Claude）& 后端编码（Codex）并行 → Writer 文档写作（Gemini）→ Reviewer 独立双审（Claude + GPT 盲审）** 五大阶段，默认提供类桌面 Agent 风格的 **「💬 对话」** 主工作台与可切换的 **「⚡ 流水线与控制」** 视图，支持 **7 阶段独立模型与思考强度（策略 A 自动注入 Leader 提示词）**、**首屏自动与顶部一键「↻ 查额度」及专属额度详情弹窗**，并可一键挂载至 **Codex / Antigravity / Claude Code** 三端直接协同。

**English Overview**: **agent-cowork** is a host-adaptive **multi-agent engineering control plane** for full-stack software development (launch locally by double-clicking `start.bat`). It orchestrates **Leader → Designer → Parallel Frontend (Claude) & Backend (Codex) Operators → Writer (Gemini) → Independent Dual Reviewers (Claude + GPT blind review)** with a default desktop Agent **Chat** workbench, a switchable **Pipeline & Control** board, **7-stage independent model & reasoning effort routing** (auto-injected into Leader prompts via **Strategy A**), **zero-token quota lookup** with a dedicated **Quota & Transport** modal, and one-click attachment for **Codex**, **Antigravity**, and **Claude Code**.

> **一句话原则**：下面提供 **方式 A（本地网页端）** 和 **方式 B（三端客户端聊天）** 两种用法，**平时二选一即可，不需要同时开多个软件**；两者的 `.cowork/` 状态与产物完全互通。

---

## 核心特性

- **一键双击启动**：双击仓库根目录 **`start.bat`** 即可自动探测运行状态、拉起仅监听 `127.0.0.1:8765` 的本地控制面并在浏览器打开；重复双击不会报错。
- **桌面 Agent 风格「💬 对话」主工作台（默认首屏）**：三栏式多会话桌面体验——左侧会话管理、中间实时 Markdown 对话与可折叠执行日志胶囊、右侧可折叠 **「📂 产物 / Diff」** 抽屉；可随时切至 **「⚡ 流水线与控制」** 查看五角色看板、`.cowork/` 产物工作台与审查分流板。
- **顶部一键「↻ 查额度」与专属「📊 额度与通道查询」弹窗**：
  - 页面首次加载自动异步查询一次 Antigravity 额度（调用 `agy usage`，纯账号元数据、**零 LLM Token 消耗**）；
  - 顶部栏额度胶囊右侧直接提供一键 **「↻ 查额度」** 按钮，遇到 `disabled` 或 `0%` 明确显示红点与 `0% (停用)` / `0%`，绝不误显 `--`；
  - 点击额度胶囊即打开专属 **「📊 额度与通道查询」** 弹窗，直观展示 Gemini 与 Claude & GPT 双池的 **5h / 本周剩余进度条、本地重置时间与倒计时**、3 个受控角色实时路由与回退原因、本机 CLI（`Codex CLI` / `Antigravity agy` / `Claude CLI`）就绪状态与折叠原始诊断输出。
- **7 阶段独立模型与思考强度 + 策略 A 自动注入**：可为 `leader`、`designer`、`operator_frontend`、`operator_backend`、`writer`、`reviewer_claude`、`reviewer_gpt` 全部 7 个阶段分别指定预设或自定义模型名与思考强度（`low` / `medium` / `high` / `xhigh` / `max`）。向 Leader 发言时自动按 **策略 A** 注入（首轮完整注入、配置未变零额外 Token、修改配置后仅增量注入变更项）。
- **前后端专业分工 + 配额感知兜底**：默认 **后端编码 = Codex (GPT)**、**前端编码 = Claude**、**文档写作 = Gemini**；当 `claude_transport=auto` 且 Antigravity Claude 窗口停用或归零时，自动触发清晰可见的通道回退（`claude-review` 或可选的 `gemini-4-neon-high` 前端兜底）。
- **三端一键挂载，零全局污染**：支持 **Codex / Antigravity / Claude Code** 任意宿主担任 Leader；默认仅写入目标项目的 `.cowork/`、`.agents/`、`.codex/config.toml` 与 `.mcp.json` 并自动加入目标项目 `.gitignore`，绝不静默修改全局配置。

---

## 30 秒极速上手

### 方式 A：只用本地网页端（最推荐，零命令行）

1. **第 1 步 — 一键启动**：直接双击本目录下的 **`start.bat`**，自动启动本地服务并在浏览器打开 `http://127.0.0.1:8765/`（首屏将自动刷新一次零 Token 消耗的额度状态）。
2. **第 2 步 — 挂载你的项目**：进入默认 **「💬 对话」** 界面后，点击顶部 **「+ 挂载 / 打开」**，粘贴本地项目绝对路径（例如 `D:\projects\my-app`）并点击 **「执行一键挂载」**。
3. **第 3 步 — 开聊协作、随时查额度与调模型**：
   - 在底部输入框直接给 **Leader 统筹** 下达需求（或点击欢迎页快捷卡片，也可直接切换与任意角色单聊），气泡内可折叠查看实时日志，点右上角 **「📂 产物 / Diff」** 边聊边看改了哪些文件；
   - 点击顶部额度胶囊打开 **「📊 额度与通道查询」** 弹窗查看 5h / 本周进度条、路由决策与 CLI 就绪状态，或直接点右侧 **「↻ 查额度」** 立即刷新；
   - 点击顶部 **「⚙ 模型与通道设置」**（或输入框左下角 **「⚙ 全部阶段模型」**）调整 7 阶段模型与思考强度，点 **「✓ 策略 A 已启用」** 即可实时预览注入给 Leader 的路由约束块；
   - 需要全局编排与审查分流时，点击顶部 **「⚡ 流水线与控制」** 一键切换五角色看板与审查分流板，系统还会根据当前产物进度高亮 **`★ 推荐下一步`**。

### 方式 B：在 Codex / Antigravity / Claude Code 客户端里直接用

1. 先用方式 A 点一次 **「一键挂载」**（或在 PowerShell 运行 `tools/attach_cowork.ps1`，见底部进阶参考）。
2. 用 **Codex**、**Antigravity** 或 **Claude Code** 任意一个客户端打开你的目标项目目录。
3. 直接在聊天框发送：
   ```text
   $cowork-leader 帮我给用户模块增加导出 CSV 接口和前端下载按钮，并补齐单测
   ```
4. 当前宿主自动作为 **Leader 统筹** 调度其他模型完成设计、前后端并行编码、文档与独立双审，中间产物持续写入 `.cowork/`，**随时可切回网页端接管或审查分流**。

---

## 完整实战走查：给项目新增一个前后端功能

以新增「用户列表导出 CSV」功能为例，完整协作闭环仅需 5 步：

| 步骤 | 你点哪里 | 执行角色与模型分工 | 产出的 `.cowork/` 工件 |
| :--- | :--- | :--- | :--- |
| **第 1 步** | 在对话或快速开始卡片输入需求并发送 | **Leader 统筹**（当前宿主） | `01_TASK_BRIEF.md`（范围与验收清单） |
| **第 2 步** | 派发 **Designer 架构规划** | **Designer**（Claude） | `02_DESIGN_SPEC.md` + `API_CONTRACT.json`（冻结契约） |
| **第 3 步** | 并行派发 **前端编码** & **后端编码** | **前端**（Claude / 可选 Neon）+ **后端**（Codex / GPT） | 实际源码 + `03_IMPL_FRONTEND.md` / `03_IMPL_BACKEND.md` |
| **第 4 步** | 派发 **Writer 文档写作** | **Writer**（Gemini） | `04_DOCS_LOG.md` + README / 变更日志 |
| **第 5 步** | 运行 **独立双审** | **Reviewer 双审**（Claude + GPT 互不可见盲审） | `05_REVIEW_REPORT.md`（带 `[FRONTEND]`/`[BACKEND]`/`[DOC]`/`[DESIGN]` 标签） |

**双审发现问题时**：切换到 **「审查分流板」**，问题已按标签自动分组，点击 **「一键派发修复」** 或 **「批量派发本组待处理」** 即可精准退回对应角色返工修复，再跑双审闭合。

---

## 常见问题 FAQ

1. **Claude 的 5h 或本周额度停用（`disabled`）或归零（`0%`）怎么办？**
   - 顶部额度胶囊会直接显示红点与 `0% (停用)` / `0%`，点旁边的 **「↻ 查额度」** 可随时零消耗刷新，点胶囊可打开 **「📊 额度与通道查询」** 查看重置倒计时、生效路由与回退原因；
   - 默认通道为 `auto`：当 `claude_gpt` 窗口停用或归零时，`designer` / `reviewer_claude` 自动回退至 `claude-review`；开启 **「Neon 前端兜底」** 后，`operator_frontend` 会自动改用 `gemini-4-neon-high`，顶部显示琥珀色 `⚠ 降级` 徽章，绝不静默切换。
2. **挂载项目会不会改乱全局配置或把 `.cowork/` 提交进 Git？**
   - **不会**。默认仅向目标项目写入项目级目录并自动追加至目标项目的 `.gitignore`；仅当你显式勾选 `trust_in_codex` 时，才会先自动备份 `~/.codex/config.toml` 再写入信任记录。
3. **如何安全停止服务？重复双击 `start.bat` 会冲突吗？**
   - 关闭 `start.bat` 打开的控制台窗口或按 `Ctrl+C` 即可安全停止并清理子进程；重复双击会自动探测 `http://127.0.0.1:8765/api/health`，已在运行时直接打开浏览器而不重复启动。

---

## 进阶与开发者参考

<details>
<summary>点击展开：7 阶段角色矩阵、目录结构、PowerShell 参数、OpenAPI 3.1 契约与离线单测</summary>

### 1. 五角色（7 阶段独立配置）模型与权限矩阵

| 阶段 / 角色枚举 (`role`) | 职责 | 默认模型家族 | 执行通道 / 权限边界 |
| :--- | :--- | :--- | :--- |
| `leader` | 需求拆解、契约冻结、确定性门禁、Git 集成 | 当前宿主（`codex` / `antigravity` / `claude`） | 原生宿主会话（自动应用策略 A 路由注入） |
| `designer` | 架构方案、`API_CONTRACT.json`、文件归属表 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → 回退 `claude-review` (`plan`) |
| `operator_frontend` | Web UI、组件、样式、交互 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-frontend-op`, `accept-edits`) → 回退 `claude-review` (`edit`) 或 `gemini-4-neon-high` |
| `operator_backend` | 服务端 API、数据模型、CLI、单测 | GPT / Codex | `codex exec --sandbox workspace-write` |
| `writer` | README、使用文档、变更日志 | Gemini (`gemini-4-neon-high`) | `antigravity-exec` (`cowork-writer`) / `model-worker` |
| `reviewer_claude` | 独立盲审（Claude 视角） | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → 回退 `claude-review` (`plan`) |
| `reviewer_gpt` | 独立盲审（GPT 视角） | GPT / Codex | `codex exec --sandbox read-only` |
| `reviewer_dual` | 并行启动 `reviewer_claude` + `reviewer_gpt` | Claude + GPT 跨家族盲审 | 互不可见并行执行，汇总至 `05_REVIEW_REPORT.md` |

### 2. PowerShell 命令行脚本参数

**一键挂载脚本（`tools/attach_cowork.ps1`）**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\attach_cowork.ps1 -ProjectPath "D:\projects\my-app"
```
- `-DefaultLeader auto|codex|antigravity|claude`：默认统筹主机（默认 `auto`）
- `-ForceConfig`：强制覆盖已存在的项目级配置
- `-TrustInCodex`：显式 opt-in；先备份 `~/.codex/config.toml` 再写入项目 trusted 条目
- `-ClaudeConfigDir <path>`：为 `claude-review` 指定隔离配置目录

**启动 Web 控制面脚本（`tools/start_web.ps1`）**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\start_web.ps1 -Port 8765 -ProjectPath "D:\projects\my-app" -OpenBrowser
```
- `-Port <1024-65535>`：监听端口（默认 `8765`，仅绑定 `127.0.0.1`）
- `-ProjectPath <dir>`：启动时预选的项目目录
- `-OpenBrowser`：健康检查通过后自动打开浏览器
- `-Reload`：开发调试热重载模式

### 3. 核心接口与契约

- 健康检查：`GET http://127.0.0.1:8765/api/health`
- 额度与通道查询：`GET http://127.0.0.1:8765/api/quota` / `GET http://127.0.0.1:8765/api/quota?refresh=1`（含 `5h_disabled`、`weekly_disabled`、`routing` 与脱敏 `cli_status`）
- 7 阶段模型预设与策略 A 预览：`GET http://127.0.0.1:8765/api/models`
- 多会话对话接口：`GET/POST /api/chats`、`GET/PATCH/DELETE /api/chats/{chat_id}`、`POST /api/chats/{chat_id}/messages`
- 冻结 OpenAPI 3.1 契约：`GET http://127.0.0.1:8765/api/openapi.json`（源文件：`server/openapi_contract.json`）
- 全局 SSE 事件流：`GET http://127.0.0.1:8765/api/events`
- 单任务实时日志流：`GET http://127.0.0.1:8765/api/jobs/{job_id}/stream`

### 4. 目录结构

```text
agent-cowork/
├── start.bat                  # Windows 一键双击启动入口（探测运行状态并自动打开浏览器）
├── README.md                  # 中文主文档（含双语简介）
├── README.en.md               # English Documentation
├── agents/                    # Antigravity 角色人设 (cowork-readonly / cowork-frontend-op / cowork-writer)
├── mcp-servers/               # 纯 stdlib MCP 服务器 (antigravity-exec / claude-review / codex-exec / model-worker)
├── server/                    # Starlette + Uvicorn 本地 Web 控制面后端（仅监听 127.0.0.1）
│   ├── app.py                 # REST + SSE 路由、CLI 状态脱敏输出与静态托管
│   ├── runner.py              # 二进制自动探测、agy usage 解析（含 disabled）、路由决策与异步 JobManager
│   ├── state.py               # 目录穿越防护、STATE.json 原子读写、策略 A 注入构造与审查标签解析
│   └── openapi_contract.json  # 冻结 OpenAPI 3.1 契约
├── skills/                    # 6 个 cowork 工程流程 Skills
├── templates/                 # 01~05 产物模板与 STATE.schema.json
├── tests/                     # 离线单元测试（Mock Runner + TestClient，零在线 LLM 调用）
├── tools/                     # attach_cowork.ps1 与 start_web.ps1
└── web/                       # 零构建纯原生 HTML5 + CSS3 + ES Modules 控制面前端
```

### 5. 运行离线单元测试（零 LLM 消耗）

```powershell
python -m unittest discover -s tests -v
```

</details>
