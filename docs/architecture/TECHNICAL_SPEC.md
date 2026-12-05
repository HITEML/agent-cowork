# Agent Cowork 通用多 Agent 协同平台技术规范

文档编号：AC-SPEC-001｜版本：1.1｜日期：2026-12-05

状态：ADR-001～016 全部已批准；本规范为正式架构基线，开发实施仍待逐阶段授权。仓库：https://github.com/HITEML/agent-cowork

## 0. 适用范围与约束

本规范基于已批准的 Hybrid Leader、DAG、Distributed 以及 ADR-001～016。新增用户明确需求：类似 DaVinci Resolve Fusion 的节点式自定义工作流图形编辑器（Workflow Studio）。本文件是设计与验收规范，不代表功能已实现。本次仅修订并提交两份架构文档；未授权开发实施、执行测试、安装依赖或使用模型额度。源码基线来自此前只读检查，实施前须锁定实际 commit 并复核。

规范关键词：MUST（必须）、SHOULD（建议）、MAY（可选）。凡新增依赖、技术参数、实现次序未获单独批准者均为提案；详细实施须经用户审核。默认严格审核：先计划、后执行；遇到问题或关键决策立即停止受影响任务并请示；持续放行时在明确授权范围内自主决策，超范围或不可逆操作仍需审批。

## 1. 产品目标及非目标

MUST：提供一个跨科研、工程研发、论文写作、文书编辑的本地优先多 Agent 控制面；通过图形节点或 YAML/JSON 配置定义工作流；通过 CLI/MCP/官方许可接口复用现有 Agent 与订阅；支持同一工作流跨宿主与节点执行、可追踪工件、状态恢复、质量门禁和用户审批。

MUST：同一控制面是运行状态权威源；前端与宿主不得自行绕过控制面派发受控任务。用户直接在宿主自行运行的外部任务不属于平台强制控制范围，应明确标注。

MUST：产品差异化为可视化多节点编排、实时动态执行监控及目标驱动闭环优化。用户能够观察真实的任务派发、并行执行、工件流转、审查、返工、审批和停止原因；不得用模拟动画冒充真实执行。核心平台自主研发，同类项目仅作为公开架构及产品设计参考。

非目标（首期）：自行开发基础大模型或通用编码 Agent、企业多租户、Kubernetes/微服务、高可用多 Master、未经批准的物理设备操作、绕过供应商额度或使用条款、让 LLM 自主修改安全规则。

## 2. 已批准架构决策

| ADR | 决策 | 约束 |
|---|---|---|
| 001 | 模块化单体控制面 | 单逻辑控制面，独立 Worker 进程 |
| 002 | SQLite WAL 起步，预留 PostgreSQL | 数据库由控制面独占写入管理，不使用网络共享 SQLite |
| 003 | 轻量自研 DAG 调度内核 | Python 服务端为唯一执行权威 |
| 004 | Pull-Based Worker | 任务租约、心跳、失联协调 |
| 005 | YAML 工作流与 JSON Schema 契约 | GUI 与文本定义可往返转换 |
| 006 | CLI/MCP/订阅通道优先 | 仅使用供应商允许的接口及认证方式 |
| 007 | 默认严格审核 | 授权绑定范围与版本，允许阶段审核和持续放行 |
| 008 | 旧 API 与 .cowork/ 兼容 | 渐进迁移，避免双权威状态 |
| 009 | 工件驱动与独立质量门禁 | 实际证据与验收决定成功 |
| 010 | 先内核再领域扩展 | 视觉编辑器采用最小纵向切片与内核并行验证，不提前大规模扩展 UI |

ADR-011（已批准）：Workflow Studio 采用独立前端子模块；候选 React + TypeScript + @xyflow/react（React Flow）+ Vite，构建静态资源由现有 Starlette 服务托管，普通用户启动不依赖 Node.js。旧原生 HTML/CSS/ESM 页面保留。依赖、具体版本、许可证、构建兼容性须通过 PR 的技术验证后批准；备选方案为原生 SVG/Canvas 或其他成熟编辑库，不改变后端契约。React Flow 官方支持自定义节点、多个连接端口及子流程展示，采用 MIT 许可；它仅负责 UI，不替代 Python DAG 引擎。[1–3]

ADR-012（已批准）：节点编辑器的布局数据与执行语义分离；定义发布后不可变，运行时锁定 workflow version + semantic hash；纯布局编辑不改变执行语义，也不触发重新授权。逻辑、角色、权限、输入数据、模型策略、预算或验收变更按影响重新审批。

ADR-013（已批准）：自主研发与开源合规。保留自研 DAG、控制面、适配器及工作流协议；不 Fork、复制或移植同类 Agent 平台的核心代码。参考公开设计思想与官方接口，自主实现。通用基础组件须独立进行许可证及传递依赖审查；此前 ADR-011 的 React Flow 候选方案不变。

