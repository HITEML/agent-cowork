import { escapeHtml } from "../markdown.js";
import { EFFORT_OPTIONS, getDatalistIdForRole, openProjectModal } from "./topbar.js";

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

function getStageModelsMap(state) {
  return (
    (state.coworkState && state.coworkState.stage_models) ||
    (state.modelsMeta && state.modelsMeta.stage_models) ||
    (state.modelsMeta && state.modelsMeta.default_stage_models) ||
    {}
  );
}

/**
 * 根据 .cowork/ 产物存在状态、stage_status 与待处理审查项自动推断“推荐下一步”。
 */
export function computeRecommendation(state) {
  if (!state.activeProject) {
    return {
      kind: "no_project",
      roles: [],
      title: "第 1 步：选择或挂载本地项目",
      summary: "先接入一个本地项目文件夹，即可启用下达需求与五角色协同流水线。",
      actions: [],
    };
  }

  const artMap = new Map((state.artifacts || []).map((a) => [a.name, Boolean(a.exists)]));
  const stage = (state.coworkState && state.coworkState.stage_status) || {};
  const openReviewCount = ((state.reviewTags && state.reviewTags.items) || []).filter((it) => {
    const st = String(it.status || "OPEN").toUpperCase();
    return st !== "RESOLVED" && st !== "FIXED" && st !== "CLOSED";
  }).length;

  const hasBrief = Boolean(artMap.get("01_TASK_BRIEF.md"));
  const hasDesign = Boolean(artMap.get("02_DESIGN_SPEC.md"));
  const feDone =
    stage.operator_frontend === "passed" || Boolean(artMap.get("03_IMPL_FRONTEND.md"));
  const beDone =
    stage.operator_backend === "passed" || Boolean(artMap.get("03_IMPL_BACKEND.md"));
  const hasDocs = Boolean(artMap.get("04_DOCS_LOG.md"));
  const hasReview = Boolean(artMap.get("05_REVIEW_REPORT.md"));

  if (!hasBrief) {
    return {
      kind: "step",
      roles: ["leader"],
      title: "推荐下一步：第 1 步 · Leader 需求拆解",
      summary: "尚未生成 01_TASK_BRIEF.md。请在上方输入框直接填写需求，或点击派发 Leader 统筹。",
      actions: [{ label: "派发 Leader 统筹", type: "role", role: "leader" }],
    };
  }

  if (!hasDesign) {
    return {
      kind: "step",
      roles: ["designer"],
      title: "推荐下一步：第 2 步 · Designer 架构规划",
      summary: "已存在 01_TASK_BRIEF.md，推荐派发 Designer 生成架构方案与接口契约（02_DESIGN_SPEC.md）。",
      actions: [{ label: "派发 Designer 架构规划", type: "role", role: "designer" }],
    };
  }

  if (!feDone || !beDone) {
    const pendingRoles = [];
    const actions = [];
    if (!feDone) {
      pendingRoles.push("operator_frontend");
      actions.push({ label: "派发前端编码", type: "role", role: "operator_frontend" });
    }
    if (!beDone) {
      pendingRoles.push("operator_backend");
      actions.push({ label: "派发后端编码", type: "role", role: "operator_backend" });
    }
    const desc =
      !feDone && !beDone
        ? "设计方案已就绪，推荐并行派发 Operator 前端编码 与 Operator 后端编码。"
        : !feDone
          ? "后端轨道已就绪，推荐派发 Operator 前端编码 补齐界面实现。"
          : "前端轨道已就绪，推荐派发 Operator 后端编码 补齐接口与单测。";
    return {
      kind: "step",
      roles: pendingRoles,
      title: "推荐下一步：第 3 步 · 前后端编码实现",
      summary: desc,
      actions,
    };
  }

  if (!hasDocs) {
    return {
      kind: "step",
      roles: ["writer"],
      title: "推荐下一步：第 4 步 · Writer 文档写作",
      summary: "前后端实现已落盘，推荐派发 Writer 更新 04_DOCS_LOG.md 与项目文档。",
      actions: [{ label: "派发 Writer 文档写作", type: "role", role: "writer" }],
    };
  }

  if (!hasReview) {
    return {
      kind: "step",
      roles: ["reviewer_dual"],
      title: "推荐下一步：第 5 步 · Reviewer 独立双审",
      summary: "文档已更新，推荐运行 Claude + GPT 独立双审生成 05_REVIEW_REPORT.md。",
      actions: [{ label: "运行独立双审", type: "role", role: "reviewer_dual" }],
    };
  }

  if (openReviewCount > 0) {
    return {
      kind: "triage",
      roles: [],
      title: `推荐下一步：处理 ${openReviewCount} 条待修复审查问题`,
      summary: "05_REVIEW_REPORT.md 中仍有未解决的审查项，建议前往“审查分流板”一键派发修复。",
      actions: [{ label: `前往审查分流板（${openReviewCount}）`, type: "tab", tab: "triage" }],
    };
  }

  return {
    kind: "done",
    roles: [],
    title: "本轮五阶段协同与双审已全部闭合",
    summary: "所有产物与审查项均已完成！你可以在上方输入新需求开启下一轮迭代。",
    actions: [{ label: "查看审查报告", type: "artifact", name: "05_REVIEW_REPORT.md" }],
  };
}

