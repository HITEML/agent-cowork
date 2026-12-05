import { api, openJobStream } from "../api.js";
import {
  bindCodeCopyButtons,
  escapeHtml,
  formatClockTime,
  formatRelativeTime,
  renderMarkdown,
} from "../markdown.js";
import {
  EFFORT_OPTIONS,
  getDatalistIdForRole,
  openLeaderPromptModal,
  openProjectModal,
  openStageModelsModal,
} from "./topbar.js";
import { createTriage } from "./triage.js";
import { createWorkbench } from "./workbench.js";

const CHAT_ROLES = [
  { value: "leader", label: "Leader 统筹" },
  { value: "designer", label: "Designer 架构规划" },
  { value: "operator_frontend", label: "Operator 前端编码" },
  { value: "operator_backend", label: "Operator 后端编码" },
  { value: "writer", label: "Writer 文档写作" },
  { value: "reviewer_dual", label: "Reviewer 独立双审" },
  { value: "reviewer_claude", label: "Reviewer 单审 (Claude)" },
  { value: "reviewer_gpt", label: "Reviewer 单审 (GPT)" },
];

const STARTER_CARDS = [
  {
    title: "拆解新功能并跑全流程",
    desc: "由 Leader 统筹梳理需求、制定 .cowork/01_TASK_BRIEF.md 并按策略 A 分阶段调度。",
    role: "leader",
    prompt: "请结合当前项目结构梳理新功能需求，先输出清晰的实施计划与 .cowork/01_TASK_BRIEF.md，并说明前后端分工建议。",
  },
  {
    title: "制定架构设计与接口契约",
    desc: "由 Designer 架构规划输出 .cowork/02_DESIGN_SPEC.md 与冻结 API_CONTRACT.json。",
    role: "designer",
    prompt: "请阅读项目现状与 .cowork/01_TASK_BRIEF.md，生成架构设计文档 .cowork/02_DESIGN_SPEC.md 与接口契约 .cowork/API_CONTRACT.json。",
  },
  {
    title: "Claude + GPT 独立双审",
    desc: "跨模型零上下文盲审当前 Git 变更，生成带标签的 05_REVIEW_REPORT.md 审查报告。",
    role: "reviewer_dual",
    prompt: "请对当前仓库改动执行 Claude + GPT 独立双审，按 [FRONTEND]/[BACKEND]/[DOC]/[DESIGN] 输出问题清单到 .cowork/05_REVIEW_REPORT.md。",
  },
  {
    title: "更新项目文档与变更日志",
    desc: "由 Writer 文档写作整理最新功能变更，更新 README 与 .cowork/04_DOCS_LOG.md。",
    role: "writer",
    prompt: "请汇总近期前后端实现变更，更新项目 README 使用说明与 .cowork/04_DOCS_LOG.md 交付日志。",
  },
];

function roleLabel(role) {
  const found = CHAT_ROLES.find((r) => r.value === role);
  return found ? found.label : role || "Leader 统筹";
}

function roleShortBadge(role) {
  switch (role) {
    case "leader": return "Leader";
    case "designer": return "架构";
    case "operator_frontend": return "前端";
    case "operator_backend": return "后端";
    case "writer": return "文档";
    case "reviewer_dual": return "双审";
    case "reviewer_claude": return "Claude审";
    case "reviewer_gpt": return "GPT审";
    default: return role || "Leader";
  }
}

function stageKeyForRole(role) {
  if (role === "reviewer_dual") return "reviewer_claude";
  return role || "leader";
}

function getStageModelsMap(state) {
  return (
    (state.coworkState && state.coworkState.stage_models) ||
    (state.modelsMeta && state.modelsMeta.stage_models) ||
    (state.modelsMeta && state.modelsMeta.default_stage_models) ||
    {}
  );
}

function msgStatusLabel(status) {
  switch (status) {
    case "running": return "执行中";
    case "completed": return "已完成";
    case "failed": return "执行失败";
    case "cancelled": return "已取消";
    default: return "";
  }
}

function msgStatusClass(status) {
  switch (status) {
    case "running": return "pill-running";
    case "completed": return "pill-passed";
    case "failed": return "pill-failed";
    case "cancelled": return "pill-cancelled";
    default: return "pill-idle";
  }
}

