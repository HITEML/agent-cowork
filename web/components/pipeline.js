import { escapeHtml } from "../markdown.js";

const ROLE_META = {
  leader: {
    step: "1",
    label: "Leader 统筹",
    subtitle: "任务拆解 · 调度 · 终审验收",
    claudeRouted: false,
    defaultPrompt:
      "请审阅 .cowork/01_TASK_BRIEF.md 与当前仓库状态，完成任务拆解、依赖梳理与验收标准定义，并更新 .cowork/01_TASK_BRIEF.md。",
  },
  designer: {
    step: "2",
    label: "Designer 架构规划",
    subtitle: "架构设计 · UI 与 API 契约",
    claudeRouted: true,
    defaultPrompt:
      "请阅读 .cowork/01_TASK_BRIEF.md，编写或更新 .cowork/02_DESIGN_SPEC.md 与 .cowork/API_CONTRACT.json，明确模块边界、接口字段、交互布局与边界条件。",
  },
  operator_frontend: {
    step: "3a",
    label: "Operator 前端编码",
    subtitle: "界面组件 · 样式 · 交互体验",
    claudeRouted: true,
    defaultPrompt:
      "请严格依据 .cowork/02_DESIGN_SPEC.md 与 .cowork/API_CONTRACT.json 编写前端实现（仅修改前端范围），并将实现说明与验证记录写入 .cowork/03_IMPL_FRONTEND.md。",
  },
  operator_backend: {
    step: "3b",
    label: "Operator 后端编码",
    subtitle: "接口实现 · 数据模型 · 单测",
    claudeRouted: false,
    defaultPrompt:
      "请严格依据 .cowork/02_DESIGN_SPEC.md 与 .cowork/API_CONTRACT.json 实现后端路由、核心业务逻辑与单元测试，并将结果记录至 .cowork/03_IMPL_BACKEND.md。",
  },
  writer: {
    step: "4",
    label: "Writer 文档写作",
    subtitle: "使用文档 · 变更日志 · 交付说明",
    claudeRouted: false,
    defaultPrompt:
      "请汇总 .cowork/03_IMPL_BACKEND.md 与 .cowork/03_IMPL_FRONTEND.md 的改动，更新 .cowork/04_DOCS_LOG.md 及项目 README/变更日志。",
  },
  reviewer_dual: {
    step: "5",
    label: "Reviewer 独立双审",
    subtitle: "Claude + GPT 双模型交叉审查",
    claudeRouted: true,
    defaultPrompt:
      "请对照 .cowork/01_TASK_BRIEF.md、.cowork/02_DESIGN_SPEC.md 与当前 Git 变更执行独立双模型代码审查，并将带 [FRONTEND]/[BACKEND]/[DOC]/[DESIGN] 标签的问题写入 .cowork/05_REVIEW_REPORT.md。",
  },
  reviewer_claude: {
    step: "5a",
    label: "Reviewer 单审 (Claude)",
    subtitle: "Claude 架构与交互审查",
    claudeRouted: true,
    defaultPrompt:
      "请执行 Claude 专项代码审查，重点关注架构一致性、前端交互、安全与边界条件，并将带标签的问题写入 .cowork/05_REVIEW_REPORT.md。",
  },
  reviewer_gpt: {
    step: "5b",
    label: "Reviewer 单审 (GPT)",
    subtitle: "GPT/Codex 逻辑与测试审查",
    claudeRouted: false,
    defaultPrompt:
      "请执行 GPT/Codex 专项代码审查，重点关注正确性、并发安全、接口契约与测试覆盖，并将带标签的问题写入 .cowork/05_REVIEW_REPORT.md。",
  },
};

const STAGE_STATUS_LABELS = {
  idle: "空闲",
  pending: "待执行",
  running: "运行中",
  queued: "排队中",
  passed: "已通过",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  rework: "需返工",
  skipped: "已跳过",
};

function formatStageStatus(status) {
  return STAGE_STATUS_LABELS[status] || status || "空闲";
}

function statusPillClass(status) {
  switch (status) {
    case "running":
    case "queued":
      return "pill-running";
    case "passed":
    case "completed":
      return "pill-passed";
    case "failed":
      return "pill-failed";
    case "rework":
      return "pill-rework";
    case "cancelled":
    case "skipped":
      return "pill-cancelled";
    default:
      return "pill-idle";
  }
}

