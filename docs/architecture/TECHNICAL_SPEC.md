# Agent Cowork 通用多 Agent 协同平台技术规范

文档编号：AC-SPEC-001｜版本：1.3｜日期：2026-12-06

状态：ADR-001～028（含 ADR-013-R1）全部已批准；本规范为正式架构基线，开发实施仍待逐阶段授权。仓库：https://github.com/HITEML/agent-cowork

## 0. 适用范围与约束

本规范基于已批准的 Hybrid Leader、DAG、Distributed 以及 ADR-001～028（含 ADR-013-R1）。新增用户明确需求：类似 DaVinci Resolve Fusion 的节点式自定义工作流图形编辑器（Workflow Studio）。本文件是设计与验收规范，不代表功能已实现。本次仅修订并提交两份架构文档；未授权开发实施、执行测试、安装依赖或使用模型额度。源码基线来自此前只读检查，实施前须锁定实际 commit 并复核。

规范关键词：MUST（必须）、SHOULD（建议）、MAY（可选）。凡新增依赖、技术参数、实现次序未获单独批准者均为提案；详细实施须经用户审核。默认严格审核：先计划、后执行；遇到问题或关键决策立即停止受影响任务并请示；持续放行时在明确授权范围内自主决策，超范围或不可逆操作仍需审批。

## 1. 产品目标及非目标

MUST：提供一个跨科研、工程研发、论文写作、文书编辑的本地优先多 Agent 控制面；通过图形节点或 YAML/JSON 配置定义工作流；通过 CLI/MCP/官方许可接口复用现有 Agent 与订阅；支持同一工作流跨宿主与节点执行、可追踪工件、状态恢复、质量门禁和用户审批。

MUST：同一控制面是运行状态权威源；前端与宿主不得自行绕过控制面派发受控任务。用户直接在宿主自行运行的外部任务不属于平台强制控制范围，应明确标注。

MUST：产品差异化为可视化多节点编排、实时动态执行监控及目标驱动闭环优化。用户能够观察真实的任务派发、并行执行、工件流转、审查、返工、审批和停止原因；不得用模拟动画冒充真实执行。核心平台自主研发；同类项目默认仅作设计参考，底层非核心组件仅按 ADR-013-R1/021 的独立批准例外准入。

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

ADR-013（已批准，经 ADR-013-R1 修订）：自主研发与开源合规。控制面、DAG、工作流协议、循环控制器、审批权限、工件证据链及 Workflow Studio 自研，不 Fork、复制或移植同类平台核心代码。底层适配器由本项目掌握接口、策略及执行权威；独立通信、会话、传输等非核心模块可依 ADR-013-R1/021 单独审查与批准后复用。通用依赖仍需许可证及传递依赖审查，ADR-011 不变。

ADR-014（已批准）：动态可视化优先。Fusion 式节点画布、动态节点状态、任务/工件连线、实时日志及审批状态为核心产品需求；PR-008 必须完成真实后端事件驱动的最小纵向切片（使用 Mock Worker，不冒充真实模型）。

ADR-015（已批准）：事件驱动动画与历史回放。持久化事件与运行快照是视觉状态的权威依据；支持断线续读、快照协调和状态一致性。完整时间轴、暂停/快进/定位及历史回放在 PR-018 实现，事件协议在 PR-002 冻结。

ADR-016（已批准）：可视化闭环负反馈与有界迭代。独立审查后支持用户绘制反馈边，返回主 Leader 或用户指定的合法上游节点，配置固定次数、目标驱动、组合或逐轮人工模式。反馈边由外层循环控制器解释，单轮 DAG 仍无环；必须遵守权限、预算、安全上限及质量门禁。

ADR-017（已批准）：串级双闭环控制架构。局部任务/子图内环负责快速纠错，全局外环负责独立双审与目标一致性；一个外环可协调多个串行或并行内环。采用分层、递归、有限的循环实例化，支持任意配置深度的有界嵌套（recursive），不设置架构上的固定两层限制；每次发布必须声明并验证有限深度及累计资源边界，未通过专项验证的配置不得执行。普通单轮 DAG 仍无环。

ADR-018（已批准）：分级验证与人工反馈升级（manual）。优先确定性验证器，按需独立模型审查，局部问题在已授权作用域内修复。所有从子循环向父循环/全局外环的升级必须由用户明确决定；禁止 Leader、Reviewer、自动规则或持续放行模式代为批准升级。系统可以自动发现问题并生成升级申请，但不得自动启动父环返工。原 ADR-016 允许的同环合法反馈路由及已授权执行不受影响。

ADR-019（已批准）：历史版本保留、混合收敛控制与资源监督。采用 verified 版本策略，保留各轮历史及证据，从满足硬门禁且评价条件可比的版本中识别最优候选，不自动选取最后一轮。采用 hybrid 收敛机制，结合确定性指标、独立审查、停滞、振荡及误差死区；所有嵌套循环共享祖先资源限制，预算不得随重新进入循环而重置。

ADR-020（已批准）：双闭环可视化与消融实验。Workflow Studio 显示递归 Loop Group、内外环状态、真实事件驱动的反馈动画、人工升级请求、轮次、历史最佳候选、目标差距与历史回放；使用单闭环定向返工作为主要对照，评估准确率、效率和资源开销。实验目标与默认参数须在基线评审后冻结，不能宣称已有性能提升。

审核选择：nesting=recursive；escalation=manual；version_retention=verified；convergence=hybrid。以上为 v1.2 权威实现方向；此前两层嵌套及自动升级的建议不适用。

