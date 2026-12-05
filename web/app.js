import { api, createGlobalEventClient } from "./api.js";
import { escapeHtml } from "./markdown.js";
import { createPipeline } from "./components/pipeline.js";
import { createTerminal } from "./components/terminal.js";
import { createTopbar, openProjectModal } from "./components/topbar.js";
import { createTriage } from "./components/triage.js";
import { createWorkbench } from "./components/workbench.js";

const THEME_STORAGE_KEY = "dev-cowork-theme";

function loadInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch (_) {}
  return "dark";
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (_) {}
}

// ─── Central Store ───────────────────────────────────────────────────────────

const store = {
  theme: loadInitialTheme(),
  sseStatus: "connecting",
  health: null,
  activeProject: null,
  projects: [],
  coworkState: null,
  routing: null,
  quota: null,
  artifacts: [],
  gitStatus: null,
  reviewTags: null,
  jobs: [],
  selectedJobId: null,
  activeTab: "workbench", // "workbench" | "triage"
  refreshingQuota: false,
  refreshingGit: false,
  patchingConfig: false,
};

// ─── DOM Mount Points ────────────────────────────────────────────────────────

const topbarEl = document.getElementById("topbar");
const onboardingEl = document.getElementById("onboarding-banner");
const pipelineEl = document.getElementById("pipeline-section");
const workbenchEl = document.getElementById("workbench-pane");
const triageEl = document.getElementById("triage-pane");
const terminalEl = document.getElementById("terminal-pane");
const statusbarEl = document.getElementById("statusbar");
const modalRootEl = document.getElementById("modal-root");
const toastRootEl = document.getElementById("toast-root");
const tabBadgeArtifacts = document.getElementById("tab-badge-artifacts");
const tabBadgeTriage = document.getElementById("tab-badge-triage");

// ─── Toast & Modal Utilities ─────────────────────────────────────────────────

function toast(title, type = "info", detail = "") {
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.innerHTML = `
    <div>
      <div class="toast-title">${escapeHtml(title)}</div>
      ${detail ? `<div class="toast-detail">${escapeHtml(detail)}</div>` : ""}
    </div>
    <button type="button" class="btn btn-ghost btn-xs" aria-label="Dismiss">&#10005;</button>
  `;
  const remove = () => {
    if (el.parentNode) el.parentNode.removeChild(el);
  };
  el.querySelector("button")?.addEventListener("click", remove);
  toastRootEl.appendChild(el);
  window.setTimeout(remove, type === "error" ? 6500 : 4200);
}

let modalOpen = false;

function closeModal() {
  modalOpen = false;
  modalRootEl.classList.add("hidden");
  modalRootEl.setAttribute("aria-hidden", "true");
  modalRootEl.innerHTML = "";
}

function openModal(html, onBind) {
  modalOpen = true;
  modalRootEl.innerHTML = html;
  modalRootEl.classList.remove("hidden");
  modalRootEl.setAttribute("aria-hidden", "false");
  modalRootEl.querySelectorAll('[data-action="close-modal"]').forEach((btn) => {
    btn.addEventListener("click", closeModal);
  });
  if (typeof onBind === "function") {
    onBind(modalRootEl);
  }
}

modalRootEl.addEventListener("click", (e) => {
  if (e.target === modalRootEl) closeModal();
});

// ─── View Renderers ──────────────────────────────────────────────────────────

let topbarComp;
let pipelineComp;
let workbenchComp;
let triageComp;
let terminalComp;

function renderOnboarding() {
  if (store.activeProject) {
    onboardingEl.classList.add("hidden");
    onboardingEl.innerHTML = "";
    return;
  }
  onboardingEl.classList.remove("hidden");
  onboardingEl.innerHTML = `
    <div class="onboarding-copy">
      <h2>No Active Project Selected</h2>
      <p>
        Select an existing local repository or run <code>attach_cowork.ps1</code> to mount
        <code>.cowork/</code> workflows, live SSE agent runners, and review triage.
      </p>
    </div>
    <div class="onboarding-actions">
      <button type="button" class="btn btn-primary" id="btn-onboard-attach">+ Attach &amp; Mount Project</button>
      <button type="button" class="btn" id="btn-onboard-select">Select Existing Directory</button>
    </div>
  `;
  onboardingEl.querySelector("#btn-onboard-attach")?.addEventListener("click", () => {
    openProjectModal(ctx, "attach");
  });
  onboardingEl.querySelector("#btn-onboard-select")?.addEventListener("click", () => {
    openProjectModal(ctx, "select");
  });
}

