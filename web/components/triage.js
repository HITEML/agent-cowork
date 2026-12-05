import { escapeHtml } from "../markdown.js";
import { openDispatchModal } from "./pipeline.js";

const TAG_ORDER = ["FRONTEND", "BACKEND", "DOC", "DESIGN"];

const TAG_DEFAULT_ROLE = {
  FRONTEND: "operator_frontend",
  BACKEND: "operator_backend",
  DOC: "writer",
  DESIGN: "designer",
};

function severityPillClass(severity) {
  switch (String(severity || "").toUpperCase()) {
    case "BLOCKER":
      return "pill-blocker";
    case "MAJOR":
      return "pill-major";
    case "INFO":
      return "pill-info";
    default:
      return "pill-minor";
  }
}

function statusPillClass(status) {
  const s = String(status || "").toUpperCase();
  if (s === "RESOLVED" || s === "FIXED" || s === "CLOSED") return "pill-resolved";
  return "pill-warning";
}

function isOpenStatus(status) {
  const s = String(status || "OPEN").toUpperCase();
  return s !== "RESOLVED" && s !== "FIXED" && s !== "CLOSED";
}

function buildItemFixPrompt(item) {
  const lines = [
    `Fix review finding ${item.id} [${item.tag}] (${item.severity}) from .cowork/05_REVIEW_REPORT.md:L${item.line}.`,
    item.location ? `Location: ${item.location}` : "",
    item.source_reviewer ? `Reported by: ${item.source_reviewer}` : "",
    `Summary: ${item.summary}`,
    "",
    "Instructions:",
    "1. Inspect the referenced code/artifact and implement a clean, minimal fix.",
    "2. Run relevant verification checks/tests for your scope.",
    "3. Summarize the fix so Leader can mark this finding RESOLVED in .cowork/05_REVIEW_REPORT.md.",
  ];
  return lines.filter((l, idx) => l !== "" || idx >= 4).join("\n");
}

function buildGroupFixPrompt(tag, items) {
  const header = [
    `Batch rework for ${items.length} OPEN [${tag}] review finding(s) from .cowork/05_REVIEW_REPORT.md:`,
    "",
  ];
  const body = items.map((item, idx) => {
    const loc = item.location ? ` @ ${item.location}` : "";
    return `${idx + 1}. ${item.id} (${item.severity}, L${item.line}${loc}): ${item.summary}`;
  });
  const footer = [
    "",
    "Instructions:",
    "1. Address every OPEN finding listed above within your allowed scope.",
    "2. Verify with tests/checks and report exact evidence for each item ID.",
  ];
  return [...header, ...body, ...footer].join("\n");
}