ADR-013-R1（已批准）：有限第三方基础设施复用例外。允许 module 粒度，即经独立许可证、传递依赖、安全、接口及用户批准后复用完整的独立底层模块，也允许更小粒度；不构成具体模块准入或复制授权。不得引入另一套调度、业务状态权威、审批、预算、反馈控制、证据链或工作流核心。复用件须可隔离、替换、停用，并保留来源、版本、许可证及修改记录。

ADR-021（已批准）：第三方组件准入采用模块/符号白名单，固定 Git commit、原始及修改后 SHA-256、许可证与 NOTICE、传递依赖清单、用途、安全审查、用户批准及更新/回滚记录；未经批准不扩大边界，不自动追踪 main。

ADR-022（已批准）：原生 Agent 会话适配器。native-first，优先供应商允许的官方 CLI/API，终端工作台仅经独立准入后作为可选后备；统一会话绑定、输入所有权、投递回执与未知状态协调，不能获得控制面权威。

ADR-023（已批准）：ARIS 受控能力集成。controlled 优先，将领域 Skills 映射为经审批的节点/模板及验证规则，独立固定版本；Controller 唯一派发与验收，禁止 ARIS 自主启动额外循环、命令或模型调用。保留外部原生模式扩展接口，不在本期受控产品中执行原生黑盒。

ADR-024（已批准）：Academic 与 Research 技术解耦、独立加载和维护，以声明式 Research Cowork Bundle 组合发行；共享冻结科研证据契约，不另建调度器或状态权威。

ADR-025（已批准）：科研证据图谱采用 SQLite 关系表与边表，绑定不可变工件、论断、实验、文献、指标及版本，支持定向失效、重新验证与影响分析。不引入独立图数据库。

ADR-026（已批准）：科研双闭环领域约束沿用 ADR-016～020 的 recursive/manual/verified/hybrid 及祖先预算规则；冻结证据，隔离验证集与最终测试集，正文角色不得改写冻结实验指标；跨层升级仍必须人工批准。

ADR-027（已批准）：领域能力独立安装、版本兼容、组合发行及缺失可选适配器时明确降级；商业许可、价格、支付渠道、发布及销售尚未批准。

ADR-028（已批准）：科研伦理、数据授权及第三方服务合规。不得伪造实验、指标、引文或来源，不绕过供应商额度/授权；遵守数据保密与学术诚信，最终论文/对外交付由用户审批。

v1.3 审核选择：reuse=module；host=native-first；evidence=sqlite；aris=controlled；research=combine；action=docs-only。ADR-013-R1、ADR-021～028 全部批准，无暂未批准 ADR。仅更新两份架构文档；模块复制、依赖引入、测试、开发和发行须另行批准。

## 3. 现有仓库与迁移原则

此前检查识别：server/runner.py 的 JobManager 使用进程内 _jobs、线程与 SSE 环形日志；app.py lifespan 退出时 cancel_all；state.py 使用项目级锁、原子 JSON 写入、固定角色/阶段；Strategy A 通过提示词注入模型路由；现有四个 MCP server、六个 Skill、工程工件模板与服务端测试可复用。

上述发现不构成完整安全审计。实施时复核最新代码、测试、接口、启动脚本及 Git 工作区。保留现有 CLI 调用构造、运行日志解析和会话恢复能力；将 JobManager 逐步降为 Adapter/本地执行层。旧 .cowork/STATE.json 及原有工件作为受控兼容投影，数据库切换后禁止独立写入造成双状态源。旧宿主命令通过 MCP bridge 调用新控制面；未迁移的 legacy 项目与 v2 项目明确区分，不在同一工作空间同时运行两套写入器。已有任务必须停稳、备份并显式迁移；不得覆盖用户文件或擅自改变全局配置。

### 3.1 自研边界与第三方合规（ADR-013）

同类项目默认仅用于功能、架构及交互设计对照，不直接 Fork 或复制核心源码、素材、提示词；ADR-013-R1/021 允许单独批准的非核心底层完整模块或更小组件例外，不以改名方式规避许可证。可依官方文档独立实现 CLI/MCP 协议；React Flow 等通用基础依赖仍可在技术验证与许可证审查通过后使用。MIT、BSD、Apache-2.0 优先考虑，履行版权、许可及 NOTICE（如适用）义务；MPL、LGPL、GPL、AGPL、SSPL、BSL 等须按具体版本、链接/集成和分发方式单独审查，默认不直接集成 GPL/AGPL 核心代码；无明确许可不得复制。此策略是项目准入规则，不是对许可证法律效力的概括。

PR-001 记录现有许可及依赖清单；新增依赖在引入前记录来源、版本、许可证、传递依赖、用途、分发义务及批准依据，优先保留锁文件和可复核清单。候选许可证不等于自动批准。ARIS 等领域工作流的接入须遵循该边界：可参考设计或通过获准的外部接口调用；第三方 Skills 的直接复用须单独许可与授权审核，不复制同类平台核心代码；非核心模块仅在 ADR-013-R1/021 单独批准后引入。发现冲突暂停受影响工作并提交用户决策。项目自身许可证与对外分发策略如尚未明确，不在本次文档更新中代为选择。

### 3.2 SuperARIS 复用边界与供应链（ADR-013-R1/021）