ADR-014（已批准）：动态可视化优先。Fusion 式节点画布、动态节点状态、任务/工件连线、实时日志及审批状态为核心产品需求；PR-008 必须完成真实后端事件驱动的最小纵向切片（使用 Mock Worker，不冒充真实模型）。

ADR-015（已批准）：事件驱动动画与历史回放。持久化事件与运行快照是视觉状态的权威依据；支持断线续读、快照协调和状态一致性。完整时间轴、暂停/快进/定位及历史回放在 PR-018 实现，事件协议在 PR-002 冻结。

ADR-016（已批准）：可视化闭环负反馈与有界迭代。独立审查后支持用户绘制反馈边，返回主 Leader 或用户指定的合法上游节点，配置固定次数、目标驱动、组合或逐轮人工模式。反馈边由外层循环控制器解释，单轮 DAG 仍无环；必须遵守权限、预算、安全上限及质量门禁。

## 3. 现有仓库与迁移原则

此前检查识别：server/runner.py 的 JobManager 使用进程内 _jobs、线程与 SSE 环形日志；app.py lifespan 退出时 cancel_all；state.py 使用项目级锁、原子 JSON 写入、固定角色/阶段；Strategy A 通过提示词注入模型路由；现有四个 MCP server、六个 Skill、工程工件模板与服务端测试可复用。

上述发现不构成完整安全审计。实施时复核最新代码、测试、接口、启动脚本及 Git 工作区。保留现有 CLI 调用构造、运行日志解析和会话恢复能力；将 JobManager 逐步降为 Adapter/本地执行层。旧 .cowork/STATE.json 及原有工件作为受控兼容投影，数据库切换后禁止独立写入造成双状态源。旧宿主命令通过 MCP bridge 调用新控制面；未迁移的 legacy 项目与 v2 项目明确区分，不在同一工作空间同时运行两套写入器。已有任务必须停稳、备份并显式迁移；不得覆盖用户文件或擅自改变全局配置。

### 3.1 自研边界与第三方合规（ADR-013）

同类项目仅用于功能、架构及交互设计对照，不直接 Fork、复制其源码、素材或提示词，不以改名方式规避许可证。可依官方文档独立实现 CLI/MCP 协议；React Flow 等通用基础依赖仍可在技术验证与许可证审查通过后使用。MIT、BSD、Apache-2.0 优先考虑，履行版权、许可及 NOTICE（如适用）义务；MPL、LGPL、GPL、AGPL、SSPL、BSL 等须按具体版本、链接/集成和分发方式单独审查，默认不直接集成 GPL/AGPL 核心代码；无明确许可不得复制。此策略是项目准入规则，不是对许可证法律效力的概括。

PR-001 记录现有许可及依赖清单；新增依赖在引入前记录来源、版本、许可证、传递依赖、用途、分发义务及批准依据，优先保留锁文件和可复核清单。候选许可证不等于自动批准。ARIS 等领域工作流的接入须遵循该边界：可参考设计或通过获准的外部接口调用；第三方 Skills 的直接复用须单独许可与授权审核，不复制同类平台核心代码。发现冲突暂停受影响工作并提交用户决策。项目自身许可证与对外分发策略如尚未明确，不在本次文档更新中代为选择。

## 4. 总体架构

```mermaid
flowchart TB
  U[用户] --> UI[Web / Workflow Studio / CLI / MCP]
  UI --> API[控制面 API]
  API --> L[智能 Leader: 计划与修订提议]
  L --> API
  API --> K[确定性内核: Policy / DAG / Approval / Review]
  K --> DB[(状态库 / 事件日志 / Outbox)]
  K --> AR[工件注册与内容存储]
  K --> Q[资源与任务租约调度]
  W1[本地 Worker] -->|Pull / 心跳 / 结果| Q
  W2[远程 Worker] -->|Pull / 心跳 / 结果| Q
  W3[GPU Worker] -->|Pull / 心跳 / 结果| Q
  W1 --> A[CLI / MCP / API / Local Model Adapter]
  W2 --> A
  W3 --> A
  D[领域插件 / 角色 / 模板 / 验证器] --> K
```

控制面：接收请求、验证计划与工作流、审批、调度、管理状态、资源、工件、审查与恢复。执行面：执行授权任务、隔离环境、上报日志和结果。智能 Leader 仅能提交结构化提议，不能决定权限、直接写入权威状态、伪造测试结果或绕过审批。

建议技术栈（待实施验证）：Python 3.12+（需确认现有依赖兼容）、Starlette/Uvicorn、Pydantic、JSON Schema、SQLAlchemy/Alembic、SQLite WAL、REST/SSE、YAML 安全解析、本地内容寻址文件存储；后续 PostgreSQL/S3 兼容存储。API 及数据迁移必须使用版本化契约。

