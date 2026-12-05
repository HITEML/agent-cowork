import { openJobStream } from "../api.js";
import { escapeHtml, formatClockTime, formatRelativeTime } from "../markdown.js";

const JOB_STATUS_LABELS = {
  queued: "排队中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

const ROLE_SHORT_LABELS = {
  leader: "Leader 统筹",
  designer: "Designer 架构",
  operator_frontend: "Operator 前端",
  operator_backend: "Operator 后端",
  writer: "Writer 文档",
  reviewer_dual: "Reviewer 双审",
  reviewer_claude: "Reviewer Claude",
  reviewer_gpt: "Reviewer GPT",
};

function formatJobStatus(status) {
  return JOB_STATUS_LABELS[status] || status || "未知";
}

function formatRoleLabel(role) {
  return ROLE_SHORT_LABELS[role] || role || "";
}

function jobPillClass(status) {
  switch (status) {
    case "running":
    case "queued":
      return "pill-running";
    case "completed":
      return "pill-passed";
    case "failed":
      return "pill-failed";
    case "cancelled":
      return "pill-cancelled";
    default:
      return "pill-idle";
  }
}

export function createTerminal(container, ctx) {
  let activeStream = null;
  let connectedJobId = null;
  let liveJobMeta = null;
  let logs = [];
  let seenSeqs = new Set();
  let streamFilter = "all";
  let autoScroll = true;
  let historyExpanded = true;
  let cancelling = false;

  // 构建持久化 DOM 骨架，保证增量追加日志时不抖动布局
  container.innerHTML = `
    <div class="terminal-header" id="term-header"></div>
    <div class="job-history-strip" id="term-history"></div>
    <div class="terminal-meta" id="term-meta"></div>
    <div class="terminal-filter-bar" id="term-filters"></div>
    <div class="terminal-logs" id="term-logs" role="log" aria-live="off"></div>
  `;

  const headerEl = container.querySelector("#term-header");
  const historyEl = container.querySelector("#term-history");
  const metaEl = container.querySelector("#term-meta");
  const filtersEl = container.querySelector("#term-filters");
  const logsEl = container.querySelector("#term-logs");

  function closeStream() {
    if (activeStream) {
      activeStream.close();
      activeStream = null;
    }
  }

  function formatLogLineNode(entry) {
    const row = document.createElement("div");
    const stream = entry.stream || "stdout";
    row.className = `log-line stream-${stream}`;
    row.dataset.stream = stream;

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
    return row;
  }

  function passesFilter(entry) {
    if (streamFilter === "all") return true;
    return (entry.stream || "stdout") === streamFilter;
  }

  function scrollToBottom() {
    if (!autoScroll) return;
    logsEl.scrollTop = logsEl.scrollHeight;
  }

  function renderAllLogs() {
    logsEl.innerHTML = "";
    const filtered = logs.filter(passesFilter);
    if (!connectedJobId) {
      logsEl.innerHTML =
        '<div class="empty-state"><span class="empty-state-title">未选中任务</span><span>从上方流水线或审查分流板派发任意角色任务，即可在此实时查看 SSE 日志流。</span></div>';
      return;
    }
    if (filtered.length === 0) {
      const msg =
        logs.length === 0
          ? "正在等待日志输出..."
          : `当前筛选（${streamFilter}）下暂无日志行。`;
      logsEl.innerHTML = `<div class="empty-state"><span>${escapeHtml(msg)}</span></div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
      frag.appendChild(formatLogLineNode(entry));
    }
    logsEl.appendChild(frag);
    scrollToBottom();
  }

  function appendLogEntry(entry) {
    if (!entry) return;
    const seq = entry.seq;
    if (seq !== undefined && seenSeqs.has(seq)) return;
    if (seq !== undefined) seenSeqs.add(seq);
    logs.push(entry);

    if (!passesFilter(entry)) return;
    const empty = logsEl.querySelector(".empty-state");
    if (empty) empty.remove();
    logsEl.appendChild(formatLogLineNode(entry));
    scrollToBottom();
  }

  function connectToJob(jobId) {
    closeStream();
    connectedJobId = jobId || null;
    logs = [];
    seenSeqs = new Set();
    cancelling = false;

    const jobs = ctx.getState().jobs || [];
    liveJobMeta = jobs.find((j) => j.job_id === connectedJobId) || null;

    renderMeta();
    renderFilters();
    renderAllLogs();

    if (!connectedJobId) return;

    activeStream = openJobStream(
      connectedJobId,
      {
        onStatus(summary) {
          if (summary.job_id !== connectedJobId) return;
          liveJobMeta = summary;
          ctx.actions.upsertJob(summary);
          renderMeta();
          renderHeader();
        },
        onLog(entry) {
          appendLogEntry(entry);
        },
        onDone(summary) {
          if (summary.job_id !== connectedJobId) return;
          liveJobMeta = summary;
          ctx.actions.upsertJob(summary);
          renderMeta();
          renderHeader();
        },
        onError() {
          if (liveJobMeta && (liveJobMeta.status === "running" || liveJobMeta.status === "queued")) {
            appendLogEntry({
              seq: -Date.now(),
              ts: new Date().toISOString(),
              stream: "system",
              text: "[SSE] 日志流连接中断，若任务仍在运行浏览器将自动尝试重连。",
            });
          }
        },
      },
      0
    );
  }

  function getSelectedJob() {
    const s = ctx.getState();
    const id = s.selectedJobId;
    if (!id) return null;
    const fromStore = (s.jobs || []).find((j) => j.job_id === id);
    if (liveJobMeta && liveJobMeta.job_id === id) {
      return { ...(fromStore || {}), ...liveJobMeta };
    }
    return fromStore || null;
  }

  function renderHeader() {
    const s = ctx.getState();
    const jobs = s.jobs || [];
    const runningCount = jobs.filter((j) => j.status === "running" || j.status === "queued").length;

    headerEl.innerHTML = `
      <div class="terminal-title">
        <span>实时 SSE 日志终端</span>
        <span class="pill ${runningCount > 0 ? "pill-running" : "pill-muted"} mono">
          ${runningCount > 0 ? `<span class="dot dot-pulse"></span>${runningCount} 运行中` : `共 ${jobs.length} 条`}
        </span>
      </div>
      <div class="terminal-controls">
        <button type="button" class="btn btn-xs" id="btn-toggle-history">
          ${historyExpanded ? "收起历史任务" : `历史任务（${jobs.length}）`}
        </button>
        <button type="button" class="btn btn-xs" id="btn-refresh-jobs" title="刷新任务列表">
          &#8635;
        </button>
      </div>
    `;

    headerEl.querySelector("#btn-toggle-history")?.addEventListener("click", () => {
      historyExpanded = !historyExpanded;
      renderHeader();
      renderHistory();
    });

    headerEl.querySelector("#btn-refresh-jobs")?.addEventListener("click", () => {
      ctx.actions.refreshJobs();
    });
  }

  function renderHistory() {
    const s = ctx.getState();
    const jobs = s.jobs || [];
    historyEl.classList.toggle("hidden", !historyExpanded);
    if (!historyExpanded) return;

    if (jobs.length === 0) {
      historyEl.innerHTML =
        '<div style="padding:8px;text-align:center;color:var(--text-muted);font-size:11.5px;">当前项目暂无历史执行任务。</div>';
      return;
    }

    historyEl.innerHTML = jobs
      .map((job) => {
        const active = job.job_id === s.selectedJobId;
        const isLive = job.status === "running" || job.status === "queued";
        return `
          <button
            type="button"
            class="job-row ${active ? "active" : ""}"
            data-select-job="${escapeHtml(job.job_id)}"
          >
            <span class="job-row-left">
              <span class="pill ${jobPillClass(job.status)}" title="${escapeHtml(job.role)} · ${escapeHtml(formatJobStatus(job.status))}">
                <span class="dot ${isLive ? "dot-pulse" : ""}"></span>
                ${escapeHtml(formatRoleLabel(job.role))}
              </span>
              <span class="job-row-preview">${escapeHtml(job.prompt_preview || job.job_id)}</span>
            </span>
            <span class="job-row-right">
              ${job.review_tag_id ? `<span class="pill pill-warning">${escapeHtml(job.review_tag_id)}</span>` : ""}
              ${job.exit_code !== null && job.exit_code !== undefined ? `<span>退出码:${escapeHtml(job.exit_code)}</span>` : ""}
              <span>${escapeHtml(formatRelativeTime(job.created_at))}</span>
            </span>
          </button>
        `;
      })
      .join("");

    historyEl.querySelectorAll("[data-select-job]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = btn.dataset.selectJob;
        if (jid) ctx.actions.selectJob(jid);
      });
    });
  }

  function renderMeta() {
    const job = getSelectedJob();
    if (!job) {
      metaEl.classList.add("hidden");
      metaEl.innerHTML = "";
      return;
    }
    metaEl.classList.remove("hidden");

    const isCancellable = job.status === "running" || job.status === "queued";
    const commands = Array.isArray(job.commands) ? job.commands : [];
    const cmdText = commands
      .map((argv, idx) => `#${idx + 1}: ${Array.isArray(argv) ? argv.join(" ") : String(argv)}`)
      .join("\n");

    metaEl.innerHTML = `
      <div class="terminal-meta-row">
        <div class="terminal-meta-chips">
          <span class="pill ${jobPillClass(job.status)}">
            <span class="dot ${isCancellable ? "dot-pulse" : ""}"></span>
            ${escapeHtml(formatJobStatus(job.status))}
          </span>
          <span class="chip" title="角色标识：${escapeHtml(job.role)}">${escapeHtml(formatRoleLabel(job.role))}</span>
          <span class="chip ${job.fallback_used ? "chip-fallback" : ""}" title="${escapeHtml(job.fallback_reason || "")}">
            ${escapeHtml(job.transport)} · ${escapeHtml(job.model)}
          </span>
          ${
            job.exit_code !== null && job.exit_code !== undefined
              ? `<span class="chip">退出码=${escapeHtml(job.exit_code)}</span>`
              : ""
          }
          ${job.review_tag_id ? `<span class="pill pill-warning mono">${escapeHtml(job.review_tag_id)}</span>` : ""}
        </div>

        <div style="display:flex;align-items:center;gap:6px;">
          ${
            isCancellable
              ? `
            <button
              type="button"
              class="btn btn-danger btn-xs"
              id="btn-cancel-job"
              ${cancelling ? "disabled" : ""}
            >${cancelling ? "正在取消..." : "取消任务"}</button>
          `
              : ""
          }
        </div>
      </div>

      ${
        job.fallback_used && job.fallback_reason
          ? `<div style="font-size:11px;color:var(--status-warning);">&#9888; 已触发降级：${escapeHtml(job.fallback_reason)}</div>`
          : ""
      }

      ${
        job.error
          ? `<div style="font-size:11px;color:var(--status-failed);">错误详情：${escapeHtml(job.error)}</div>`
          : ""
      }

      <div class="terminal-meta-row" style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-muted);">
        <span>任务 ID：${escapeHtml(job.job_id)}</span>
        ${
          job.thread_id
            ? `<span>会话：${escapeHtml(job.thread_id)} <button type="button" class="btn btn-ghost btn-xs" id="btn-copy-job-thread">复制</button></span>`
            : ""
        }
        <span>开始：${escapeHtml(formatClockTime(job.started_at || job.created_at))}${job.finished_at ? ` · 结束：${escapeHtml(formatClockTime(job.finished_at))}` : ""}</span>
      </div>

      ${
        commands.length
          ? `
        <details class="cmd-details">
          <summary>查看执行命令 argv（共 ${commands.length} 条）</summary>
          <pre class="cmd-list">${escapeHtml(cmdText)}</pre>
        </details>
      `
          : ""
      }
    `;

    metaEl.querySelector("#btn-cancel-job")?.addEventListener("click", async () => {
      if (!job || cancelling) return;
      cancelling = true;
      renderMeta();
      try {
        await ctx.actions.cancelJob(job.job_id);
      } finally {
        cancelling = false;
        renderMeta();
      }
    });

    metaEl.querySelector("#btn-copy-job-thread")?.addEventListener("click", async () => {
      if (!job.thread_id) return;
      try {
        await navigator.clipboard.writeText(job.thread_id);
        ctx.toast("已复制任务会话 ID", "success", job.thread_id);
      } catch (_) {
        ctx.toast("复制失败", "warning");
      }
    });
  }

  function renderFilters() {
    const filterModes = [
      { key: "all", label: "全部" },
      { key: "stdout", label: "stdout" },
      { key: "stderr", label: "stderr" },
      { key: "system", label: "系统" },
    ];

    filtersEl.innerHTML = `
      <div class="segmented" role="group" aria-label="日志流筛选">
        ${filterModes
          .map(
            (m) => `
          <button
            type="button"
            class="segmented-btn ${streamFilter === m.key ? "active" : ""}"
            data-stream-filter="${m.key}"
          >${m.label}</button>
        `
          )
          .join("")}
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <label class="toggle-wrap" title="有新日志到达时自动滚动至底部">
          <input type="checkbox" id="term-autoscroll" ${autoScroll ? "checked" : ""} />
          <span class="toggle-track" aria-hidden="true"></span>
          <span>自动滚动</span>
        </label>
        <button type="button" class="btn btn-xs" id="btn-clear-logs">清空</button>
        <button type="button" class="btn btn-xs" id="btn-copy-logs">复制</button>
      </div>
    `;

    filtersEl.querySelectorAll("[data-stream-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        streamFilter = btn.dataset.streamFilter || "all";
        renderFilters();
        renderAllLogs();
      });
    });

    filtersEl.querySelector("#term-autoscroll")?.addEventListener("change", (e) => {
      autoScroll = Boolean(e.target.checked);
      if (autoScroll) scrollToBottom();
    });

    filtersEl.querySelector("#btn-clear-logs")?.addEventListener("click", () => {
      logs = [];
      renderAllLogs();
    });

    filtersEl.querySelector("#btn-copy-logs")?.addEventListener("click", async () => {
      const text = logs
        .filter(passesFilter)
        .map((l) => `[${formatClockTime(l.ts)}] [${l.stream}] ${l.text}`)
        .join("\n");
      if (!text) {
        ctx.toast("暂无可复制的日志", "warning");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        ctx.toast("已复制终端日志", "success", `共 ${logs.length} 行`);
      } catch (_) {
        ctx.toast("复制到剪贴板失败", "warning");
      }
    });
  }

  function render() {
    const s = ctx.getState();
    const targetJobId = s.selectedJobId || null;

    if (targetJobId !== connectedJobId) {
      connectToJob(targetJobId);
    } else if (targetJobId) {
      const fromStore = (s.jobs || []).find((j) => j.job_id === targetJobId);
      if (fromStore) {
        liveJobMeta = { ...(liveJobMeta || {}), ...fromStore };
      }
    }

    renderHeader();
    renderHistory();
    renderMeta();
    renderFilters();
  }

  renderFilters();
  renderAllLogs();

  return {
    render,
    dispose: closeStream,
  };
}