export function createChatView(container, ctx) {
  let sidebarCollapsed = false;
  let drawerOpen = false;
  let drawerTab = "workbench"; // "workbench" | "triage"
  let selectedRole = "leader";
  let sending = false;
  let cancelling = false;
  let lastRenderedChatId = null;

  // Per-job SSE log caches & open streams
  const jobLogsMap = new Map(); // jobId -> Array<JobLogEntry>
  const jobSeenSeqs = new Map(); // jobId -> Set<number>
  const activeJobStreams = new Map(); // jobId -> { close() }
  const openDetailsSet = new Set(); // jobId strings user explicitly expanded
  const injectedPreviewByMsgId = new Map(); // msgId -> injected_routing_preview
  let modelDebounceTimer = null;

  // 持久化三栏 DOM 骨架（确保输入与流式日志互不干扰）
  container.innerHTML = `
    <aside id="chat-sidebar" class="chat-sidebar" aria-label="历史会话列表">
      <div class="chat-sidebar-head">
        <button type="button" class="btn btn-primary btn-sm chat-new-btn" id="btn-chat-new">+ 新建对话</button>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-chat-collapse-sidebar" title="收起侧栏">&#171;</button>
      </div>
      <div id="chat-session-list" class="chat-session-list"></div>
      <div id="chat-sidebar-footer" class="chat-sidebar-footer"></div>
    </aside>

    <div id="chat-main" class="chat-main">
      <div id="chat-topbar" class="chat-topbar"></div>
      <div id="chat-messages-scroll" class="chat-messages-scroll">
        <div id="chat-column-inner" class="chat-column-inner"></div>
      </div>
      <div class="chat-composer-wrap">
        <div class="chat-composer-box">
          <textarea
            id="chat-composer-input"
            class="chat-composer-textarea"
            rows="1"
            placeholder="给 Leader 统筹发消息，Enter 发送，Shift+Enter 换行..."
          ></textarea>
          <div class="chat-composer-bar">
            <div id="chat-composer-left" class="chat-composer-left"></div>
            <div id="chat-composer-right" class="chat-composer-right"></div>
          </div>
        </div>
      </div>
    </div>

    <aside id="chat-drawer" class="chat-drawer collapsed" aria-label="产物与审查侧边抽屉">
      <div class="chat-drawer-head">
        <div class="segmented" role="tablist">
          <button type="button" class="segmented-btn active" data-drawer-tab="workbench">产物与 Git</button>
          <button type="button" class="segmented-btn" data-drawer-tab="triage">审查分流</button>
        </div>
        <button type="button" class="btn btn-ghost btn-xs" id="btn-close-drawer" aria-label="收起抽屉">&#10005;</button>
      </div>
      <div class="chat-drawer-body">
        <div id="chat-drawer-workbench" class="tab-pane active"></div>
        <div id="chat-drawer-triage" class="tab-pane hidden"></div>
      </div>
    </aside>
  `;

  const sidebarEl = container.querySelector("#chat-sidebar");
  const sessionListEl = container.querySelector("#chat-session-list");
  const sidebarFooterEl = container.querySelector("#chat-sidebar-footer");
  const chatTopbarEl = container.querySelector("#chat-topbar");
  const messagesScrollEl = container.querySelector("#chat-messages-scroll");
  const columnInnerEl = container.querySelector("#chat-column-inner");
  const composerInputEl = container.querySelector("#chat-composer-input");
  const composerLeftEl = container.querySelector("#chat-composer-left");
  const composerRightEl = container.querySelector("#chat-composer-right");
  const drawerEl = container.querySelector("#chat-drawer");
  const drawerWorkbenchEl = container.querySelector("#chat-drawer-workbench");
  const drawerTriageEl = container.querySelector("#chat-drawer-triage");

  const drawerWorkbenchComp = createWorkbench(drawerWorkbenchEl, ctx);
  const drawerTriageComp = createTriage(drawerTriageEl, ctx);

  // 委托复制代码块按钮
  bindCodeCopyButtons(columnInnerEl, () => {
    ctx.toast("已复制代码块", "success");
  });

  function closeAllStreams() {
    for (const ctrl of activeJobStreams.values()) {
      ctrl.close();
    }
    activeJobStreams.clear();
  }

  function appendLogLineToDom(jobId, entry) {
    const logContainer = columnInnerEl.querySelector(`[data-chat-job-logs="${CSS.escape(jobId)}"]`);
    if (!logContainer) return;
    const emptyNote = logContainer.querySelector(".chat-log-empty");
    if (emptyNote) emptyNote.remove();

    const row = document.createElement("div");
    const stream = entry.stream || "stdout";
    row.className = `log-line stream-${stream}`;

    const seqEl = document.createElement("span");
    seqEl.className = "log-seq";
    seqEl.textContent = String(entry.seq ?? "");

    const tsEl = document.createElement("span");
    tsEl.className = "log-ts";
    tsEl.textContent = formatClockTime(entry.ts);

    const textEl = document.createElement("span");
    textEl.className = "log-text";
    textEl.textContent = entry.text ?? "";

    row.appendChild(seqEl);
    row.appendChild(tsEl);
    row.appendChild(textEl);
    logContainer.appendChild(row);
    logContainer.scrollTop = logContainer.scrollHeight;

    // 同步更新摘要行数
    const countEl = columnInnerEl.querySelector(`[data-chat-job-count="${CSS.escape(jobId)}"]`);
    const list = jobLogsMap.get(jobId);
    if (countEl && list) {
      countEl.textContent = `${list.length} 行日志`;
    }
  }

  function ensureJobStream(jobId) {
    if (!jobId || activeJobStreams.has(jobId)) return;
    if (!jobLogsMap.has(jobId)) jobLogsMap.set(jobId, []);
    if (!jobSeenSeqs.has(jobId)) jobSeenSeqs.set(jobId, new Set());

    const existing = jobLogsMap.get(jobId);
    const sinceSeq = existing.length ? existing[existing.length - 1].seq || 0 : 0;

    const ctrl = openJobStream(
      jobId,
      {
        onLog(entry) {
          if (!entry) return;
          const seen = jobSeenSeqs.get(jobId);
          if (entry.seq !== undefined && seen && seen.has(entry.seq)) return;
          if (entry.seq !== undefined && seen) seen.add(entry.seq);
          jobLogsMap.get(jobId)?.push(entry);
          appendLogLineToDom(jobId, entry);
        },
        onDone() {
          activeJobStreams.delete(jobId);
          const s = ctx.getState();
          if (s.activeChatId) {
            ctx.actions.loadChat(s.activeChatId, { silent: true });
          }
        },
        onError() {
          // 保持容错，避免刷屏
        },
      },
      sinceSeq
    );
    activeJobStreams.set(jobId, ctrl);
  }

  function autoResizeComposer() {
    composerInputEl.style.height = "auto";
    const nextH = Math.min(180, Math.max(44, composerInputEl.scrollHeight));
    composerInputEl.style.height = `${nextH}px`;
  }

  function scrollMessagesToBottom() {
    messagesScrollEl.scrollTop = messagesScrollEl.scrollHeight;
  }

  function setDrawerState(open, tab = null) {
    drawerOpen = open;
    if (tab) drawerTab = tab;
    drawerEl.classList.toggle("collapsed", !drawerOpen);
    drawerEl.querySelectorAll("[data-drawer-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.drawerTab === drawerTab);
    });
    drawerWorkbenchEl.classList.toggle("hidden", drawerTab !== "workbench");
    drawerWorkbenchEl.classList.toggle("active", drawerTab === "workbench");
    drawerTriageEl.classList.toggle("hidden", drawerTab !== "triage");
    drawerTriageEl.classList.toggle("active", drawerTab === "triage");

    if (drawerOpen) {
      if (drawerTab === "workbench") drawerWorkbenchComp.render();
      if (drawerTab === "triage") drawerTriageComp.render();
    }
    renderChatTopbar();
  }

  function getRunningJobIdForActiveChat() {
    const s = ctx.getState();
    const detail = s.activeChatDetail;
    if (!detail) return null;
    if (detail.active_job_id) return detail.active_job_id;
    const msgs = detail.messages || [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].sender === "assistant" && msgs[i].status === "running" && msgs[i].job_id) {
        return msgs[i].job_id;
      }
    }
    return null;
  }

  async function handleSendMessage(overrideText = null, overrideRole = null) {
    const s = ctx.getState();
    if (!s.activeProject) {
      openProjectModal(ctx, "attach");
      return;
    }
    const content = String(overrideText !== null ? overrideText : composerInputEl.value).trim();
    if (!content || sending) return;

    const roleToUse = overrideRole || selectedRole || "leader";
    if (overrideRole) {
      selectedRole = overrideRole;
    }

    const stageKey = stageKeyForRole(roleToUse);
    const stageModels = getStageModelsMap(s);
    const stageCfg = stageModels[stageKey] || {};

    sending = true;
    renderComposerControls();

    try {
      let chatId = s.activeChatId;
      if (!chatId) {
        const created = await ctx.actions.createChat({
          title: content.slice(0, 28),
          role: roleToUse,
        });
        chatId = created.chat_id;
      }

      const payload = {
        content,
        role: roleToUse,
      };
      if (stageCfg.model) payload.model = stageCfg.model;
      if (stageCfg.effort) payload.effort = stageCfg.effort;

      if (overrideText === null) {
        composerInputEl.value = "";
        autoResizeComposer();
      }

      const res = await ctx.actions.sendChatMessage(chatId, payload);
      if (res && res.assistant_message && res.injected_routing_preview) {
        injectedPreviewByMsgId.set(res.assistant_message.id, res.injected_routing_preview);
      }
      if (res && res.job && res.job.job_id) {
        openDetailsSet.add(res.job.job_id);
        ensureJobStream(res.job.job_id);
      }
      scrollMessagesToBottom();
    } catch (err) {
      ctx.toast("发送消息失败", "error", err.detail || err.message);
    } finally {
      sending = false;
      renderComposerControls();
      composerInputEl.focus();
    }
  }

  function renderSidebar() {
    const s = ctx.getState();
    sidebarEl.classList.toggle("collapsed", sidebarCollapsed);

    const chats = s.chats || [];
    const newBtn = container.querySelector("#btn-chat-new");
    if (newBtn) newBtn.disabled = !s.activeProject;

    if (!s.activeProject) {
      sessionListEl.innerHTML =
        '<div class="empty-state" style="padding:18px 10px;"><span>请先挂载或选择一个项目以加载历史会话。</span></div>';
    } else if (chats.length === 0) {
      sessionListEl.innerHTML =
        '<div class="empty-state" style="padding:18px 10px;"><span>暂无历史对话，直接输入消息或点击上方“+ 新建对话”即可开始。</span></div>';
    } else {
      sessionListEl.innerHTML = chats
        .map((c) => {
          const active = c.chat_id === s.activeChatId;
          const isRunning = Boolean(c.active_job_id);
          return `
            <div class="chat-session-item ${active ? "active" : ""}" data-select-chat="${escapeHtml(c.chat_id)}" role="button" tabindex="0">
              <div class="chat-session-top">
                <span class="chat-session-title" title="${escapeHtml(c.title)}">
                  ${isRunning ? '<span class="dot dot-pulse" style="color:var(--status-running);margin-right:5px;"></span>' : ""}${escapeHtml(c.title || "未命名对话")}
                </span>
                <span class="chat-session-actions">
                  <button type="button" class="btn btn-ghost btn-xs" data-rename-chat="${escapeHtml(c.chat_id)}" title="重命名">&#9998;</button>
                  <button type="button" class="btn btn-ghost btn-xs" data-delete-chat="${escapeHtml(c.chat_id)}" title="删除">&#128465;</button>
                </span>
              </div>
              <div class="chat-session-meta">
                <span class="chip">${escapeHtml(roleShortBadge(c.role))}</span>
                <span>${escapeHtml(formatRelativeTime(c.updated_at))}</span>
              </div>
            </div>
          `;
        })
        .join("");

      sessionListEl.querySelectorAll("[data-select-chat]").forEach((el) => {
        el.addEventListener("click", (e) => {
          if (e.target.closest("[data-rename-chat]") || e.target.closest("[data-delete-chat]")) return;
          const cid = el.dataset.selectChat;
          if (cid && cid !== s.activeChatId) {
            ctx.actions.loadChat(cid);
          }
        });
      });

      sessionListEl.querySelectorAll("[data-rename-chat]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const cid = btn.dataset.renameChat;
          const cur = chats.find((c) => c.chat_id === cid);
          const nextTitle = window.prompt("请输入新的对话标题：", (cur && cur.title) || "");
          if (nextTitle && nextTitle.trim()) {
            await ctx.actions.renameChat(cid, nextTitle.trim());
          }
        });
      });

      sessionListEl.querySelectorAll("[data-delete-chat]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const cid = btn.dataset.deleteChat;
          const cur = chats.find((c) => c.chat_id === cid);
          if (window.confirm(`确定删除对话「${(cur && cur.title) || cid}」吗？此操作不可撤销。`)) {
            await ctx.actions.deleteChat(cid);
          }
        });
      });
    }

    // 底部产物快览状态点
    const arts = s.artifacts || [];
    const existingCount = arts.filter((a) => a.exists).length;
    const openReviews = ((s.reviewTags && s.reviewTags.items) || []).filter((it) => {
      const st = String(it.status || "OPEN").toUpperCase();
      return st !== "RESOLVED" && st !== "FIXED" && st !== "CLOSED";
    }).length;

    sidebarFooterEl.innerHTML = `
      <button type="button" class="btn btn-ghost btn-xs" id="btn-sidebar-open-artifacts" title="打开右侧产物与 Git 抽屉">
        <span class="artifact-dots-strip">
          ${arts
            .slice(0, 8)
            .map(
              (a) =>
                `<span class="artifact-dot ${a.exists ? "exists" : "missing"}" title="${escapeHtml(a.name)}"></span>`
            )
            .join("")}
        </span>
        <span class="mono">${existingCount}/${arts.length || 8}</span>
      </button>
      ${
        openReviews > 0
          ? `<button type="button" class="pill pill-warning" id="btn-sidebar-open-triage" title="查看待处理审查项">审查 ${openReviews}</button>`
          : '<span class="mono" style="font-size:10.5px;color:var(--text-muted);">.cowork/</span>'
      }
    `;

    sidebarFooterEl.querySelector("#btn-sidebar-open-artifacts")?.addEventListener("click", () => {
      setDrawerState(true, "workbench");
    });
    sidebarFooterEl.querySelector("#btn-sidebar-open-triage")?.addEventListener("click", () => {
      setDrawerState(true, "triage");
    });
  }

  function renderChatTopbar() {
    const s = ctx.getState();
    const detail = s.activeChatDetail;
    const stageModels = getStageModelsMap(s);
    const activeRole = selectedRole || (detail && detail.role) || "leader";
    const stageCfg = stageModels[stageKeyForRole(activeRole)] || {};

    chatTopbarEl.innerHTML = `
      <div class="chat-topbar-left">
        ${
          sidebarCollapsed
            ? '<button type="button" class="btn btn-ghost btn-xs" id="btn-chat-expand-sidebar" title="展开会话侧栏">&#187; 历史</button>'
            : ""
        }
        <span class="chat-active-title" title="${escapeHtml((detail && detail.title) || "新对话")}">
          ${escapeHtml((detail && detail.title) || "新对话")}
        </span>
        <span class="chip">${escapeHtml(roleLabel(activeRole))}</span>
        ${
          stageCfg.model
            ? `<span class="chip mono" title="当前角色生效模型与思考强度">${escapeHtml(stageCfg.model)} · ${escapeHtml(stageCfg.effort || "high")}</span>`
            : ""
        }
      </div>
      <div class="chat-topbar-right">
        <button
          type="button"
          class="strategy-pill-btn"
          id="btn-chat-strategy-preview"
          title="点击查看策略 A 自动注入给 Leader 的分阶段模型提示词"
        >
          &#10003; 策略 A 已启用（查看注入提示词）
        </button>
        <button
          type="button"
          class="btn btn-sm ${drawerOpen ? "btn-primary" : ""}"
          id="btn-chat-toggle-drawer"
          title="展开或收起右侧 .cowork/ 产物、Git Diff 与审查分流抽屉"
        >
          &#128194; 产物 / Diff
        </button>
      </div>
    `;

    chatTopbarEl.querySelector("#btn-chat-expand-sidebar")?.addEventListener("click", () => {
      sidebarCollapsed = false;
      renderSidebar();
      renderChatTopbar();
    });

    chatTopbarEl.querySelector("#btn-chat-strategy-preview")?.addEventListener("click", () => {
      openLeaderPromptModal(ctx);
    });

    chatTopbarEl.querySelector("#btn-chat-toggle-drawer")?.addEventListener("click", () => {
      setDrawerState(!drawerOpen);
    });
  }

  function renderJobLogsHtml(jobId, isRunning) {
    const list = jobLogsMap.get(jobId) || [];
    if (list.length === 0) {
      return `<div class="chat-log-empty" style="padding:8px 12px;color:var(--text-muted);">${isRunning ? "正在建立 SSE 日志流，等待输出..." : "展开以加载该任务的完整执行日志..."}</div>`;
    }
    return list
      .map(
        (entry) => `
        <div class="log-line stream-${escapeHtml(entry.stream || "stdout")}">
          <span class="log-seq">${escapeHtml(entry.seq ?? "")}</span>
          <span class="log-ts">${escapeHtml(formatClockTime(entry.ts))}</span>
          <span class="log-text">${escapeHtml(entry.text ?? "")}</span>
        </div>
      `
      )
      .join("");
  }

  function renderMessages() {
    const s = ctx.getState();
    const detail = s.activeChatDetail;
    const messages = (detail && detail.messages) || [];

    // 切换会话时关闭旧流并重置滚动
    if (s.activeChatId !== lastRenderedChatId) {
      closeAllStreams();
      lastRenderedChatId = s.activeChatId;
      if (detail && detail.role) {
        selectedRole = detail.role;
      }
    }

    if (!s.activeProject) {
      columnInnerEl.innerHTML = `
        <div class="chat-welcome">
          <div class="chat-welcome-logo" aria-hidden="true">dc</div>
          <h2>欢迎使用 dev-cowork 多 Agent 对话工作台</h2>
          <p>
            先挂载或选择一个本地项目目录（默认仅写入项目级 <code>.cowork/</code>，不污染全局环境），即可像桌面端 Agent 一样直接下达需求、自动分阶段调用多模型完成开发与双审。
          </p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;">
            <button type="button" class="btn btn-primary" id="btn-chat-onboard-attach">+ 一键挂载并接入项目</button>
            <button type="button" class="btn" id="btn-chat-onboard-select">选择已有目录</button>
          </div>
        </div>
      `;
      columnInnerEl.querySelector("#btn-chat-onboard-attach")?.addEventListener("click", () => {
        openProjectModal(ctx, "attach");
      });
      columnInnerEl.querySelector("#btn-chat-onboard-select")?.addEventListener("click", () => {
        openProjectModal(ctx, "select");
      });
      return;
    }

    if (messages.length === 0) {
      columnInnerEl.innerHTML = `
        <div class="chat-welcome">
          <div class="chat-welcome-logo" aria-hidden="true">dc</div>
          <h2>今天想一起完成什么功能？</h2>
          <p>
            当前项目：<code class="mono">${escapeHtml(s.activeProject)}</code>。直接向 <strong>Leader 统筹</strong> 描述需求，或点击下方任意快捷场景立即启动。
          </p>
          <div class="chat-starter-grid">
            ${STARTER_CARDS.map(
              (card, idx) => `
              <button type="button" class="chat-starter-card" data-starter-idx="${idx}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                  <span class="chat-starter-title">${escapeHtml(card.title)}</span>
                  <span class="chip">${escapeHtml(roleShortBadge(card.role))}</span>
                </div>
                <span class="chat-starter-desc">${escapeHtml(card.desc)}</span>
              </button>
            `
            ).join("")}
          </div>
        </div>
      `;

      columnInnerEl.querySelectorAll("[data-starter-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const card = STARTER_CARDS[Number(btn.dataset.starterIdx)];
          if (!card) return;
          handleSendMessage(card.prompt, card.role);
        });
      });
      return;
    }

    columnInnerEl.innerHTML = messages
      .map((msg) => {
        if (msg.sender === "user") {
          return `
            <div class="chat-msg-row sender-user">
              <div class="chat-user-bubble">${escapeHtml(msg.content)}</div>
              <div class="chat-msg-foot">
                <span>${escapeHtml(formatClockTime(msg.created_at))}</span>
                <span>发送给：${escapeHtml(roleLabel(msg.role))}</span>
              </div>
            </div>
          `;
        }

        const isRunning = msg.status === "running";
        const jobId = msg.job_id || "";
        const isDetailsOpen = isRunning || (jobId && openDetailsSet.has(jobId));
        const cachedCount = jobId && jobLogsMap.has(jobId) ? jobLogsMap.get(jobId).length : msg.log_count || 0;
        const injMode = msg.injected_routing_mode;
        const injLabel =
          injMode === "full"
            ? "已注入完整阶段路由"
            : injMode === "delta"
              ? "已注入阶段路由变更"
              : "";

        return `
          <div class="chat-msg-row sender-assistant" data-msg-id="${escapeHtml(msg.id)}">
            <article class="chat-assistant-card">
              <div class="chat-assistant-head">
                <div class="chat-assistant-badges">
                  <span class="pill ${msgStatusClass(msg.status)}">
                    <span class="dot ${isRunning ? "dot-pulse" : ""}"></span>
                    ${escapeHtml(roleLabel(msg.role))} · ${escapeHtml(msgStatusLabel(msg.status) || "回复")}
                  </span>
                  ${
                    msg.model
                      ? `<span class="chip mono">${escapeHtml(msg.model)}${msg.effort ? ` · ${escapeHtml(msg.effort)}` : ""}</span>`
                      : ""
                  }
                  ${
                    injLabel
                      ? `<button type="button" class="pill pill-info" data-view-injected="${escapeHtml(msg.id)}" title="点击查看策略 A 注入的阶段模型路由说明">${escapeHtml(injLabel)}</button>`
                      : ""
                  }
                </div>
                <span class="chat-msg-foot">${escapeHtml(formatClockTime(msg.finished_at || msg.created_at))}</span>
              </div>

              ${
                jobId
                  ? `
                <details class="chat-exec-details" data-exec-job="${escapeHtml(jobId)}" ${isDetailsOpen ? "open" : ""}>
                  <summary>
                    <span style="display:inline-flex;align-items:center;gap:6px;">
                      <span class="dot ${isRunning ? "dot-pulse" : ""}" style="color:${isRunning ? "var(--status-running)" : "var(--status-passed)"};"></span>
                      <span>执行过程 / 实时日志（${escapeHtml(msg.transport || "CLI")}）</span>
                    </span>
                    <span class="mono" style="font-size:11px;color:var(--text-muted);" data-chat-job-count="${escapeHtml(jobId)}">
                      ${cachedCount} 行日志${msg.exit_code !== null && msg.exit_code !== undefined ? ` · 退出码 ${escapeHtml(msg.exit_code)}` : ""}
                    </span>
                  </summary>
                  <div class="chat-exec-logs" data-chat-job-logs="${escapeHtml(jobId)}">
                    ${renderJobLogsHtml(jobId, isRunning)}
                  </div>
                </details>
              `
                  : ""
              }

              ${
                msg.error
                  ? `<div class="editor-banner error"><span>执行异常：${escapeHtml(msg.error)}</span></div>`
                  : ""
              }

              ${
                msg.content && msg.content.trim()
                  ? `<div class="chat-assistant-body">${renderMarkdown(msg.content)}</div>`
                  : isRunning
                    ? '<div style="color:var(--text-muted);font-size:12.5px;">正在执行任务，完成后将自动生成最终回复...</div>'
                    : '<div style="color:var(--text-muted);font-size:12px;">（任务已完成，可展开上方执行过程查看详细输出。）</div>'
              }
            </article>
          </div>
        `;
      })
      .join("");

    // 绑定正在运行任务的实时 SSE 日志流
    for (const msg of messages) {
      if (msg.sender === "assistant" && msg.status === "running" && msg.job_id) {
        ensureJobStream(msg.job_id);
      }
    }

    // 绑定折叠日志按需展开加载
    columnInnerEl.querySelectorAll("[data-exec-job]").forEach((det) => {
      const jobId = det.dataset.execJob;
      det.addEventListener("toggle", () => {
        if (det.open) {
          openDetailsSet.add(jobId);
          if (!jobLogsMap.has(jobId) || jobLogsMap.get(jobId).length === 0) {
            ensureJobStream(jobId);
          }
        } else {
          openDetailsSet.delete(jobId);
        }
      });
    });

    // 绑定策略 A 注入徽章查看
    columnInnerEl.querySelectorAll("[data-view-injected]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mid = btn.dataset.viewInjected;
        const cached = injectedPreviewByMsgId.get(mid) || null;
        openLeaderPromptModal(
          ctx,
          cached,
          cached ? "本轮消息实际注入的策略 A 阶段路由" : "策略 A · Leader 自动注入提示词预览"
        );
      });
    });

    scrollMessagesToBottom();
  }

  function renderComposerControls() {
    const s = ctx.getState();
    const hasProject = Boolean(s.activeProject);
    const stageModels = getStageModelsMap(s);
    const stageKey = stageKeyForRole(selectedRole);
    const curCfg = stageModels[stageKey] || { model: "", effort: "high" };
    const runningJobId = getRunningJobIdForActiveChat();

    composerInputEl.placeholder = hasProject
      ? `给 ${roleLabel(selectedRole)} 发消息（Enter 发送，Shift+Enter 换行）...`
      : "请先选择或挂载一个本地项目...";
    composerInputEl.disabled = !hasProject;

    // 避免用户正在 Composer 模型输入框打字时重置焦点
    const activeInModelInput =
      document.activeElement &&
      composerLeftEl.contains(document.activeElement) &&
      document.activeElement.id === "chat-composer-model";

    if (!activeInModelInput) {
      composerLeftEl.innerHTML = `
        <select
          id="chat-composer-role"
          class="composer-select"
          title="选择对话角色（默认 Leader 统筹，也可单聊任意角色）"
          ${!hasProject ? "disabled" : ""}
        >
          ${CHAT_ROLES.map(
            (r) => `<option value="${r.value}" ${selectedRole === r.value ? "selected" : ""}>${r.label}</option>`
          ).join("")}
        </select>

        <input
          id="chat-composer-model"
          type="text"
          class="composer-model-input"
          list="${escapeHtml(getDatalistIdForRole(stageKey))}"
          value="${escapeHtml(curCfg.model || "")}"
          placeholder="当前角色模型"
          title="选择预设或输入自定义模型（自动保存到该阶段配置）"
          ${!hasProject ? "disabled" : ""}
        />

        <select
          id="chat-composer-effort"
          class="composer-select mono"
          title="当前角色思考强度（自动保存）"
          ${!hasProject ? "disabled" : ""}
        >
          ${EFFORT_OPTIONS.map(
            (opt) =>
              `<option value="${opt.value}" ${curCfg.effort === opt.value ? "selected" : ""}>${opt.value}</option>`
          ).join("")}
        </select>

        <button
          type="button"
          class="btn btn-xs"
          id="btn-composer-all-models"
          title="打开全部 7 个阶段的模型与思考强度配置"
        >&#9881; 全部阶段模型</button>
      `;

      composerLeftEl.querySelector("#chat-composer-role")?.addEventListener("change", (e) => {
        selectedRole = e.target.value || "leader";
        renderChatTopbar();
        renderComposerControls();
      });

      const modelInput = composerLeftEl.querySelector("#chat-composer-model");
      if (modelInput) {
        modelInput.addEventListener("change", () => {
          const val = modelInput.value.trim();
          if (!val) return;
          if (modelDebounceTimer) clearTimeout(modelDebounceTimer);
          ctx.actions.patchConfig({ stage_models: { [stageKey]: { model: val } } });
        });
        modelInput.addEventListener("input", () => {
          const val = modelInput.value.trim();
          if (!val) return;
          if (modelDebounceTimer) clearTimeout(modelDebounceTimer);
          modelDebounceTimer = window.setTimeout(() => {
            ctx.actions.patchConfig({ stage_models: { [stageKey]: { model: val } } });
          }, 450);
        });
      }

      composerLeftEl.querySelector("#chat-composer-effort")?.addEventListener("change", (e) => {
        const ef = e.target.value;
        if (!ef) return;
        ctx.actions.patchConfig({ stage_models: { [stageKey]: { effort: ef } } });
      });

      composerLeftEl.querySelector("#btn-composer-all-models")?.addEventListener("click", () => {
        openStageModelsModal(ctx);
      });
    }

    composerRightEl.innerHTML = runningJobId
      ? `
        <span class="composer-hint">执行中...</span>
        <button
          type="button"
          class="btn btn-danger btn-sm"
          id="btn-chat-stop"
          ${cancelling ? "disabled" : ""}
        >&#9632; ${cancelling ? "停止中..." : "停止"}</button>
      `
      : `
        <span class="composer-hint">Enter 发送 · Shift+Enter 换行</span>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          id="btn-chat-send"
          ${!hasProject || sending ? "disabled" : ""}
        >${sending ? '<span class="spin">&#9696;</span> 发送中...' : "&#8593; 发送"}</button>
      `;

    composerRightEl.querySelector("#btn-chat-send")?.addEventListener("click", () => {
      handleSendMessage();
    });

    composerRightEl.querySelector("#btn-chat-stop")?.addEventListener("click", async () => {
      if (!runningJobId || cancelling) return;
      cancelling = true;
      renderComposerControls();
      try {
        await ctx.actions.cancelJob(runningJobId);
      } finally {
        cancelling = false;
        renderComposerControls();
      }
    });
  }

  // 固定控件一次性事件绑定
  container.querySelector("#btn-chat-new")?.addEventListener("click", async () => {
    if (!ctx.getState().activeProject) return;
    await ctx.actions.createChat({ role: selectedRole || "leader" });
    composerInputEl.focus();
  });

  container.querySelector("#btn-chat-collapse-sidebar")?.addEventListener("click", () => {
    sidebarCollapsed = true;
    renderSidebar();
    renderChatTopbar();
  });

  container.querySelector("#btn-close-drawer")?.addEventListener("click", () => {
    setDrawerState(false);
  });

  drawerEl.querySelectorAll("[data-drawer-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      setDrawerState(true, btn.dataset.drawerTab);
    });
  });

  composerInputEl.addEventListener("input", autoResizeComposer);
  composerInputEl.addEventListener("keydown", (e) => {
    // 严格防止中文输入法组合选词期间按 Enter 误发送！
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  });

  function render({ includeDrawer = true } = {}) {
    renderSidebar();
    renderChatTopbar();
    renderMessages();
    renderComposerControls();
    if (includeDrawer && drawerOpen) {
      if (drawerTab === "workbench" && !drawerWorkbenchComp.isDirty()) {
        drawerWorkbenchComp.render();
      } else if (drawerTab === "triage") {
        drawerTriageComp.render();
      }
    }
  }

  return {
    render,
    onProjectChanged() {
      closeAllStreams();
      jobLogsMap.clear();
      jobSeenSeqs.clear();
      openDetailsSet.clear();
      lastRenderedChatId = null;
      drawerWorkbenchComp.onProjectChanged();
      render({ includeDrawer: true });
    },
    onExternalArtifactUpdated(name) {
      drawerWorkbenchComp.onExternalArtifactUpdated(name);
      renderSidebar();
    },
    openDrawerArtifact(name) {
      setDrawerState(true, "workbench");
      drawerWorkbenchComp.openArtifact(name);
    },
    saveDrawerIfActive() {
      if (drawerOpen && drawerTab === "workbench") {
        return drawerWorkbenchComp.saveIfActive();
      }
      return false;
    },
    dispose() {
      closeAllStreams();
    },
  };
}
