import { api, createGlobalEventClient } from "./api.js";
import { escapeHtml } from "./markdown.js";
import { createChatView } from "./components/chat.js";
import { createPipeline } from "./components/pipeline.js";
import { createTerminal } from "./components/terminal.js";
import { createTopbar } from "./components/topbar.js";
import { createTriage } from "./components/triage.js";
import { createWorkbench } from "./components/workbench.js";

const THEME_STORAGE_KEY = "dev-cowork-theme";

const CONFIG_FIELD_LABELS = {
  active_leader: "统筹主机",
  claude_transport: "Claude 通道策略",
  frontend_fallback_neon: "Neon 前端兜底开关",
  stage_models: "分阶段模型与思考强度",
  reset_stage_models: "恢复默认阶段模型",
  stage_status: "阶段状态",
};

const ROLE_TOAST_LABELS = {
  leader: "Leader 统筹",
  designer: "Designer 架构规划",
  operator_frontend: "Operator 前端编码",
  operator_backend: "Operator 后端编码",
  writer: "Writer 文档写作",
  reviewer_dual: "Reviewer 独立双审",
  reviewer_claude: "Reviewer 单审 (Claude)",
  reviewer_gpt: "Reviewer 单审 (GPT)",
};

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

// ─── 中央状态 Store ──────────────────────────────────────────────────────────

const store = {
  theme: loadInitialTheme(),
  viewMode: "chat", // 默认首屏为桌面 Agent 对话视图："chat" | "pipeline"
  sseStatus: "connecting",
  health: null,
  activeProject: null,
  projects: [],
  coworkState: null,
  routing: null,
  modelsMeta: null,
  leaderPromptPreview: "",
  quota: null,
  artifacts: [],
  gitStatus: null,
  reviewTags: null,
  jobs: [],
  selectedJobId: null,
  chats: [],
  activeChatId: null,
  activeChatDetail: null,
  activeTab: "workbench", // "workbench" | "triage"
  refreshingQuota: false,
  refreshingGit: false,
  patchingConfig: false,
};

// ─── DOM 挂载点 ──────────────────────────────────────────────────────────────

const appRootEl = document.getElementById("app");
const topbarEl = document.getElementById("topbar");
const viewChatEl = document.getElementById("view-chat");
const viewPipelineEl = document.getElementById("view-pipeline");
const quickstartEl = document.getElementById("quickstart-section");
const pipelineEl = document.getElementById("pipeline-section");
const workbenchEl = document.getElementById("workbench-pane");
const triageEl = document.getElementById("triage-pane");
const terminalEl = document.getElementById("terminal-pane");
const statusbarEl = document.getElementById("statusbar");
const datalistsEl = document.getElementById("model-datalists");
const modalRootEl = document.getElementById("modal-root");
const toastRootEl = document.getElementById("toast-root");
const tabBadgeArtifacts = document.getElementById("tab-badge-artifacts");
const tabBadgeTriage = document.getElementById("tab-badge-triage");

// ─── Toast 与 Modal 工具 ─────────────────────────────────────────────────────