function renderTabBadges() {
  const existingArtifacts = (store.artifacts || []).filter((a) => a.exists).length;
  const totalArtifacts = (store.artifacts || []).length || 8;
  if (tabBadgeArtifacts) {
    tabBadgeArtifacts.textContent = `${existingArtifacts}/${totalArtifacts}`;
  }
  if (tabBadgeTriage) {
    const openCount = ((store.reviewTags && store.reviewTags.items) || []).filter((it) => {
      const st = String(it.status || "OPEN").toUpperCase();
      return st !== "RESOLVED" && st !== "FIXED" && st !== "CLOSED";
    }).length;
    tabBadgeTriage.textContent = String(openCount);
  }
}

function renderStatusbar() {
  const h = store.health;
  const bins = (h && h.binaries) || {};
  const binNames = ["python", "codex", "agy", "claude"];

  statusbarEl.innerHTML = `
    <div class="statusbar-group">
      <span class="mono">dev-cowork ${escapeHtml((h && h.version) || "local")}</span>
      <span class="mono">${escapeHtml((h && h.host_binding) || "127.0.0.1:8765")}</span>
      ${binNames
        .map((name) => {
          const found = Boolean(bins[name]);
          return `
            <span
              class="pill ${found ? "pill-passed" : "pill-muted"} mono"
              title="${escapeHtml(found ? `${name}: ${bins[name]}` : `${name}: not found on PATH`)}"
            >${escapeHtml(name)}: ${found ? "ok" : "n/a"}</span>
          `;
        })
        .join("")}
    </div>
    <div class="statusbar-group">
      <span><span class="kbd">Ctrl+S</span> Save artifact</span>
      <span><span class="kbd">Esc</span> Close modal</span>
      <a href="/api/openapi.json" target="_blank" rel="noopener noreferrer" class="mono">OpenAPI 3.1</a>
    </div>
  `;
}

function setActiveTab(tab) {
  store.activeTab = tab === "triage" ? "triage" : "workbench";
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const isMatch = btn.dataset.tab === store.activeTab;
    btn.classList.toggle("active", isMatch);
    btn.setAttribute("aria-selected", String(isMatch));
  });
  workbenchEl.classList.toggle("hidden", store.activeTab !== "workbench");
  workbenchEl.classList.toggle("active", store.activeTab === "workbench");
  triageEl.classList.toggle("hidden", store.activeTab !== "triage");
  triageEl.classList.toggle("active", store.activeTab === "triage");
}

function renderAll({ includeWorkbench = true } = {}) {
  renderOnboarding();
  renderTabBadges();
  renderStatusbar();
  topbarComp.render();
  pipelineComp.render();
  triageComp.render();
  terminalComp.render();
  // Avoid clobbering active typing in workbench when an unrelated SSE event arrives.
  if (includeWorkbench && (!workbenchComp.isDirty() || store.activeTab !== "workbench")) {
    workbenchComp.render();
  }
}

// ─── Data Loading & Actions ──────────────────────────────────────────────────

function upsertJobInStore(job) {
  if (!job || !job.job_id) return;
  const idx = store.jobs.findIndex((j) => j.job_id === job.job_id);
  if (idx >= 0) {
    store.jobs[idx] = { ...store.jobs[idx], ...job };
  } else {
    store.jobs.unshift(job);
  }
  store.jobs.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  if (!store.selectedJobId) {
    store.selectedJobId = job.job_id;
  }
}

async function loadProjectScopedData({ notifyWorkbench = true } = {}) {
  if (!store.activeProject) {
    store.coworkState = null;
    store.artifacts = [];
    store.gitStatus = null;
    store.reviewTags = null;
    store.jobs = [];
    store.selectedJobId = null;
    renderAll({ includeWorkbench: true });
    return;
  }

  const results = await Promise.allSettled([
    api.getState(),
    api.listArtifacts(),
    api.getGitStatus(),
    api.getReviewTags(),
    api.listJobs(),
  ]);

  const [stateRes, artRes, gitRes, revRes, jobsRes] = results;

  if (stateRes.status === "fulfilled") {
    store.coworkState = stateRes.value;
    store.routing = stateRes.value.routing || store.routing;
  } else if (stateRes.reason && stateRes.reason.status === 409) {
    store.activeProject = null;
    renderAll({ includeWorkbench: true });
    return;
  }

  if (artRes.status === "fulfilled") {
    store.artifacts = artRes.value.artifacts || [];
  }
  if (gitRes.status === "fulfilled") {
    store.gitStatus = gitRes.value;
  }
  if (revRes.status === "fulfilled") {
    store.reviewTags = revRes.value;
  }
  if (jobsRes.status === "fulfilled") {
    store.jobs = jobsRes.value.jobs || [];
    if (!store.selectedJobId && store.jobs.length > 0) {
      store.selectedJobId = store.jobs[0].job_id;
    } else if (store.selectedJobId && !store.jobs.some((j) => j.job_id === store.selectedJobId)) {
      store.selectedJobId = store.jobs[0] ? store.jobs[0].job_id : null;
    }
  }

  renderAll({ includeWorkbench: false });
  if (notifyWorkbench) {
    workbenchComp.onProjectChanged();
  } else if (!workbenchComp.isDirty()) {
    workbenchComp.render();
  }
}

