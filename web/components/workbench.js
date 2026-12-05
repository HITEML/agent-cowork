import { api } from "../api.js";
import {
  escapeHtml,
  formatBytes,
  formatJsonPretty,
  formatRelativeTime,
  renderMarkdown,
} from "../markdown.js";

function gitCodeClass(code) {
  const c = String(code || "").trim();
  if (c.includes("D")) return "code-D";
  if (c.includes("A")) return "code-A";
  if (c === "??") return "code-Q";
  if (c.includes("M") || c.includes("R")) return "code-M";
  return "";
}

export function createWorkbench(container, ctx) {
  let selectedName = "01_TASK_BRIEF.md";
  let loadedArtifact = null;
  let draftContent = "";
  let dirty = false;
  let viewMode = "preview"; // "preview" | "edit" | "split"
  let loadingFile = false;
  let saving = false;
  let saveError = "";
  let externalUpdateAvailable = false;
  let loadSeq = 0;

  async function loadArtifact(name, { silent = false } = {}) {
    const s = ctx.getState();
    if (!s.activeProject || !name) {
      loadedArtifact = null;
      draftContent = "";
      dirty = false;
      saveError = "";
      externalUpdateAvailable = false;
      render();
      return;
    }

    const reqId = ++loadSeq;
    selectedName = name;
    if (!silent) {
      loadingFile = true;
      saveError = "";
      render();
    }

    try {
      const detail = await api.getArtifact(name);
      if (reqId !== loadSeq) return;
      loadedArtifact = detail;
      draftContent = detail.content || "";
      dirty = false;
      externalUpdateAvailable = false;
      saveError = "";
    } catch (err) {
      if (reqId !== loadSeq) return;
      if (err.status !== 409) {
        saveError = err.detail || err.message || "Failed to load artifact";
      }
    } finally {
      if (reqId === loadSeq) {
        loadingFile = false;
        render();
      }
    }
  }

  async function saveCurrentArtifact() {
    const s = ctx.getState();
    if (!s.activeProject || !selectedName || saving) return;

    // Client-side JSON sanity check preview while still letting server validate authoritatively
    if (selectedName.endsWith(".json") && draftContent.trim()) {
      try {
        JSON.parse(draftContent);
      } catch (e) {
        // Still allow clicking save to verify server 400 or show immediate clear error
      }
    }

    saving = true;
    saveError = "";
    render();

    try {
      const saved = await api.putArtifact(selectedName, draftContent);
      loadedArtifact = saved;
      draftContent = saved.content || "";
      dirty = false;
      externalUpdateAvailable = false;
      saveError = "";
      ctx.toast(`Saved ${selectedName}`, "success", formatBytes(saved.size_bytes));
      await ctx.actions.refreshArtifacts();
      if (selectedName === "05_REVIEW_REPORT.md") {
        await ctx.actions.refreshReviewTags();
      }
      if (selectedName === "STATE.json") {
        await ctx.actions.refreshState();
      }
    } catch (err) {
      saveError = `${err.code || "save_error"}: ${err.detail || err.message}`;
      ctx.toast(`Save failed (${selectedName})`, "error", err.detail || err.message);
    } finally {
      saving = false;
      render();
    }
  }

  function renderPreviewHtml() {
    if (!loadedArtifact) {
      return '<div class="empty-state"><span class="empty-state-title">Select an artifact</span><span>Choose any whitelisted .cowork/ file from the sidebar.</span></div>';
    }
    if (!loadedArtifact.exists && !draftContent.trim()) {
      return `
        <div class="empty-state">
          <span class="empty-state-title">${escapeHtml(loadedArtifact.name)} does not exist yet</span>
          <span>Switch to <strong>Edit</strong> or <strong>Split</strong> mode to create and save it.</span>
        </div>
      `;
    }
    if (loadedArtifact.kind === "json" || selectedName.endsWith(".json")) {
      return formatJsonPretty(draftContent).html;
    }
    return renderMarkdown(draftContent);
  }

  function renderGitPanel(git) {
    const s = ctx.getState();
    if (!s.activeProject) {
      return "";
    }
    const isRepo = git && git.is_git_repo;
    const entries = (git && git.entries) || [];
    const diffStat = (git && git.diff_stat) || "";

    return `
      <section class="git-panel" aria-label="Git Status and Diff Summary">
        <div class="git-head">
          <div class="git-head-left">
            <span class="control-label">Git Inspector</span>
            ${
              git
                ? isRepo
                  ? `
                <span class="chip mono">&#9095; ${escapeHtml(git.branch || "detached")}</span>
                <span class="pill ${git.dirty ? "pill-warning" : "pill-passed"}">
                  ${git.dirty ? `Dirty (${entries.length} changed)` : "Clean tree"}
                </span>
              `
                  : `<span class="pill pill-muted">${escapeHtml(git.error || "Not a Git repository")}</span>`
                : '<span class="pill pill-idle">Loading...</span>'
            }
          </div>
          <button type="button" class="btn btn-xs" id="btn-refresh-git" ${s.refreshingGit ? "disabled" : ""}>
            <span class="${s.refreshingGit ? "spin" : ""}" aria-hidden="true">&#8635;</span> Refresh Git
          </button>
        </div>

        ${
          isRepo
            ? `
          <div class="git-grid">
            <div class="git-box">
              <div class="git-box-title">Changed Files (${entries.length})</div>
              ${
                entries.length
                  ? `
                <ul class="git-entries">
                  ${entries
                    .map(
                      (e) => `
                    <li class="git-entry" title="${escapeHtml(`${e.code} ${e.path}`)}">
                      <span class="git-code ${gitCodeClass(e.code)}">${escapeHtml(e.code)}</span>
                      <span class="git-path">${escapeHtml(e.path)}</span>
                    </li>
                  `
                    )
                    .join("")}
                </ul>
              `
                  : '<div style="color:var(--text-muted);font-size:11.5px;">Working tree clean.</div>'
              }
            </div>

            <div class="git-box">
              <div class="git-box-title">Diff Stat</div>
              ${
                diffStat.trim()
                  ? `<pre class="git-diff-pre">${escapeHtml(diffStat)}</pre>`
                  : '<div style="color:var(--text-muted);font-size:11.5px;">No unstaged/staged diff stat.</div>'
              }
            </div>
          </div>
        `
            : ""
        }
      </section>
    `;
  }

  function render() {
    const s = ctx.getState();
    const artifacts = s.artifacts || [];
    const hasProject = Boolean(s.activeProject);

    if (!hasProject) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-title">No Active Project Selected</span>
          <span>Select or attach a local project from the top bar to browse <code>.cowork/</code> artifacts and Git status.</span>
        </div>
      `;
      return;
    }

    const activeMeta = artifacts.find((a) => a.name === selectedName) || loadedArtifact;
    const lineCount = draftContent ? draftContent.split("\n").length : 0;
    const charCount = draftContent.length;

    container.innerHTML = `
      <div class="workbench-layout">
        <div class="workbench-upper">
          <aside class="artifact-sidebar" aria-label=".cowork Artifacts">
            <div class="sidebar-head">
              <span>.cowork/ Artifacts</span>
              <button type="button" class="btn btn-ghost btn-xs" id="btn-refresh-artifacts" title="Refresh artifact list">&#8635;</button>
            </div>
            <ul class="artifact-list">
              ${artifacts
                .map(
                  (art) => `
                <li>
                  <button
                    type="button"
                    class="artifact-item ${art.name === selectedName ? "active" : ""}"
                    data-artifact-name="${escapeHtml(art.name)}"
                  >
                    <div class="artifact-item-top">
                      <span class="artifact-dot ${art.exists ? "exists" : "missing"}" title="${art.exists ? "Exists on disk" : "Not created yet"}"></span>
                      <span class="artifact-name">${escapeHtml(art.name)}</span>
                    </div>
                    <div class="artifact-item-sub">
                      <span>${art.exists ? escapeHtml(formatBytes(art.size_bytes)) : "missing"}</span>
                      <span>${art.updated_at ? escapeHtml(formatRelativeTime(art.updated_at)) : art.kind.toUpperCase()}</span>
                    </div>
                  </button>
                </li>
              `
                )
                .join("")}
            </ul>
          </aside>

          <div class="artifact-editor-col">
            <div class="editor-toolbar">
              <div class="editor-title">
                <span class="editor-filename">${escapeHtml(selectedName)}</span>
                ${
                  activeMeta
                    ? `<span class="chip">${escapeHtml((activeMeta.kind || "").toUpperCase())}</span>`
                    : ""
                }
                <span id="artifact-dirty-pill" class="pill pill-warning ${dirty ? "" : "hidden"}">&#9679; Unsaved</span>
              </div>

              <div class="editor-actions">
                <div class="segmented" role="group" aria-label="Editor View Mode">
                  <button type="button" class="segmented-btn ${viewMode === "preview" ? "active" : ""}" data-view-mode="preview">Preview</button>
                  <button type="button" class="segmented-btn ${viewMode === "edit" ? "active" : ""}" data-view-mode="edit">Edit</button>
                  <button type="button" class="segmented-btn ${viewMode === "split" ? "active" : ""}" data-view-mode="split">Split</button>
                </div>
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  id="btn-save-artifact"
                  title="Save artifact (Ctrl+S)"
                  ${saving || (!dirty && loadedArtifact && loadedArtifact.exists) ? "disabled" : ""}
                >
                  ${saving ? '<span class="spin">&#9696;</span> Saving...' : "Save"}
                </button>
              </div>
            </div>

            ${
              externalUpdateAvailable
                ? `
              <div class="editor-banner warn">
                <span>This file was updated on disk while you have unsaved edits.</span>
                <button type="button" class="btn btn-xs btn-warning" id="btn-reload-disk">Reload from disk</button>
              </div>
            `
                : ""
            }

            ${
              saveError
                ? `
              <div class="editor-banner error">
                <span class="mono">${escapeHtml(saveError)}</span>
                <button type="button" class="btn btn-ghost btn-xs" id="btn-dismiss-error">&#10005;</button>
              </div>
            `
                : ""
            }

            <div class="editor-body mode-${escapeHtml(viewMode)}">
              ${
                loadingFile
                  ? '<div class="empty-state"><span class="spin">&#9696;</span><span>Loading artifact...</span></div>'
                  : `
                ${
                  viewMode === "edit" || viewMode === "split"
                    ? `
                  <div class="editor-input-wrap">
                    <textarea
                      id="artifact-editor-textarea"
                      class="artifact-textarea"
                      spellcheck="false"
                      placeholder="Write ${escapeHtml(selectedName)} content here..."
                    >${escapeHtml(draftContent)}</textarea>
                    <div class="editor-footer">
                      <span id="artifact-stats">${lineCount} lines · ${charCount} chars</span>
                      <span>Ctrl+S to save</span>
                    </div>
                  </div>
                `
                    : ""
                }
                ${
                  viewMode === "preview" || viewMode === "split"
                    ? `<div class="preview-pane" id="artifact-preview-pane">${renderPreviewHtml()}</div>`
                    : ""
                }
              `
              }
            </div>
          </div>
        </div>

        ${renderGitPanel(s.gitStatus)}
      </div>
    `;

    // Wire events
    container.querySelectorAll("[data-artifact-name]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextName = btn.dataset.artifactName;
        if (!nextName || nextName === selectedName) return;
        if (dirty) {
          const proceed = window.confirm(
            `You have unsaved changes in ${selectedName}. Discard them and open ${nextName}?`
          );
          if (!proceed) return;
        }
        loadArtifact(nextName);
      });
    });

    container.querySelectorAll("[data-view-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.viewMode;
        if (next && next !== viewMode) {
          viewMode = next;
          render();
        }
      });
    });

    container.querySelector("#btn-save-artifact")?.addEventListener("click", saveCurrentArtifact);

    container.querySelector("#btn-reload-disk")?.addEventListener("click", () => {
      loadArtifact(selectedName);
    });

    container.querySelector("#btn-dismiss-error")?.addEventListener("click", () => {
      saveError = "";
      render();
    });

    container.querySelector("#btn-refresh-artifacts")?.addEventListener("click", () => {
      ctx.actions.refreshArtifacts();
      loadArtifact(selectedName, { silent: true });
    });

    container.querySelector("#btn-refresh-git")?.addEventListener("click", () => {
      ctx.actions.refreshGit();
    });

    const textarea = container.querySelector("#artifact-editor-textarea");
    if (textarea) {
      textarea.addEventListener("input", () => {
        draftContent = textarea.value;
        const nextDirty = draftContent !== ((loadedArtifact && loadedArtifact.content) || "");
        if (nextDirty !== dirty) {
          dirty = nextDirty;
          const saveBtn = container.querySelector("#btn-save-artifact");
          if (saveBtn) saveBtn.disabled = saving || (!dirty && Boolean(loadedArtifact && loadedArtifact.exists));
          const dirtyPill = container.querySelector("#artifact-dirty-pill");
          if (dirtyPill) dirtyPill.classList.toggle("hidden", !dirty);
        }
        const statsEl = container.querySelector("#artifact-stats");
        if (statsEl) {
          const lc = draftContent ? draftContent.split("\n").length : 0;
          statsEl.textContent = `${lc} lines · ${draftContent.length} chars`;
        }
        if (viewMode === "split") {
          const previewEl = container.querySelector("#artifact-preview-pane");
          if (previewEl) previewEl.innerHTML = renderPreviewHtml();
        }
      });

      textarea.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.value = `${textarea.value.slice(0, start)}  ${textarea.value.slice(end)}`;
          textarea.selectionStart = textarea.selectionEnd = start + 2;
          textarea.dispatchEvent(new Event("input"));
        }
      });
    }
  }

  return {
    render,
    openArtifact(name) {
      if (dirty && name !== selectedName) {
        const ok = window.confirm(`Discard unsaved changes in ${selectedName} and open ${name}?`);
        if (!ok) return;
      }
      loadArtifact(name);
    },
    onProjectChanged() {
      loadedArtifact = null;
      draftContent = "";
      dirty = false;
      saveError = "";
      externalUpdateAvailable = false;
      loadArtifact(selectedName || "01_TASK_BRIEF.md");
    },
    onExternalArtifactUpdated(name) {
      if (name !== selectedName) return;
      if (dirty) {
        externalUpdateAvailable = true;
        render();
      } else {
        loadArtifact(selectedName, { silent: true });
      }
    },
    saveIfActive() {
      if (dirty || (loadedArtifact && !loadedArtifact.exists)) {
        saveCurrentArtifact();
        return true;
      }
      return false;
    },
    isDirty() {
      return dirty;
    },
  };
}
