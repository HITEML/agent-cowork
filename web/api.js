/**
 * Typed Fetch + SSE client strictly matching server/openapi_contract.json (v3.0.0).
 */

export class ApiError extends Error {
  constructor(status, code, detail, payload = null) {
    super(detail || code || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code || "api_error";
    this.detail = detail || `请求失败（HTTP ${status}）`;
    this.payload = payload;
  }
}

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return { raw: text };
  }
}

async function requestJson(path, options = {}) {
  const init = {
    method: options.method || "GET",
    headers: {
      Accept: "application/json",
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  };

  let response;
  try {
    response = await fetch(path, init);
  } catch (err) {
    throw new ApiError(0, "network_error", err instanceof Error ? err.message : "网络请求失败");
  }

  const data = await parseJsonSafe(response);
  if (!response.ok) {
    const code = data && typeof data.error === "string" ? data.error : `http_${response.status}`;
    const detail =
      data && typeof data.detail === "string"
        ? data.detail
        : data && typeof data.stderr === "string" && data.stderr.trim()
          ? data.stderr.trim()
          : `请求失败（HTTP ${response.status}）`;
    throw new ApiError(response.status, code, detail, data);
  }
  return data;
}

export const api = {
  getHealth() {
    return requestJson("/api/health");
  },

  listProjects() {
    return requestJson("/api/projects");
  },

  selectProject(projectPath) {
    return requestJson("/api/projects/select", {
      method: "POST",
      body: { project_path: projectPath },
    });
  },

  /**
   * Note: POST /api/projects/attach may return HTTP 500 with a structured
   * ProjectAttachResponse containing stdout/stderr/returncode.
   */
  async attachProject({
    project_path,
    default_leader = "auto",
    force_config = false,
    trust_in_codex = false,
    select = true,
  }) {
    let response;
    try {
      response = await fetch("/api/projects/attach", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project_path,
          default_leader,
          force_config: Boolean(force_config),
          trust_in_codex: Boolean(trust_in_codex),
          select: Boolean(select),
        }),
      });
    } catch (err) {
      throw new ApiError(0, "network_error", err instanceof Error ? err.message : "网络请求失败");
    }

    const data = await parseJsonSafe(response);
    if (response.status === 200 || (response.status === 500 && data && typeof data.ok === "boolean")) {
      return { status: response.status, data };
    }
    const code = data && typeof data.error === "string" ? data.error : `http_${response.status}`;
    const detail = data && typeof data.detail === "string" ? data.detail : `HTTP ${response.status}`;
    throw new ApiError(response.status, code, detail, data);
  },

  getState() {
    return requestJson("/api/state");
  },

  patchStateConfig(patch) {
    return requestJson("/api/state/config", {
      method: "PATCH",
      body: patch,
    });
  },

  updateConfig(payload) {
    return requestJson("/api/state/config", {
      method: "PATCH",
      body: payload,
    });
  },

  getModels() {
    return requestJson("/api/models");
  },

  getQuota(refresh = false) {
    const url = refresh ? "/api/quota?refresh=1" : "/api/quota";
    return requestJson(url);
  },

  listArtifacts() {
    return requestJson("/api/artifacts");
  },

  getArtifact(name) {
    return requestJson(`/api/artifacts/${encodeURIComponent(name)}`);
  },

  putArtifact(name, content) {
    return requestJson(`/api/artifacts/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: { content },
    });
  },

  getGitStatus() {
    return requestJson("/api/git/status");
  },

  getReviewTags() {
    return requestJson("/api/review/tags");
  },

  listJobs({ projectPath = null, all = false } = {}) {
    const params = new URLSearchParams();
    if (projectPath) params.set("project_path", projectPath);
    if (all) params.set("all", "1");
    const qs = params.toString();
    return requestJson(qs ? `/api/jobs?${qs}` : "/api/jobs");
  },

  runJob(payload) {
    return requestJson("/api/jobs/run", {
      method: "POST",
      body: payload,
    });
  },

  cancelJob(jobId) {
    return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    });
  },

  // ─── Multi-Session Chat API (v3.0.0) ─────────────────────────────────────

  listChats() {
    return requestJson("/api/chats");
  },

  createChat(payload = {}) {
    return requestJson("/api/chats", {
      method: "POST",
      body: payload,
    });
  },

  getChat(chatId) {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`);
  },

  updateChat(chatId, payload) {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`, {
      method: "PATCH",
      body: payload,
    });
  },

  deleteChat(chatId) {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}`, {
      method: "DELETE",
    });
  },

  sendChatMessage(chatId, payload) {
    return requestJson(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
      method: "POST",
      body: payload,
    });
  },
};

/**
 * Subscribe to a single job's SSE stream (/api/jobs/{job_id}/stream).
 * Automatically closes on terminal `done` event to prevent reconnect loops.
 */
export function openJobStream(jobId, handlers = {}, sinceSeq = 0) {
  const qs = sinceSeq > 0 ? `?since_seq=${encodeURIComponent(String(sinceSeq))}` : "";
  const url = `/api/jobs/${encodeURIComponent(jobId)}/stream${qs}`;
  const es = new EventSource(url);
  let closed = false;

  const safeParse = (ev) => {
    try {
      return JSON.parse(ev.data);
    } catch (_) {
      return null;
    }
  };

  es.addEventListener("status", (ev) => {
    const data = safeParse(ev);
    if (data && handlers.onStatus) handlers.onStatus(data);
  });

  es.addEventListener("log", (ev) => {
    const data = safeParse(ev);
    if (data && handlers.onLog) handlers.onLog(data);
  });

  es.addEventListener("done", (ev) => {
    const data = safeParse(ev);
    closed = true;
    es.close();
    if (data && handlers.onDone) handlers.onDone(data);
  });

  es.onerror = () => {
    if (closed) return;
    if (handlers.onError) handlers.onError();
  };

  return {
    close() {
      if (closed) return;
      closed = true;
      es.close();
    },
  };
}

/**
 * Single global EventSource("/api/events") client with exponential backoff reconnect.
 */
export function createGlobalEventClient(handlers = {}) {
  const EVENT_NAMES = [
    "connected",
    "project_changed",
    "state_updated",
    "quota_updated",
    "artifact_updated",
    "chat_updated",
    "job_started",
    "job_updated",
    "job_finished",
  ];

  let es = null;
  let stopped = false;
  let retryTimer = null;
  let retryDelayMs = 1000;

  function setStatus(status) {
    if (handlers.onConnectionChange) handlers.onConnectionChange(status);
  }

  function scheduleReconnect() {
    if (stopped || retryTimer !== null) return;
    setStatus("reconnecting");
    const wait = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, 15000);
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      connect();
    }, wait);
  }

  function connect() {
    if (stopped) return;
    if (es) {
      es.close();
      es = null;
    }
    setStatus("connecting");
    es = new EventSource("/api/events");

    es.onopen = () => {
      retryDelayMs = 1000;
      setStatus("connected");
    };

    for (const eventName of EVENT_NAMES) {
      es.addEventListener(eventName, (ev) => {
        let payload = null;
        try {
          payload = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (eventName === "connected") {
          retryDelayMs = 1000;
          setStatus("connected");
        }
        if (handlers.onEvent) handlers.onEvent(eventName, payload);
      });
    }

    es.onerror = () => {
      if (es) {
        es.close();
        es = null;
      }
      scheduleReconnect();
    };
  }

  return {
    start() {
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (es) {
        es.close();
        es = null;
      }
      setStatus("offline");
    },
  };
}