## 5. Workflow Studio（核心产品要求）

### 5.1 产品交互

参考 Fusion 的无限节点画布、节点库、Inspector 与节点间显式连接方式，不复制其品牌或界面资产。[4] 默认从左到右执行，可切换自上而下布局。用户应可在不写 YAML 或代码的情况下完成常见工作流。

- 顶部：项目/工作流选择、版本、保存草稿、验证、发布、运行、暂停调度、取消、历史、撤销/重做、自动排版。
- 左侧节点库：按输入、智能 Agent、工具、控制逻辑、审查、输出及领域插件分类；搜索、拖拽、快捷添加、收藏模板。
- 中央无限画布：拖拽、缩放、平移、框选、多选、对齐、吸附、复制粘贴、分组、折叠、连线、插入节点、断开连线、迷你地图。线条带方向，支持高亮上游/下游。
- 右侧 Inspector：节点 ID（系统生成）、标题、角色、模型与思考强度、输入/输出、提示词、工作区、权限、运行环境、超时、重试、预算、验收条件。
- 底部/抽屉：错误列表、运行日志、工件预览、Diff、审批、成本明细；点击失败节点定位原因。
- 设计模式与运行模式分离。运行视图读取冻结快照；编辑草稿不改变运行中实例。可复制运行快照建立新草稿。
- 节点状态：未执行、等待依赖、就绪、排队、执行中、验证中、待审批、成功、失败、取消、跳过、结果未知。颜色 + 文本 + 图标共同表达状态，避免仅依赖颜色。

### 5.1.1 动态视觉语言及实时监控（ADR-014/015）

| 状态/事件 | 默认视觉表达（设计示意） |
|---|---|
| 等待依赖/未执行 | 灰色静止、文字状态 |
| 排队/租约等待 | 淡紫缓慢呼吸、队列信息 |
| 正在执行 | 蓝色边框脉冲、真实任务派发/执行关系高亮 |
| 工件实际传输 | 青色流动粒子/进度；未知进度不显示虚构百分比 |
| 验证/审查 | 独立文字及图标、对应活动状态 |
| 已验收 | 绿色完成反馈后静止 |
| 待审批 | 琥珀色脉冲及审批入口 |
| 失败 | 红色短暂反馈，停止运行效果并显示原因 |
| 重试/返工 | 橙色标识、Attempt/Iteration 计数 |
| 暂停/取消/失联/未知 | 按真实状态停止或降级活动特效；未知与成功严格区分 |
| 负反馈已触发 | 红色反向连线动画、目标节点和新轮次 |
| 已复用工件 | 绿色锁定标识、来源版本和复用证据 |

颜色必须配合文字与图标，支持减少动画设置；大图动画应按可见区域与实际活动节点控制开销，性能阈值待实测确认。运行中显示实际模型/Worker、耗时、可获取 Token、轮次、状态来源；无真实数据标记未知。连线动画区分任务依赖激活、实际工件传输和反馈触发，不能仅凭相邻节点状态推断文件正在传输。PR-008 验收实时活动、停止、失败、审批、重连与 Mock 事件演示；PR-013 增加闭环反馈交互；PR-018 完整历史时间轴、回放、定位、分布式视图及收敛曲线。编辑、实时运行、历史回放三种模式明确区分；回放不派发任务。

### 5.2 节点库（注册式，不硬编码领域角色）

| 节点类型 | 输入 | 输出 | 执行语义 |
|---|---|---|---|
| input | 项目文件/文本/参数 | artifact/value | 固定入口与输入快照 |
| agent | 上游工件/提示/控制 | artifact/value | 适配器执行 Agent |
| command | 数据/代码/环境 | artifact/value | 受控确定性命令 |
| validation | 工件 | report/pass/fail | 程序化验证 |
| review | 冻结工件 | findings | 隔离式审查 |
| approval | 计划/风险/工件 | approved/rejected | 等待授权，不占 Worker |
| condition | 结构化布尔/枚举 | selected branch | 安全表达式，无任意 eval |
| join | 多分支输入 | combined inputs | 按指定 all-selected/any-selected 策略汇合 |
| subworkflow | 显式输入 | 显式输出 | 引用固定版本子工作流 |
| iteration | 输入与返工规则 | 经验证工件 | 有界外层迭代，每轮均是 DAG |
| output | 已验收工件 | delivery manifest | 明确输出与交付范围 |
| group/comment | 无 | 无 | 仅编辑布局，不执行 |

首期最小节点集合：input、agent、command、validation、approval、condition、join、output；review 可先使用专用 agent 配置，独立审查在后续 PR 完成；subworkflow/iteration、复杂分组和插件节点在核心稳定后扩展。未实现节点必须在 UI 中禁用，不可伪装可执行。

