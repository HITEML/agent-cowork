import { escapeHtml } from "../markdown.js";
import { openDispatchModal } from "./pipeline.js";

const TAG_ORDER = ["FRONTEND", "BACKEND", "DOC", "DESIGN"];

const TAG_DEFAULT_ROLE = {
  FRONTEND: "operator_frontend",
  BACKEND: "operator_backend",
  DOC: "writer",
  DESIGN: "designer",
};

const ROLE_DISPLAY_NAMES = {
  leader: "Leader 统筹",
  designer: "Designer 架构规划",
  operator_frontend: "Operator 前端编码",
  operator_backend: "Operator 后端编码",
  writer: "Writer 文档写作",
  reviewer_dual: "Reviewer 独立双审",
  reviewer_claude: "Reviewer 单审 (Claude)",
  reviewer_gpt: "Reviewer 单审 (GPT)",
};

const SEVERITY_LABELS = {
  BLOCKER: "阻塞 BLOCKER",
  MAJOR: "严重 MAJOR",
  MINOR: "轻微 MINOR",
  INFO: "提示 INFO",
};

function formatRoleDisplay(role) {
  return ROLE_DISPLAY_NAMES[role] || role || "";
}

function formatSeverityLabel(severity) {
  const key = String(severity || "").toUpperCase();
  return SEVERITY_LABELS[key] || severity || "轻微";
}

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

function formatItemStatus(status) {
  return isOpenStatus(status) ? "待处理 OPEN" : "已解决 RESOLVED";
}

function buildItemFixPrompt(item) {
  const lines = [
    `请修复来自 .cowork/05_REVIEW_REPORT.md:L${item.line} 的审查问题 ${item.id} [${item.tag}]（严重度：${item.severity}）。`,
    item.location ? `涉及位置：${item.location}` : "",
    item.source_reviewer ? `提出方：${item.source_reviewer}` : "",
    `问题描述：${item.summary}`,
    "",
    "执行要求：",
    "1. 检查对应代码或产物，实施清晰且最小范围的修复。",
    "2. 运行职责范围内的校验或单元测试确认无回归。",
    "3. 汇总修改与验证结果，便于 Leader 在 .cowork/05_REVIEW_REPORT.md 中将该项标记为 RESOLVED。",
  ];
  return lines.filter((l, idx) => l !== "" || idx >= 4).join("\n");
}