SuperARIS 和 ARIS 主仓库采用 MIT；许可仅覆盖其授权内容，不自动涵盖外部宿主、模型服务、数据或传递依赖。SuperARIS NOTICE 与 docs/DEPENDENCIES.md 的 ARIS pin 不一致（2901234ad2954cd2388ced8d3aed2ed9de42803a 与 8f493923f28c3f991dcca1287db97aa780d0969b）；已审查 dependencies.py 的实际 ARIS_COMMIT 为后者。该值只是调查证据，不是 Agent Cowork 已冻结版本；实施前必须锁定实际提交与内容哈希并重验。不得将树 SHA 当成 commit SHA。

| 候选来源 | 可评估范围 | 当前准入 |
|---|---|---|
| transport.py | Unix Socket / Windows Named Pipe | 完整独立模块或子集，待审核 |
| delivery.py | 原生输入解析、通知辅助 | 独立子模块优先，整模块须证明剥离状态/投递控制耦合并另批 |
| platform.py、client.py | 文件锁、进程、宿主通信辅助 | 待源码与传递依赖审核 |
| dependencies.py | 固定依赖获取、归档验证 | 完整独立模块或子集，待审核；禁止隐式下载 |
| receiver.py | 会话身份及持久接收思想 | 默认自研；任何可分离非核心模块须单独批准 |
| tasks.py、state.py、runtime.py、bridge.py、board.py | 状态、调度、协作、界面 | 不直接引入 |
 
module 是允许审查的最大粒度，不是整仓库或上述任一模块已批准复制。引入前须登记 upstream/path/commit、允许模块或符号、原始与修改后 hash、许可证/版权/NOTICE、依赖闭包、用途、风险、批准引用、版本及回滚路径；拟用 third_party/superaris、licenses、THIRD_PARTY_NOTICES 与 SBOM 等隔离位置（实际目录 PR-001/002 冻结）。修改后的模块保留来源及改动记录，由自研 Adapter 包装，不可访问权威数据库写接口或自发派工。移除第三方组件后 Core 必须可独立运行。Herdr、Orca、Rex、Codex、Claude Code、Antigravity 等各自的代码/分发许可、接口、服务条款与认证须分别审查；MathRSI 不在当前授权内。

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

每轮仅重跑反馈目标及受影响依赖，未受影响且通过复用校验的工件可引用；审查/验收需针对新版本重新验证。保留全部轮次、Finding、Attempt、工件血缘及用量，支持用户从已保存的有效检查点创建恢复/修订运行，不覆盖历史、不自动撤销外部副作用。循环控制器必须可恢复、可取消、可审计；支持 ADR-017 定义的递归有界嵌套；未经专项验证的并发、交叉反馈或嵌套语义仍拒绝发布，不默许无界递归。

### 6.2 分层双闭环控制架构（ADR-017～020）

控制结构借鉴串级控制思想，属于离散事件分层反馈系统，不假设固定传递函数或 PID 稳定性。Local Controller 负责局部验收及有限返工；Main Leader 提出全局修订计划，Global Controller 根据独立双审、确定性验收和权限规则判定；Resource Supervisor 对所有层级实施累计预算、并发、调用/时间和安全约束，不直接修改成果；Human Controller 保留升级、重大决策、终止和最终交付权限。

局部循环可包含代码/测试、实验/指标、文稿/引文、LaTeX/编译、硬件设计/ERC/DRC/仿真及其他受控子图。建议验证层级：L0 schema/工件完整性；L1 确定性编译、测试及计算；L2 按需轻量独立审查；L3 按风险更强的独立审查；L4 提交人工升级申请。并非每次执行都必须调用所有层级，必须完成的是冻结契约要求的验证。局部通过仅释放已验收输出，不能替代全局门禁。外环对局部工件整体一致性、科学合理性、需求、验收、跨节点依赖进行独立审查。全局 Reviewer 独立读取同一冻结工件快照，互不可见对方审查输出，不能直接写入被审查工件。

### 6.3 递归有界嵌套语义（recursive）

每个 LoopDefinition 可包含零个或多个子 LoopDefinition；子环可继续嵌套，形成有限作用域树。允许任意配置深度，不是无限递归，也不承诺任意深度均已通过性能验证。发布时声明本次有限 max_depth、各环每次进入的最大修订次数、全局累计轮次/任务/Attempt 或派发上限、时间与资源边界，核对定义引用无递归引用环、作用域归属唯一、父子严格包含、兄弟作用域互不重叠。普通依赖必须无环，环内反馈边只能返回本环定义的合法节点；跨环失败走人工升级申请，不直接用普通边跨作用域形成循环。支持串行和并行兄弟环；交叉/重叠区域、绕过父环的直接回跳及无法证明有限的配置拒绝发布。支持深度和负载的实际验证范围由专项测试确定，超出已验证能力明确拒绝或暂停，不伪装支持。

每次进入子循环生成独立 LoopRun，绑定 parent_iteration_id、scope_path、definition_version 和当前冻结输入；每一轮生成独立 Iteration 和子 DAG。祖先修订使受影响的子环实例进入协调/失效状态，已运行任务依租约、取消及外部副作用规则处理；过期结果不得污染新轮次。未受影响且符合复用条件的历史工件可引用。子环正常通过时向父环提交已验收的输出；失败不能伪装通过。父环必须等待其所需子环输出通过，或按已批准的异常路由处理，不因其他并行分支成功而放行缺失的必需输出。

计数语义：初始轮为 0，max_revisions 表示额外返工次数，每次进入最多执行 max_revisions+1 轮；Retry 是同任务实例的新 Attempt，Revision 是成果修订，Iteration 是新轮次，分别记录且均计入祖先资源。递归执行实例数应按有限树逐层累积，不能将两层公式用于任意深度。对单根循环及其子树的保守轮次数上界可按 W(v)=(1+R_v)*(1+sum W(child)) 递推（假设每轮每个直接子环至多进入一次；多次调用按调用点计入）；另计各轮节点、验证器、Leader、重试和外部调用。PR-002 冻结字段和计数规则；PR-004 证明有限性并校验配置；PR-006/013 验证恢复、并发、深层实例与资源约束。