function toast(title, type = "info", detail = "") {
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.innerHTML = `
    <div>
      <div class="toast-title">${escapeHtml(title)}</div>
      ${detail ? `<div class="toast-detail">${escapeHtml(detail)}</div>` : ""}
    </div>
    <button type="button" class="btn btn-ghost btn-xs" aria-label="关闭通知">&#10005;</button>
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

// ─── 模型预设 <datalist> 生成 ────────────────────────────────────────────────

function renderModelDatalists() {
  const presets = (store.modelsMeta && store.modelsMeta.presets) || {};
  const codex = presets.codex_gpt || [];
  const claude = [...(presets.antigravity_claude || []), ...(presets.claude_cli || [])];
  const gemini = presets.antigravity_gemini || [];
  const all = Array.from(new Set([...codex, ...claude, ...gemini]));

  const buildList = (id, items) =>
    `<datalist id="${id}">${Array.from(new Set(items))
      .map((m) => `<option value="${escapeHtml(m)}"></option>`)
      .join("")}</datalist>`;

  datalistsEl.innerHTML = [
    buildList("datalist-all-models", all),
    buildList("datalist-codex-gpt", [...codex, ...all]),
    buildList("datalist-claude", [...claude, ...all]),
    buildList("datalist-gemini", [...gemini, ...all]),
  ].join("");
}

// ─── 视图渲染协调 ────────────────────────────────────────────────────────────

let topbarComp;
let chatComp;
let pipelineComp;
let workbenchComp;
let triageComp;
let terminalComp;

function applyViewMode(mode) {
  store.viewMode = mode === "pipeline" ? "pipeline" : "chat";
  const isChat = store.viewMode === "chat";
  appRootEl.classList.toggle("mode-chat", isChat);
  viewChatEl.classList.toggle("hidden", !isChat);
  viewPipelineEl.classList.toggle("hidden", isChat);
  topbarComp.render();
  if (isChat) {
    chatComp.render();
  } else {
    pipelineComp.render();
    terminalComp.render();
    triageComp.render();
    if (!workbenchComp.isDirty()) workbenchComp.render();
  }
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
              title="${escapeHtml(found ? `${name}：${bins[name]}` : `${name}：未在 PATH 中检测到`)}"
            >${escapeHtml(name)}：${found ? "就绪" : "未检测到"}</span>
          `;
        })
        .join("")}
    </div>
    <div class="statusbar-group">
      <span><span class="kbd">Ctrl+S</span> 保存产物</span>
      <span><span class="kbd">Esc</span> 关闭弹窗</span>
      <a href="/api/openapi.json" target="_blank" rel="noopener noreferrer" class="mono">OpenAPI 3.1 契约</a>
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
  renderTabBadges();
  renderStatusbar();
  topbarComp.render();
  chatComp.render({ includeDrawer: includeWorkbench });
  pipelineComp.render();
  triageComp.render();
  terminalComp.render();
  if (includeWorkbench && (!workbenchComp.isDirty() || store.activeTab !== "workbench")) {
    workbenchComp.render();
  }
}

// ─── 数据加载与业务动作 ──────────────────────────────────────────────────────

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

function upsertChatSummary(summary) {
  if (!summary || !summary.chat_id) return;
  const idx = store.chats.findIndex((c) => c.chat_id === summary.chat_id);
  if (idx >= 0) {
    store.chats[idx] = { ...store.chats[idx], ...summary };
  } else {
    store.chats.unshift(summary);
  }
  store.chats.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
}

