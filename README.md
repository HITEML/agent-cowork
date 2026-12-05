# dev-cowork · 多 Agent 软件工程协同工具

**dev-cowork** 是用来帮你**分工协作开发普通软件/前后端工程项目**的工具：把一个需求拆成 **统筹规划 → 架构设计 → 前端编码 & 后端编码并行 → 文档写作 → Claude + GPT 独立双审** 五个步骤，自带本地可视化网页控制面，也能直接在 Codex / Antigravity / Claude Code 里聊天调用。

> **一句话原则**：下面提供 **方式 A（网页端）** 和 **方式 B（聊天客户端）** 两种用法，**平时二选一即可，不需要同时开多个软件**。

---

## 30 秒极速上手

### 方式 A：只用网页端（最推荐，零命令行）

1. **第 1 步 — 启动控制面**：直接双击本目录下的 **`start.bat`**（会自动启动本地服务并在浏览器打开 `http://127.0.0.1:8765/`；若服务已在运行会直接弹出网页，不会重复报错）。
2. **第 2 步 — 接入你的项目**：打开后默认进入类似 Codex / Antigravity / Gemini 桌面端的 **「💬 对话」** 界面；点击顶部 **「+ 挂载 / 打开」**，粘贴本地项目绝对路径（例如 `D:\projects\my-app`）并点击 **「执行一键挂载」**（默认只向该项目写入 `.cowork/` 和项目级配置，**不会改乱全局环境**）。
3. **第 3 步 — 直接聊天开干，随时调模型与切视图**：
   - 在底部输入框直接给 **Leader 统筹** 发消息（或点欢迎页 4 个快捷场景卡片，也可切换与任意单个角色对话），对话气泡内可折叠查看实时执行日志，点右上角 **「📂 产物 / Diff」** 边聊边看改了哪些文件；
   - 点击顶部 **「⚙ 模型与通道设置」**（或输入框左下角 **「⚙ 全部阶段模型」**），可为全部 **7 个阶段**（统筹 / 架构 / 前端 / 后端 / 文档 / Claude 审稿 / GPT 审稿）分别指定模型名称与思考强度（`low`~`max`），系统会通过 **策略 A** 自动注入给 Leader 的提示词（点顶部 **「✓ 策略 A 已启用」** 即可预览）；
   - 需要全局编排视图时，点击顶部 **「⚡ 流水线与控制」** 一键切换五角色可视化看板、实时日志终端、`.cowork/` 产物工作台与审查分流板，系统还会根据当前产物进度标出 **`★ 推荐下一步`**。

### 方式 B：在 Codex / Antigravity / Claude 软件里直接聊天用

如果你更习惯在熟悉的 IDE / CLI 聊天框里开发：

1. 先用方式 A 在网页点一次 **「一键挂载」**（或在 PowerShell 跑一次挂载脚本，见底部进阶参考）。
2. 用 **Codex**、**Antigravity** 或 **Claude Code** 任意一个软件打开你的目标项目目录。
3. 直接在对话框里发送：
   ```text
   $cowork-leader 帮我给用户模块增加导出 CSV 接口和前端下载按钮，并补齐单测
   ```
4. 当前打开的软件会自动作为 **Leader 统筹**，在后台自动调度其他模型完成设计、前后端编码、文档与双审，并将中间产物保存在项目 `.cowork/` 目录中；**你可以随时切回网页端查看进度或接管下一步**。

---

## 完整实战走查：给项目加一个新功能

假设你要在自己的项目里新增「用户列表导出 CSV」功能，在网页端完整流程只需 5 步：

| 步骤 | 你点哪里 | 哪个角色干活 | 生成的产物（在左下角「产物工作台」可随时预览/编辑） |
| :--- | :--- | :--- | :--- |
| **第 1 步** | 顶部输入框写需求 → 点 **「开始任务（Leader 拆解）」** | **Leader 统筹** | `.cowork/01_TASK_BRIEF.md`（需求范围与验收清单） |
| **第 2 步** | 点高亮提示的 **「派发 Designer 架构规划」** | **Designer 架构规划**（Claude） | `.cowork/02_DESIGN_SPEC.md` + `.cowork/API_CONTRACT.json`（冻结接口契约） |
| **第 3 步** | 并行点亮的两个按钮：**「派发前端编码」** & **「派发后端编码」** | **Operator 前端编码**（Claude/Neon）+ **Operator 后端编码**（Codex） | 实际项目代码 + `.cowork/03_IMPL_FRONTEND.md` / `03_IMPL_BACKEND.md` |
| **第 4 步** | 点高亮的 **「派发 Writer 文档写作」** | **Writer 文档写作**（Gemini） | `.cowork/04_DOCS_LOG.md` + README/变更日志更新 |
| **第 5 步** | 点高亮的 **「运行独立双审」** | **Reviewer 独立双审**（Claude + GPT 互不可见盲审） | `.cowork/05_REVIEW_REPORT.md`（自动带 `[FRONTEND]`/`[BACKEND]`/`[DOC]`/`[DESIGN]` 标签） |