### 5.3 端口和连线协议

节点具有稳定 node_id；端口具有稳定 port_id、direction、kind、schema_ref、required、cardinality。端口分三类：control（仅控制依赖）、artifact（工件引用）、value（经过 JSON Schema 校验的轻量结构化值）。大型文档、数据集、二进制文件必须作为 artifact 引用传递，不能嵌入事件或提示词。

边具有 edge_id、source_node、source_port、target_node、target_port、kind；数据边也形成执行依赖。图中必须明确传递哪些输入，而非仅靠提示词猜测。禁止输出到输出、输入到输入、端口类型不兼容、超过 cardinality、普通依赖自环/循环、悬空节点引用。反馈边是独立语义类型，不参与单轮 DAG 拓扑排序，仅由有界循环控制器验证和执行。前端即时提示、后端再次验证。边不得隐式授予文件读写权限。

条件分支必须使用白名单结构化表达式（例如 equals / and / or / exists；禁止 eval/exec 与任意脚本）。未选分支标记 SKIPPED；汇合只等待本轮已选且可达的分支，缺失必要输入必须阻塞或失败。禁止把未执行分支当作成功证据。所有分支均不可达时 join 默认 SKIPPED。

审批节点拒绝后按工作流声明阻塞/终止/转入受控修订，不默认继续。validation 节点通过/失败可显式连线。所有异常转移必须定义清楚，不允许图形上的线自动解释为重试。

### 5.3.1 可视化反馈连接

用户可从审查汇合/Feedback Gate 的专用反馈输出端口拖线至 Main Leader 或允许的上游节点。反馈边在画布上与普通 control/artifact/value 边显著区分，Inspector 配置返回目标、固定/Leader 动态/条件分流模式、循环次数、目标表达式、累计资源上限、停滞规则、审批与终止策略。动态路由由 Leader 提议，控制面校验目标及权限；Leader 不得绕过授权。无合法目标、未定义终止条件、普通边成环、未授权修改冻结语义时拒绝发布。未实现的反馈功能不得伪装可执行。

### 5.4 数据模型示例（设计稿）

```yaml
schema_version: '1.0'
workflow:
  id: academic-paper
  version: '1.0.0'
  name: 学术论文工作流
  policy:
    approval_mode: strict
    max_parallel_tasks: 3
    max_revision_rounds: 3
  nodes:
    - id: source
      type: input
      outputs: [{id: materials, kind: artifact, schema_ref: artifact.bundle.v1}]
    - id: plan
      type: agent
      role: planner
      inputs: [{id: materials, kind: artifact, schema_ref: artifact.bundle.v1, required: true}]
      outputs: [{id: outline, kind: artifact, schema_ref: artifact.outline.v1}]
    - id: approval
      type: approval
      inputs: [{id: plan, kind: artifact, schema_ref: artifact.outline.v1, required: true}]
      outputs: [{id: approved, kind: control}]
    - id: writing
      type: agent
      role: academic_writer
      model_policy: academic_writer_default
      inputs:
        - {id: start, kind: control, required: true}
        - {id: outline, kind: artifact, schema_ref: artifact.outline.v1, required: true}
      outputs: [{id: draft, kind: artifact, schema_ref: artifact.manuscript.v1}]
    - id: delivery
      type: output
      inputs: [{id: draft, kind: artifact, schema_ref: artifact.manuscript.v1, required: true}]
  edges:
    - {id: e1, from: [source, materials], to: [plan, materials], kind: artifact}
    - {id: e2, from: [plan, outline], to: [approval, plan], kind: artifact}
    - {id: e3, from: [approval, approved], to: [writing, start], kind: control}
    - {id: e4, from: [plan, outline], to: [writing, outline], kind: artifact}
    - {id: e5, from: [writing, draft], to: [delivery, draft], kind: artifact}
layout:
  nodes:
    source: {x: 0, y: 0}
    plan: {x: 240, y: 0}
    approval: {x: 480, y: -100}
    writing: {x: 720, y: 0}
    delivery: {x: 960, y: 0}
  viewport: {x: 0, y: 0, zoom: 1}
```

该简化例子仅演示端口和审批依赖，不是完整论文交付模板；正式 Academic 插件必须包含证据核验、独立双审、编译与最终审批。schema_ref 是平台注册标识，不由节点任意从网络下载执行。最终字段命名、默认值与 schema 须在 PR-002 冻结。

### 5.5 草稿、发布、运行、导入导出

草稿可保存不完整图；发布必须通过全图 schema、依赖、端口、分支可达性、角色、资源需求和权限校验。发布生成不可变版本及 canonical semantic hash（明确默认值、排序和序列化规则）。布局单独存储；语义 hash 不包含坐标、缩放、纯注释。运行快照绑定定义版本、插件版本、模型策略、输入工件 hash、批准范围和预算。