async function loadProjectScopedData({ notifyWorkbench = true } = {}) {
  if (!store.activeProject) {
    store.coworkState = null;
    store.artifacts = [];
    store.gitStatus = null;
    store.reviewTags = null;
    store.jobs = [];
    store.selectedJobId = null;
    store.chats = [];
    store.activeChatId = null;
    store.activeChatDetail = null;
    renderAll({ includeWorkbench: true });
    return;
  }

  const results = await Promise.allSettled([
    api.getState(),
    api.getModels(),
    api.listArtifacts(),
    api.getGitStatus(),
    api.getReviewTags(),
    api.listJobs(),
    api.listChats(),
  ]);

  const [stateRes, modelsRes, artRes, gitRes, revRes, jobsRes, chatsRes] = results;

  if (stateRes.status === "fulfilled") {
    store.coworkState = stateRes.value;
    store.routing = stateRes.value.routing || store.routing;
    if (stateRes.value.leader_prompt_preview) {
      store.leaderPromptPreview = stateRes.value.leader_prompt_preview;
    }
  } else if (stateRes.reason && stateRes.reason.status === 409) {
    store.activeProject = null;
    renderAll({ includeWorkbench: true });
    return;
  }

  if (modelsRes.status === "fulfilled") {
    store.modelsMeta = modelsRes.value;
    if (modelsRes.value.leader_prompt_preview) {
      store.leaderPromptPreview = modelsRes.value.leader_prompt_preview;
    }
    renderModelDatalists();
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
  if (chatsRes.status === "fulfilled") {
    store.chats = chatsRes.value.chats || [];
    if (store.activeChatId && !store.chats.some((c) => c.chat_id === store.activeChatId)) {
      store.activeChatId = null;
      store.activeChatDetail = null;
    }
    if (!store.activeChatId && store.chats.length > 0) {
      store.activeChatId = store.chats[0].chat_id;
    }
    if (store.activeChatId) {
      try {
        store.activeChatDetail = await api.getChat(store.activeChatId);
      } catch (_) {
        store.activeChatDetail = null;
      }
    }
  }

  renderAll({ includeWorkbench: false });
  if (notifyWorkbench) {
    workbenchComp.onProjectChanged();
    chatComp.onProjectChanged();
  } else if (!workbenchComp.isDirty()) {
    workbenchComp.render();
  }
}

const actions = {
  setViewMode(mode) {
    applyViewMode(mode);
  },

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
      store.activeChatId = null;
      store.activeChatDetail = null;
      toast("已切换活动项目", "success", res.project ? res.project.name : res.active_project);
      await loadProjectScopedData({ notifyWorkbench: true });
    } catch (err) {
      toast("切换项目失败", "error", err.detail || err.message);
      throw err;
    }
  },

  async attachProject(params) {
    const result = await api.attachProject(params);
    if (result.data && result.data.ok) {
      toast("项目挂载成功", "success", result.data.project_path);
      const projList = await api.listProjects();
      store.projects = projList.projects || [];
      store.activeProject = projList.active_project;
      store.activeChatId = null;
      store.activeChatDetail = null;
      if (result.data.state) {
        store.coworkState = result.data.state;
      }
      await loadProjectScopedData({ notifyWorkbench: true });
    } else {
      toast(
        "挂载脚本执行失败",
        "error",
        `退出码：${result.data ? result.data.returncode : "未知"}`
      );
    }
    return result;
  },

  async patchConfig(patch) {
    if (!store.activeProject) return;
    store.patchingConfig = true;
    topbarComp.render();
    try {
      const updated = await api.updateConfig(patch);
      store.coworkState = updated.state || updated;
      store.routing = updated.routing || store.routing;
      if (updated.leader_prompt_preview) {
        store.leaderPromptPreview = updated.leader_prompt_preview;
      }
      const changedText = Object.keys(patch)
        .map((k) => CONFIG_FIELD_LABELS[k] || k)
        .join("、");
      toast("配置已保存", "success", changedText);
      return updated;
    } catch (err) {
      toast("配置更新失败", "error", err.detail || err.message);
      throw err;
    } finally {
      store.patchingConfig = false;
      topbarComp.render();
      pipelineComp.render();
      chatComp.render({ includeDrawer: false });
    }
  },

  async refreshQuota(refresh = true, { silent = false } = {}) {
    if (store.refreshingQuota) return store.quota;
    store.refreshingQuota = true;
    topbarComp.render();
    try {
      const q = await api.getQuota(refresh);
      store.quota = q;
      store.routing = q.routing || store.routing;
      if (refresh && !silent) {
        toast(
          q.available ? "额度已实时刷新" : "暂无法获取额度",
          q.available ? "success" : "warning",
          q.error || (q.checked_at ? `更新时间：${q.checked_at}` : "")
        );
      }
      return q;
    } catch (err) {
      if (!silent) {
        toast("额度刷新失败", "error", err.detail || err.message);
      }
      return null;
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
      if (st.leader_prompt_preview) {
        store.leaderPromptPreview = st.leader_prompt_preview;
      }
      topbarComp.render();
      pipelineComp.render();
      chatComp.render({ includeDrawer: false });
    } catch (_) {}
  },

  async refreshArtifacts() {
    if (!store.activeProject) return;
    try {
      const res = await api.listArtifacts();
      store.artifacts = res.artifacts || [];
      renderTabBadges();
      pipelineComp.render();
      chatComp.render({ includeDrawer: true });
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
        toast("获取 Git 状态失败", "error", err.detail || err.message);
      }
    } finally {
      store.refreshingGit = false;
      if (!workbenchComp.isDirty()) workbenchComp.render();
      chatComp.render({ includeDrawer: true });
    }
  },

  async refreshReviewTags() {
    if (!store.activeProject) return;
    try {
      store.reviewTags = await api.getReviewTags();
      renderTabBadges();
      pipelineComp.render();
      triageComp.render();
      chatComp.render({ includeDrawer: true });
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
      `已派发任务 · ${ROLE_TOAST_LABELS[summary.role] || summary.role}`,
      "success",
      `${summary.transport} · ${summary.model}（${summary.job_id}）`
    );
    pipelineComp.render();
    terminalComp.render();
    return summary;
  },

  async cancelJob(jobId) {
    try {
      const summary = await api.cancelJob(jobId);
      upsertJobInStore(summary);
      toast("已发送取消任务指令", "warning", jobId);
      terminalComp.render();
      pipelineComp.render();
      if (store.activeChatId) {
        await actions.loadChat(store.activeChatId, { silent: true });
      }
    } catch (err) {
      toast("取消任务失败", "error", err.detail || err.message);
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

  // ─── Multi-Session Chat Actions ──────────────────────────────────────────

  async createChat(payload = {}) {
    const detail = await api.createChat(payload);
    store.activeChatId = detail.chat_id;
    store.activeChatDetail = detail;
    upsertChatSummary({
      chat_id: detail.chat_id,
      title: detail.title,
      role: detail.role,
      created_at: detail.created_at,
      updated_at: detail.updated_at,
      message_count: (detail.messages || []).length,
      thread_id: detail.thread_id,
      last_message_preview: "",
      active_job_id: detail.active_job_id,
    });
    chatComp.render({ includeDrawer: false });
    return detail;
  },

  async loadChat(chatId, { silent = false } = {}) {
    if (!chatId || !store.activeProject) return null;
    try {
      const detail = await api.getChat(chatId);
      store.activeChatId = detail.chat_id;
      store.activeChatDetail = detail;
      chatComp.render({ includeDrawer: false });
      return detail;
    } catch (err) {
      if (!silent) {
        toast("加载对话失败", "error", err.detail || err.message);
      }
      return null;
    }
  },

  async renameChat(chatId, title) {
    try {
      const detail = await api.updateChat(chatId, { title });
      upsertChatSummary({
        chat_id: detail.chat_id,
        title: detail.title,
        role: detail.role,
        updated_at: detail.updated_at,
      });
      if (store.activeChatId === chatId) {
        store.activeChatDetail = detail;
      }
      chatComp.render({ includeDrawer: false });
      toast("已重命名对话", "success", title);
    } catch (err) {
      toast("重命名失败", "error", err.detail || err.message);
    }
  },

  async deleteChat(chatId) {
    try {
      await api.deleteChat(chatId);
      store.chats = store.chats.filter((c) => c.chat_id !== chatId);
      if (store.activeChatId === chatId) {
        store.activeChatId = store.chats[0] ? store.chats[0].chat_id : null;
        store.activeChatDetail = store.activeChatId
          ? await api.getChat(store.activeChatId).catch(() => null)
          : null;
      }
      chatComp.render({ includeDrawer: false });
      toast("已删除对话", "success");
    } catch (err) {
      toast("删除对话失败", "error", err.detail || err.message);
    }
  },

  async sendChatMessage(chatId, payload) {
    const res = await api.sendChatMessage(chatId, payload);
    if (res.job) {
      upsertJobInStore(res.job);
      store.selectedJobId = res.job.job_id;
    }
    if (store.activeChatId === chatId) {
      await actions.loadChat(chatId, { silent: true });
    }
    try {
      const listRes = await api.listChats();
      store.chats = listRes.chats || store.chats;
    } catch (_) {}
    chatComp.render({ includeDrawer: false });
    pipelineComp.render();
    terminalComp.render();
    return res;
  },

  switchTab(tab) {
    setActiveTab(tab);
  },

  openArtifactInWorkbench(name) {
    if (store.viewMode === "chat") {
      chatComp.openDrawerArtifact(name);
    } else {
      setActiveTab("workbench");
      workbenchComp.openArtifact(name);
    }
  },
};

const ctx = {
  getState: () => store,
  actions,
  openModal,
  closeModal,
  toast,
};

// ─── 初始化子组件 ────────────────────────────────────────────────────────────

topbarComp = createTopbar(topbarEl, ctx);
chatComp = createChatView(viewChatEl, ctx);
pipelineComp = createPipeline(pipelineEl, ctx, quickstartEl);
workbenchComp = createWorkbench(workbenchEl, ctx);
triageComp = createTriage(triageEl, ctx);
terminalComp = createTerminal(terminalEl, ctx);

// 流水线工作区标签切换
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    setActiveTab(btn.dataset.tab || "workbench");
  });
});

