import { escapeHtml, formatRelativeTime } from "../markdown.js";

export const STAGE_MODEL_ROLES = [
  { key: "leader", step: "1", label: "Leader 统筹", listId: "datalist-all-models" },
  { key: "designer", step: "2", label: "Designer 架构规划", listId: "datalist-claude" },
  { key: "operator_frontend", step: "3a", label: "Operator 前端编码", listId: "datalist-all-models" },
  { key: "operator_backend", step: "3b", label: "Operator 后端编码", listId: "datalist-codex-gpt" },
  { key: "writer", step: "4", label: "Writer 文档写作", listId: "datalist-gemini" },
  { key: "reviewer_claude", step: "5a", label: "Reviewer 审稿 (Claude)", listId: "datalist-claude" },
  { key: "reviewer_gpt", step: "5b", label: "Reviewer 审稿 (GPT)", listId: "datalist-codex-gpt" },
];

export const EFFORT_OPTIONS = [
  { value: "low", label: "low · 低" },
  { value: "medium", label: "medium · 中" },
  { value: "high", label: "high · 高" },
  { value: "xhigh", label: "xhigh · 极高" },
  { value: "max", label: "max · 最大" },
];

export function getDatalistIdForRole(role) {
  const found = STAGE_MODEL_ROLES.find((r) => r.key === role);
  return found ? found.listId : "datalist-all-models";
}

function quotaBarClass(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return "unknown";
  const val = Number(pct);
  if (val <= 10) return "danger";
  if (val <= 30) return "warn";
  return "";
}

function quotaDotClass(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return "quota-dot-unknown";
  const val = Number(pct);
  if (val <= 10) return "quota-dot-danger";
  if (val <= 30) return "quota-dot-warn";
  return "quota-dot-ok";
}

function formatPct(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return "--";
  return `${Math.round(Number(pct))}%`;
}

function formatResetShort(iso) {
  if (!iso) return "重置时间未知";
  return `重置：${formatRelativeTime(iso)}`;
}

export function openLeaderPromptModal(ctx, customText = null, customTitle = null) {
  const s = ctx.getState();
  const preview =
    customText !== null
      ? customText
      : s.leaderPromptPreview ||
        (s.modelsMeta && s.modelsMeta.leader_prompt_preview) ||
        "（当前暂无可预览的 Leader 注入提示词，请先选择或挂载项目。）";
  const title = customTitle || "策略 A · Leader 自动注入提示词预览";

  const html = `
    <div class="modal-dialog modal-wide" role="document">
      <div class="modal-header">
        <h3 class="modal-title">${escapeHtml(title)}</h3>
        <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="关闭弹窗">&#10005;</button>
      </div>
      <div class="modal-body">
        <p style="margin:0;font-size:12px;color:var(--text-secondary);">
          当你在对话中向 <strong>Leader 统筹</strong> 发言时，后端会自动按策略 A（首轮完整注入、后续配置变更增量注入）附带以下分阶段模型与思考强度约束块，确保下游角色严格遵循你指定的模型配置。
        </p>
        <pre class="prompt-preview-pre">${escapeHtml(preview)}</pre>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" id="btn-copy-leader-prompt">复制提示词</button>
        <button type="button" class="btn btn-primary" data-action="close-modal">关闭</button>
      </div>
    </div>
  `;

  ctx.openModal(html, (modalRoot) => {
    modalRoot.querySelector("#btn-copy-leader-prompt")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(preview);
        ctx.toast("已复制 Leader 注入提示词", "success");
      } catch (_) {
        ctx.toast("复制失败", "warning");
      }
    });
  });
}