const actions = {
  toggleTheme() {
    store.theme = store.theme === "dark" ? "light" : "dark";
    applyTheme(store.theme);
    topbarComp.render();
  },

  async selectProject(projectPath) {
    try {
      const res = await api.selectProject(projectPath);
      store.activeProject = res.active_project;
      store.coworkState = res.state;
      store.routing = res.routing || store.routing;
      const projList = await api.listProjects();
      store.projects = projList.projects || [];
      store.selectedJobId = null;
      toast("Active project switched", "success", res.project ? res.project.name : res.active_project);
      await loadProjectScopedData({ notifyWorkbench: true });
    } catch (err) {
      toast("Failed to select project", "error", err.detail || err.message);
      throw err;
    }
  },

  async attachProject(params) {
    const result = await api.attachProject(params);
    if (result.data && result.data.ok) {
      toast("Project attached", "success", result.data.project_path);
      const projList = await api.listProjects();
      store.projects = projList.projects || [];
      store.activeProject = projList.active_project;
      if (result.data.state) {
        store.coworkState = result.data.state;
      }
      await loadProjectScopedData({ notifyWorkbench: true });
    } else {
      toast(
        "Attach script failed",
        "error",
        `Exit code ${result.data ? result.data.returncode : "unknown"}`
      );
    }
    return result;
  },

  async patchConfig(patch) {
    if (!store.activeProject) return;
    store.patchingConfig = true;
    topbarComp.render();
    try {
      const updated = await api.patchStateConfig(patch);
      store.coworkState = updated;
      store.routing = updated.routing || store.routing;
      toast("Configuration updated", "success", Object.keys(patch).join(", "));
    } catch (err) {
      toast("Config update failed", "error", err.detail || err.message);
    } finally {
      store.patchingConfig = false;
      topbarComp.render();
      pipelineComp.render();
    }
  },

  async refreshQuota(refresh = true) {
    store.refreshingQuota = true;
    topbarComp.render();
    try {
      const q = await api.getQuota(refresh);
      store.quota = q;
      store.routing = q.routing || store.routing;
      if (refresh) {
        toast(
          q.available ? "Quota refreshed" : "Quota unavailable",
          q.available ? "success" : "warning",
          q.error || (q.checked_at ? `Updated ${q.checked_at}` : "")
        );
      }
    } catch (err) {
      toast("Quota check failed", "error", err.detail || err.message);
    } finally {
      store.refreshingQuota = false;
      topbarComp.render();
      pipelineComp.render();
    }
  },

  async refreshState() {
    if (!store.activeProject) return;
    try {
      const st = await api.getState();
      store.coworkState = st;
      store.routing = st.routing || store.routing;
      topbarComp.render();
      pipelineComp.render();
    } catch (_) {}
  },

  async refreshArtifacts() {
    if (!store.activeProject) return;
    try {
      const res = await api.listArtifacts();
      store.artifacts = res.artifacts || [];
      renderTabBadges();
      if (!workbenchComp.isDirty()) {
        workbenchComp.render();
      }
    } catch (_) {}
  },

  async refreshGit() {
    if (!store.activeProject) return;
    store.refreshingGit = true;
    if (!workbenchComp.isDirty()) workbenchComp.render();
    try {
      store.gitStatus = await api.getGitStatus();
    } catch (err) {
      if (err.status !== 409) {
        toast("Git status failed", "error", err.detail || err.message);
      }
    } finally {
      store.refreshingGit = false;
      if (!workbenchComp.isDirty()) workbenchComp.render();
    }
  },

  async refreshReviewTags() {
    if (!store.activeProject) return;
    try {
      store.reviewTags = await api.getReviewTags();
      renderTabBadges();
      triageComp.render();
    } catch (_) {}
  },

  async refreshJobs() {
    try {
      const res = await api.listJobs();
      store.jobs = res.jobs || [];
      if (!store.selectedJobId && store.jobs.length > 0) {
        store.selectedJobId = store.jobs[0].job_id;
      }
      terminalComp.render();
      pipelineComp.render();
    } catch (_) {}
  },

  async runJob(payload) {
    const summary = await api.runJob(payload);
    upsertJobInStore(summary);
    store.selectedJobId = summary.job_id;
    toast(
      `Dispatched ${summary.role}`,
      "success",
      `${summary.transport} · ${summary.model} (${summary.job_id})`
    );
    pipelineComp.render();
    terminalComp.render();
    return summary;
  },

  async cancelJob(jobId) {
    try {
      const summary = await api.cancelJob(jobId);
      upsertJobInStore(summary);
      toast("Job cancellation requested", "warning", jobId);
      terminalComp.render();
      pipelineComp.render();
    } catch (err) {
      toast("Cancel job failed", "error", err.detail || err.message);
    }
  },

  selectJob(jobId) {
    store.selectedJobId = jobId;
    terminalComp.render();
  },

  upsertJob(summary) {
    upsertJobInStore(summary);
    pipelineComp.render();
  },

  openArtifactInWorkbench(name) {
    setActiveTab("workbench");
    workbenchComp.openArtifact(name);
  },
};