### 6.4 局部反馈与人工升级（manual）

内环主路径 INITIALIZE → EXECUTING → VALIDATING → EVALUATING → PASSED / REVISION / WAIT_ESCALATION_APPROVAL。REVISION 先核对同环合法反馈目标、剩余次数、资源、权限及安全状态，再新建一轮；本环达到上限、连续停滞、振荡、无法解决的重大缺陷或超出作用域时，停止受影响分支并生成 EscalationRequest。外部副作用结果未知、安全或越权事件进入原有 UNKNOWN/RECONCILING 或审批/阻塞流程，不自动重试。

EscalationRequest 包含 request_id、源 loop_run/iteration、目标父环/祖先、Finding、证据与工件 hash、原因、建议返工节点、预计影响、资源及当前 plan_hash。状态 WAIT_ESCALATION_APPROVAL 持久化，等待可信 UI/API 的人工决策，不占 Worker 槽。用户可以批准升级并选择合法目标、要求在原作用域内按新授权修正、拒绝并阻塞/结束该分支、停止整个运行。批准必须绑定请求及冻结计划版本，若影响范围/预算/权限/证据发生实质变化须重新审批。所有跨层升级都要求独立人工确认，包括持续放行模式；规则、Main Leader、Reviewer 不能代批。人工批准后由控制面原子消费申请、协调受影响任务并创建唯一目标修订实例；重复点击、事件重放或重启不得创建重复轮次。无关并行分支是否继续须遵守原批准策略及共享资源，不得越权推进依赖该申请的节点。

### 6.5 数据契约与递归配置示例

复用并扩展 LoopDefinition、LoopRun、Iteration、FeedbackEdge、FeedbackRouter、TerminationPolicy、ConvergenceMonitor、ArtifactLineage；新增/细化 EvaluationResult、EscalationRequest、ConvergenceState 与祖先 ResourceReservation 关联。LoopRun/Iteration 使用稳定 scope_path（父迭代路径与调用点）、parent_iteration_id、局部轮次与状态版本；TaskInstance 由 run_id、scope/iteration_path、node_id 唯一标识，Attempt 由 task_id/attempt_number 标识，旧单闭环映射为根作用域。各层的工件、评估、审批、事件、用量必须绑定具体实例，不能以 node_id 单独覆盖历史。

以下是拟议协议片段，字段名、默认值和 schema_version 在 PR-002 冻结；本例不是可执行完整工作流或生产默认值：

```yaml
control:
  architecture: hierarchical_dual_loop
  nesting: recursive
  max_depth: 3                    # 仅示例，发布时必须有限
  escalation: manual
  version_retention: verified
  convergence: hybrid
  supervisor:
    max_active_agents: 3           # 建议值，待基线验证
    approval_mode: strict
    global_limits_ref: approved_run_limits
  outer_loop:
    id: global_review
    controller: main_leader
    max_revisions: 5               # 建议值
    termination:
      mode: goal_or_limit
      goal_ref: global_acceptance
      on_limit: stop_unmet
    children:
      - id: experiment_loop
        scope: experiment_subgraph
        max_revisions: 4
        validation: deterministic_first
        escalation: manual
        children:
          - id: implementation_loop
            scope: implementation_subgraph
            max_revisions: 2
            validation: deterministic_first
            escalation: manual
      - id: writing_loop
        scope: manuscript_subgraph
        max_revisions: 4
        validation: hybrid
        escalation: manual
```

完整定义仍须提供合法节点及端口、作用域树、反馈目标、终止表达式、用户批准的累计资源限制、审批及未知用量策略。示例中的深度、返工次数和并发量不是强制默认值。

### 6.6 评价、收敛与最佳版本（verified + hybrid）

硬门禁与软目标分离。所有必需硬门禁 G=AND(g_i) 通过才有交付资格；软目标可由独立指标阈值/AND/OR 表达式或归一化加权 J=sum(w_i*q_i) 评价，权重、评价协议和目标需预先批准。验收必须同时满足硬约束、目标及用户授权；高评分不能抵消数据泄漏、安全、测试或事实错误。确定性验证优先，独立模型审查补足无法程序化的维度；模型评分记录 rubric、模型/版本、证据与不确定性，不替代确定性证据。最终评测使用与内部反馈隔离的外部验收依据，避免针对审查模型偏好过度优化。

保存全部历史、工件血缘及评价证据。verified 策略仅在同一冻结目标、rubric、验证协议、可比输入与必要硬门禁成立的候选集合中选择最优版本；评价标准改变须分组或重新验证，不能直接比较分数。若没有合格候选，明确无可交付最优版本；历史最佳尚未达标只能作为候选。恢复历史版本创建新的受控运行，不覆盖历史或自动撤销外部副作用。

hybrid 收敛：在可比评价序列中用 Delta J=J_k-J_(k-1) 判断改善，连续 p 轮绝对变化不大于 epsilon 可判为停滞；p、epsilon 应按指标测量波动及任务特性批准，不用全局固定阈值。使用 Finding 指纹、内容 hash、修改位置/方向、指标走势及审查冲突检测重复/振荡；发现退化保留较优版本，发现振荡或停滞停止对应环并提出人工升级/仲裁申请。误差死区仅适用于不影响硬门禁和目标的微小差异，不屏蔽安全、科学或事实缺陷。终止原因分别记录目标达成、固定次数完成、上限耗尽、停滞、振荡、用户停止、审批阻塞与错误；未达标不得标为成功。

