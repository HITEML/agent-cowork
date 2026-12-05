import { escapeHtml, formatRelativeTime } from "../markdown.js";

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

    container.innerHTML = `
      <!-- 区域 1：品牌 + 项目选择器 + 挂载按钮 -->
      <div class="topbar-group">
        <div class="brand" title="dev-cowork 本地多 Agent 协同控制面">
          <span class="brand-mark" aria-hidden="true">dc</span>
          <span>dev-cowork</span>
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
            title="展开统筹主机、Claude 通道、Neon 兜底与完整额度详情"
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

              ${
                feRoute || desRoute
                  ? `
                <div class="settings-section">
                  <span class="control-label">当前自动路由结果</span>
                  <div class="settings-route-list">
                    ${
                      desRoute
                        ? `<div class="settings-route-row"><span>Designer 架构</span><span class="mono">${escapeHtml(desRoute.model)} (${escapeHtml(desRoute.transport)})</span></div>`
                        : ""
                    }
                    ${
                      feRoute
                        ? `<div class="settings-route-row"><span>Operator 前端</span><span class="mono">${escapeHtml(feRoute.model)} (${escapeHtml(feRoute.transport)})</span></div>`
                        : ""
                    }
                  </div>
                </div>
              `
                  : ""
              }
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