const ctx = {
  getState: () => store,
  actions,
  openModal,
  closeModal,
  toast,
};

// ─── Initialize Components ───────────────────────────────────────────────────

topbarComp = createTopbar(topbarEl, ctx);
pipelineComp = createPipeline(pipelineEl, ctx);
workbenchComp = createWorkbench(workbenchEl, ctx);
triageComp = createTriage(triageEl, ctx);
terminalComp = createTerminal(terminalEl, ctx);

// Tab switching
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    setActiveTab(btn.dataset.tab || "workbench");
  });
});

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalOpen) {
    e.preventDefault();
    closeModal();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (store.activeTab === "workbench" && !modalOpen) {
      e.preventDefault();
      workbenchComp.saveIfActive();
    }
  }
});

// ─── Global SSE Client (/api/events) ─────────────────────────────────────────

const globalSse = createGlobalEventClient({
  onConnectionChange(status) {
    store.sseStatus = status;
    topbarComp.render();
  },
  async onEvent(eventName, payload) {
    switch (eventName) {
      case "connected": {
        const nextProject = payload.active_project || null;
        if (payload.state && nextProject) {
          store.coworkState = payload.state;
        }
        if (nextProject !== store.activeProject) {
          store.activeProject = nextProject;
          await loadProjectScopedData({ notifyWorkbench: true });
        } else {
          topbarComp.render();
          pipelineComp.render();
        }
        break;
      }
      case "project_changed": {
        store.activeProject = payload.active_project || null;
        store.coworkState = payload.state || null;
        store.routing = payload.routing || store.routing;
        store.selectedJobId = null;
        try {
          const list = await api.listProjects();
          store.projects = list.projects || [];
        } catch (_) {}
        await loadProjectScopedData({ notifyWorkbench: true });
        break;
      }
      case "state_updated": {
        store.coworkState = payload;
        store.routing = payload.routing || store.routing;
        topbarComp.render();
        pipelineComp.render();
        break;
      }
      case "quota_updated": {
        store.quota = payload;
        store.routing = payload.routing || store.routing;
        topbarComp.render();
        pipelineComp.render();
        break;
      }
      case "artifact_updated": {
        await actions.refreshArtifacts();
        if (payload && payload.name) {
          workbenchComp.onExternalArtifactUpdated(payload.name);
          if (payload.name === "05_REVIEW_REPORT.md") {
            await actions.refreshReviewTags();
          }
          if (payload.name === "STATE.json") {
            await actions.refreshState();
          }
        }
        break;
      }
      case "job_started":
      case "job_updated": {
        upsertJobInStore(payload);
        pipelineComp.render();
        terminalComp.render();
        break;
      }
      case "job_finished": {
        upsertJobInStore(payload);
        pipelineComp.render();
        terminalComp.render();
        await Promise.allSettled([
          actions.refreshState(),
          actions.refreshGit(),
          actions.refreshArtifacts(),
          actions.refreshReviewTags(),
        ]);
        break;
      }
      default:
        break;
    }
  },
});

// ─── Bootstrap ───────────────────────────────────────────────────────────────

async function bootstrap() {
  applyTheme(store.theme);
  renderAll({ includeWorkbench: true });

  const [healthRes, projRes, quotaRes] = await Promise.allSettled([
    api.getHealth(),
    api.listProjects(),
    api.getQuota(false),
  ]);

  if (healthRes.status === "fulfilled") {
    store.health = healthRes.value;
  }
  if (projRes.status === "fulfilled") {
    store.activeProject = projRes.value.active_project || null;
    store.projects = projRes.value.projects || [];
  }
  if (quotaRes.status === "fulfilled") {
    store.quota = quotaRes.value;
    store.routing = quotaRes.value.routing || store.routing;
  }

  await loadProjectScopedData({ notifyWorkbench: true });
  globalSse.start();
}

window.addEventListener("beforeunload", () => {
  globalSse.stop();
  terminalComp.dispose();
});

bootstrap();