// 全局快捷键
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalOpen) {
    e.preventDefault();
    closeModal();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (!modalOpen) {
      if (store.viewMode === "chat") {
        if (chatComp.saveDrawerIfActive()) e.preventDefault();
      } else if (store.activeTab === "workbench") {
        e.preventDefault();
        workbenchComp.saveIfActive();
      }
    }
  }
});

// ─── 全局 SSE 同步通道 (/api/events) ─────────────────────────────────────────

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
          chatComp.render({ includeDrawer: false });
        }
        break;
      }
      case "project_changed": {
        store.activeProject = payload.active_project || null;
        store.coworkState = payload.state || null;
        store.routing = payload.routing || store.routing;
        store.selectedJobId = null;
        store.activeChatId = null;
        store.activeChatDetail = null;
        try {
          const list = await api.listProjects();
          store.projects = list.projects || [];
        } catch (_) {}
        await loadProjectScopedData({ notifyWorkbench: true });
        break;
      }
      case "state_updated": {
        store.coworkState = payload.state || payload;
        store.routing = payload.routing || store.routing;
        if (payload.leader_prompt_preview) {
          store.leaderPromptPreview = payload.leader_prompt_preview;
        }
        topbarComp.render();
        pipelineComp.render();
        chatComp.render({ includeDrawer: false });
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
          chatComp.onExternalArtifactUpdated(payload.name);
          if (payload.name === "05_REVIEW_REPORT.md") {
            await actions.refreshReviewTags();
          }
          if (payload.name === "STATE.json") {
            await actions.refreshState();
          }
        }
        break;
      }
      case "chat_updated": {
        if (!payload) break;
        if (payload.action === "deleted") {
          store.chats = store.chats.filter((c) => c.chat_id !== payload.chat_id);
          if (store.activeChatId === payload.chat_id) {
            store.activeChatId = store.chats[0] ? store.chats[0].chat_id : null;
            store.activeChatDetail = store.activeChatId
              ? await api.getChat(store.activeChatId).catch(() => null)
              : null;
          }
          chatComp.render({ includeDrawer: false });
        } else {
          if (payload.chat) {
            upsertChatSummary(payload.chat);
          }
          if (payload.chat_id && payload.chat_id === store.activeChatId) {
            await actions.loadChat(payload.chat_id, { silent: true });
          } else {
            chatComp.render({ includeDrawer: false });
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
          payload && payload.chat_id && payload.chat_id === store.activeChatId
            ? actions.loadChat(payload.chat_id, { silent: true })
            : Promise.resolve(),
        ]);
        break;
      }
      default:
        break;
    }
  },
});

// ─── 启动初始化 ──────────────────────────────────────────────────────────────

async function bootstrap() {
  applyTheme(store.theme);
  applyViewMode("chat");

  const [healthRes, projRes, quotaRes, modelsRes] = await Promise.allSettled([
    api.getHealth(),
    api.listProjects(),
    api.getQuota(false),
    api.getModels(),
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
  if (modelsRes.status === "fulfilled") {
    store.modelsMeta = modelsRes.value;
    if (modelsRes.value.leader_prompt_preview) {
      store.leaderPromptPreview = modelsRes.value.leader_prompt_preview;
    }
    renderModelDatalists();
  }

  await loadProjectScopedData({ notifyWorkbench: true });
  globalSse.start();

  // 页面首次加载异步自动查询一次额度（agy usage 为纯账号元数据查询，零 LLM Token 消耗）
  void actions.refreshQuota(true, { silent: true });
}

window.addEventListener("beforeunload", () => {
  globalSse.stop();
  terminalComp.dispose();
  chatComp.dispose();
});

bootstrap();