export function openStageModelsModal(ctx) {
  let submitting = false;
  let errorMsg = "";

  function getCurrentStageModels() {
    const s = ctx.getState();
    return (
      (s.coworkState && s.coworkState.stage_models) ||
      (s.modelsMeta && s.modelsMeta.stage_models) ||
      (s.modelsMeta && s.modelsMeta.default_stage_models) ||
      {}
    );
  }

  function buildDraft() {
    const src = getCurrentStageModels();
    const out = {};
    for (const item of STAGE_MODEL_ROLES) {
      const cfg = src[item.key] || {};
      out[item.key] = {
        model: String(cfg.model || ""),
        effort: String(cfg.effort || "high"),
      };
    }
    return out;
  }

  let draft = buildDraft();

  function renderModal() {
    const s = ctx.getState();
    const hasProject = Boolean(s.activeProject);

    const html = `
      <div class="modal-dialog modal-wide" role="document">
        <div class="modal-header">
          <h3 class="modal-title">各阶段模型与思考强度配置（7 个阶段）</h3>
          <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="关闭弹窗">&#10005;</button>
        </div>
        <div class="modal-body">
          <p style="margin:0;font-size:12px;color:var(--text-secondary);">
            每个阶段均支持<strong>下拉选择预设模型</strong>或<strong>直接手动输入自定义模型名称</strong>，保存后写入项目 <code>.cowork/STATE.json</code> 并自动同步策略 A 注入提示词。
          </p>

          ${
            !hasProject
              ? '<div class="editor-banner warn"><span>当前尚未选择活动项目，请先挂载或选择一个本地项目后再保存配置。</span></div>'
              : ""
          }
          ${
            errorMsg
              ? `<div class="editor-banner error"><span>${escapeHtml(errorMsg)}</span></div>`
              : ""
          }

          <form id="stage-models-form" class="stage-config-table">
            ${STAGE_MODEL_ROLES.map((item) => {
              const cur = draft[item.key] || { model: "", effort: "high" };
              return `
                <div class="stage-config-row">
                  <div class="stage-config-role">
                    <strong>${escapeHtml(item.step)}. ${escapeHtml(item.label)}</strong>
                    <span>${escapeHtml(item.key)}</span>
                  </div>
                  <input
                    type="text"
                    class="input mono"
                    name="model:${escapeHtml(item.key)}"
                    list="${escapeHtml(item.listId)}"
                    value="${escapeHtml(cur.model)}"
                    placeholder="输入或下拉选择模型名称"
                    required
                    ${!hasProject || submitting ? "disabled" : ""}
                  />
                  <select
                    class="select mono"
                    name="effort:${escapeHtml(item.key)}"
                    aria-label="${escapeHtml(item.label)} 思考强度"
                    ${!hasProject || submitting ? "disabled" : ""}
                  >
                    ${EFFORT_OPTIONS.map(
                      (opt) =>
                        `<option value="${opt.value}" ${cur.effort === opt.value ? "selected" : ""}>${opt.label}</option>`
                    ).join("")}
                  </select>
                </div>
              `;
            }).join("")}
          </form>
        </div>
        <div class="modal-footer" style="justify-content:space-between;flex-wrap:wrap;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button
              type="button"
              class="btn btn-warning"
              id="btn-reset-stage-models"
              ${!hasProject || submitting ? "disabled" : ""}
            >恢复默认</button>
            <button type="button" class="btn" id="btn-modal-preview-prompt">预览 Leader 注入提示词</button>
          </div>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" data-action="close-modal">关闭</button>
            <button
              type="submit"
              form="stage-models-form"
              class="btn btn-primary"
              ${!hasProject || submitting ? "disabled" : ""}
            >${submitting ? '<span class="spin">&#9696;</span> 保存中...' : "保存全部阶段配置"}</button>
          </div>
        </div>
      </div>
    `;

    ctx.openModal(html, (modalRoot) => {
      modalRoot.querySelector("#btn-modal-preview-prompt")?.addEventListener("click", () => {
        openLeaderPromptModal(ctx);
      });

      modalRoot.querySelector("#btn-reset-stage-models")?.addEventListener("click", async () => {
        submitting = true;
        errorMsg = "";
        renderModal();
        try {
          await ctx.actions.patchConfig({ reset_stage_models: true });
          draft = buildDraft();
        } catch (err) {
          errorMsg = err.detail || err.message || "恢复默认失败";
        } finally {
          submitting = false;
          renderModal();
        }
      });

      const form = modalRoot.querySelector("#stage-models-form");
      if (form) {
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const fd = new FormData(form);
          const stageModelsPatch = {};
          for (const item of STAGE_MODEL_ROLES) {
            const m = String(fd.get(`model:${item.key}`) || "").trim();
            const ef = String(fd.get(`effort:${item.key}`) || "high").trim();
            if (!m) {
              errorMsg = `阶段 ${item.label} 的模型名称不能为空。`;
              renderModal();
              return;
            }
            draft[item.key] = { model: m, effort: ef };
            stageModelsPatch[item.key] = { model: m, effort: ef };
          }

          submitting = true;
          errorMsg = "";
          renderModal();
          try {
            await ctx.actions.patchConfig({ stage_models: stageModelsPatch });
            ctx.closeModal();
          } catch (err) {
            errorMsg = err.detail || err.message || "保存阶段配置失败";
            submitting = false;
            renderModal();
          }
        });
      }
    });
  }

  renderModal();
}