### 6.7 资源监督及定向返工

所有层级资源从全局预算分配，派发前原子预留并检查所有祖先额度；同一消耗按实际 Attempt 记录一次并向祖先聚合，不重复计入全局账单。跨轮次、重新进入及失败恢复均不重置累计费用、Token、时间和调用上限。并发兄弟环共同受限，保留必要的全局审查/验收资源。实际外部 CLI 用量未知时采用经批准的估算、次数/时间限制与保守策略，不承诺实时精确硬截断；超限停止新任务并报告。用户停止立即禁止相关范围新派发，已运行进程按既有取消与协调规则处理。权限、安全、资源硬门禁及用户停止均不得被优化目标覆盖。

定向返工集合由直接变化节点及受影响后继确定，结合输入工件 hash、依赖契约、权限、模型/验证策略、环境及版本血缘校验。未受影响工件仅在复用条件成立时引用，受影响下游必须重新计算或验证；跨层祖先审批与审查证据不得无条件复用。科研实验只在验证集或预定义评价协议内优化 CRPS、IS、PICP、PINAW 等指标，不能反复使用最终测试集作为反馈来源。

## 7. Hybrid Leader 与审批

Leader 接收最小必要上下文，输出 PlanProposal（目标、节点变更、角色、依赖、权限、预计成本、工件、验收、风险）。Controller 校验提案，形成冻结 plan_hash；策略允许后创建任务。Leader 的宿主会话退出不改变已批准工作流。恢复包包含 run_id、定义版本、完成节点、工件引用、风险/审查项、剩余预算、审批记录；不得直接复制凭证或整个历史会话。

授权模式：STRICT 默认（重要方案、问题及决策、范围变化均暂停）；CHECKPOINT（批准范围内自动执行，约定检查点暂停）；CONTINUOUS（明确范围内自动执行，用户可撤销，预算/权限硬限制仍有效）。用户批准的架构方案不构成代码修改授权。审批记录包括 actor、scope、plan_hash、版本、时间、决策、有效期/撤销状态；参数/证据发生实质变化则失效。审批由可信 UI/API 发出，Agent 输出不能自我批准。

## 8. 适配器、路由和上下文

Adapter 统一契约：discover、capabilities、quota、execute、stream_events、cancel、reconcile、collect_artifacts。能力探测需声明 supported / unsupported / unknown；会话句柄必须绑定宿主与账户上下文，不保证跨宿主恢复。CLI 参数通过 argv 数组构造，避免拼接 shell；命令节点限制明确可执行文件、参数、环境、目录和超时。不得将提示词视为安全沙箱。

Agent Registry 分离 role、agent_profile、model_id、transport、worker_id、auth_profile。默认保留用户偏好：GPT/Claude 规划；Codex 后端、实验、LaTeX；Claude 前端；Gemini 自然语言正文；GPT+Claude 独立审查。模型名与思考强度由适配器探测或配置验证，不假定所有模型支持相同参数。

路由先硬过滤：权限、数据传输政策、工具/能力、可用额度、授权账户、预算、资源；再按可解释质量/匹配/成本/延迟评分。额度 unknown 与 0/disabled 区分；未知不得冒充可用。回退必须显式记录原因，费用或数据披露变化须审批；不允许通过非授权账户轮换逃避额度限制。具体订阅/CLI 支持须实施验证。

上下文分层：平台政策、项目稳定规则、当前工作流、任务专用材料、按需历史检索。保留 Strategy A 增量注入思想，但只有在宿主会话及前缀有效时才能依赖增量；新会话或 Leader 切换重新载入完整必要约束。系统级权限始终由 Controller/Worker 强制执行。

### 8.1 Native Session Adapter（ADR-022）

保留统一 Adapter 契约，新增可选能力 inspect_session、inspect_input、acquire_input、release_input、deliver、inspect_receipt；不要求无交互 API 支持终端输入。优先结构化官方接口，终端解析只作兼容后备，不能作为可信权限凭证；无法可靠隔离并发输入时默认通知/人工确认，不能承诺消除所有竞争条件。原生身份、输入权与任务租约由 Controller/Worker 验证，适配器只执行授权任务并提交证据。

候选 SessionBinding 字段：binding_id、project_id、worker_id、adapter_id、host/runtime_id/native_session_id/process_incarnation、auth_profile_ref（仅本地引用）、ownership_mode/version/approval_ref、scope_hash、attempt_id、lease_id、fencing_token、state。DeliveryReceipt：attempt_id、delivery_sequence、payload_hash、binding_id、ownership_version、native_receipt、delivery_state、observed_at、evidence_refs；具体 schema 在 PR-002 冻结。凭证不得包含密钥或完整认证环境。

输入默认 HUMAN_OWNED；明确授权且独占能力经验证才进入 AUTOMATION_OWNED；执行前再次检查身份、输入、租约、fencing token、授权版本和撤销状态。用户草稿、接管、状态不明、客户端忙或会话变化时不得自动发送；必要时仅通知。会话控制权与投递生命周期分别建模（DELIVERING、CONFIRMED、UNKNOWN、BLOCKED）；投递确认不等于任务验收。用户撤销或租约失效停止新增副作用，已提交外部操作按协调规则处理。