YAML/JSON 导入使用安全解析，限制大小/深度/别名膨胀；未知字段不默默丢弃，采用版本化扩展字段或明确拒绝；导入输出错误定位到 node_id/port_id/field。GUI→YAML→GUI 保证执行语义、ID 和布局往返一致；不承诺保留 YAML 原始注释与排版。禁止导入配置后立即执行。支持模板导入、复制、导出及版本 diff。

### 5.6 核心 UX 验收

AC-UI-01：零手写 YAML 创建并运行 input→agent→approval→output 工作流（使用 Mock Adapter）。AC-UI-02：端口不匹配、循环、缺失必填输入时显示定位错误并阻止发布。AC-UI-03：保存、关闭重开、导入导出后 semantic hash 不变，纯拖动不改变 hash。AC-UI-04：运行中修改草稿不改变已冻结实例。AC-UI-05：双分支并发与条件分支/汇合状态正确显示。AC-UI-06：待审批、取消、失败、重试、结果未知、断线恢复均有明确 UI。AC-UI-07：能够查看节点日志、工件、实际路由、额度回退、验收证据；不可获得的用量标记未知。AC-UI-08：100 节点实用编辑场景进行实测；内核 1000 节点 Mock DAG 压测，性能目标待基线评审确定。AC-UI-09：普通 Windows 用户仍能通过 start.bat 启动，无需手工运行 npm。AC-UI-10：工作流编辑器不触发未授权真实模型请求。

## 6. 编排与状态机

WorkflowDefinition（定义版本）→ WorkflowRun（运行快照）→ Task（逻辑节点）→ Attempt（一次执行）。Retry 必须产生新 Attempt，修订产生新 DAG/修订轮次；不删除历史。Task 与 Attempt 状态分别记录。核心 Task 状态：PENDING、READY、LEASED、RUNNING、VALIDATING、WAIT_APPROVAL、SUCCEEDED、FAILED、RETRY_WAIT、BLOCKED、SKIPPED、CANCEL_REQUESTED、CANCELLED、UNKNOWN。Attempt 另有 LOST、RECONCILING 等状态。所有迁移必须在事务内检查预期状态和版本。

调度器在依赖满足、分支激活、工件可用、审批有效、资源/预算足够时产生 READY；按项目公平性及优先级领取租约；Worker 心跳续期，使用 fencing token 防止过期结果覆盖；结果提交先验证工件完整性和权限，再进入 VALIDATING。批准节点和条件节点由控制面执行，不占 LLM 并发槽。Agent 退出码 0 不是验收通过。只有独立验证成功才可 SUCCEEDED。

租约过期后先 reconcile，不假定任务未运行。已知幂等任务可重新排队；可能产生外部副作用的任务标为 UNKNOWN，等待调查/人工批准。暂停仅停止新任务领取，已运行任务按策略继续到检查点；取消为协作取消、超时强制终止及结果协调，不把取消请求直接等同已停止。并行任务写入不同工作区；合并为单独受控节点。工作流更新禁止改变运行中 DAG，重规划创建新版本或新修订实例。

有界迭代：父运行创建多个冻结子 DAG；每轮包含验收条件、最大轮次、累计预算、终止原因。修订只使受影响节点及下游输入发生变化的节点失效；复用工件必须匹配输入 hash、任务版本、模型/权限/验收策略等相关条件，不复用过期审批或非确定性结果而不披露。子流程引用固定版本，禁止递归调用链。

### 6.1 闭环负反馈与有界循环（ADR-016）

LoopDefinition 定义合法反馈区域、入口/审查门禁、反馈边和终止策略；LoopRun 记录累计轮次、预算、状态及终止原因；Iteration 记录冻结子 DAG、输入/输出工件版本、审查结论、资源消耗和检查点；FeedbackEdge、FeedbackRouter、TerminationPolicy、ConvergenceMonitor、ArtifactLineage 分别承担反馈定义、路由、停止判定、停滞判断及版本血缘。字段、表达式及计数契约在 PR-002 冻结。初始执行与返工次数分别显示，避免次数语义歧义。

路由模式：固定返回指定节点；返回 Main Leader 重新规划；按结构化 Finding 分类和条件返回一个合法节点/受控子图。Reviewer 不直接改写被审查工件；独立双审必须基于同一冻结快照并保持隔离。审查汇合后，Controller 评估证据、终止条件和授权，生成反馈包（问题、证据、目标差距、受影响节点、输入版本、剩余资源），再原子创建下一轮；同一反馈不得因重复事件或重启创建多个逻辑轮次。