function buildGroupFixPrompt(tag, items) {
  const header = [
    `请批量返工修复 .cowork/05_REVIEW_REPORT.md 中 ${items.length} 条待处理的 [${tag}] 审查问题：`,
    "",
  ];
  const body = items.map((item, idx) => {
    const loc = item.location ? ` @ ${item.location}` : "";
    return `${idx + 1}. ${item.id}（${item.severity}，L${item.line}${loc}）：${item.summary}`;
  });
  const footer = [
    "",
    "执行要求：",
    "1. 在允许的职责范围内逐条修复上述待处理问题。",
    "2. 执行对应测试/校验，并按问题 ID 逐项汇报修复与验证证据。",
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
          <span class="empty-state-title">尚未选择活动项目</span>
          <span>请在顶部选择或挂载项目，以解析 <code>.cowork/05_REVIEW_REPORT.md</code> 中的审查标签。</span>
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

    const statusOptions = [
      { key: "ALL", label: "全部" },
      { key: "OPEN", label: "待处理" },
      { key: "RESOLVED", label: "已解决" },
    ];

    container.innerHTML = `
      <div class="triage-layout">
        <div class="triage-toolbar">
          <div class="triage-filters" role="group" aria-label="按标签筛选">
            <button type="button" class="filter-pill ${tagFilter === "ALL" ? "active" : ""}" data-tag-filter="ALL">
              全部 <span class="mono">${items.length}</span>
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
            <div class="segmented" role="group" aria-label="按处理状态筛选">
              ${statusOptions
                .map(
                  (opt) => `
                <button type="button" class="segmented-btn ${statusFilter === opt.key ? "active" : ""}" data-status-filter="${opt.key}">
                  ${opt.label}
                </button>
              `
                )
                .join("")}
            </div>
            <button type="button" class="btn btn-xs" id="btn-refresh-triage" title="重新解析 05_REVIEW_REPORT.md">
              &#8635; 刷新
            </button>
          </div>
        </div>

        <div class="triage-content">
          ${
            !exists
              ? `
            <div class="empty-state">
              <span class="empty-state-title">尚未生成 05_REVIEW_REPORT.md</span>
              <span>请先运行“Reviewer 独立双审”生成带 <code>[FRONTEND]</code> / <code>[BACKEND]</code> / <code>[DOC]</code> / <code>[DESIGN]</code> 标签的审查报告。</span>
              <div style="display:flex;gap:8px;margin-top:6px;">
                <button type="button" class="btn btn-primary btn-sm" id="btn-triage-run-review">&#9654; 运行独立双审</button>
                <button type="button" class="btn btn-sm" id="btn-triage-open-report">打开 05_REVIEW_REPORT.md</button>
              </div>
            </div>
          `
              : filteredItems.length === 0
                ? `
            <div class="empty-state">
              <span class="empty-state-title">暂无匹配的审查项</span>
              <span>${
                items.length === 0
                  ? "05_REVIEW_REPORT.md 已存在，但暂未解析到带 [FRONTEND]/[BACKEND]/[DOC]/[DESIGN] 标签的问题条目。"
                  : "可调整上方标签或状态筛选条件以查看其他审查条目。"
              }</span>
            </div>
          `
                : Array.from(grouped.entries())
                    .map(([tag, groupItems]) => {
                      const openItems = groupItems.filter((it) => isOpenStatus(it.status));
                      const targetRole =
                        (groupItems[0] && groupItems[0].target_role) || TAG_DEFAULT_ROLE[tag] || "leader";
                      const targetRoleLabel = formatRoleDisplay(targetRole);
                      const batchKey = `batch:${tag}`;
                      return `
                  <section class="triage-group" aria-label="${escapeHtml(tag)} 审查问题分组">
                    <div class="triage-group-head">
                      <div class="triage-group-left">
                        <span class="md-tag-badge">[${escapeHtml(tag)}]</span>
                        <span class="chip" title="目标角色枚举：${escapeHtml(targetRole)}">目标：${escapeHtml(targetRoleLabel)}</span>
                        <span class="pill ${openItems.length > 0 ? "pill-warning" : "pill-passed"}">
                          ${openItems.length} 待处理 / 显示 ${groupItems.length} 条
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
                            ? '<span class="spin">&#9696;</span> 派发中...'
                            : `批量派发本组待处理（${openItems.length}）&#8594; ${escapeHtml(targetRoleLabel)}`
                        }
                      </button>
                    </div>

                    <div class="triage-items">
                      ${groupItems
                        .map((item) => {
                          const itemKey = `item:${item.id}`;
                          const open = isOpenStatus(item.status);
                          const itemRoleLabel = formatRoleDisplay(item.target_role);
                          return `
                        <article class="triage-item">
                          <div class="triage-item-top">
                            <div class="triage-item-badges">
                              <span class="chip mono" style="font-weight:700;">${escapeHtml(item.id)}</span>
                              <span class="pill ${severityPillClass(item.severity)}">${escapeHtml(formatSeverityLabel(item.severity))}</span>
                              <span class="pill ${statusPillClass(item.status)}">${escapeHtml(formatItemStatus(item.status))}</span>
                              ${
                                item.source_reviewer
                                  ? `<span class="chip" title="提出审查方">${escapeHtml(item.source_reviewer)}</span>`
                                  : ""
                              }
                            </div>
                            <div class="triage-item-actions">
                              <button
                                type="button"
                                class="btn btn-xs"
                                data-edit-dispatch="${escapeHtml(item.id)}"
                                title="打开弹窗自定义指令后再派发"
                              >编辑指令</button>
                              <button
                                type="button"
                                class="btn btn-xs ${open ? "btn-primary" : ""}"
                                data-quick-dispatch="${escapeHtml(item.id)}"
                                ${dispatchingKey === itemKey ? "disabled" : ""}
                                title="一键派发修复任务给 ${escapeHtml(itemRoleLabel)}（${escapeHtml(item.target_role)}）"
                              >
                                ${
                                  dispatchingKey === itemKey
                                    ? '<span class="spin">&#9696;</span>'
                                    : `一键派发修复 &#8594; ${escapeHtml(itemRoleLabel)}`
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
                              title="在产物工作台打开 05_REVIEW_REPORT.md"
                            >05_REVIEW_REPORT.md:L${escapeHtml(item.line)}</button>
                            ${item.location ? `<span>位置：${escapeHtml(item.location)}</span>` : ""}
                            <span>派发角色：${escapeHtml(item.target_role)}</span>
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

    // 绑定交互事件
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
          title: `修复 ${item.id} [${item.tag}] → ${formatRoleDisplay(item.target_role)}`,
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
          ctx.toast(`派发修复 ${item.id} 失败`, "error", err.detail || err.message);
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
          ctx.toast(`批量派发 [${tag}] 失败`, "error", err.detail || err.message);
        } finally {
          dispatchingKey = null;
          render();
        }
      });
    });
  }

  return { render };
}