function getEffectiveRouteInfo(role, coworkState, routing) {
  if (role === "leader") {
    return {
      transport: "leader-host",
      model: (coworkState && coworkState.active_leader) || "codex",
      fallback: false,
      reason: "来自 STATE.json 的当前统筹主机",
    };
  }
  if (role === "designer") {
    const r = routing && routing.designer;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (r && r.model) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  if (role === "operator_frontend") {
    const r = routing && routing.operator_frontend;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (r && r.model) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  if (role === "operator_backend") {
    return {
      transport: "codex-exec",
      model: "workspace-write",
      fallback: false,
      reason: "Codex 后端编码与测试轨道",
    };
  }
  if (role === "writer") {
    return {
      transport: "cowork-writer",
      model: "gemini-4-neon-high",
      fallback: false,
      reason: "Gemini 文档写作专岗",
    };
  }
  if (role === "reviewer_dual") {
    const r = routing && routing.reviewer_claude;
    const claudeModel = (r && r.model) || "claude-opus-5-5-high";
    return {
      transport: r && r.fallback_used ? `${r.transport} + codex` : "Claude + GPT 双审",
      model: `${claudeModel} + GPT`,
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "Claude 与 GPT 独立交叉审查",
    };
  }
  if (role === "reviewer_claude") {
    const r = routing && routing.reviewer_claude;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (r && r.model) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  return {
    transport: "codex-exec",
    model: "read-only review",
    fallback: false,
    reason: "GPT/Codex 只读独立代码审查",
  };
}

export function openDispatchModal(ctx, options = {}) {
  const role = options.role || "leader";
  const meta = ROLE_META[role] || ROLE_META.leader;
  const s = ctx.getState();
  const routeInfo = getEffectiveRouteInfo(role, s.coworkState, s.routing);

  let submitting = false;
  let errorMsg = "";
  let promptValue = options.prompt || meta.defaultPrompt;
  let modelOverride = options.model || "";
  let transportOverride = options.claude_transport || "";
  let allowNeon =
    options.allow_neon_fallback !== undefined
      ? Boolean(options.allow_neon_fallback)
      : Boolean(s.coworkState && s.coworkState.frontend_fallback_neon);
  const reviewTagId = options.reviewTagId || null;

  function renderModal() {
    const showClaudeOptions = Boolean(meta.claudeRouted);
    const showNeonToggle = role === "operator_frontend";
    const modalTitle = options.title || `派发任务 · ${meta.label}`;

    const html = `
      <div class="modal-dialog" role="document">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="role-step-num">${escapeHtml(meta.step)}</span>
            <h3 class="modal-title">${escapeHtml(modalTitle)}</h3>
          </div>
          <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="关闭弹窗">&#10005;</button>
        </div>
        <div class="modal-body">
          <div class="role-meta-row">
            <span class="chip">角色：${escapeHtml(role)}</span>
            <span class="chip ${routeInfo.fallback ? "chip-fallback" : ""}" title="${escapeHtml(routeInfo.reason)}">
              ${escapeHtml(routeInfo.transport)} · ${escapeHtml(routeInfo.model)}
            </span>
            ${
              reviewTagId
                ? `<span class="pill pill-warning mono">关联审查项：${escapeHtml(reviewTagId)}</span>`
                : ""
            }
          </div>

          ${
            errorMsg
              ? `<div class="editor-banner error"><span>${escapeHtml(errorMsg)}</span></div>`
              : ""
          }

          <form id="dispatch-role-form" style="display:flex;flex-direction:column;gap:11px;">
            <div class="form-field">
              <label for="dispatch-prompt-textarea">任务指令（Prompt）</label>
              <textarea
                id="dispatch-prompt-textarea"
                name="prompt"
                class="textarea mono"
                rows="6"
                required
                ${submitting ? "disabled" : ""}
              >${escapeHtml(promptValue)}</textarea>
            </div>

            <div class="form-row-2">
              <div class="form-field">
                <label for="dispatch-model-input">覆盖模型（可选）</label>
                <input
                  id="dispatch-model-input"
                  name="model"
                  type="text"
                  class="input mono"
                  placeholder="${escapeHtml(routeInfo.model)}"
                  value="${escapeHtml(modelOverride)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>

              ${
                showClaudeOptions
                  ? `
                <div class="form-field">
                  <label for="dispatch-transport-select">覆盖 Claude 通道（可选）</label>
                  <select id="dispatch-transport-select" name="claude_transport" class="select mono" ${submitting ? "disabled" : ""}>
                    <option value="" ${transportOverride === "" ? "selected" : ""}>（沿用项目配置：${escapeHtml((s.coworkState && s.coworkState.claude_transport) || "auto")}）</option>
                    <option value="auto" ${transportOverride === "auto" ? "selected" : ""}>auto（自动）</option>
                    <option value="agy" ${transportOverride === "agy" ? "selected" : ""}>agy</option>
                    <option value="claude-review" ${transportOverride === "claude-review" ? "selected" : ""}>claude-review</option>
                  </select>
                </div>
              `
                  : `
                <div class="form-field">
                  <label>当前活动项目</label>
                  <input class="input mono" type="text" readonly value="${escapeHtml(s.activeProject || "（未选择）")}" />
                </div>
              `
              }
            </div>

            ${
              showNeonToggle
                ? `
              <label class="checkbox-row">
                <input type="checkbox" name="allow_neon_fallback" ${allowNeon ? "checked" : ""} ${submitting ? "disabled" : ""} />
                <span>
                  <strong>允许本次前端任务使用 Neon 兜底（<code>allow_neon_fallback</code>）</strong>
                  <span class="checkbox-hint">当 Claude 额度耗尽时，自动切换至 <code>gemini-4-neon-high</code> 执行此前端任务。</span>
                </span>
              </label>
            `
                : ""
            }
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal">取消</button>
          <button type="submit" form="dispatch-role-form" class="btn btn-primary" ${submitting ? "disabled" : ""}>
            ${submitting ? '<span class="spin">&#9696;</span> 派发中...' : "确认派发任务"}
          </button>
        </div>
      </div>
    `;

    ctx.openModal(html, (modalRoot) => {
      const form = modalRoot.querySelector("#dispatch-role-form");
      if (!form) return;
      const ta = modalRoot.querySelector("#dispatch-prompt-textarea");
      if (ta && !submitting) {
        ta.focus();
      }
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        promptValue = String(fd.get("prompt") || "").trim();
        modelOverride = String(fd.get("model") || "").trim();
        transportOverride = String(fd.get("claude_transport") || "").trim();
        allowNeon = fd.get("allow_neon_fallback") === "on";

        if (!promptValue) {
          errorMsg = "任务指令不能为空。";
          renderModal();
          return;
        }

        const payload = {
          role,
          prompt: promptValue,
        };
        if (modelOverride) payload.model = modelOverride;
        if (showClaudeOptions && transportOverride) payload.claude_transport = transportOverride;
        if (showNeonToggle) payload.allow_neon_fallback = allowNeon;
        if (reviewTagId) payload.review_tag_id = reviewTagId;

        submitting = true;
        errorMsg = "";
        renderModal();

        try {
          await ctx.actions.runJob(payload);
          ctx.closeModal();
        } catch (err) {
          errorMsg = err.detail || err.message || "派发任务失败";
          submitting = false;
          renderModal();
        }
      });
    });
  }

  renderModal();
}

export function createPipeline(container, ctx) {
  function renderNode(role) {
    const s = ctx.getState();
    const meta = ROLE_META[role];
    const cowork = s.coworkState || {};
    const stageMap = cowork.stage_status || {};
    const threads = cowork.threads || {};
    const jobs = s.jobs || [];
    const runningJob = jobs.find(
      (j) =>
        (j.status === "running" || j.status === "queued") &&
        (j.role === role ||
          (role === "reviewer_dual" && (j.role === "reviewer_claude" || j.role === "reviewer_gpt")))
    );
    const stageStatus = runningJob ? "running" : stageMap[role] || "idle";
    const route = getEffectiveRouteInfo(role, cowork, s.routing);
    const threadId = threads[role] || "";
    const disabled = !s.activeProject;

    return `
      <article class="role-node status-${escapeHtml(stageStatus)}" data-role="${escapeHtml(role)}">
        <div class="role-node-head">
          <div class="role-node-title" title="${escapeHtml(meta.label)} — ${escapeHtml(meta.subtitle)}">
            <span class="role-step-num">${escapeHtml(meta.step)}</span>
            <span class="role-name-text">${escapeHtml(meta.label)}</span>
          </div>
          <span class="pill ${statusPillClass(stageStatus)}" title="阶段状态：${escapeHtml(stageStatus)}">
            <span class="dot ${stageStatus === "running" ? "dot-pulse" : ""}"></span>
            ${escapeHtml(formatStageStatus(stageStatus))}
          </span>
        </div>

        <div class="role-meta-row">
          <span
            class="chip ${route.fallback ? "chip-fallback" : ""}"
            title="${escapeHtml(`${route.transport} · ${route.model}${route.reason ? `\n${route.reason}` : ""}`)}"
          >
            ${route.fallback ? "&#9888; " : ""}${escapeHtml(route.model)}
          </span>
          <span class="chip" title="当前生效通道">${escapeHtml(route.transport)}</span>
        </div>

        ${
          threadId
            ? `
          <div class="role-thread-row">
            <span class="role-thread-id" title="会话 thread_id：${escapeHtml(threadId)}">
              会话：${escapeHtml(threadId)}
            </span>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-copy-thread="${escapeHtml(threadId)}"
              title="复制 thread_id"
            >复制</button>
          </div>
        `
            : ""
        }

        <div class="role-actions">
          <button
            type="button"
            class="btn btn-sm btn-run ${stageStatus === "running" ? "" : "btn-primary"}"
            data-run-role="${escapeHtml(role)}"
            ${disabled ? "disabled" : ""}
          >
            ${runningJob ? "再次派发" : "&#9654; 运行此环节"}
          </button>
          ${
            runningJob
              ? `
            <button
              type="button"
              class="btn btn-sm"
              data-focus-job="${escapeHtml(runningJob.job_id)}"
              title="在右侧终端聚焦查看实时日志"
            >日志</button>
          `
              : ""
          }
        </div>

        ${
          role === "reviewer_dual"
            ? `
          <div class="role-actions" style="margin-top:0;">
            <button
              type="button"
              class="btn btn-xs"
              style="flex:1;"
              data-run-role="reviewer_claude"
              ${disabled ? "disabled" : ""}
              title="仅运行 Claude 单模型审查"
            >仅跑 Claude</button>
            <button
              type="button"
              class="btn btn-xs"
              style="flex:1;"
              data-run-role="reviewer_gpt"
              ${disabled ? "disabled" : ""}
              title="仅运行 GPT/Codex 单模型审查"
            >仅跑 GPT</button>
          </div>
        `
            : ""
        }
      </article>
    `;
  }

  function render() {
    const s = ctx.getState();
    const cowork = s.coworkState || {};
    const runningCount = (s.jobs || []).filter((j) => j.status === "running" || j.status === "queued").length;

    container.innerHTML = `
      <div class="pipeline-card">
        <div class="pipeline-header">
          <div class="pipeline-title">
            <span>五角色（六专岗）协同执行流水线</span>
            <span class="pill ${runningCount > 0 ? "pill-running" : "pill-idle"}">
              <span class="dot ${runningCount > 0 ? "dot-pulse" : ""}"></span>
              ${runningCount > 0 ? `${runningCount} 个任务运行中` : "待命"}
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mono" style="font-size:11px;color:var(--text-muted);">
              ${s.activeProject ? escapeHtml(s.activeProject) : "请先在顶部选择或挂载项目以启用任务派发"}
            </span>
            ${
              cowork.updated_at
                ? `<span class="chip" title="STATE.json 架构版本">状态 v${escapeHtml(cowork.schema_version || "1.0")}</span>`
                : ""
            }
          </div>
        </div>

        <div class="pipeline-flow">
          ${renderNode("leader")}
          <div class="pipeline-connector" aria-hidden="true">&#8594;</div>
          ${renderNode("designer")}

          <div class="pipeline-fork-bracket" aria-hidden="true">
            <svg viewBox="0 0 26 110" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M0 55 H12 M12 24 V86 M12 24 H25 M12 86 H25" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>

          <div class="pipeline-fork" aria-label="前后端并行编码双轨">
            ${renderNode("operator_frontend")}
            ${renderNode("operator_backend")}
          </div>

          <div class="pipeline-fork-bracket" aria-hidden="true">
            <svg viewBox="0 0 26 110" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M1 24 H14 M1 86 H14 M14 24 V86 M14 55 H26" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>

          ${renderNode("writer")}
          <div class="pipeline-connector" aria-hidden="true">&#8594;</div>
          ${renderNode("reviewer_dual")}
        </div>
      </div>
    `;

    container.querySelectorAll("[data-run-role]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const role = btn.dataset.runRole;
        if (role) openDispatchModal(ctx, { role });
      });
    });

    container.querySelectorAll("[data-focus-job]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jobId = btn.dataset.focusJob;
        if (jobId) ctx.actions.selectJob(jobId);
      });
    });

    container.querySelectorAll("[data-copy-thread]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = btn.dataset.copyThread || "";
        try {
          await navigator.clipboard.writeText(tid);
          ctx.toast("已复制会话 ID", "success", tid);
        } catch (_) {
          ctx.toast("复制失败", "warning", tid);
        }
      });
    });
  }

  return { render };
}