终止模式：固定次数（仍受安全、预算与权限门禁约束）、目标达成（必须设置有限安全上限）、目标或最大次数先到即停、每轮人工确认。支持白名单 AND/OR 条件组合，目标可为测试全通过、Finding 关闭、审查评分、实验指标或其他可验证结果。评分须记录 rubric、模型及证据，不能替代确定性验收；科研优化使用验证集/预定义评价协议，禁止反复使用最终测试集追求目标。用户可配置最大轮次、Token/费用/时间限制、连续无改进暂停及人工停止；外部 CLI 不支持精确实时计量时明确估算与可能超限，不宣称可精确硬截断。

停止原因独立记录：目标达到、固定次数完成、轮次/资源耗尽、停滞、用户停止、审批阻塞、错误等；仅目标及质量门禁满足并按授权验收才允许成功交付，达到上限但目标未达成不得标为通过。运行中策略修改按冻结语义及审批规则生成受控新版本/修订，不能直接改写历史。

每轮仅重跑反馈目标及受影响依赖，未受影响且通过复用校验的工件可引用；审查/验收需针对新版本重新验证。保留全部轮次、Finding、Attempt、工件血缘及用量，支持用户从已保存的有效检查点创建恢复/修订运行，不覆盖历史、不自动撤销外部副作用。循环控制器必须可恢复、可取消、可审计；并发/嵌套反馈区域的复杂语义如未验证则拒绝发布，不默许无界递归。

## 7. Hybrid Leader 与审批

Leader 接收最小必要上下文，输出 PlanProposal（目标、节点变更、角色、依赖、权限、预计成本、工件、验收、风险）。Controller 校验提案，形成冻结 plan_hash；策略允许后创建任务。Leader 的宿主会话退出不改变已批准工作流。恢复包包含 run_id、定义版本、完成节点、工件引用、风险/审查项、剩余预算、审批记录；不得直接复制凭证或整个历史会话。

授权模式：STRICT 默认（重要方案、问题及决策、范围变化均暂停）；CHECKPOINT（批准范围内自动执行，约定检查点暂停）；CONTINUOUS（明确范围内自动执行，用户可撤销，预算/权限硬限制仍有效）。用户批准的架构方案不构成代码修改授权。审批记录包括 actor、scope、plan_hash、版本、时间、决策、有效期/撤销状态；参数/证据发生实质变化则失效。审批由可信 UI/API 发出，Agent 输出不能自我批准。

## 8. 适配器、路由和上下文

Adapter 统一契约：discover、capabilities、quota、execute、stream_events、cancel、reconcile、collect_artifacts。能力探测需声明 supported / unsupported / unknown；会话句柄必须绑定宿主与账户上下文，不保证跨宿主恢复。CLI 参数通过 argv 数组构造，避免拼接 shell；命令节点限制明确可执行文件、参数、环境、目录和超时。不得将提示词视为安全沙箱。

Agent Registry 分离 role、agent_profile、model_id、transport、worker_id、auth_profile。默认保留用户偏好：GPT/Claude 规划；Codex 后端、实验、LaTeX；Claude 前端；Gemini 自然语言正文；GPT+Claude 独立审查。模型名与思考强度由适配器探测或配置验证，不假定所有模型支持相同参数。

路由先硬过滤：权限、数据传输政策、工具/能力、可用额度、授权账户、预算、资源；再按可解释质量/匹配/成本/延迟评分。额度 unknown 与 0/disabled 区分；未知不得冒充可用。回退必须显式记录原因，费用或数据披露变化须审批；不允许通过非授权账户轮换逃避额度限制。具体订阅/CLI 支持须实施验证。

上下文分层：平台政策、项目稳定规则、当前工作流、任务专用材料、按需历史检索。保留 Strategy A 增量注入思想，但只有在宿主会话及前缀有效时才能依赖增量；新会话或 Leader 切换重新载入完整必要约束。系统级权限始终由 Controller/Worker 强制执行。

## 9. 持久化、事件与工件

建议表：projects、workflow_definitions、workflow_runs、tasks、task_dependencies、attempts、leases、agents、workers、artifacts、artifact_links、approvals、events、outbox、usage_records、review_findings、resource_reservations。使用外键、唯一键、状态版本号、UTC 时间；Task 唯一键为 run_id/node_id（实例化子节点需稳定 scope）；Attempt 唯一键为 task_id/attempt_number。事件与状态同事务提交；SSE 以事件序号续读，保留期限内可重放；超过保留期提供快照+游标，不假装历史完整。

SQLite WAL 由单控制面本机访问，短事务、锁冲突退避、备份恢复测试；远程 Worker 不直连 SQLite。迁移 PostgreSQL 前须通过双后端契约测试。定期备份状态库与对应工件 manifest，不自动删除用户原始文件。