**如果第 5 步双审发现问题怎么办？**
- 顶部的引导条会自动变成橙色提醒 **「处理 N 条待修复审查问题」**，点击按钮切换到 **「审查分流板」** 标签页；
- 问题已经按 `[FRONTEND]` / `[BACKEND]` / `[DOC]` / `[DESIGN]` 自动分好组，直接点每条后面的 **「一键派发修复」** 或每组右上角的 **「批量派发本组待处理」**，即可自动把问题精准退回对应角色返工修复，修完再跑一次双审闭合。

---

## 常见问题 FAQ

1. **Claude 的 5h 或本周额度用完（变成 0%）怎么办？**
   - 点击顶部右上角 **「⚙ 模型与通道设置」** → 点 **「刷新额度」** 可查看实时余量（零 token 消耗）；
   - 默认通道为 `auto`：当 Antigravity 的 Claude 额度归零时，架构/审查会自动切到 `claude-review` 兜底；如果你勾选了 **「Neon 前端兜底」**，前端编码会自动改用 `gemini-4-neon-high` 继续推进，顶部会用琥珀色徽章明确提示 `⚠ 降级`，绝不静默切换。
2. **挂载项目会不会改乱我的全局配置或把 `.cowork/` 提交到 Git？**
   - **不会**。默认只向目标项目写入项目级目录（`.cowork/`、`.agents/`、`.codex/config.toml`、`.mcp.json`）并自动追加到目标项目的 `.gitignore`。
   - 只有当你**手动勾选** `trust_in_codex` 时，才会先自动备份 `~/.codex/config.toml` 再写入一条项目信任记录。
3. **怎么关闭本地网页服务？**
   - 直接关闭双击 `start.bat` 弹出的黑色控制台窗口，或在窗口里按 `Ctrl+C` 即可安全停止（会同时清理正在运行的子进程）。
4. **重复双击 `start.bat` 会报错吗？**
   - 不会。脚本启动前会先探测 `http://127.0.0.1:8765/api/health`，如果发现服务已经在运行，会直接为你打开浏览器页面并退出。

---

## 进阶与开发者参考

<details>
<summary>点击展开：五角色权限矩阵、目录结构、PowerShell 命令行参数、OpenAPI 契约与离线单测</summary>

### 1. 五角色（六专岗）模型与权限矩阵

| 角色枚举 (`role`) | 专岗 | 默认模型家族 | 执行通道 / 权限边界 |
| :--- | :--- | :--- | :--- |
| `leader` | 需求拆解、契约冻结、确定性门禁、Git 集成 | 当前宿主（`codex` / `antigravity` / `claude`） | 原生宿主会话 |
| `designer` | 架构方案、接口契约（`API_CONTRACT.json`）、文件归属表 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-readonly`) → 回退 `claude-review` (plan) |
| `operator_backend` | 服务端 API、数据模型、CLI、单测 | GPT / Codex | `codex exec --sandbox workspace-write` |
| `operator_frontend` | Web UI、组件、样式、交互 | Claude (`claude-opus-5-5-high`) | `antigravity-exec` (`cowork-frontend-op`, `accept-edits`) → 回退 `claude-review` (`edit`) 或 `gemini-4-neon-high` |
| `writer` | README、使用文档、变更日志 | Gemini (`gemini-4-neon-high`) | `antigravity-exec` (`cowork-writer`) / `model-worker` |
| `reviewer_dual` / `reviewer_claude` / `reviewer_gpt` | 零上下文跨家族独立双审（互不可见） | Claude + GPT 并行双审 | `reviewer_claude` (`cowork-readonly` / `claude-review`) + `reviewer_gpt` (`codex exec --sandbox read-only`) |

### 2. `.cowork/` 白名单产物（严格防目录穿越）

- `01_TASK_BRIEF.md` — 需求分诊与范围界定
- `02_DESIGN_SPEC.md` — 架构设计与前后端文件归属表
- `API_CONTRACT.json` — 前后端冻结接口契约
- `03_IMPL_BACKEND.md` / `03_IMPL_FRONTEND.md` — 前后端实施与门禁记录
- `04_DOCS_LOG.md` — 文档更新与零代码越界核对记录
- `05_REVIEW_REPORT.md` — 双审报告（带 `[FRONTEND]` / `[BACKEND]` / `[DOC]` / `[DESIGN]` 标签）
- `STATE.json` — 机器可读断点续传状态（`active_leader`、`claude_transport`、`frontend_fallback_neon`、`stage_status`、`threads`、`history`）

### 3. PowerShell 命令行脚本参数

**一键挂载脚本（`tools/attach_cowork.ps1`）**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\attach_cowork.ps1 -ProjectPath "D:\path\to\your-project"
```
- `-DefaultLeader auto|codex|antigravity|claude`：默认 Leader（默认 `auto`）
- `-ForceConfig`：覆盖已存在的项目级配置文件
- `-TrustInCodex`：显式 opt-in；先备份 `~/.codex/config.toml` 再写入项目 trusted 条目
- `-ClaudeConfigDir <path>`：为 `claude-review` 指定隔离配置目录