持久 Outbox 绑定 attempt_id + delivery_sequence 幂等键、消息 hash 与授权；崩溃/回执丢失先 inspect_receipt/reconcile，未知状态暂停并请求核查，不盲目重试。数据库事务不能与任意外部 CLI 提交原子化，不保证普适 exactly-once；不得将未知伪造为未发送或成功。接收器只报告观察到的状态及工件，由 Controller 判定验收、下一步与预算，不另建权威任务账本。

## 9. 持久化、事件与工件

建议表：projects、workflow_definitions、workflow_runs、tasks、task_dependencies、attempts、leases、agents、workers、artifacts、artifact_links、approvals、events、outbox、usage_records、review_findings、resource_reservations。使用外键、唯一键、状态版本号、UTC 时间；Task 唯一键为 run_id/scope_path/iteration_path/node_id（旧单环映射至根作用域）；新增 loop_definitions、loop_runs、iterations、escalation_requests、evaluation_results、convergence_states 或等价持久化结构，具体 schema 待 PR-002/003 冻结；Attempt 唯一键为 task_id/attempt_number。事件与状态同事务提交；SSE 以事件序号续读，保留期限内可重放；超过保留期提供快照+游标，不假装历史完整。

SQLite WAL 由单控制面本机访问，短事务、锁冲突退避、备份恢复测试；远程 Worker 不直连 SQLite。迁移 PostgreSQL 前须通过双后端契约测试。定期备份状态库与对应工件 manifest，不自动删除用户原始文件。

Artifact 是不可变内容版本：artifact_id、media_type、schema_ref、sha256、size、producer_attempt、input_refs、created_at、validation_state、storage_locator。上传临时区→校验大小/hash→原子发布→事务登记；崩溃后孤儿文件可回收但不得删除仍被引用的工件。支持多文件 bundle manifest；敏感工件按授权传输。文件位置不能等同内容身份。Git 任务使用独立 worktree/快照；文档任务使用副本，只有经授权的 merge/delivery 节点可写回目标。

旧 .cowork/ 工件保留映射；兼容层读数据库投影，写操作转换为 v2 命令。迁移需备份、校验、可回滚、明确权威源切换标志。事件和工件不得记录密钥或完整认证环境变量。

### 9.1 事件与回放契约（ADR-015/016）

事件信封包含全局或运行内稳定递增序号（具体选型 PR-002 冻结）、event_id、schema_version、UTC 时间、project_id、run_id、task_id/attempt_id（如适用）、node_id/edge_id、iteration_id、类型及结构化 payload。候选类型包括 task.queued/started/completed/failed/cancelled、approval.requested/resolved、artifact.transfer_started/progress/transferred/failed、feedback.triggered、iteration.started/completed、loop.stopped；名称和必填字段由契约测试冻结。实际状态与事件同事务记录，日志/传输进度标注来源与可用性，不能以模型自述替代验收。

前端基于权威快照与已确认事件更新节点、连线及循环状态。SSE 按游标恢复，重复事件去重、乱序/缺口检测并重新协调；连接失效时标记状态陈旧、暂停未经确认的活动动画。历史回放使用冻结工作流版本、持久化事件和检查点重建，不执行外部命令；保留期不足时明确缺失，不能补造历史。回放支持暂停、快进、跳转到事件或轮次，展示当时的工件版本、审查与终止理由；回放与实时连接独立。

### 9.2 双闭环事件及 Workflow Studio（ADR-020）

事件须含稳定循环实例、父迭代、作用域路径及节点/工件引用。候选事件：inner_loop.entered、inner_loop.feedback_triggered、inner_loop.passed、inner_loop.escalation_requested、escalation.approved/rejected、inner_loop.escalated（仅人工批准且实际升级之后）、outer_loop.feedback_triggered、artifact.reused、convergence.stalled、convergence.oscillation_detected、budget.exhausted、loop.terminated。具体命名、去重键、状态映射在 PR-002 冻结。深层循环按同样的层级事件语义处理，不用固定 inner/outer 两层字段限制深度。

画布采用可递归折叠 Loop Group、层级路径/面包屑、每层循环 Inspector（合法目标、次数、目标、终止条件、资源上限、人工升级策略、最佳版本），显示当前轮次/累计轮次、实际 Worker、反馈方向、复用、待人工升级及停止原因。内环蓝色反馈、外环红色反馈可作为默认视觉建议；深层以层级标识/文本区分，不单靠颜色。升级申请与已批准升级视觉严格区别。动画仅依据确认事件，断线、未知状态、历史回放遵守 ADR-015；回放可定位任意已保存作用域及轮次，绝不触发真实执行。PR-008 保留事件接口及明确标注的配置/模拟视图；PR-013 实现真实递归循环及人工升级交互，PR-018 完善历史回放及收敛曲线。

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

### 13.1 Research Cowork 产品组合（ADR-023/024/027）

Research 负责文献、假设、实验协议、数据/代码版本、种子、复现、指标；Academic 负责框架、LaTeX、图表排版、自然语言正文、论断/引文映射、独立审稿与交付。两者可独立加载，通过共享版本化 Research Evidence Contract 交换冻结工件；Academic 不写入冻结 Research 结果，发现问题提交 Finding 和反馈请求。Research Cowork 仅是声明式 bundle，而非新核心或第二状态系统；bundle manifest 声明 id/version/core compatibility/plugin versions/workflows/optional adapters/permission inheritance，不能覆盖 Core 权限。可选适配器缺失时明确降级；若缺少必要验证能力则阻断受控交付。目录与字段为候选，PR-002/015/016 冻结。独立发行能力不意味着已决定项目许可证、收费、销售或发布。