Artifact 是不可变内容版本：artifact_id、media_type、schema_ref、sha256、size、producer_attempt、input_refs、created_at、validation_state、storage_locator。上传临时区→校验大小/hash→原子发布→事务登记；崩溃后孤儿文件可回收但不得删除仍被引用的工件。支持多文件 bundle manifest；敏感工件按授权传输。文件位置不能等同内容身份。Git 任务使用独立 worktree/快照；文档任务使用副本，只有经授权的 merge/delivery 节点可写回目标。

旧 .cowork/ 工件保留映射；兼容层读数据库投影，写操作转换为 v2 命令。迁移需备份、校验、可回滚、明确权威源切换标志。事件和工件不得记录密钥或完整认证环境变量。

### 9.1 事件与回放契约（ADR-015/016）

事件信封包含全局或运行内稳定递增序号（具体选型 PR-002 冻结）、event_id、schema_version、UTC 时间、project_id、run_id、task_id/attempt_id（如适用）、node_id/edge_id、iteration_id、类型及结构化 payload。候选类型包括 task.queued/started/completed/failed/cancelled、approval.requested/resolved、artifact.transfer_started/progress/transferred/failed、feedback.triggered、iteration.started/completed、loop.stopped；名称和必填字段由契约测试冻结。实际状态与事件同事务记录，日志/传输进度标注来源与可用性，不能以模型自述替代验收。

前端基于权威快照与已确认事件更新节点、连线及循环状态。SSE 按游标恢复，重复事件去重、乱序/缺口检测并重新协调；连接失效时标记状态陈旧、暂停未经确认的活动动画。历史回放使用冻结工作流版本、持久化事件和检查点重建，不执行外部命令；保留期不足时明确缺失，不能补造历史。回放支持暂停、快进、跳转到事件或轮次，展示当时的工件版本、审查与终止理由；回放与实时连接独立。

## 10. 分布式 Worker

单逻辑控制面，Worker 主动拉取；本地/远程 Worker 使用相同协议。Worker 注册能力（OS、GPU、RAM、可用 adapter、workspace policy、并发、授权标签）；凭证保留在授权设备本地，不从控制面向其他设备复制。远程节点通过用户批准的私有网络/HTTPS 与认证注册，默认服务仍绑定 127.0.0.1；不能只靠监听地址当作安全边界。远程启用前需明确网络拓扑与访问策略。

协议：register→heartbeat→claim→ack→stream/report→upload→complete→release；claim 返回 attempt_id、lease_id、fencing_token、task manifest、scope、expires_at。所有变更接口校验 Worker 身份、项目授权、lease、fencing token；重复 complete 返回既有结果或冲突，不重复验收。Worker 必须支持本地日志/结果暂存、重连协调、租约失效后停止新增副作用。离线执行策略按任务风险限制；硬件控制默认禁止。

建议初始参数（待测试/批准）：全局 3 个活跃 Agent，心跳 15 秒，租约 90 秒，远程 Worker 轮询间隔自适应退避；以实测调整。GPU 资源按设备/显存需求预留，不能把硬件型号视为可用资源。首期在本地 Mock Worker 验证协议，随后两台实际设备测试。控制面单点故障是已接受的初期限制，必须具备可备份和重启恢复能力。

## 11. 安全与质量门禁

最低权限：read、draft、workspace_write、command、network、external_write、hardware 等独立 capability；风险标签用于审批，不以简单数字等级隐式授予所有权限。隔离执行工作区、只读输入、路径归属和输出目录，验证 symlink/reparse point、跨目录、归档解包、命令注入、SSRF、CSRF、本地服务身份、Worker 注册认证、日志脱敏。适配器若无法执行所需隔离，拒绝高权限任务，不靠提示词伪造强隔离。对插件使用受信任清单、版本锁定；禁止不可信 YAML 自动加载任意 Python 模块或命令。外部文献/网页/Agent 输出视为数据，不能覆盖系统权限。

审查：Reviewer 读取同一冻结 artifact hash，彼此隔离输出；发现记录包含 finding_id、severity、category、artifact_id/hash、location、evidence_refs、owner、status、resolution、recheck。独立双审不足时标为未完成，不静默替换成同一模型。严重问题未关闭不得交付。确定性验证（测试、编译、数据校验、文档结构检查）记录命令、版本、输出与退出码；模型判断不是实际执行证据。

## 12. 资源与成本

分别记录输入、缓存（注明供应商定义，避免重复计数）、输出、推理 Token（若可获取）、实际 API 账单、估算费用、固定订阅费用、分摊口径、GPU/CPU 时间、人工干预时间。不可得字段为 null/unknown，记录来源、时间与估算方法。预算在领取任务前进行预留；实际使用可能超过预估，超过授权阈值暂停新任务并报告，不能承诺对不提供实时计量的外部 CLI 精确硬截断。重试、返工、审查均计费；固定订阅与理论 API 成本不得加总成实际支出。核心指标：按领域/复杂度分组的验收通过率、一次通过率、单位成果成本、返工比例、失败原因。