**启动 Web 控制面脚本（`tools/start_web.ps1`）**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\start_web.ps1 -Port 8765 -ProjectPath "D:\path\to\your-project" -OpenBrowser
```
- `-Port <1024-65535>`：监听端口（默认 `8765`，仅绑定 `127.0.0.1`）
- `-ProjectPath <dir>`：启动时预选的项目目录
- `-OpenBrowser`：服务健康检查通过后自动打开默认浏览器
- `-Reload`：开发调试热重载模式

### 4. Claude 通道路由策略（`claude_transport`）

| 模式 | 行为 |
| :--- | :--- |
| **`auto`（默认）** | 通过零 token 消耗的 `agy usage` 检查 `claude_gpt` 池：当 `5h_pct > 0` 且 `weekly_pct > 0` 时走 `antigravity-exec`；归零时 `designer`/`reviewer_claude` 回退至 `claude-review`，`operator_frontend` 若开启 `frontend_fallback_neon=true` 且 `gemini` 池有余量则回退至 `gemini-4-neon-high`，否则回退至 `claude-review`。 |
| **`agy`** | 严格仅走 `antigravity-exec`，不做静默切换。 |
| **`claude-review`** | 严格直连原生 `claude` CLI 通道。 |

### 5. 核心接口与契约

- 健康检查：`GET http://127.0.0.1:8765/api/health`
- 分阶段模型预设与策略 A 预览：`GET http://127.0.0.1:8765/api/models`
- 多会话对话接口：`GET/POST /api/chats`、`GET/PATCH/DELETE /api/chats/{chat_id}`、`POST /api/chats/{chat_id}/messages`
- 冻结 OpenAPI 3.1 契约：`GET http://127.0.0.1:8765/api/openapi.json`（源文件：`server/openapi_contract.json`）
- 全局 SSE 事件流：`GET http://127.0.0.1:8765/api/events`
- 单任务实时日志流：`GET http://127.0.0.1:8765/api/jobs/{job_id}/stream`
- 前端工程规范：`web/FRONTEND_SPEC.md`

### 6. 目录结构

```text
dev-cowork/
├── start.bat                # Windows 一键双击启动入口（自动探测运行状态并打开浏览器）
├── agents/                  # Antigravity agent personas (cowork-readonly / cowork-frontend-op / cowork-writer)
├── mcp-servers/             # 纯 stdlib MCP 服务器 (antigravity-exec / claude-review / codex-exec / model-worker)
├── server/                  # Starlette + Uvicorn 本地 Web 控制面后端（仅监听 127.0.0.1）
│   ├── app.py               # REST + SSE 路由与静态托管
│   ├── runner.py            # 二进制探测、agy usage 解析、路由决策与异步 JobManager
│   ├── state.py             # 安全路径校验、STATE.json 原子读写、审查标签解析、只读 Git 采集
│   └── openapi_contract.json# 冻结 OpenAPI 3.1 契约
├── skills/                  # 6 个 cowork 工程流程 Skills
├── templates/               # 01~05 产物模板与 STATE.schema.json
├── tests/                   # 离线单元测试（Mock Runner + TestClient，零在线 LLM 调用）
├── tools/                   # attach_cowork.ps1 与 start_web.ps1
└── web/                     # 零构建纯原生 HTML5 + CSS3 + ES Modules 中文控制面前端
```

### 7. 运行离线单元测试

```powershell
python -m unittest discover -s tests -v
```

</details>