ARIS adapter 以固定已审查版本或用户显式本地 checkout 接入，运行快照绑定 commit 与 Skill 内容 hash；更新需审查，不运行中更新、不隐式下载或执行未批准命令。候选映射：idea-discovery→问题与假设；research-pipeline→模板；experiment-plan→实验规划；experiment-bridge→执行与取证；analyze-results→分析；auto-review-loop→审查建议；paper-writing→论文模板。名称、依赖及输入输出在 PR-016 核验，第三方 Skills 直接复用另行授权。ARIS 原生循环仅转为结构化建议，Controller 校验权限、预算、DAG、反馈及审批后才派发。保留外部原生模式扩展接口，不宣称受控保证等价，当前不实施原生兼容模式。

### 13.2 科研证据图谱（ADR-025）

利用 SQLite WAL 关系表及边表，Controller 唯一写入，不引入图数据库。候选实体：ResearchQuestion、Hypothesis、ExperimentSpec、DatasetVersion（含划分与授权）、CodeRevision、ExperimentRun（含配置/种子/环境/日志）、MetricResult（含定义及计算协议）、FigureArtifact、LiteratureEvidence（含文献版本及原文定位）、Claim、Finding、ValidationRecord。实体关联不可变 artifact_id/hash、来源、版本及验证状态；边类型 supports、contradicts、derived_from、generated_by、validates、invalidates、supersedes，记录来源、时间、证据与验证状态。AI 生成关系初始为候选，不能自证为真。具体 schema 与索引按 PR-002/003 契约及 PR-015/016 领域实现冻结。

实验或文献变更产生新版本，不覆盖历史。根据类型化边、工件血缘与输入 hash 识别受影响图表、表格、论断及章节，标记失效并经控制面定向重验/返工；未受影响工件仅在复用条件成立时保留，旧审批不得自动继承。文献不必关联实验；允许多对多、独立证据及反证。缺失证据/验证失败阻断相关硬门禁。风电区间预测（CRPS、IS、PICP、PINAW 等）仅作获授权验收候选，不使用虚构结果。

### 13.3 科研领域双闭环及伦理（ADR-026/028）

科研规划 GPT/Claude；实验与代码、LaTeX/图表 Codex；Gemini 仅自然语言正文；GPT+Claude 同一冻结快照独立双审；确定性 Validator 真实执行测试、指标/引用检查及编译。模型版本和可用性经 Registry 验证。内环覆盖文献、代码、实验、LaTeX、正文及 Finding 复核；外环验证科研目标、实验协议、科学论断和交付一致性。沿用 ADR-016～020 全部机制：递归有界、人工跨层升级（持续放行不得代批）、verified、hybrid、祖先资源上限、定向返工及事件回放。证据冻结后正文角色不得改指标；验证集反馈优化与最终测试集隔离，不以测试集反复调参。未过硬门禁或无证据不得宣称达标。数据/文献/成果归属、保密、模型供应商商用/自动化与认证条款按场景审查；不伪造实验、引文、日志或科研结论，不擅自提交论文、对外披露或发布。最终由用户验收。

## 14. API 与可观测性

保留现有 /api/；v2 增加项目与工作流草稿 CRUD、validate、publish、versions、runs/create/pause/resume/cancel、task/attempt 查看与授权 retry、approvals/decision、workers/register/heartbeat/claim、attempts/complete、artifacts/upload/download、resources、usage、events SSE。所有写请求有认证、授权、版本冲突检测或幂等键。设计 API 精确路由、错误码和 JSON Schema 随 PR-002 冻结。编辑器调用同一 validate/publish API，禁止前端另建执行引擎。日志关联 project_id/run_id/task_id/attempt_id/worker_id；SSE 支持 Last-Event-ID 或等效游标；错误包含可定位 node_id 和结构化 code。

## 15. 迁移、验收和退出条件

按配套《开发任务书》实施。第一纵向切片：在新 core 的 Mock 调度器上用 Workflow Studio 创建、发布并运行简单 DAG，包含审批与可观察结果；其后才接真实模型和分布式节点。新增功能默认通过 feature flag 隔离，旧启动入口和工程流程回归通过后再切换。

验收覆盖：schema/端口/循环/分支、原子状态与恢复、租约/重复结果/过期 token、审批与权限隔离、日志/工件完整性、模型回退及成本、旧接口、GUI 往返、两个设备协同、四领域真实任务。Mock 测试不等于真实模型验证，静态检查不等于运行验证；报告区分实测、估算、未测和不支持。建议核心覆盖率≥85%、1000 节点 Mock DAG、10 个 Worker 模拟、调度开销 P95≤500 ms（测试环境和负载必须记录，目标待确认，不是现状）；无未授权操作通过验收测试、已确认持久化事件不丢失。任何安全/数据损坏或兼容回归阻断发布。

新增验收：AC-VIS-01 真实 Mock Worker 事件驱动节点及连线动画，暂停/失败/取消/失联时不误显运行；AC-VIS-02 重复、乱序、断线恢复后状态与权威快照一致；AC-VIS-03 历史回放可定位轮次且不启动任务；AC-LOOP-01 图形选择返回 Leader/其他合法上游节点；AC-LOOP-02 固定次数、目标先达成、次数耗尽、预算/时间/停滞/人工停止；AC-LOOP-03 目标未达成不得成功交付；AC-LOOP-04 受影响子图重跑、未受影响工件复用及版本恢复；AC-LOOP-05 反馈事件重复或控制面重启不重复创建轮次；AC-OSS-01 第三方准入记录、许可证和传递依赖审查，核心自研边界可复核。