export function createTriage(container, ctx) {
  let tagFilter = "ALL"; // "ALL" | "FRONTEND" | "BACKEND" | "DOC" | "DESIGN"
  let statusFilter = "ALL"; // "ALL" | "OPEN" | "RESOLVED"
  let dispatchingKey = null;

  function render() {
    const s = ctx.getState();
    if (!s.activeProject) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-title">No Active Project Selected</span>
          <span>Select or attach a project to inspect review findings from <code>.cowork/05_REVIEW_REPORT.md</code>.</span>
        </div>
      `;
      return;
    }

    const review = s.reviewTags;
    const exists = Boolean(review && review.exists);
    const items = (review && review.items) || [];
    const counts = (review && review.counts) || { FRONTEND: 0, BACKEND: 0, DOC: 0, DESIGN: 0 };

    const filteredItems = items.filter((item) => {
      if (tagFilter !== "ALL" && item.tag !== tagFilter) return false;
      if (statusFilter === "OPEN" && !isOpenStatus(item.status)) return false;
      if (statusFilter === "RESOLVED" && isOpenStatus(item.status)) return false;
      return true;
    });

    const grouped = new Map();
    for (const tag of TAG_ORDER) {
      const list = filteredItems.filter((it) => it.tag === tag);
      if (list.length > 0) grouped.set(tag, list);
    }

    container.innerHTML = `
      <div class="triage-layout">
        <div class="triage-toolbar">
          <div class="triage-filters" role="group" aria-label="Filter by Tag">
            <button type="button" class="filter-pill ${tagFilter === "ALL" ? "active" : ""}" data-tag-filter="ALL">
              All <span class="mono">${items.length}</span>
            </button>
            ${TAG_ORDER.map(
              (tag) => `
              <button type="button" class="filter-pill ${tagFilter === tag ? "active" : ""}" data-tag-filter="${tag}">
                [${tag}] <span class="mono">${counts[tag] ?? 0}</span>
              </button>
            `
            ).join("")}
          </div>

          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <div class="segmented" role="group" aria-label="Filter by Status">
              ${["ALL", "OPEN", "RESOLVED"]
                .map(
                  (st) => `
                <button type="button" class="segmented-btn ${statusFilter === st ? "active" : ""}" data-status-filter="${st}">
                  ${st}
                </button>
              `
                )
                .join("")}
            </div>
            <button type="button" class="btn btn-xs" id="btn-refresh-triage" title="Re-parse 05_REVIEW_REPORT.md">
              &#8635; Refresh
            </button>
          </div>
        </div>

        <div class="triage-content">
          ${
            !exists
              ? `
            <div class="empty-state">
              <span class="empty-state-title">05_REVIEW_REPORT.md not found</span>
              <span>Run the Dual Reviewer stage to generate tagged review findings (<code>[FRONTEND]</code>, <code>[BACKEND]</code>, <code>[DOC]</code>, <code>[DESIGN]</code>).</span>
              <div style="display:flex;gap:8px;margin-top:6px;">
                <button type="button" class="btn btn-primary btn-sm" id="btn-triage-run-review">&#9654; Run Dual Reviewer</button>
                <button type="button" class="btn btn-sm" id="btn-triage-open-report">Open 05_REVIEW_REPORT.md</button>
              </div>
            </div>
          `
              : filteredItems.length === 0
                ? `
            <div class="empty-state">
              <span class="empty-state-title">No matching review items</span>
              <span>${
                items.length === 0
                  ? "05_REVIEW_REPORT.md exists, but no tagged [FRONTEND]/[BACKEND]/[DOC]/[DESIGN] findings were parsed."
                  : "Adjust tag or status filters to see other findings."
              }</span>
            </div>
          `
                : Array.from(grouped.entries())
                    .map(([tag, groupItems]) => {
                      const openItems = groupItems.filter((it) => isOpenStatus(it.status));
                      const targetRole =
                        (groupItems[0] && groupItems[0].target_role) || TAG_DEFAULT_ROLE[tag] || "leader";
                      const batchKey = `batch:${tag}`;
                      return `
                  <section class="triage-group" aria-label="${escapeHtml(tag)} Findings">
                    <div class="triage-group-head">
                      <div class="triage-group-left">
                        <span class="md-tag-badge">[${escapeHtml(tag)}]</span>
                        <span class="chip">target: ${escapeHtml(targetRole)}</span>
                        <span class="pill ${openItems.length > 0 ? "pill-warning" : "pill-passed"}">
                          ${openItems.length} OPEN / ${groupItems.length} shown
                        </span>
                      </div>
                      <button
                        type="button"
                        class="btn btn-sm btn-warning"
                        data-batch-tag="${escapeHtml(tag)}"
                        ${openItems.length === 0 || dispatchingKey === batchKey ? "disabled" : ""}
                      >
                        ${
                          dispatchingKey === batchKey
                            ? '<span class="spin">&#9696;</span> Dispatching...'
                            : `Dispatch All OPEN (${openItems.length}) &#8594; ${escapeHtml(targetRole)}`
                        }
                      </button>
                    </div>

                    <div class="triage-items">
                      ${groupItems
                        .map((item) => {
                          const itemKey = `item:${item.id}`;
                          const open = isOpenStatus(item.status);
                          return `
                        <article class="triage-item">
                          <div class="triage-item-top">
                            <div class="triage-item-badges">
                              <span class="chip mono" style="font-weight:700;">${escapeHtml(item.id)}</span>
                              <span class="pill ${severityPillClass(item.severity)}">${escapeHtml(item.severity)}</span>
                              <span class="pill ${statusPillClass(item.status)}">${escapeHtml(item.status || "OPEN")}</span>
                              ${
                                item.source_reviewer
                                  ? `<span class="chip" title="Source reviewer">${escapeHtml(item.source_reviewer)}</span>`
                                  : ""
                              }
                            </div>
                            <div class="triage-item-actions">
                              <button
                                type="button"
                                class="btn btn-xs"
                                data-edit-dispatch="${escapeHtml(item.id)}"
                                title="Customize prompt before dispatching"
                              >Edit &amp; Run</button>
                              <button
                                type="button"
                                class="btn btn-xs ${open ? "btn-primary" : ""}"
                                data-quick-dispatch="${escapeHtml(item.id)}"
                                ${dispatchingKey === itemKey ? "disabled" : ""}
                                title="Immediately dispatch fix to ${escapeHtml(item.target_role)}"
                              >
                                ${
                                  dispatchingKey === itemKey
                                    ? '<span class="spin">&#9696;</span>'
                                    : `Dispatch &#8594; ${escapeHtml(item.target_role)}`
                                }
                              </button>
                            </div>
                          </div>

                          <p class="triage-summary">${escapeHtml(item.summary)}</p>

                          <div class="triage-meta">
                            <button
                              type="button"
                              class="triage-link-btn"
                              data-open-report-line="${escapeHtml(item.line)}"
                              title="View 05_REVIEW_REPORT.md in Artifact Workbench"
                            >05_REVIEW_REPORT.md:L${escapeHtml(item.line)}</button>
                            ${item.location ? `<span>loc: ${escapeHtml(item.location)}</span>` : ""}
                            <span>role: ${escapeHtml(item.target_role)}</span>
                          </div>
                        </article>
                      `;
                        })
                        .join("")}
                    </div>
                  </section>
                `;
                    })
                    .join("")
          }
        </div>
      </div>
    `;

    // Wire events
    container.querySelectorAll("[data-tag-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        tagFilter = btn.dataset.tagFilter || "ALL";
        render();
      });
    });

    container.querySelectorAll("[data-status-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        statusFilter = btn.dataset.statusFilter || "ALL";
        render();
      });
    });

    container.querySelector("#btn-refresh-triage")?.addEventListener("click", () => {
      ctx.actions.refreshReviewTags();
    });

    container.querySelector("#btn-triage-run-review")?.addEventListener("click", () => {
      openDispatchModal(ctx, { role: "reviewer_dual" });
    });

    container.querySelector("#btn-triage-open-report")?.addEventListener("click", () => {
      ctx.actions.openArtifactInWorkbench("05_REVIEW_REPORT.md");
    });

    container.querySelectorAll("[data-open-report-line]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ctx.actions.openArtifactInWorkbench("05_REVIEW_REPORT.md");
      });
    });

    const itemById = new Map(items.map((it) => [it.id, it]));

    container.querySelectorAll("[data-edit-dispatch]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = itemById.get(btn.dataset.editDispatch);
        if (!item) return;
        openDispatchModal(ctx, {
          role: item.target_role,
          prompt: buildItemFixPrompt(item),
          reviewTagId: item.id,
          title: `Fix ${item.id} [${item.tag}] -> ${item.target_role}`,
        });
      });
    });

    container.querySelectorAll("[data-quick-dispatch]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = itemById.get(btn.dataset.quickDispatch);
        if (!item) return;
        dispatchingKey = `item:${item.id}`;
        render();
        try {
          await ctx.actions.runJob({
            role: item.target_role,
            prompt: buildItemFixPrompt(item),
            review_tag_id: item.id,
          });
        } catch (err) {
          ctx.toast(`Dispatch ${item.id} failed`, "error", err.detail || err.message);
        } finally {
          dispatchingKey = null;
          render();
        }
      });
    });

    container.querySelectorAll("[data-batch-tag]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tag = btn.dataset.batchTag;
        const openItems = (grouped.get(tag) || []).filter((it) => isOpenStatus(it.status));
        if (!openItems.length) return;
        const targetRole = openItems[0].target_role || TAG_DEFAULT_ROLE[tag] || "leader";
        const firstId = openItems.map((it) => it.id).join(",");
        dispatchingKey = `batch:${tag}`;
        render();
        try {
          await ctx.actions.runJob({
            role: targetRole,
            prompt: buildGroupFixPrompt(tag, openItems),
            review_tag_id: firstId,
          });
        } catch (err) {
          ctx.toast(`Batch dispatch [${tag}] failed`, "error", err.detail || err.message);
        } finally {
          dispatchingKey = null;
          render();
        }
      });
    });
  }

  return { render };
}