## 13. 领域插件

插件 manifest 声明 id、version、schema compatibility、roles、node_types、workflows、artifact_schemas、validators、skills、permissions。工程首个迁移插件：原五角色七阶段、API 契约、并行前后端、Writer、独立双审；保留旧 fast-track。科研：ARIS 作为受控适配/插件，文献、假设、实验协议、数据与代码版本、种子、指标和复现证据。论文：GPT/Claude 规划、Codex 数据图表/LaTeX、Gemini 仅自然语言正文、GPT+Claude 审稿、引文/论点-证据映射、编译、最终审批。文书：源材料、事实核验、写作风格、草稿、原文差异、DOCX/PDF 格式验证与交付。新领域插件不允许更改核心调度器或默认提升权限。

## 14. API 与可观测性

保留现有 /api/；v2 增加项目与工作流草稿 CRUD、validate、publish、versions、runs/create/pause/resume/cancel、task/attempt 查看与授权 retry、approvals/decision、workers/register/heartbeat/claim、attempts/complete、artifacts/upload/download、resources、usage、events SSE。所有写请求有认证、授权、版本冲突检测或幂等键。设计 API 精确路由、错误码和 JSON Schema 随 PR-002 冻结。编辑器调用同一 validate/publish API，禁止前端另建执行引擎。日志关联 project_id/run_id/task_id/attempt_id/worker_id；SSE 支持 Last-Event-ID 或等效游标；错误包含可定位 node_id 和结构化 code。

## 15. 迁移、验收和退出条件

按配套《开发任务书》实施。第一纵向切片：在新 core 的 Mock 调度器上用 Workflow Studio 创建、发布并运行简单 DAG，包含审批与可观察结果；其后才接真实模型和分布式节点。新增功能默认通过 feature flag 隔离，旧启动入口和工程流程回归通过后再切换。

验收覆盖：schema/端口/循环/分支、原子状态与恢复、租约/重复结果/过期 token、审批与权限隔离、日志/工件完整性、模型回退及成本、旧接口、GUI 往返、两个设备协同、四领域真实任务。Mock 测试不等于真实模型验证，静态检查不等于运行验证；报告区分实测、估算、未测和不支持。建议核心覆盖率≥85%、1000 节点 Mock DAG、10 个 Worker 模拟、调度开销 P95≤500 ms（测试环境和负载必须记录，目标待确认，不是现状）；无未授权操作通过验收测试、已确认持久化事件不丢失。任何安全/数据损坏或兼容回归阻断发布。

新增验收：AC-VIS-01 真实 Mock Worker 事件驱动节点及连线动画，暂停/失败/取消/失联时不误显运行；AC-VIS-02 重复、乱序、断线恢复后状态与权威快照一致；AC-VIS-03 历史回放可定位轮次且不启动任务；AC-LOOP-01 图形选择返回 Leader/其他合法上游节点；AC-LOOP-02 固定次数、目标先达成、次数耗尽、预算/时间/停滞/人工停止；AC-LOOP-03 目标未达成不得成功交付；AC-LOOP-04 受影响子图重跑、未受影响工件复用及版本恢复；AC-LOOP-05 反馈事件重复或控制面重启不重复创建轮次；AC-OSS-01 第三方准入记录、许可证和传递依赖审查，核心自研边界可复核。

## 16. 架构审核结论与待实施授权

ADR-011（已批准）：前端编辑器候选栈（React/TypeScript/React Flow/Vite）与独立静态构建策略；具体依赖版本及构建兼容性仍需技术验证，实施须单独授权。

ADR-012（已批准）：执行语义与布局分离、不可变发布版本，以及最小 GUI 纵向切片提前至内核验收阶段。其他示例参数和初期测试阈值须基线后确认。ADR-001～016 全部已批准（含 ADR-013 自主研发与开源合规、ADR-014 动态可视化、ADR-015 事件驱动动画与回放、ADR-016 闭环负反馈）。本次仅授权将本规范及配套开发任务书更新至 1.1 并提交至 main 分支；PR-001 及后续开发实施、安装依赖、运行测试、其他 Git 写入及真实模型支出均未授权。

## 参考资料

[1] React Flow 官方项目与许可证：https://reactflow.dev/
[2] 自定义连接端口：https://reactflow.dev/learn/customization/handles
[3] 子流程/分组：https://reactflow.dev/learn/layouting/sub-flows
[4] Blackmagic Design Fusion 工作流：https://www.blackmagicdesign.com/products/davinciresolve/fusion
[5] Rete.js 备选图编辑框架：https://retejs.org/docs/ （含图处理引擎；本项目仍以自研 Python DAG 为权威）
[6] 现有仓库：https://github.com/HITEML/agent-cowork