export function openProjectModal(ctx, initialMode = "attach") {
  let activeMode = initialMode === "select" ? "select" : "attach";
  let submitting = false;
  let lastAttachResult = null;
  let lastError = "";

  const state = ctx.getState();
  const recentProjects = state.projects || [];
  let formValues = {
    project_path: state.activeProject || "",
    default_leader: "auto",
    force_config: false,
    trust_in_codex: false,
    select: true,
    select_path: state.activeProject || "",
  };

  function renderModal() {
    const html = `
      <div class="modal-dialog" role="document">
        <div class="modal-header">
          <h3 class="modal-title">${activeMode === "attach" ? "一键挂载并接入项目" : "选择本地已有项目"}</h3>
          <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="关闭弹窗">&#10005;</button>
        </div>
        <div class="modal-body">
          <div class="segmented" style="align-self: flex-start;">
            <button type="button" class="segmented-btn ${activeMode === "attach" ? "active" : ""}" data-mode="attach">
              一键挂载接入（attach_cowork.ps1）
            </button>
            <button type="button" class="segmented-btn ${activeMode === "select" ? "active" : ""}" data-mode="select">
              直接选择已有目录
            </button>
          </div>

          ${
            lastError
              ? `<div class="editor-banner error"><span>${escapeHtml(lastError)}</span></div>`
              : ""
          }

          ${
            activeMode === "attach"
              ? `
            <form id="attach-project-form" class="form-stack" style="display:flex;flex-direction:column;gap:11px;">
              <div class="form-field">
                <label for="attach-path-input">目标项目目录（本地绝对路径）</label>
                <input
                  id="attach-path-input"
                  class="input mono"
                  name="project_path"
                  type="text"
                  required
                  placeholder="例如：D:\\projects\\my-app"
                  value="${escapeHtml(formValues.project_path)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>

              <div class="form-row-2">
                <div class="form-field">
                  <label for="attach-leader-select">默认统筹主机（default_leader）</label>
                  <select id="attach-leader-select" class="select" name="default_leader" ${submitting ? "disabled" : ""}>
                    <option value="auto" ${formValues.default_leader === "auto" ? "selected" : ""}>auto（自动检测）</option>
                    <option value="codex" ${formValues.default_leader === "codex" ? "selected" : ""}>Codex</option>
                    <option value="antigravity" ${formValues.default_leader === "antigravity" ? "selected" : ""}>Antigravity</option>
                    <option value="claude" ${formValues.default_leader === "claude" ? "selected" : ""}>Claude</option>
                  </select>
                </div>
                <div class="form-field" style="justify-content:flex-end;">
                  <label class="checkbox-row" style="margin:0;">
                    <input type="checkbox" name="select" ${formValues.select ? "checked" : ""} ${submitting ? "disabled" : ""} />
                    <span>
                      <strong>挂载后立即切换</strong>
                      <span class="checkbox-hint">完成后设为当前活动项目</span>
                    </span>
                  </label>
                </div>
              </div>

              <label class="checkbox-row">
                <input type="checkbox" name="force_config" ${formValues.force_config ? "checked" : ""} ${submitting ? "disabled" : ""} />
                <span>
                  <strong>强制覆盖项目配置（<code>force_config</code>）</strong>
                  <span class="checkbox-hint">即使目标目录已存在 cowork 配置文件也重新生成覆盖。</span>
                </span>
              </label>

              <label
                class="checkbox-row warn"
                title="风险提示：勾选 trust_in_codex 会先创建备份，再修改全局 ~/.codex/config.toml 将此目录加入信任列表。"
              >
                <input type="checkbox" name="trust_in_codex" ${formValues.trust_in_codex ? "checked" : ""} ${submitting ? "disabled" : ""} />
                <span>
                  <strong>在 Codex 全局配置中信任此目录（<code>trust_in_codex</code>）</strong>
                  <span class="checkbox-hint">
                    风险提示：此操作会先备份再修改全局 <code>~/.codex/config.toml</code>，默认关闭，仅在确有需要时勾选。
                  </span>
                </span>
              </label>
            </form>

            ${
              lastAttachResult
                ? `
              <div class="form-field">
                <label>
                  挂载脚本执行输出
                  <span class="pill ${lastAttachResult.ok ? "pill-passed" : "pill-failed"}" style="margin-left:6px;">
                    退出码 ${escapeHtml(lastAttachResult.returncode)}
                  </span>
                </label>
                <div class="modal-output">${escapeHtml(
                  [
                    lastAttachResult.stdout ? `[stdout]\n${lastAttachResult.stdout}` : "",
                    lastAttachResult.stderr ? `[stderr]\n${lastAttachResult.stderr}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n\n") || "（无脚本输出）"
                )}</div>
              </div>
            `
                : ""
            }
          `
              : `
            <form id="select-project-form" style="display:flex;flex-direction:column;gap:11px;">
              <div class="form-field">
                <label for="select-path-input">本地已有目录路径（绝对路径）</label>
                <input
                  id="select-path-input"
                  class="input mono"
                  name="project_path"
                  type="text"
                  required
                  placeholder="例如：D:\\projects\\existing-repo"
                  value="${escapeHtml(formValues.select_path)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>
              ${
                recentProjects.length
                  ? `
                <div class="form-field">
                  <label>最近打开的项目</label>
                  <div style="display:flex;flex-direction:column;gap:5px;max-height:160px;overflow:auto;">
                    ${recentProjects
                      .map(
                        (p) => `
                      <button
                        type="button"
                        class="job-row"
                        data-pick-project="${escapeHtml(p.path)}"
                      >
                        <span class="job-row-left">
                          <span class="mono" style="font-weight:600;">${escapeHtml(p.name)}</span>
                          <span class="job-row-preview mono">${escapeHtml(p.path)}</span>
                        </span>
                        <span class="job-row-right">
                          ${p.attached ? '<span class="pill pill-passed">已挂载</span>' : '<span class="pill pill-muted">未挂载</span>'}
                          ${p.has_git ? '<span class="pill pill-info">Git</span>' : ""}
                        </span>
                      </button>
                    `
                      )
                      .join("")}
                  </div>
                </div>
              `
                  : ""
              }
            </form>
          `
          }
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal">关闭</button>
          <button
            type="submit"
            form="${activeMode === "attach" ? "attach-project-form" : "select-project-form"}"
            class="btn btn-primary"
            ${submitting ? "disabled" : ""}
          >
            ${
              submitting
                ? '<span class="spin">&#9696;</span> 执行中...'
                : activeMode === "attach"
                  ? "执行一键挂载"
                  : "切换为此项目"
            }
          </button>
        </div>
      </div>
    `;

    ctx.openModal(html, (modalRoot) => {
      modalRoot.querySelectorAll("[data-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (submitting) return;
          activeMode = btn.dataset.mode;
          lastError = "";
          renderModal();
        });
      });

      modalRoot.querySelectorAll("[data-pick-project]").forEach((btn) => {
        btn.addEventListener("click", () => {
          formValues.select_path = btn.dataset.pickProject || "";
          const input = modalRoot.querySelector("#select-path-input");
          if (input) input.value = formValues.select_path;
        });
      });

      const attachForm = modalRoot.querySelector("#attach-project-form");
      if (attachForm) {
        attachForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const fd = new FormData(attachForm);
          formValues.project_path = String(fd.get("project_path") || "").trim();
          formValues.default_leader = String(fd.get("default_leader") || "auto");
          formValues.force_config = fd.get("force_config") === "on";
          formValues.trust_in_codex = fd.get("trust_in_codex") === "on";
          formValues.select = fd.get("select") === "on";

          if (!formValues.project_path) {
            lastError = "请输入目标项目的绝对路径。";
            renderModal();
            return;
          }

          submitting = true;
          lastError = "";
          lastAttachResult = null;
          renderModal();

          try {
            const result = await ctx.actions.attachProject({
              project_path: formValues.project_path,
              default_leader: formValues.default_leader,
              force_config: formValues.force_config,
              trust_in_codex: formValues.trust_in_codex,
              select: formValues.select,
            });
            lastAttachResult = result.data;
            if (!result.data.ok) {
              lastError = `挂载脚本执行失败（退出码 ${result.data.returncode}），请查看下方输出详情。`;
            }
          } catch (err) {
            lastError = err.detail || err.message || "挂载请求失败";
          } finally {
            submitting = false;
            renderModal();
          }
        });
      }

      const selectForm = modalRoot.querySelector("#select-project-form");
      if (selectForm) {
        selectForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const fd = new FormData(selectForm);
          formValues.select_path = String(fd.get("project_path") || "").trim();
          if (!formValues.select_path) {
            lastError = "请输入有效的本地目录路径。";
            renderModal();
            return;
          }
          submitting = true;
          lastError = "";
          renderModal();
          try {
            await ctx.actions.selectProject(formValues.select_path);
            ctx.closeModal();
          } catch (err) {
            lastError = err.detail || err.message || "切换项目失败";
            submitting = false;
            renderModal();
          }
        });
      }
    });
  }

  renderModal();
}

export function createTopbar(container, ctx) {
  let settingsOpen = false;

  function closeSettings() {
    if (!settingsOpen) return;
    settingsOpen = false;
    render();
  }

  document.addEventListener("click", (e) => {
    if (!settingsOpen) return;
    const anchor = container.querySelector(".settings-anchor");
    const quotaBtn = container.querySelector("#btn-quota-capsule");
    if (
      anchor &&
      !anchor.contains(e.target) &&
      (!quotaBtn || !quotaBtn.contains(e.target))
    ) {
      closeSettings();
    }
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && settingsOpen) {
      closeSettings();
    }
  });

  function render() {
    const s = ctx.getState();
    const activeProject = s.activeProject;
    const projects = s.projects || [];
    const cowork = s.coworkState || {};
    const activeLeader = cowork.active_leader || "codex";
    const claudeTransport = cowork.claude_transport || "auto";
    const fallbackNeon = Boolean(cowork.frontend_fallback_neon);
    const hasProject = Boolean(activeProject);
    const quota = s.quota;
    const routing = s.routing || (quota && quota.routing) || null;
    const feRoute = routing && routing.operator_frontend;
    const desRoute = routing && routing.designer;
    const anyFallback = Boolean(
      (feRoute && feRoute.fallback_used) || (desRoute && desRoute.fallback_used)
    );

    const gemini = quota && quota.gemini ? quota.gemini : null;
    const claudeGpt = quota && quota.claude_gpt ? quota.claude_gpt : null;

    const connStatus = s.sseStatus || "connecting";
    const connPillClass =
      connStatus === "connected"
        ? "pill-passed"
        : connStatus === "reconnecting"
          ? "pill-warning"
          : "pill-idle";
    const connLabel =
      connStatus === "connected"
        ? "SSE 已连接"
        : connStatus === "reconnecting"
          ? "SSE 重连中"
          : connStatus === "connecting"
            ? "SSE 连接中"
            : "已断开";

    const projectOptions = [];
    if (!activeProject) {
      projectOptions.push('<option value="" selected>— 尚未选择项目 —</option>');
    }
    const seen = new Set();
    for (const p of projects) {
      seen.add(p.path);
      const flags = [p.attached ? "已挂载" : "未挂载", p.has_git ? "Git" : ""]
        .filter(Boolean)
        .join(" · ");
      projectOptions.push(
        `<option value="${escapeHtml(p.path)}" ${p.path === activeProject ? "selected" : ""}>${escapeHtml(p.name)} [${escapeHtml(flags)}]</option>`
      );
    }
    if (activeProject && !seen.has(activeProject)) {
      const shortName = activeProject.split(/[\\/]/).filter(Boolean).pop() || activeProject;
      projectOptions.unshift(
        `<option value="${escapeHtml(activeProject)}" selected>${escapeHtml(shortName)}</option>`
      );
    }

    const viewMode = s.viewMode || "chat";

    container.innerHTML = `
      <!-- 区域 1：品牌 + 主视图切换 + 项目选择器 -->
      <div class="topbar-group">
        <div class="brand" title="dev-cowork 本地多 Agent 协同控制面">
          <span class="brand-mark" aria-hidden="true">dc</span>
          <span>dev-cowork</span>
        </div>

        <div class="view-switch" role="tablist" aria-label="主视图切换">
          <button
            type="button"
            class="view-switch-btn ${viewMode === "chat" ? "active" : ""}"
            data-main-view="chat"
            role="tab"
            aria-selected="${String(viewMode === "chat")}"
          >&#128172; 对话</button>
          <button
            type="button"
            class="view-switch-btn ${viewMode === "pipeline" ? "active" : ""}"
            data-main-view="pipeline"
            role="tab"
            aria-selected="${String(viewMode === "pipeline")}"
          >&#9889; 流水线与控制</button>
        </div>

        <span class="topbar-divider" aria-hidden="true"></span>

        <select
          id="topbar-project-select"
          class="select project-select"
          aria-label="切换当前活动项目"
          title="${escapeHtml(activeProject || "选择当前活动的协同项目")}"
        >
          ${projectOptions.join("")}
        </select>
        <button type="button" class="btn btn-sm" id="btn-open-attach" title="选择本地目录或一键挂载 .cowork/">
          + 挂载 / 打开
        </button>
      </div>

      <!-- 区域 2：精简额度胶囊 + 当前激活路由 -->
      <div class="topbar-group">
        <button
          type="button"
          class="quota-pill-btn"
          id="btn-quota-capsule"
          title="点击展开额度详情、刷新额度与模型通道设置"
        >
          <span class="quota-mini-item">
            <span class="dot ${quotaDotClass(gemini && gemini["5h_pct"])}"></span>
            <span>Gemini ${formatPct(gemini && gemini["5h_pct"])}</span>
          </span>
          <span style="color:var(--border-strong);">|</span>
          <span class="quota-mini-item">
            <span class="dot ${quotaDotClass(claudeGpt && claudeGpt["5h_pct"])}"></span>
            <span>Claude ${formatPct(claudeGpt && claudeGpt["5h_pct"])}</span>
          </span>
        </button>

        ${
          feRoute
            ? `
          <span
            class="pill ${anyFallback ? "pill-fallback" : "pill-info"}"
            title="${escapeHtml(feRoute.reason || "当前前端编码生效模型")}"
          >
            ${anyFallback ? "&#9888; 降级：" : "路由："}
            <span class="mono">${escapeHtml(feRoute.model)}</span>
          </span>
        `
            : ""
        }
      </div>

      <!-- 区域 3 & 4：⚙ 模型与通道设置弹出面板 + 主题 + SSE 状态 -->
      <div class="topbar-right">
        <div class="settings-anchor">
          <button
            type="button"
            class="btn btn-sm ${settingsOpen ? "btn-primary" : ""}"
            id="btn-toggle-settings"
            aria-expanded="${String(settingsOpen)}"
            aria-haspopup="true"
            title="展开各阶段模型配置、统筹主机、Claude 通道、Neon 兜底与额度详情"
          >
            &#9881; 模型与通道设置
          </button>

          ${
            settingsOpen
              ? `
            <div class="settings-popover" role="dialog" aria-label="模型与通道设置面板">
              <div class="settings-popover-head">
                <span class="settings-popover-title">模型与通道设置</span>
                <button type="button" class="btn btn-ghost btn-xs" id="btn-close-settings" aria-label="收起设置">&#10005;</button>
              </div>

              <div class="settings-section">
                <span class="control-label">分阶段模型与思考强度（策略 A）</span>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-primary btn-sm" style="flex:1;" id="btn-open-stage-models">
                    配置 7 阶段模型与强度
                  </button>
                  <button type="button" class="btn btn-sm" id="btn-open-prompt-preview">
                    预览注入提示词
                  </button>
                </div>
              </div>

              <div class="settings-section">
                <span class="control-label">统筹主机（Active Leader）</span>
                <div class="segmented" role="group" aria-label="统筹主机切换">
                  ${["codex", "antigravity", "claude"]
                    .map(
                      (host) => `
                    <button
                      type="button"
                      class="segmented-btn ${activeLeader === host ? "active" : ""}"
                      style="flex:1;"
                      data-leader="${host}"
                      ${!hasProject || s.patchingConfig ? "disabled" : ""}
                    >${host === "antigravity" ? "Antigravity" : host === "codex" ? "Codex" : "Claude"}</button>
                  `
                    )
                    .join("")}
                </div>
              </div>

              <div class="settings-section">
                <label class="control-label" for="popover-transport-select">Claude 调度通道</label>
                <select
                  id="popover-transport-select"
                  class="select mono"
                  ${!hasProject || s.patchingConfig ? "disabled" : ""}
                >
                  <option value="auto" ${claudeTransport === "auto" ? "selected" : ""}>auto（自动：订阅优先，0% 时自动兜底）</option>
                  <option value="agy" ${claudeTransport === "agy" ? "selected" : ""}>agy（仅使用 Antigravity 订阅）</option>
                  <option value="claude-review" ${claudeTransport === "claude-review" ? "selected" : ""}>claude-review（直连原生 claude 通道）</option>
                </select>
              </div>

              <div class="settings-section">
                <label class="toggle-wrap" style="justify-content:space-between;">
                  <span>
                    <strong>Neon 前端兜底</strong>
                    <span class="checkbox-hint">Claude 额度归零时，前端编码切至 gemini-4-neon-high</span>
                  </span>
                  <input
                    type="checkbox"
                    id="popover-fallback-neon"
                    ${fallbackNeon ? "checked" : ""}
                    ${!hasProject || s.patchingConfig ? "disabled" : ""}
                  />
                  <span class="toggle-track" aria-hidden="true"></span>
                </label>
              </div>

              <div class="settings-section">
                <div class="settings-section-head">
                  <span class="control-label">Antigravity 额度（5h / 本周）</span>
                  <button
                    type="button"
                    class="btn btn-xs"
                    id="btn-refresh-quota"
                    title="执行零消耗 agy usage 刷新最新额度"
                    ${s.refreshingQuota ? "disabled" : ""}
                  >
                    <span class="${s.refreshingQuota ? "spin" : ""}" aria-hidden="true">&#8635;</span>
                    <span>刷新额度</span>
                  </button>
                </div>

                <div class="settings-quota-grid">
                  <div class="settings-quota-card">
                    <div class="quota-pool-head">
                      <span class="quota-pool-name">Gemini</span>
                      <span class="quota-pool-val">${formatPct(gemini && gemini["5h_pct"])} / ${formatPct(gemini && gemini["weekly_pct"])}</span>
                    </div>
                    <div class="quota-bars">
                      <div class="quota-bar-track" title="5h 剩余">
                        <div class="quota-bar-fill ${quotaBarClass(gemini && gemini["5h_pct"])}" style="width:${gemini && gemini["5h_pct"] != null ? Math.max(0, Math.min(100, Number(gemini["5h_pct"]))) : 0}%"></div>
                      </div>
                      <div class="quota-bar-track" title="本周剩余">
                        <div class="quota-bar-fill ${quotaBarClass(gemini && gemini["weekly_pct"])}" style="width:${gemini && gemini["weekly_pct"] != null ? Math.max(0, Math.min(100, Number(gemini["weekly_pct"]))) : 0}%"></div>
                      </div>
                    </div>
                    <div class="settings-quota-reset">5h ${escapeHtml(formatResetShort(gemini && gemini["5h_reset"]))}</div>
                  </div>

                  <div class="settings-quota-card">
                    <div class="quota-pool-head">
                      <span class="quota-pool-name">Claude/GPT</span>
                      <span class="quota-pool-val">${formatPct(claudeGpt && claudeGpt["5h_pct"])} / ${formatPct(claudeGpt && claudeGpt["weekly_pct"])}</span>
                    </div>
                    <div class="quota-bars">
                      <div class="quota-bar-track" title="5h 剩余">
                        <div class="quota-bar-fill ${quotaBarClass(claudeGpt && claudeGpt["5h_pct"])}" style="width:${claudeGpt && claudeGpt["5h_pct"] != null ? Math.max(0, Math.min(100, Number(claudeGpt["5h_pct"]))) : 0}%"></div>
                      </div>
                      <div class="quota-bar-track" title="本周剩余">
                        <div class="quota-bar-fill ${quotaBarClass(claudeGpt && claudeGpt["weekly_pct"])}" style="width:${claudeGpt && claudeGpt["weekly_pct"] != null ? Math.max(0, Math.min(100, Number(claudeGpt["weekly_pct"]))) : 0}%"></div>
                      </div>
                    </div>
                    <div class="settings-quota-reset">5h ${escapeHtml(formatResetShort(claudeGpt && claudeGpt["5h_reset"]))}</div>
                  </div>
                </div>
              </div>
            </div>
          `
              : ""
          }
        </div>

        <button
          type="button"
          class="btn btn-sm"
          id="btn-toggle-theme"
          title="${s.theme === "dark" ? "切换为亮色模式" : "切换为暗色模式"}"
          aria-label="切换暗色或亮色主题"
        >
          ${s.theme === "dark" ? "&#9728; 亮色" : "&#9790; 暗色"}
        </button>

        <span class="pill ${connPillClass}" title="全局 SSE 事件推送通道（/api/events）">
          <span class="dot ${connStatus === "connected" ? "dot-pulse" : ""}"></span>
          ${escapeHtml(connLabel)}
        </span>
      </div>
    `;

    // 绑定事件
    container.querySelectorAll("[data-main-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextView = btn.dataset.mainView;
        if (nextView && nextView !== viewMode) {
          ctx.actions.setViewMode(nextView);
        }
      });
    });

    const projectSelect = container.querySelector("#topbar-project-select");
    if (projectSelect) {
      projectSelect.addEventListener("change", () => {
        const val = projectSelect.value;
        if (val && val !== s.activeProject) {
          ctx.actions.selectProject(val);
        }
      });
    }

    container.querySelector("#btn-open-attach")?.addEventListener("click", () => {
      settingsOpen = false;
      render();
      openProjectModal(ctx, "attach");
    });

    const toggleSettings = () => {
      settingsOpen = !settingsOpen;
      render();
    };
    container.querySelector("#btn-toggle-settings")?.addEventListener("click", toggleSettings);
    container.querySelector("#btn-quota-capsule")?.addEventListener("click", toggleSettings);
    container.querySelector("#btn-close-settings")?.addEventListener("click", closeSettings);

    container.querySelector("#btn-open-stage-models")?.addEventListener("click", () => {
      settingsOpen = false;
      render();
      openStageModelsModal(ctx);
    });

    container.querySelector("#btn-open-prompt-preview")?.addEventListener("click", () => {
      settingsOpen = false;
      render();
      openLeaderPromptModal(ctx);
    });

    container.querySelectorAll("[data-leader]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const leader = btn.dataset.leader;
        if (leader && leader !== activeLeader) {
          ctx.actions.patchConfig({ active_leader: leader });
        }
      });
    });

    container.querySelector("#popover-transport-select")?.addEventListener("change", (e) => {
      const val = e.target.value;
      if (val && val !== claudeTransport) {
        ctx.actions.patchConfig({ claude_transport: val });
      }
    });

    container.querySelector("#popover-fallback-neon")?.addEventListener("change", (e) => {
      ctx.actions.patchConfig({ frontend_fallback_neon: Boolean(e.target.checked) });
    });

    container.querySelector("#btn-refresh-quota")?.addEventListener("click", () => {
      ctx.actions.refreshQuota(true);
    });

    container.querySelector("#btn-toggle-theme")?.addEventListener("click", () => {
      ctx.actions.toggleTheme();
    });
  }

  return { render };
}
