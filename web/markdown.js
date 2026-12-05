/**
 * Safe zero-dependency Markdown & JSON renderer plus shared escaping/formatting utilities.
 * Every raw input string is HTML-escaped prior to formatting to prevent XSS.
 */

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "#";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "#";
  // Allow relative links, anchors, http(s), and mailto only.
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return trimmed;
    }
  } catch (_) {
    return "#";
  }
  return "#";
}

function renderInline(rawText) {
  // 1. Extract inline code spans first so markdown syntax inside code is untouched.
  const codeSpans = [];
  let text = String(rawText).replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // 2. Escape all remaining HTML characters.
  text = escapeHtml(text);

  // 3. Safe Markdown links [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    // Decode HTML-escaped & inside URL before validation, then re-escape attribute.
    const unescapedUrl = url.replace(/&amp;/g, "&");
    const safeHref = escapeHtml(sanitizeUrl(unescapedUrl));
    const external = /^https?:\/\//i.test(unescapedUrl)
      ? ' target="_blank" rel="noopener noreferrer"'
      : "";
    return `<a href="${safeHref}"${external}>${label}</a>`;
  });

  // 4. Bold, italic, strikethrough
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  // 5. Highlight review triage tags
  text = text.replace(
    /\[(FRONTEND|BACKEND|DOC|DESIGN)\]/g,
    '<span class="md-tag-badge">[$1]</span>'
  );

  // 6. Restore inline code spans
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] || "");
  return text;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function renderMarkdown(source) {
  if (!source || !String(source).trim()) {
    return '<div class="empty-state"><span class="empty-state-title">文档内容为空</span><span>可切换到“编辑”或“分栏”模式开始编写。</span></div>';
  }

  const lines = String(source).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Blank line
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([a-zA-Z0-9_+-]*)/);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || "";
      const codeLines = [];
      i += 1;
      while (i < lines.length) {
        const closeMatch = lines[i].trim().match(new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`));
        if (closeMatch) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const langLabel = lang ? escapeHtml(lang) : "code";
      const langHeader = `<div class="md-code-lang"><span>${langLabel}</span><button type="button" class="md-copy-btn" data-copy-code="1">复制代码</button></div>`;
      out.push(
        `<div class="md-code-block">${langHeader}<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`
      );
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInline(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${quoteLines.map((q) => renderInline(q)).join("<br />")}</blockquote>`);
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows
            .map(
              (row) =>
                `<tr>${headers
                  .map((_, colIdx) => `<td>${renderInline(row[colIdx] || "")}</td>`)
                  .join("")}</tr>`
            )
            .join("")}</tbody>`
        : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list (including GFM task checkboxes)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/, "");
        const taskMatch = body.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          items.push(
            `<li class="task-item"><span class="task-box ${checked ? "checked" : ""}" aria-hidden="true">${checked ? "&#10003;" : ""}</span><span>${renderInline(taskMatch[2])}</span></li>`
          );
        } else {
          items.push(`<li>${renderInline(body)}</li>`);
        }
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*\d+\.\s+/, "");
        items.push(`<li>${renderInline(body)}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (gather contiguous non-structural lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^(`{3,}|~{3,})/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    out.push(`<p>${paraLines.map((p) => renderInline(p)).join("<br />")}</p>`);
  }

  return `<div class="md-preview">${out.join("")}</div>`;
}

export function formatJsonPretty(source) {
  if (!source || !String(source).trim()) {
    return {
      ok: true,
      error: null,
      html: '<div class="empty-state"><span class="empty-state-title">JSON 产物为空</span><span>可切换到“编辑”模式编写合法 JSON 内容。</span></div>',
    };
  }
  try {
    const parsed = JSON.parse(source);
    const pretty = JSON.stringify(parsed, null, 2);
    const escaped = escapeHtml(pretty);
    const highlighted = escaped.replace(
      /(&quot;(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\&]|&(?!quot;))*&quot;(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
      (match) => {
        if (match.startsWith("&quot;")) {
          if (match.endsWith(":")) {
            return `<span class="json-key">${match}</span>`;
          }
          return `<span class="json-str">${match}</span>`;
        }
        if (match === "true" || match === "false") {
          return `<span class="json-bool">${match}</span>`;
        }
        if (match === "null") {
          return `<span class="json-null">${match}</span>`;
        }
        return `<span class="json-num">${match}</span>`;
      }
    );
    return {
      ok: true,
      error: null,
      html: `<pre class="json-preview">${highlighted}</pre>`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      html: `<div class="editor-banner error">JSON 格式校验失败：${escapeHtml(err instanceof Error ? err.message : String(err))}</div><pre class="json-preview">${escapeHtml(source)}</pre>`,
    };
  }
}

export function bindCodeCopyButtons(root, onCopied) {
  if (!root || root.dataset.copyDelegated === "1") return;
  root.dataset.copyDelegated = "1";
  root.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-copy-code]");
    if (!btn || !root.contains(btn)) return;
    const block = btn.closest(".md-code-block");
    const codeEl = block && block.querySelector("pre code");
    if (!codeEl) return;
    const text = codeEl.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = "已复制";
      btn.classList.add("copied");
      window.setTimeout(() => {
        btn.textContent = prev || "复制代码";
        btn.classList.remove("copied");
      }, 1500);
      if (typeof onCopied === "function") onCopied(text);
    } catch (_) {}
  });
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatClockTime(isoString) {
  if (!isoString) return "--:--:--";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatRelativeTime(isoString) {
  if (!isoString) return "从未";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
  if (Math.abs(diffSec) < 5) return "刚刚";
  if (diffSec > 0) {
    if (diffSec < 60) return `${diffSec} 秒前`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }
  const ahead = Math.abs(diffSec);
  if (ahead < 60) return `${ahead} 秒后`;
  if (ahead < 3600) return `${Math.floor(ahead / 60)} 分钟后`;
  if (ahead < 86400) return `${Math.floor(ahead / 3600)} 小时 ${Math.floor((ahead % 3600) / 60)} 分钟后`;
  return `${Math.floor(ahead / 86400)} 天后`;
}