### 15.1 双闭环专项验收及消融实验

AC-DLC-01：单根外环、多独立串行/并行内环以及超过两层的有界递归执行；02：拒绝交叉/重叠、普通边成环、无界或超已验证能力配置；03：局部通过才释放必要输出；04：所有跨层升级停在人工审批，持续放行也不能代批；05：用户指定合法返回目标；06：各层初始轮/返工/Retry 计数准确；07：达标按策略停止；08：未达标耗尽上限不得成功；09：保留可比且通过硬门禁的最优候选；10：停滞/振荡/审查冲突识别及人工升级；11：工件复用与跨层一致性；12：重启、重复审批、过期结果不产生重复轮次或污染；13：深层及并行循环共享祖先累计上限；14：Leader 权限不可绕过；15：真实层级事件与反馈/审批动画一致；16：回放无执行副作用；17：旧单闭环保持兼容；18：可重复的双闭环对照实验。

对照组 A 无反馈、B v1.1 单闭环含定向返工、C 双闭环含定向返工、D 双闭环+收敛与主动资源优化。统一模型版本、输入、工具、权限、硬安全限制、总预算和外部验收；各组遵循批准的人工决策政策，记录人工升级次数、等待时间及人为决策差异，不能以自动升级替代 manual。主要对照 B/C，避免夸大相对单闭环的收益；记录最终验收通过率、缺陷遗漏率、每验收成果 Token/费用、墙钟完成时间、全局返工及人工干预次数。代表性任务重复、报告配对差异及置信区间，区分 Mock、实际与未测。

建议实验任务集为工程 20、科研 10、论文 10、文书 10，共 50 项；建议相对 B 的目标为验收率提高 5 个百分点、单位验收成果 Token 降低 15%、全局返工降低 25%、缺陷遗漏率不增加、耗时不显著恶化、验收测试中无安全权限回归。上述数量与目标为研发建议，需在 PR-001 基线及具体实验授权阶段确认，并非实测收益或已冻结发布指标。若质量与成本无法同时改善，报告 Pareto 权衡，不放宽验收标准、不隐瞒失败或成本。

### 15.2 v1.3 集成、科研及组合发行专项验收

| ID | 验收要求 |
|---|---|
| AC-INT-01～04 | 来源/许可可追溯；无未经批准核心复用；移除第三方仍可运行 Core；ARIS 不绕过控制面 |
| AC-SES-01～05 | 草稿不自动投递；接管撤销；会话身份变化识别；未知投递不盲重试；租约失效停止新增副作用 |
| AC-RES-01～06 | 实验溯源；证据影响分析；有效工件复用；正文不得改冻结指标；测试集隔离；跨层反馈人工审批 |
| AC-BND-01～03 | 两插件独立加载；组合不提升权限；可选 Adapter 缺失明确降级 |

覆盖权限绕过、重复提交、误验收、未授权传输等已知风险，测试范围内不得出现此类缺陷；不承诺绝对安全。新增科研对照组：原生 ARIS、SuperARIS+ARIS、Cowork+ARIS 单闭环、Cowork+ARIS 双闭环与证据追溯；统一输入、模型、预算及外部验收，报告人工干预及功能覆盖差异、验收率、缺陷遗漏、引文核验、复现、单位成果 Token/成本、时间、全局返工和有效复用率。该对照补充而不替代 15.1，参数待实验审批；无实测收益声明。

## 16. 架构审核结论与待实施授权

ADR-011（已批准）：前端编辑器候选栈（React/TypeScript/React Flow/Vite）与独立静态构建策略；具体依赖版本及构建兼容性仍需技术验证，实施须单独授权。

ADR-012（已批准）：执行语义与布局分离、不可变发布版本，以及最小 GUI 纵向切片提前至内核验收阶段。ADR-001～020（含 recursive/manual/verified/hybrid）保留，ADR-013 按 ADR-013-R1 有限修订，ADR-021～028 全部已批准。v1.3 权威选择 module/native-first/sqlite/controlled/combine；不改变 ADR-018 人工跨层升级等安全约束。本次仅授权将 TECHNICAL_SPEC.md 与 DEVELOPMENT_TASKBOOK.md 更新至 1.3 并提交 main；PR-001 及后续开发、代码复制、依赖安装、测试、其他仓库写入和实际模型支出、商业发布/销售均未授权。具体模块白名单、宿主及服务条款、ARIS 最终 pin、字段/目录和性能阈值仍须逐项审查。

## 参考资料

[1] React Flow 官方项目与许可证：https://reactflow.dev/
[2] 自定义连接端口：https://reactflow.dev/learn/customization/handles
[3] 子流程/分组：https://reactflow.dev/learn/layouting/sub-flows
[4] Blackmagic Design Fusion 工作流：https://www.blackmagicdesign.com/products/davinciresolve/fusion
[5] Rete.js 备选图编辑框架：https://retejs.org/docs/ （含图处理引擎；本项目仍以自研 Python DAG 为权威）
[6] 现有仓库：https://github.com/HITEML/agent-cowork
[7] SuperARIS 官方仓库及 MIT/NOTICE：https://github.com/wanshuiyin/SuperARIS
[8] SuperARIS 依赖与结果接收：https://github.com/wanshuiyin/SuperARIS/blob/main/docs/DEPENDENCIES.md ；https://github.com/wanshuiyin/SuperARIS/blob/main/docs/RESULTS_AND_MEMORY.md
[9] ARIS：https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep
