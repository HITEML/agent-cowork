import { escapeHtml, formatRelativeTime } from "../markdown.js";

function quotaBarClass(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return "unknown";
  const val = Number(pct);
  if (val <= 10) return "danger";
  if (val <= 30) return "warn";
  return "";
}

function formatPct(pct) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) return "--";
  return `${Math.round(Number(pct))}%`;
}

function buildQuotaTooltip(name, pool) {
  if (!pool) return `${name} 额度池：暂无缓存快照，点击“刷新额度”以查询`;
  const h5 = formatPct(pool["5h_pct"]);
  const wk = formatPct(pool["weekly_pct"]);
  const h5Reset = pool["5h_reset"]
    ? `${pool["5h_reset"]}（${formatRelativeTime(pool["5h_reset"])}）`
    : "未知";
  const wkReset = pool["weekly_reset"]
    ? `${pool["weekly_reset"]}（${formatRelativeTime(pool["weekly_reset"])}）`
    : "未知";
  return `${name} 额度池\n5h 剩余：${h5} · 重置时间：${h5Reset}\n本周剩余：${wk} · 重置时间：${wkReset}`;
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
    const anyFallback = Boolean((feRoute && feRoute.fallback_used) || (desRoute && desRoute.fallback_used));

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

    const routeTooltip = [
      feRoute
        ? `Operator 前端编码：${feRoute.transport} / ${feRoute.model}（${feRoute.reason || "正常"}）`
        : "Operator 前端编码：等待路由计算",
      desRoute
        ? `Designer 架构规划：${desRoute.transport} / ${desRoute.model}（${desRoute.reason || "正常"}）`
        : "Designer 架构规划：等待路由计算",
    ].join("\n");

    const quotaRefreshTitle =
      quota && quota.checked_at
        ? `点击执行零消耗 agy usage 实时刷新额度\n上次查询：${quota.checked_at}（${quota.cached ? "缓存" : "实时"}）`
        : "点击执行零消耗 agy usage 刷新 Antigravity 额度";

    const projectOptions = [];
    if (!activeProject) {
      projectOptions.push('<option value="" selected>— 尚未选择项目 —</option>');
    }
    const seen = new Set();
    for (const p of projects) {
      seen.add(p.path);
      const flags = [p.attached ? "已挂载" : "未挂载", p.has_git ? "Git" : ""].filter(Boolean).join(" · ");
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
      <div class="topbar-group">
        <div class="brand" title="dev-cowork 本地多 Agent 协同控制面">
          <span class="brand-mark" aria-hidden="true">dc</span>
          <span>dev-cowork</span>
        </div>
        <span class="pill ${connPillClass}" title="全局 SSE 事件推送通道（/api/events）">
          <span class="dot ${connStatus === "connected" ? "dot-pulse" : ""}"></span>
          ${escapeHtml(connLabel)}
        </span>
      </div>

      <span class="topbar-divider" aria-hidden="true"></span>

      <div class="topbar-group">
        <label class="control-label" for="topbar-project-select">项目</label>
        <select
          id="topbar-project-select"
          class="select project-select"
          title="${escapeHtml(activeProject || "选择当前活动的协同项目")}"
        >
          ${projectOptions.join("")}
        </select>
        <button type="button" class="btn btn-sm" id="btn-open-attach" title="选择本地目录或一键挂载 .cowork/">
          + 挂载 / 打开
        </button>
      </div>

      <span class="topbar-divider" aria-hidden="true"></span>

      <div class="topbar-group" title="当前统筹主机（持久化至 .cowork/STATE.json）">
        <span class="control-label">统筹</span>
        <div class="segmented" role="group" aria-label="统筹主机切换">
          ${["codex", "antigravity", "claude"]
            .map(
              (host) => `
            <button
              type="button"
              class="segmented-btn ${activeLeader === host ? "active" : ""}"
              data-leader="${host}"
              ${!hasProject || s.patchingConfig ? "disabled" : ""}
            >${host === "antigravity" ? "Antigravity" : host === "codex" ? "Codex" : "Claude"}</button>
          `
            )
            .join("")}
        </div>
      </div>

      <div class="topbar-group">
        <label class="control-label" for="topbar-transport-select">Claude 通道</label>
        <select
          id="topbar-transport-select"
          class="select mono"
          style="padding:4px 8px;font-size:11.5px;"
          title="Claude 调度通道策略（auto 自动 / agy / claude-review）"
          ${!hasProject || s.patchingConfig ? "disabled" : ""}
        >
          <option value="auto" ${claudeTransport === "auto" ? "selected" : ""}>auto（自动）</option>
          <option value="agy" ${claudeTransport === "agy" ? "selected" : ""}>agy</option>
          <option value="claude-review" ${claudeTransport === "claude-review" ? "selected" : ""}>claude-review</option>
        </select>

        <label
          class="toggle-wrap"
          title="当 Claude 5h 或本周额度耗尽至 0% 时，将 Operator 前端编码自动降级至 gemini-4-neon-high，而不是切到 claude-review"
        >
          <input
            type="checkbox"
            id="topbar-fallback-neon"
            ${fallbackNeon ? "checked" : ""}
            ${!hasProject || s.patchingConfig ? "disabled" : ""}
          />
          <span class="toggle-track" aria-hidden="true"></span>
          <span>Neon 兜底</span>
        </label>
      </div>

      <div class="topbar-right">
        <div class="quota-cluster">
          <div class="quota-pool" title="${escapeHtml(buildQuotaTooltip("Gemini", gemini))}">
            <div class="quota-pool-head">
              <span class="quota-pool-name">Gemini</span>
              <span class="quota-pool-val" title="5h 剩余 / 本周剩余">${formatPct(gemini && gemini["5h_pct"])} / ${formatPct(gemini && gemini["weekly_pct"])}</span>
            </div>
            <div class="quota-bars">
              <div class="quota-bar-track">
                <div class="quota-bar-fill ${quotaBarClass(gemini && gemini["5h_pct"])}" style="width:${gemini && gemini["5h_pct"] != null ? Math.max(0, Math.min(100, Number(gemini["5h_pct"]))) : 0}%"></div>
              </div>
              <div class="quota-bar-track">
                <div class="quota-bar-fill ${quotaBarClass(gemini && gemini["weekly_pct"])}" style="width:${gemini && gemini["weekly_pct"] != null ? Math.max(0, Math.min(100, Number(gemini["weekly_pct"]))) : 0}%"></div>
              </div>
            </div>
          </div>

          <div class="quota-pool" title="${escapeHtml(buildQuotaTooltip("Claude/GPT", claudeGpt))}">
            <div class="quota-pool-head">
              <span class="quota-pool-name">Claude/GPT</span>
              <span class="quota-pool-val" title="5h 剩余 / 本周剩余">${formatPct(claudeGpt && claudeGpt["5h_pct"])} / ${formatPct(claudeGpt && claudeGpt["weekly_pct"])}</span>
            </div>
            <div class="quota-bars">
              <div class="quota-bar-track">
                <div class="quota-bar-fill ${quotaBarClass(claudeGpt && claudeGpt["5h_pct"])}" style="width:${claudeGpt && claudeGpt["5h_pct"] != null ? Math.max(0, Math.min(100, Number(claudeGpt["5h_pct"]))) : 0}%"></div>
              </div>
              <div class="quota-bar-track">
                <div class="quota-bar-fill ${quotaBarClass(claudeGpt && claudeGpt["weekly_pct"])}" style="width:${claudeGpt && claudeGpt["weekly_pct"] != null ? Math.max(0, Math.min(100, Number(claudeGpt["weekly_pct"]))) : 0}%"></div>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="btn btn-xs"
            id="btn-refresh-quota"
            title="${escapeHtml(quotaRefreshTitle)}"
            ${s.refreshingQuota ? "disabled" : ""}
          >
            <span class="${s.refreshingQuota ? "spin" : ""}" aria-hidden="true">&#8635;</span>
            <span>刷新额度</span>
          </button>
        </div>

        ${
          feRoute
            ? `
          <span
            class="pill ${anyFallback ? "pill-fallback" : "pill-info"}"
            title="${escapeHtml(routeTooltip)}"
          >
            ${anyFallback ? "&#9888; 已降级：" : "路由："}
            <span class="mono">${escapeHtml(feRoute.model)}</span>
          </span>
        `
            : ""
        }

        <button
          type="button"
          class="btn btn-sm"
          id="btn-toggle-theme"
          title="${s.theme === "dark" ? "切换为亮色模式" : "切换为暗色模式"}"
          aria-label="切换暗色或亮色主题"
        >
          ${s.theme === "dark" ? "&#9728; 亮色" : "&#9790; 暗色"}
        </button>
      </div>
    `;

    // 绑定交互事件
    const projectSelect = container.querySelector("#topbar-project-select");
    if (projectSelect) {
      projectSelect.addEventListener("change", () => {
        const val = projectSelect.value;
        if (val && val !== s.activeProject) {
          ctx.actions.selectProject(val);
        }
      });
    }

    const attachBtn = container.querySelector("#btn-open-attach");
    if (attachBtn) {
      attachBtn.addEventListener("click", () => openProjectModal(ctx, "attach"));
    }

    container.querySelectorAll("[data-leader]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const leader = btn.dataset.leader;
        if (leader && leader !== activeLeader) {
          ctx.actions.patchConfig({ active_leader: leader });
        }
      });
    });

    const transportSel = container.querySelector("#topbar-transport-select");
    if (transportSel) {
      transportSel.addEventListener("change", () => {
        const val = transportSel.value;
        if (val && val !== claudeTransport) {
          ctx.actions.patchConfig({ claude_transport: val });
        }
      });
    }

    const fallbackInput = container.querySelector("#topbar-fallback-neon");
    if (fallbackInput) {
      fallbackInput.addEventListener("change", () => {
        ctx.actions.patchConfig({ frontend_fallback_neon: fallbackInput.checked });
      });
    }

    const refreshQuotaBtn = container.querySelector("#btn-refresh-quota");
    if (refreshQuotaBtn) {
      refreshQuotaBtn.addEventListener("click", () => {
        ctx.actions.refreshQuota(true);
      });
    }

    const themeBtn = container.querySelector("#btn-toggle-theme");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        ctx.actions.toggleTheme();
      });
    }
  }

  return { render };
}
