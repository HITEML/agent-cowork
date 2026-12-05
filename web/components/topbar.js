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
  if (!pool) return `${name}: No quota snapshot yet`;
  const h5 = formatPct(pool["5h_pct"]);
  const wk = formatPct(pool["weekly_pct"]);
  const h5Reset = pool["5h_reset"] ? `${pool["5h_reset"]} (${formatRelativeTime(pool["5h_reset"])})` : "unknown";
  const wkReset = pool["weekly_reset"] ? `${pool["weekly_reset"]} (${formatRelativeTime(pool["weekly_reset"])})` : "unknown";
  return `${name} Pool\n5h Remaining: ${h5} · Reset: ${h5Reset}\nWeekly Remaining: ${wk} · Reset: ${wkReset}`;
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
          <h3 class="modal-title">${activeMode === "attach" ? "Attach &amp; Mount Project" : "Select Local Project"}</h3>
          <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="Close modal">&#10005;</button>
        </div>
        <div class="modal-body">
          <div class="segmented" style="align-self: flex-start;">
            <button type="button" class="segmented-btn ${activeMode === "attach" ? "active" : ""}" data-mode="attach">
              Attach &amp; Mount (attach_cowork.ps1)
            </button>
            <button type="button" class="segmented-btn ${activeMode === "select" ? "active" : ""}" data-mode="select">
              Select Existing Directory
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
                <label for="attach-path-input">Target Project Directory (Absolute Path)</label>
                <input
                  id="attach-path-input"
                  class="input mono"
                  name="project_path"
                  type="text"
                  required
                  placeholder="D:\\path\\to\\your-project"
                  value="${escapeHtml(formValues.project_path)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>

              <div class="form-row-2">
                <div class="form-field">
                  <label for="attach-leader-select">Default Leader</label>
                  <select id="attach-leader-select" class="select" name="default_leader" ${submitting ? "disabled" : ""}>
                    <option value="auto" ${formValues.default_leader === "auto" ? "selected" : ""}>auto (detect)</option>
                    <option value="codex" ${formValues.default_leader === "codex" ? "selected" : ""}>codex</option>
                    <option value="antigravity" ${formValues.default_leader === "antigravity" ? "selected" : ""}>antigravity</option>
                    <option value="claude" ${formValues.default_leader === "claude" ? "selected" : ""}>claude</option>
                  </select>
                </div>
                <div class="form-field" style="justify-content:flex-end;">
                  <label class="checkbox-row" style="margin:0;">
                    <input type="checkbox" name="select" ${formValues.select ? "checked" : ""} ${submitting ? "disabled" : ""} />
                    <span>
                      <strong>Select immediately</strong>
                      <span class="checkbox-hint">Switch active project after mount</span>
                    </span>
                  </label>
                </div>
              </div>

              <label class="checkbox-row">
                <input type="checkbox" name="force_config" ${formValues.force_config ? "checked" : ""} ${submitting ? "disabled" : ""} />
                <span>
                  <strong>Force overwrite config (<code>force_config</code>)</strong>
                  <span class="checkbox-hint">Regenerate project cowork config files even if already present.</span>
                </span>
              </label>

              <label
                class="checkbox-row warn"
                title="Warning: trust_in_codex backs up and edits your global ~/.codex/config.toml to mark this project path as trusted."
              >
                <input type="checkbox" name="trust_in_codex" ${formValues.trust_in_codex ? "checked" : ""} ${submitting ? "disabled" : ""} />
                <span>
                  <strong>Trust project in Codex (<code>trust_in_codex</code>)</strong>
                  <span class="checkbox-hint">
                    Caution: creates a backup and edits global <code>~/.codex/config.toml</code>. Leave unchecked unless needed.
                  </span>
                </span>
              </label>
            </form>

            ${
              lastAttachResult
                ? `
              <div class="form-field">
                <label>
                  Attach Script Output
                  <span class="pill ${lastAttachResult.ok ? "pill-passed" : "pill-failed"}" style="margin-left:6px;">
                    exit ${escapeHtml(lastAttachResult.returncode)}
                  </span>
                </label>
                <div class="modal-output">${escapeHtml(
                  [
                    lastAttachResult.stdout ? `[stdout]\n${lastAttachResult.stdout}` : "",
                    lastAttachResult.stderr ? `[stderr]\n${lastAttachResult.stderr}` : "",
                  ]
                    .filter(Boolean)
                    .join("\n\n") || "(no output)"
                )}</div>
              </div>
            `
                : ""
            }
          `
              : `
            <form id="select-project-form" style="display:flex;flex-direction:column;gap:11px;">
              <div class="form-field">
                <label for="select-path-input">Existing Local Directory Path</label>
                <input
                  id="select-path-input"
                  class="input mono"
                  name="project_path"
                  type="text"
                  required
                  placeholder="D:\\path\\to\\existing-repo"
                  value="${escapeHtml(formValues.select_path)}"
                  ${submitting ? "disabled" : ""}
                />
              </div>
              ${
                recentProjects.length
                  ? `
                <div class="form-field">
                  <label>Recent Projects</label>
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
                          ${p.attached ? '<span class="pill pill-passed">attached</span>' : '<span class="pill pill-muted">raw</span>'}
                          ${p.has_git ? '<span class="pill pill-info">git</span>' : ""}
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
          <button type="button" class="btn" data-action="close-modal">Close</button>
          <button
            type="submit"
            form="${activeMode === "attach" ? "attach-project-form" : "select-project-form"}"
            class="btn btn-primary"
            ${submitting ? "disabled" : ""}
          >
            ${
              submitting
                ? '<span class="spin">&#9696;</span> Running...'
                : activeMode === "attach"
                  ? "Attach Project"
                  : "Select Project"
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
            lastError = "Please enter an absolute project directory path.";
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
              lastError = `Attach script exited with code ${result.data.returncode}. Review output below.`;
            }
          } catch (err) {
            lastError = err.detail || err.message || "Attach request failed";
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
            lastError = "Please enter a valid directory path.";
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
            lastError = err.detail || err.message || "Failed to select project";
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
        ? "Connected"
        : connStatus === "reconnecting"
          ? "Reconnecting"
          : connStatus === "connecting"
            ? "Connecting"
            : "Offline";

    const routeTooltip = [
      feRoute
        ? `Operator-Frontend: ${feRoute.transport} / ${feRoute.model} (${feRoute.reason || "ok"})`
        : "Operator-Frontend: pending",
      desRoute
        ? `Designer: ${desRoute.transport} / ${desRoute.model} (${desRoute.reason || "ok"})`
        : "Designer: pending",
    ].join("\n");

    const quotaRefreshTitle = quota && quota.checked_at
      ? `Refresh Antigravity quota (agy usage)\nLast checked: ${quota.checked_at} (${quota.cached ? "cached" : "live"})`
      : "Click to run zero-token `agy usage` quota refresh";

    const projectOptions = [];
    if (!activeProject) {
      projectOptions.push('<option value="" selected>— No active project —</option>');
    }
    const seen = new Set();
    for (const p of projects) {
      seen.add(p.path);
      const flags = [p.attached ? "cowork" : "raw", p.has_git ? "git" : ""].filter(Boolean).join(",");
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
        <div class="brand" title="dev-cowork Local Web Control Plane">
          <span class="brand-mark" aria-hidden="true">dc</span>
          <span>dev-cowork</span>
        </div>
        <span class="pill ${connPillClass}" title="Global SSE stream (/api/events)">
          <span class="dot ${connStatus === "connected" ? "dot-pulse" : ""}"></span>
          ${escapeHtml(connLabel)}
        </span>
      </div>

      <span class="topbar-divider" aria-hidden="true"></span>

      <div class="topbar-group">
        <label class="control-label" for="topbar-project-select">Project</label>
        <select
          id="topbar-project-select"
          class="select project-select"
          title="${escapeHtml(activeProject || "Select an active cowork project")}"
        >
          ${projectOptions.join("")}
        </select>
        <button type="button" class="btn btn-sm" id="btn-open-attach" title="Attach or select a local project directory">
          + Attach / Open
        </button>
      </div>

      <span class="topbar-divider" aria-hidden="true"></span>

      <div class="topbar-group" title="Active Leader host persisted in .cowork/STATE.json">
        <span class="control-label">Leader</span>
        <div class="segmented" role="group" aria-label="Active Leader">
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
        <label class="control-label" for="topbar-transport-select">Claude</label>
        <select
          id="topbar-transport-select"
          class="select mono"
          style="padding:4px 8px;font-size:11.5px;"
          title="Claude transport policy (auto | agy | claude-review)"
          ${!hasProject || s.patchingConfig ? "disabled" : ""}
        >
          <option value="auto" ${claudeTransport === "auto" ? "selected" : ""}>auto</option>
          <option value="agy" ${claudeTransport === "agy" ? "selected" : ""}>agy</option>
          <option value="claude-review" ${claudeTransport === "claude-review" ? "selected" : ""}>claude-review</option>
        </select>

        <label
          class="toggle-wrap"
          title="When Claude 5h/weekly quota is 0%, fall back operator_frontend to gemini-4-neon-high instead of claude-review"
        >
          <input
            type="checkbox"
            id="topbar-fallback-neon"
            ${fallbackNeon ? "checked" : ""}
            ${!hasProject || s.patchingConfig ? "disabled" : ""}
          />
          <span class="toggle-track" aria-hidden="true"></span>
          <span>Neon fallback</span>
        </label>
      </div>

      <div class="topbar-right">
        <div class="quota-cluster">
          <div class="quota-pool" title="${escapeHtml(buildQuotaTooltip("Gemini", gemini))}">
            <div class="quota-pool-head">
              <span class="quota-pool-name">Gemini</span>
              <span class="quota-pool-val">${formatPct(gemini && gemini["5h_pct"])} / ${formatPct(gemini && gemini["weekly_pct"])}</span>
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
              <span class="quota-pool-val">${formatPct(claudeGpt && claudeGpt["5h_pct"])} / ${formatPct(claudeGpt && claudeGpt["weekly_pct"])}</span>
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
            <span>Quota</span>
          </button>
        </div>

        ${
          feRoute
            ? `
          <span
            class="pill ${anyFallback ? "pill-fallback" : "pill-info"}"
            title="${escapeHtml(routeTooltip)}"
          >
            ${anyFallback ? "&#9888; Fallback:" : "Route:"}
            <span class="mono">${escapeHtml(feRoute.model)}</span>
          </span>
        `
            : ""
        }

        <button
          type="button"
          class="btn btn-icon"
          id="btn-toggle-theme"
          title="Switch to ${s.theme === "dark" ? "Light" : "Dark"} mode"
          aria-label="Toggle color theme"
        >
          ${s.theme === "dark" ? "&#9728;" : "&#9790;"}
        </button>
      </div>
    `;

    // Wire events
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
