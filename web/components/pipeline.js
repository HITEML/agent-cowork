import { escapeHtml } from "../markdown.js";

const ROLE_META = {
  leader: {
    step: "1",
    label: "Leader",
    subtitle: "Plan · Orchestrate · Accept",
    claudeRouted: false,
    defaultPrompt:
      "Review .cowork/01_TASK_BRIEF.md and current repository state. Break down tasks, validate dependencies, and update .cowork/01_TASK_BRIEF.md with acceptance criteria.",
  },
  designer: {
    step: "2",
    label: "Designer",
    subtitle: "Architecture · UI/API Spec",
    claudeRouted: true,
    defaultPrompt:
      "Read .cowork/01_TASK_BRIEF.md and produce/update .cowork/02_DESIGN_SPEC.md and .cowork/API_CONTRACT.json with clear interfaces, visual layout, and edge cases.",
  },
  operator_frontend: {
    step: "3a",
    label: "Operator-Frontend",
    subtitle: "UI · Components · UX",
    claudeRouted: true,
    defaultPrompt:
      "Read .cowork/02_DESIGN_SPEC.md and .cowork/API_CONTRACT.json. Implement the frontend changes strictly within the frontend module scope and record verification notes in .cowork/03_IMPL_FRONTEND.md.",
  },
  operator_backend: {
    step: "3b",
    label: "Operator-Backend",
    subtitle: "API · Data · Unit Tests",
    claudeRouted: false,
    defaultPrompt:
      "Read .cowork/02_DESIGN_SPEC.md and .cowork/API_CONTRACT.json. Implement backend routes, business logic, and tests, then document results in .cowork/03_IMPL_BACKEND.md.",
  },
  writer: {
    step: "4",
    label: "Writer",
    subtitle: "Docs · Release Notes",
    claudeRouted: false,
    defaultPrompt:
      "Summarize implemented backend and frontend changes from .cowork/03_IMPL_BACKEND.md and .cowork/03_IMPL_FRONTEND.md into .cowork/04_DOCS_LOG.md and project README/changelog.",
  },
  reviewer_dual: {
    step: "5",
    label: "Reviewer (Dual)",
    subtitle: "Claude + GPT Independent Audit",
    claudeRouted: true,
    defaultPrompt:
      "Perform an independent dual-model code review against .cowork/01_TASK_BRIEF.md, .cowork/02_DESIGN_SPEC.md, and git diff. Record tagged findings ([FRONTEND]/[BACKEND]/[DOC]/[DESIGN]) in .cowork/05_REVIEW_REPORT.md.",
  },
  reviewer_claude: {
    step: "5a",
    label: "Reviewer (Claude)",
    subtitle: "Claude Independent Review",
    claudeRouted: true,
    defaultPrompt:
      "Run a focused Claude code review on UX, architecture, and security edge cases. Record tagged findings ([FRONTEND]/[BACKEND]/[DOC]/[DESIGN]) in .cowork/05_REVIEW_REPORT.md.",
  },
  reviewer_gpt: {
    step: "5b",
    label: "Reviewer (GPT)",
    subtitle: "GPT/Codex Independent Review",
    claudeRouted: false,
    defaultPrompt:
      "Run a focused GPT/Codex code review on correctness, concurrency, API contracts, and test coverage. Record tagged findings in .cowork/05_REVIEW_REPORT.md.",
  },
};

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
      reason: "Active Leader host from STATE.json",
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
      reason: "Codex backend execution track",
    };
  }
  if (role === "writer") {
    return {
      transport: "cowork-writer",
      model: "gemini-4-neon-high",
      fallback: false,
      reason: "Gemini documentation writer",
    };
  }
  if (role === "reviewer_dual") {
    const r = routing && routing.reviewer_claude;
    const claudeModel = (r && r.model) || "claude-opus-5-5-high";
    return {
      transport: r && r.fallback_used ? `${r.transport} + codex` : "dual (Claude + GPT)",
      model: `${claudeModel} + GPT`,
      fallback: Boolean(r && r.fallback_used),
      reason: (r && r.reason) || "Independent Claude + GPT dual review",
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
    reason: "GPT/Codex independent review",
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
    const modalTitle = options.title || `Dispatch ${meta.label} (${role})`;

    const html = `
      <div class="modal-dialog" role="document">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="role-step-num">${escapeHtml(meta.step)}</span>
            <h3 class="modal-title">${escapeHtml(modalTitle)}</h3>
          </div>
          <button type="button" class="btn btn-ghost btn-xs" data-action="close-modal" aria-label="Close">&#10005;</button>
        </div>
        <div class="modal-body">
          <div class="role-meta-row">
            <span class="chip">role: ${escapeHtml(role)}</span>
            <span class="chip ${routeInfo.fallback ? "chip-fallback" : ""}" title="${escapeHtml(routeInfo.reason)}">
              ${escapeHtml(routeInfo.transport)} · ${escapeHtml(routeInfo.model)}
            </span>
            ${
              reviewTagId
                ? `<span class="pill pill-warning mono">review_tag_id: ${escapeHtml(reviewTagId)}</span>`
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
              <label for="dispatch-prompt-textarea">Prompt Instructions</label>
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
                <label for="dispatch-model-input">Model Override (optional)</label>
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
                  <label for="dispatch-transport-select">Claude Transport Override</label>
                  <select id="dispatch-transport-select" name="claude_transport" class="select mono" ${submitting ? "disabled" : ""}>
                    <option value="" ${transportOverride === "" ? "selected" : ""}>(inherit: ${escapeHtml((s.coworkState && s.coworkState.claude_transport) || "auto")})</option>
                    <option value="auto" ${transportOverride === "auto" ? "selected" : ""}>auto</option>
                    <option value="agy" ${transportOverride === "agy" ? "selected" : ""}>agy</option>
                    <option value="claude-review" ${transportOverride === "claude-review" ? "selected" : ""}>claude-review</option>
                  </select>
                </div>
              `
                  : `
                <div class="form-field">
                  <label>Active Project</label>
                  <input class="input mono" type="text" readonly value="${escapeHtml(s.activeProject || "(none)")}" />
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
                  <strong>Allow Neon fallback for this job (<code>allow_neon_fallback</code>)</strong>
                  <span class="checkbox-hint">If Claude quota is depleted, route this frontend task to <code>gemini-4-neon-high</code>.</span>
                </span>
              </label>
            `
                : ""
            }
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn" data-action="close-modal">Cancel</button>
          <button type="submit" form="dispatch-role-form" class="btn btn-primary" ${submitting ? "disabled" : ""}>
            ${submitting ? '<span class="spin">&#9696;</span> Dispatching...' : "Run Job (202)"}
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
          errorMsg = "Prompt cannot be empty.";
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
          errorMsg = err.detail || err.message || "Failed to dispatch job";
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
          <span class="pill ${statusPillClass(stageStatus)}">
            <span class="dot ${stageStatus === "running" ? "dot-pulse" : ""}"></span>
            ${escapeHtml(stageStatus)}
          </span>
        </div>

        <div class="role-meta-row">
          <span
            class="chip ${route.fallback ? "chip-fallback" : ""}"
            title="${escapeHtml(`${route.transport} · ${route.model}${route.reason ? `\n${route.reason}` : ""}`)}"
          >
            ${route.fallback ? "&#9888; " : ""}${escapeHtml(route.model)}
          </span>
          <span class="chip" title="Effective transport">${escapeHtml(route.transport)}</span>
        </div>

        ${
          threadId
            ? `
          <div class="role-thread-row">
            <span class="role-thread-id" title="Active thread_id: ${escapeHtml(threadId)}">
              thread: ${escapeHtml(threadId)}
            </span>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-copy-thread="${escapeHtml(threadId)}"
              title="Copy thread_id"
            >Copy</button>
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
            ${runningJob ? "Run Another" : "&#9654; Run Step"}
          </button>
          ${
            runningJob
              ? `
            <button
              type="button"
              class="btn btn-sm"
              data-focus-job="${escapeHtml(runningJob.job_id)}"
              title="Focus running job in Terminal"
            >Logs</button>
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
              title="Run Claude reviewer only"
            >Claude only</button>
            <button
              type="button"
              class="btn btn-xs"
              style="flex:1;"
              data-run-role="reviewer_gpt"
              ${disabled ? "disabled" : ""}
              title="Run GPT/Codex reviewer only"
            >GPT only</button>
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
            <span>Five-Role (Six-Specialty) Execution Pipeline</span>
            <span class="pill ${runningCount > 0 ? "pill-running" : "pill-idle"}">
              <span class="dot ${runningCount > 0 ? "dot-pulse" : ""}"></span>
              ${runningCount > 0 ? `${runningCount} active job${runningCount > 1 ? "s" : ""}` : "Standby"}
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mono" style="font-size:11px;color:var(--text-muted);">
              ${s.activeProject ? escapeHtml(s.activeProject) : "Select or attach a project to enable dispatch"}
            </span>
            ${
              cowork.updated_at
                ? `<span class="chip" title="STATE.json updated_at">state: ${escapeHtml(cowork.schema_version || "1.0")}</span>`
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

          <div class="pipeline-fork" aria-label="Parallel Operator Track">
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
          ctx.toast("Copied thread_id", "success", tid);
        } catch (_) {
          ctx.toast("Copy failed", "warning", tid);
        }
      });
    });
  }

  return { render };
}