function getEffectiveRouteInfo(role, coworkState, routing, stageModels) {
  const sm = stageModels && stageModels[role];
  if (role === "leader") {
    return {
      transport: (coworkState && coworkState.active_leader) || "codex",
      model: (sm && sm.model) || (coworkState && coworkState.active_leader) || "codex",
      fallback: false,
      reason: "来自 STATE.json 的当前统筹主机与模型",
    };
  }
  if (role === "designer") {
    const r = routing && routing.designer;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (sm && sm.model) || (r && r.model) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  if (role === "operator_frontend") {
    const r = routing && routing.operator_frontend;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (r && r.fallback_used ? r.model : (sm && sm.model) || (r && r.model)) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  if (role === "operator_backend") {
    return {
      transport: "codex-exec",
      model: (sm && sm.model) || "gpt-5.3-codex",
      fallback: false,
      reason: "Codex 后端编码与测试轨道",
    };
  }
  if (role === "writer") {
    return {
      transport: "cowork-writer",
      model: (sm && sm.model) || "gemini-4-neon-high",
      fallback: false,
      reason: "Gemini 文档写作专岗",
    };
  }
  if (role === "reviewer_dual") {
    const r = routing && routing.reviewer_claude;
    const rc = stageModels && stageModels.reviewer_claude;
    const rg = stageModels && stageModels.reviewer_gpt;
    const claudeModel = (rc && rc.model) || (r && r.model) || "claude-opus-5-5-high";
    const gptModel = (rg && rg.model) || "gpt-5.3-codex";
    return {
      transport: r && r.fallback_used ? `${r.transport} + codex` : "Claude + GPT 双审",
      model: `${claudeModel} + ${gptModel}`,
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "Claude 与 GPT 独立交叉审查",
    };
  }
  if (role === "reviewer_claude") {
    const r = routing && routing.reviewer_claude;
    return {
      transport: (r && r.transport) || "antigravity-exec",
      model: (sm && sm.model) || (r && r.model) || "claude-opus-5-5-high",
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "",
    };
  }
  return {
    transport: "codex-exec",
    model: (sm && sm.model) || "gpt-5.3-codex",
    fallback: false,
    reason: "GPT/Codex 只读独立代码审查",
  };
}

export function openDispatchModal(ctx, options = {}) {
  const role = options.role || "leader";
  const meta = ROLE_META[role] || ROLE_META.leader;
  const s = ctx.getState();
  const stageModels = getStageModelsMap(s);
  const stageKey = role === "reviewer_dual" ? "reviewer_claude" : role;
  const stageCfg = stageModels[stageKey] || {};
  const routeInfo = getEffectiveRouteInfo(role, s.coworkState, s.routing, stageModels);

  let submitting = false;
  let errorMsg = "";
  let promptValue = options.prompt || meta.defaultPrompt;
  let modelOverride = options.model || "";
  let effortOverride = options.effort || stageCfg.effort || "";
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
                  list="${escapeHtml(getDatalistIdForRole(stageKey))}"
                  class="input mono"
                  placeholder="${escapeHtml(routeInfo.model)}"
                  value="${escapeHtml(modelOverride)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>

              <div class="form-field">
                <label for="dispatch-effort-select">思考强度（effort）</label>
                <select id="dispatch-effort-select" name="effort" class="select mono" ${submitting ? "disabled" : ""}>
                  <option value="" ${effortOverride === "" ? "selected" : ""}>（沿用阶段配置：${escapeHtml(stageCfg.effort || "high")}）</option>
                  ${EFFORT_OPTIONS.map(
                    (opt) =>
                      `<option value="${opt.value}" ${effortOverride === opt.value ? "selected" : ""}>${opt.label}</option>`
                  ).join("")}
                </select>
              </div>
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
                : ""
            }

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
        effortOverride = String(fd.get("effort") || "").trim();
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
        if (effortOverride) payload.effort = effortOverride;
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

export function createPipeline(container, ctx, quickstartEl) {
  let quickDraft = "";
  let quickSubmitting = false;
  const debounceTimers = new Map();

  function scheduleStagePatch(stageKey, patchObj, immediate = false) {
    if (debounceTimers.has(stageKey)) {
      clearTimeout(debounceTimers.get(stageKey));
      debounceTimers.delete(stageKey);
    }
    const run = () => {
      ctx.actions.patchConfig({ stage_models: { [stageKey]: patchObj } });
    };
    if (immediate) {
      run();
    } else {
      debounceTimers.set(
        stageKey,
        window.setTimeout(() => {
          debounceTimers.delete(stageKey);
          run();
        }, 420)
      );
    }
  }

  function renderStageModelRow(stageKey, stageModels, disabled, subLabel = "") {
    const cfg = stageModels[stageKey] || { model: "", effort: "high" };
    return `
      ${subLabel ? `<span class="stage-model-sublabel">${escapeHtml(subLabel)}</span>` : ""}
      <div class="stage-model-row">
        <input
          type="text"
          class="stage-model-input"
          data-stage-model="${escapeHtml(stageKey)}"
          list="${escapeHtml(getDatalistIdForRole(stageKey))}"
          value="${escapeHtml(cfg.model || "")}"
          placeholder="模型名"
          title="输入或下拉选择 ${escapeHtml(stageKey)} 模型（自动保存）"
          ${disabled ? "disabled" : ""}
        />
        <select
          class="stage-effort-select"
          data-stage-effort="${escapeHtml(stageKey)}"
          title="${escapeHtml(stageKey)} 思考强度"
          ${disabled ? "disabled" : ""}
        >
          ${EFFORT_OPTIONS.map(
            (opt) =>
              `<option value="${opt.value}" ${cfg.effort === opt.value ? "selected" : ""}>${opt.value}</option>`
          ).join("")}
        </select>
      </div>
    `;
  }

  function renderNextStepStripHtml(rec) {
    const stripClass =
      rec.kind === "triage" ? "is-warning" : rec.kind === "done" ? "is-done" : "";
    const badgeClass =
      rec.kind === "triage"
        ? "pill-warning"
        : rec.kind === "done"
          ? "pill-passed"
          : "pill-recommended";

    return `
      <div class="next-step-strip ${stripClass}">
        <div class="next-step-left">
          <span class="pill ${badgeClass}">&#9733; ${escapeHtml(rec.title)}</span>
          <span>${escapeHtml(rec.summary)}</span>
        </div>
        <div class="next-step-actions">
          ${rec.actions
            .map((act, idx) => {
              if (act.type === "role") {
                return `<button type="button" class="btn btn-sm ${idx === 0 ? "btn-primary" : ""}" data-rec-role="${escapeHtml(act.role)}">&#9654; ${escapeHtml(act.label)}</button>`;
              }
              if (act.type === "tab") {
                return `<button type="button" class="btn btn-sm btn-warning" data-rec-tab="${escapeHtml(act.tab)}">${escapeHtml(act.label)}</button>`;
              }
              if (act.type === "artifact") {
                return `<button type="button" class="btn btn-sm" data-rec-artifact="${escapeHtml(act.name)}">${escapeHtml(act.label)}</button>`;
              }
              return "";
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function bindNextStepActions(root) {
    root.querySelectorAll("[data-rec-role]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const role = btn.dataset.recRole;
        if (role) openDispatchModal(ctx, { role });
      });
    });
    root.querySelectorAll("[data-rec-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.recTab;
        if (tab) ctx.actions.switchTab(tab);
      });
    });
    root.querySelectorAll("[data-rec-artifact]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.recArtifact;
        if (name) ctx.actions.openArtifactInWorkbench(name);
      });
    });
  }

  function renderQuickstart(rec) {
    if (!quickstartEl) return;
    const s = ctx.getState();

    const existingInput = quickstartEl.querySelector("#quickstart-demand-input");
    if (s.activeProject && existingInput && document.activeElement === existingInput) {
      const stripHost = quickstartEl.querySelector("#next-step-host");
      if (stripHost) {
        stripHost.innerHTML = renderNextStepStripHtml(rec);
        bindNextStepActions(stripHost);
      }
      return;
    }

    if (!s.activeProject) {
      quickstartEl.innerHTML = `
        <div class="quickstart-card onboarding-mode">
          <div class="quickstart-onboard-copy">
            <div><span class="pill pill-recommended">第 1 步 · 准备项目</span></div>
            <h2>选择或挂载一个本地项目文件夹</h2>
            <p>
              点击右侧按钮填入项目路径即可一键接入 <code>.cowork/</code> 协同目录（默认不修改任何全局配置）。
              接入完成后，在顶部直接输入一句话需求即可启动五角色流水线。
            </p>
          </div>
          <div class="onboarding-actions">
            <button type="button" class="btn btn-primary" id="btn-qs-attach">+ 选择 / 挂载本地项目</button>
            <button type="button" class="btn" id="btn-qs-select">直接打开已有目录</button>
          </div>
        </div>
      `;
      quickstartEl.querySelector("#btn-qs-attach")?.addEventListener("click", () => {
        openProjectModal(ctx, "attach");
      });
      quickstartEl.querySelector("#btn-qs-select")?.addEventListener("click", () => {
        openProjectModal(ctx, "select");
      });
      return;
    }

    quickstartEl.innerHTML = `
      <div class="quickstart-card">
        <form id="quickstart-demand-form" class="quickstart-form-row">
          <input
            id="quickstart-demand-input"
            type="text"
            class="input quickstart-input"
            placeholder="输入需求快速开始，例如：给用户模块增加导出 CSV 接口和前端下载按钮，并补齐单测"
            value="${escapeHtml(quickDraft)}"
            ${quickSubmitting ? "disabled" : ""}
          />
          <button
            type="submit"
            class="btn btn-primary quickstart-submit-btn"
            ${quickSubmitting ? "disabled" : ""}
          >
            ${quickSubmitting ? '<span class="spin">&#9696;</span> 派发中...' : "&#9654; 开始任务（Leader 拆解）"}
          </button>
        </form>

        <div id="next-step-host">
          ${renderNextStepStripHtml(rec)}
        </div>
      </div>
    `;

    const inputEl = quickstartEl.querySelector("#quickstart-demand-input");
    if (inputEl) {
      inputEl.addEventListener("input", () => {
        quickDraft = inputEl.value;
      });
    }

    const formEl = quickstartEl.querySelector("#quickstart-demand-form");
    if (formEl) {
      formEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = quickDraft.trim();
        if (!text) {
          ctx.toast("请先输入需求描述", "warning", "例如：给用户模块增加导出 CSV 接口和前端下载按钮");
          inputEl?.focus();
          return;
        }
        const structuredPrompt = [
          `新需求：${text}`,
          "",
          "请作为 Leader 统筹完成以下工作：",
          "1. 结合当前仓库代码梳理需求范围、风险与验收标准，写入 .cowork/01_TASK_BRIEF.md。",
          "2. 明确后续 Designer 架构规划与前后端 Operator 的边界拆分建议。",
        ].join("\n");

        quickSubmitting = true;
        renderQuickstart(rec);
        try {
          await ctx.actions.runJob({
            role: "leader",
            prompt: structuredPrompt,
          });
          quickDraft = "";
          const termPane = document.getElementById("terminal-pane");
          if (termPane && window.innerWidth < 1280) {
            termPane.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        } catch (err) {
          ctx.toast("派发 Leader 任务失败", "error", err.detail || err.message);
        } finally {
          quickSubmitting = false;
          render();
        }
      });
    }

    const stripHost = quickstartEl.querySelector("#next-step-host");
    if (stripHost) bindNextStepActions(stripHost);
  }

  function renderNode(role, recommendedSet, stageModels) {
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
    const route = getEffectiveRouteInfo(role, cowork, s.routing, stageModels);
    const threadId = threads[role] || "";
    const disabled = !s.activeProject;
    const isRecommended = Boolean(s.activeProject && recommendedSet.has(role));

    const stageControlsHtml =
      role === "reviewer_dual"
        ? `
          <div class="stage-model-controls">
            ${renderStageModelRow("reviewer_claude", stageModels, disabled, "Claude 审稿")}
            ${renderStageModelRow("reviewer_gpt", stageModels, disabled, "GPT 审稿")}
          </div>
        `
        : `
          <div class="stage-model-controls">
            ${renderStageModelRow(role, stageModels, disabled)}
          </div>
        `;

    return `
      <article class="role-node status-${escapeHtml(stageStatus)} ${isRecommended ? "is-recommended" : ""}" data-role="${escapeHtml(role)}">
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

        ${
          isRecommended
            ? `
          <div class="role-meta-row">
            <span class="pill pill-recommended">&#9733; 推荐下一步</span>
          </div>
        `
            : ""
        }

        <div class="role-meta-row">
          <span class="chip ${route.fallback ? "chip-fallback" : ""}" title="${escapeHtml(route.reason || route.transport)}">
            ${route.fallback ? "&#9888; " : ""}${escapeHtml(route.transport)}
          </span>
        </div>

        ${stageControlsHtml}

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
            class="btn btn-sm btn-run ${isRecommended || stageStatus !== "running" ? "btn-primary" : ""}"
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
    const rec = computeRecommendation(s);
    const recommendedSet = new Set(rec.roles || []);
    const stageModels = getStageModelsMap(s);

    renderQuickstart(rec);

    // 避免用户正在卡片内联编辑模型名时打断输入焦点
    if (
      document.activeElement &&
      container.contains(document.activeElement) &&
      document.activeElement.matches("[data-stage-model]")
    ) {
      return;
    }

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
              ${s.activeProject ? escapeHtml(s.activeProject) : "请先在上方选择或挂载项目以启用任务派发"}
            </span>
            ${
              cowork.updated_at
                ? `<span class="chip" title="STATE.json 架构版本">状态 v${escapeHtml(cowork.schema_version || "1.0")}</span>`
                : ""
            }
          </div>
        </div>

        <div class="pipeline-flow">
          ${renderNode("leader", recommendedSet, stageModels)}
          <div class="pipeline-connector" aria-hidden="true">&#8594;</div>
          ${renderNode("designer", recommendedSet, stageModels)}

          <div class="pipeline-fork-bracket" aria-hidden="true">
            <svg viewBox="0 0 26 110" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M0 55 H12 M12 24 V86 M12 24 H25 M12 86 H25" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>

          <div class="pipeline-fork" aria-label="前后端并行编码双轨">
            ${renderNode("operator_frontend", recommendedSet, stageModels)}
            ${renderNode("operator_backend", recommendedSet, stageModels)}
          </div>

          <div class="pipeline-fork-bracket" aria-hidden="true">
            <svg viewBox="0 0 26 110" fill="none" stroke="currentColor" stroke-width="1.6">
              <path d="M1 24 H14 M1 86 H14 M14 24 V86 M14 55 H26" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>

          ${renderNode("writer", recommendedSet, stageModels)}
          <div class="pipeline-connector" aria-hidden="true">&#8594;</div>
          ${renderNode("reviewer_dual", recommendedSet, stageModels)}
        </div>
      </div>
    `;

    // 绑定内联模型/思考强度保存
    container.querySelectorAll("[data-stage-model]").forEach((input) => {
      const stageKey = input.dataset.stageModel;
      input.addEventListener("change", () => {
        const model = input.value.trim();
        if (!model) return;
        scheduleStagePatch(stageKey, { model }, true);
      });
      input.addEventListener("input", () => {
        const model = input.value.trim();
        if (!model) return;
        scheduleStagePatch(stageKey, { model }, false);
      });
    });

    container.querySelectorAll("[data-stage-effort]").forEach((sel) => {
      const stageKey = sel.dataset.stageEffort;
      sel.addEventListener("change", () => {
        const effort = sel.value;
        if (!effort) return;
        scheduleStagePatch(stageKey, { effort }, true);
      });
    });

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
