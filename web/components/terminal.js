import { openJobStream } from "../api.js";
import { escapeHtml, formatClockTime, formatRelativeTime } from "../markdown.js";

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

  // Build persistent DOM skeleton so incremental log appending doesn't thrash layout.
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
        '<div class="empty-state"><span class="empty-state-title">No job selected</span><span>Dispatch any role from the pipeline or triage board to stream live logs.</span></div>';
      return;
    }
    if (filtered.length === 0) {
      const msg =
        logs.length === 0
          ? "Waiting for log output..."
          : `No lines match filter "${streamFilter}".`;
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
    // Remove empty state placeholder if present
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
          // If stream closes abnormally while still running, show subtle system note.
          if (liveJobMeta && (liveJobMeta.status === "running" || liveJobMeta.status === "queued")) {
            appendLogEntry({
              seq: -Date.now(),
              ts: new Date().toISOString(),
              stream: "system",
              text: "[stream] Connection interrupted; browser EventSource will retry if job is active.",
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
        <span>Live SSE Terminal</span>
        <span class="pill ${runningCount > 0 ? "pill-running" : "pill-muted"} mono">
          ${runningCount > 0 ? `<span class="dot dot-pulse"></span>${runningCount} running` : `${jobs.length} jobs`}
        </span>
      </div>
      <div class="terminal-controls">
        <button type="button" class="btn btn-xs" id="btn-toggle-history">
          ${historyExpanded ? "Hide History" : `Jobs (${jobs.length})`}
        </button>
        <button type="button" class="btn btn-xs" id="btn-refresh-jobs" title="Reload job list">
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
        '<div style="padding:8px;text-align:center;color:var(--text-muted);font-size:11.5px;">No jobs executed for this project yet.</div>';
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
              <span class="pill ${jobPillClass(job.status)}">
                <span class="dot ${isLive ? "dot-pulse" : ""}"></span>
                ${escapeHtml(job.role)}
              </span>
              <span class="job-row-preview">${escapeHtml(job.prompt_preview || job.job_id)}</span>
            </span>
            <span class="job-row-right">
              ${job.review_tag_id ? `<span class="pill pill-warning">${escapeHtml(job.review_tag_id)}</span>` : ""}
              ${job.exit_code !== null && job.exit_code !== undefined ? `<span>ec:${escapeHtml(job.exit_code)}</span>` : ""}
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
            ${escapeHtml(job.status)}
          </span>
          <span class="chip">${escapeHtml(job.role)}</span>
          <span class="chip ${job.fallback_used ? "chip-fallback" : ""}" title="${escapeHtml(job.fallback_reason || "")}">
            ${escapeHtml(job.transport)} · ${escapeHtml(job.model)}
          </span>
          ${
            job.exit_code !== null && job.exit_code !== undefined
              ? `<span class="chip">exit=${escapeHtml(job.exit_code)}</span>`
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
            >${cancelling ? "Cancelling..." : "Cancel Job"}</button>
          `
              : ""
          }
        </div>
      </div>

      ${
        job.fallback_used && job.fallback_reason
          ? `<div style="font-size:11px;color:var(--status-warning);">&#9888; Fallback: ${escapeHtml(job.fallback_reason)}</div>`
          : ""
      }

      ${
        job.error
          ? `<div style="font-size:11px;color:var(--status-failed);">Error: ${escapeHtml(job.error)}</div>`
          : ""
      }

      <div class="terminal-meta-row" style="font-family:var(--font-mono);font-size:10.5px;color:var(--text-muted);">
        <span>id: ${escapeHtml(job.job_id)}</span>
        ${
          job.thread_id
            ? `<span>thread: ${escapeHtml(job.thread_id)} <button type="button" class="btn btn-ghost btn-xs" id="btn-copy-job-thread">Copy</button></span>`
            : ""
        }
        <span>started: ${escapeHtml(formatClockTime(job.started_at || job.created_at))}${job.finished_at ? ` · done: ${escapeHtml(formatClockTime(job.finished_at))}` : ""}</span>
      </div>

      ${
        commands.length
          ? `
        <details class="cmd-details">
          <summary>Executed argv (${commands.length} command${commands.length > 1 ? "s" : ""})</summary>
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
        ctx.toast("Copied job thread_id", "success", job.thread_id);
      } catch (_) {
        ctx.toast("Copy failed", "warning");
      }
    });
  }

  function renderFilters() {
    filtersEl.innerHTML = `
      <div class="segmented" role="group" aria-label="Stream Filter">
        ${["all", "stdout", "stderr", "system"]
          .map(
            (mode) => `
          <button
            type="button"
            class="segmented-btn ${streamFilter === mode ? "active" : ""}"
            data-stream-filter="${mode}"
          >${mode}</button>
        `
          )
          .join("")}
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <label class="toggle-wrap" title="Automatically scroll to bottom on new log lines">
          <input type="checkbox" id="term-autoscroll" ${autoScroll ? "checked" : ""} />
          <span class="toggle-track" aria-hidden="true"></span>
          <span>Auto-scroll</span>
        </label>
        <button type="button" class="btn btn-xs" id="btn-clear-logs">Clear</button>
        <button type="button" class="btn btn-xs" id="btn-copy-logs">Copy</button>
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
        ctx.toast("No logs to copy", "warning");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        ctx.toast("Copied terminal logs", "success", `${logs.length} lines`);
      } catch (_) {
        ctx.toast("Clipboard copy failed", "warning");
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
