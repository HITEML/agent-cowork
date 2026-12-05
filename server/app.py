"""Starlette ASGI local web control plane for dev-cowork (127.0.0.1 only by default)."""

from __future__ import annotations

import asyncio
import json
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Callable

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from server import __version__
from server.runner import (
    EventBus,
    JobManager,
    ProcessSpawner,
    _format_sse,
    check_agy_usage,
    detect_binaries,
    empty_usage_snapshot,
    resolve_claude_transport,
)
from server.state import (
    ArtifactValidationError,
    DEFAULT_STAGE_MODELS,
    MODEL_PRESETS,
    PathSecurityError,
    STANDARD_ROLES,
    TAG_TO_ROLE,
    VALID_EFFORTS,
    VALID_LEADERS,
    VALID_TRANSPORTS,
    build_stage_routing_prompt_block,
    chat_to_summary,
    create_chat,
    default_stage_models,
    delete_chat,
    get_git_status,
    init_or_load_state,
    list_artifacts,
    list_chats,
    load_chat,
    parse_review_tags,
    read_artifact,
    update_chat_meta,
    update_state,
    utc_now,
    validate_chat_id,
    validate_project_dir,
    write_artifact,
)

SERVER_DIR = Path(__file__).resolve().parent
FRAMEWORK_ROOT = SERVER_DIR.parent
DEFAULT_WEB_DIR = FRAMEWORK_ROOT / "web"
OPENAPI_CONTRACT_PATH = SERVER_DIR / "openapi_contract.json"

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765


class ControlPlaneContext:
    """Holds active project selection, quota cache, event bus, and JobManager."""

    def __init__(
        self,
        *,
        initial_project: str | Path | None = None,
        usage_checker: Callable[[], dict[str, Any]] | None = None,
        process_spawner: ProcessSpawner | None = None,
        attach_runner: Callable[..., dict[str, Any]] | None = None,
        binaries_detector: Callable[[], dict[str, str | None]] | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self.event_bus = EventBus()
        self.job_manager = JobManager(
            event_bus=self.event_bus,
            process_spawner=process_spawner,
            attach_runner=attach_runner,
        )
        self._usage_checker = usage_checker or check_agy_usage
        self._binaries_detector = binaries_detector or detect_binaries
        self._active_project: Path | None = None
        self._recent_projects: dict[str, dict[str, Any]] = {}
        self._quota_cache: dict[str, Any] = empty_usage_snapshot()
        self._quota_cached: bool = False

        candidate = initial_project or os.environ.get("COWORK_PROJECT_PATH", "").strip()
        if candidate:
            try:
                self.select_project(str(candidate), emit_event=False)
            except (FileNotFoundError, PathSecurityError):
                pass

    def _inspect_project(self, root: Path, *, last_used_at: str | None = None) -> dict[str, Any]:
        resolved = root.resolve()
        cowork_dir = resolved / ".cowork"
        return {
            "path": str(resolved),
            "name": resolved.name or str(resolved),
            "attached": (cowork_dir / "config.json").is_file()
            or (resolved / ".agents" / "skills").exists(),
            "has_state": (cowork_dir / "STATE.json").is_file(),
            "has_git": (resolved / ".git").exists(),
            "last_used_at": last_used_at or utc_now(),
        }

    @property
    def active_project(self) -> Path | None:
        with self._lock:
            return self._active_project

    def list_projects(self) -> dict[str, Any]:
        with self._lock:
            active = str(self._active_project) if self._active_project else None
            refreshed: list[dict[str, Any]] = []
            for key, meta in list(self._recent_projects.items()):
                p = Path(meta["path"])
                if p.is_dir():
                    updated = self._inspect_project(p, last_used_at=meta.get("last_used_at"))
                    self._recent_projects[key] = updated
                    refreshed.append(updated)
            refreshed.sort(key=lambda item: item.get("last_used_at") or "", reverse=True)
            return {
                "active_project": active,
                "projects": refreshed,
            }

    def select_project(self, raw_path: str, *, emit_event: bool = True) -> dict[str, Any]:
        root = validate_project_dir(raw_path)
        state = init_or_load_state(root, persist_if_missing=True)
        meta = self._inspect_project(root, last_used_at=utc_now())
        with self._lock:
            self._active_project = root
            self._recent_projects[str(root).lower()] = meta
        payload = {
            "active_project": str(root),
            "project": meta,
            "state": state,
            "routing": self.compute_routing(state),
        }
        if emit_event:
            self.event_bus.publish("project_changed", payload)
        return payload

    def _build_cli_status(self) -> dict[str, dict[str, Any]]:
        bins = self._binaries_detector() or {}
        return {
            "codex": {"name": "Codex CLI", "available": bool(bins.get("codex"))},
            "agy": {"name": "Antigravity agy", "available": bool(bins.get("agy"))},
            "claude": {"name": "Claude CLI", "available": bool(bins.get("claude"))},
        }

    def get_quota(self, *, refresh: bool = False) -> dict[str, Any]:
        if refresh:
            fresh = self._usage_checker()
            with self._lock:
                self._quota_cache = fresh
                self._quota_cached = True
        with self._lock:
            snapshot = dict(self._quota_cache)
            cached = self._quota_cached

        state = self.get_state_or_default()
        result = {
            **snapshot,
            "cached": cached and not refresh,
            "routing": self.compute_routing(state, usage=snapshot),
            "cli_status": self._build_cli_status(),
        }
        if refresh:
            self.event_bus.publish("quota_updated", result)
        return result

    def get_state_or_default(self) -> dict[str, Any]:
        root = self.active_project
        if root is None:
            return {
                "schema_version": "1.0",
                "project_path": None,
                "active_leader": "codex",
                "claude_transport": "auto",
                "frontend_fallback_neon": False,
                "stage_models": default_stage_models(),
                "stage_status": {role: "idle" for role in STANDARD_ROLES},
                "threads": {},
                "history": [],
                "created_at": None,
                "updated_at": None,
            }
        return init_or_load_state(root, persist_if_missing=True)

    def compute_routing(
        self, state: dict[str, Any], *, usage: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        with self._lock:
            snap = usage if usage is not None else dict(self._quota_cache)
        mode = str(state.get("claude_transport", "auto"))
        allow_neon = bool(state.get("frontend_fallback_neon", False))
        return {
            "designer": resolve_claude_transport(
                mode, snap, allow_neon_fallback=False, role="designer"
            ),
            "operator_frontend": resolve_claude_transport(
                mode, snap, allow_neon_fallback=allow_neon, role="operator_frontend"
            ),
            "reviewer_claude": resolve_claude_transport(
                mode, snap, allow_neon_fallback=False, role="reviewer_claude"
            ),
        }


def _error_response(status_code: int, error: str, detail: str) -> JSONResponse:
    return JSONResponse(
        {"error": error, "detail": detail},
        status_code=status_code,
    )


async def _read_json_body(request: Request) -> tuple[dict[str, Any] | None, JSONResponse | None]:
    try:
        body = await request.json()
    except Exception:
        return None, _error_response(400, "invalid_json", "Request body must be valid JSON")
    if not isinstance(body, dict):
        return None, _error_response(400, "invalid_body", "Request body must be a JSON object")
    return body, None


def create_app(
    *,
    initial_project: str | Path | None = None,
    usage_checker: Callable[[], dict[str, Any]] | None = None,
    process_spawner: ProcessSpawner | None = None,
    attach_runner: Callable[..., dict[str, Any]] | None = None,
    binaries_detector: Callable[[], dict[str, str | None]] | None = None,
    web_dir: str | Path | None = None,
) -> Starlette:
    ctx = ControlPlaneContext(
        initial_project=initial_project,
        usage_checker=usage_checker,
        process_spawner=process_spawner,
        attach_runner=attach_runner,
        binaries_detector=binaries_detector,
    )

    def _require_project() -> tuple[Path | None, JSONResponse | None]:
        root = ctx.active_project
        if root is None:
            return None, _error_response(
                409,
                "no_project_selected",
                "No active project selected. Call POST /api/projects/select first.",
            )
        return root, None

    # ─── Route Handlers ──────────────────────────────────────────────────────

    async def api_health(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "status": "ok",
                "version": __version__,
                "host_binding": f"{DEFAULT_HOST}:{DEFAULT_PORT}",
                "active_project": str(ctx.active_project) if ctx.active_project else None,
                "binaries": ctx._binaries_detector(),
                "server_time": utc_now(),
            }
        )

    async def api_projects_list(request: Request) -> JSONResponse:
        return JSONResponse(ctx.list_projects())

    async def api_projects_select(request: Request) -> JSONResponse:
        body, err = await _read_json_body(request)
        if err:
            return err
        assert body is not None
        raw_path = body.get("project_path")
        if not isinstance(raw_path, str) or not raw_path.strip():
            return _error_response(400, "missing_project_path", "project_path is required")
        try:
            result = ctx.select_project(raw_path)
        except PathSecurityError as exc:
            return _error_response(403, exc.code, str(exc))
        except FileNotFoundError as exc:
            return _error_response(404, "project_not_found", str(exc))
        return JSONResponse(result)

    async def api_projects_attach(request: Request) -> JSONResponse:
        body, err = await _read_json_body(request)
        if err:
            return err
        assert body is not None
        raw_path = body.get("project_path")
        if not isinstance(raw_path, str) or not raw_path.strip():
            return _error_response(400, "missing_project_path", "project_path is required")
        if "\x00" in raw_path:
            return _error_response(403, "path_traversal_blocked", "project_path contains null byte")

        default_leader = str(body.get("default_leader") or "auto")
        if default_leader not in {"auto", *VALID_LEADERS}:
            return _error_response(
                400,
                "invalid_default_leader",
                "default_leader must be one of: auto, codex, antigravity, claude",
            )
        force_config = bool(body.get("force_config", False))
        trust_in_codex = bool(body.get("trust_in_codex", False))
        auto_select = bool(body.get("select", True))

        outcome = await asyncio.to_thread(
            ctx.job_manager.attach_project,
            raw_path,
            default_leader=default_leader,
            force_config=force_config,
            trust_in_codex=trust_in_codex,
        )

        selected_state: dict[str, Any] | None = None
        if outcome.get("ok") and auto_select:
            try:
                selected = ctx.select_project(outcome["project_path"])
                selected_state = selected["state"]
            except (FileNotFoundError, PathSecurityError):
                pass

        response_payload = {
            **outcome,
            "attached": bool(outcome.get("ok")),
            "state": selected_state,
        }
        status_code = 200 if outcome.get("ok") else 500
        return JSONResponse(response_payload, status_code=status_code)

    async def api_models_get(request: Request) -> JSONResponse:
        state = ctx.get_state_or_default()
        return JSONResponse(
            {
                "presets": MODEL_PRESETS,
                "efforts": list(VALID_EFFORTS),
                "default_stage_models": default_stage_models(),
                "stage_models": state["stage_models"],
                "leader_prompt_preview": build_stage_routing_prompt_block(state),
            }
        )

    async def api_state_get(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        state = init_or_load_state(root, persist_if_missing=True)
        return JSONResponse(
            {
                **state,
                "routing": ctx.compute_routing(state),
                "leader_prompt_preview": build_stage_routing_prompt_block(state),
            }
        )

    async def api_state_config_patch(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        body, body_err = await _read_json_body(request)
        if body_err:
            return body_err
        assert body is not None

        allowed_fields = {
            "active_leader",
            "claude_transport",
            "frontend_fallback_neon",
            "stage_status",
            "stage_models",
            "reset_stage_models",
        }
        unknown = set(body.keys()) - allowed_fields
        if unknown:
            return _error_response(
                400,
                "unknown_config_fields",
                f"Unsupported fields: {', '.join(sorted(unknown))}",
            )

        stage_updates = body.get("stage_status")
        if stage_updates is not None and not isinstance(stage_updates, dict):
            return _error_response(400, "invalid_stage_status", "stage_status must be an object")

        stage_models = body.get("stage_models")
        if stage_models is not None and not isinstance(stage_models, dict):
            return _error_response(400, "invalid_stage_models", "stage_models must be an object")

        reset_stage_models = body.get("reset_stage_models", False)
        if not isinstance(reset_stage_models, bool):
            return _error_response(
                400, "invalid_reset_stage_models", "reset_stage_models must be a boolean"
            )

        try:
            updated = update_state(
                root,
                active_leader=body.get("active_leader"),
                claude_transport=body.get("claude_transport"),
                frontend_fallback_neon=body.get("frontend_fallback_neon"),
                stage_models=stage_models,
                reset_stage_models=reset_stage_models,
                stage_updates=stage_updates,
            )
        except ValueError as exc:
            return _error_response(400, "invalid_config", str(exc))

        preview = build_stage_routing_prompt_block(updated)
        payload = {
            **updated,
            "state": updated,
            "routing": ctx.compute_routing(updated),
            "leader_prompt_preview": preview,
        }
        ctx.event_bus.publish("state_updated", payload)
        return JSONResponse(payload)

    async def api_quota_get(request: Request) -> JSONResponse:
        refresh_param = (request.query_params.get("refresh") or "").strip().lower()
        refresh = refresh_param in {"1", "true", "yes"}
        result = await asyncio.to_thread(ctx.get_quota, refresh=refresh)
        return JSONResponse(result)

    async def api_artifacts_list(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        return JSONResponse(
            {
                "project_path": str(root),
                "artifacts": list_artifacts(root),
            }
        )

    async def api_artifact_get(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        name = request.path_params.get("name", "")
        try:
            artifact = read_artifact(root, name)
        except PathSecurityError as exc:
            return _error_response(403, exc.code, str(exc))
        except ArtifactValidationError as exc:
            return _error_response(400, exc.code, str(exc))
        return JSONResponse(artifact)

    async def api_artifact_put(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        name = request.path_params.get("name", "")
        body, body_err = await _read_json_body(request)
        if body_err:
            return body_err
        assert body is not None
        if "content" not in body or not isinstance(body["content"], str):
            return _error_response(400, "invalid_content", "content string is required")

        try:
            artifact = write_artifact(root, name, body["content"])
        except PathSecurityError as exc:
            return _error_response(403, exc.code, str(exc))
        except ArtifactValidationError as exc:
            return _error_response(400, exc.code, str(exc))

        ctx.event_bus.publish(
            "artifact_updated",
            {
                "project_path": str(root),
                "name": artifact["name"],
                "size_bytes": artifact["size_bytes"],
                "updated_at": artifact["updated_at"],
            },
        )
        return JSONResponse(artifact)

    async def api_git_status(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        info = await asyncio.to_thread(get_git_status, root)
        return JSONResponse(info)

    async def api_review_tags(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        report = read_artifact(root, "05_REVIEW_REPORT.md")
        items = parse_review_tags(report["content"]) if report["exists"] else []
        counts = {tag: 0 for tag in TAG_TO_ROLE}
        for item in items:
            counts[item["tag"]] = counts.get(item["tag"], 0) + 1
        return JSONResponse(
            {
                "project_path": str(root),
                "exists": report["exists"],
                "total": len(items),
                "counts": counts,
                "items": items,
            }
        )

    async def api_jobs_list(request: Request) -> JSONResponse:
        scope_project = request.query_params.get("project_path")
        if scope_project is None and ctx.active_project is not None:
            only_active = (request.query_params.get("all") or "").strip().lower() not in {
                "1",
                "true",
            }
            scope_project = str(ctx.active_project) if only_active else None
        return JSONResponse({"jobs": ctx.job_manager.list_jobs(project_path=scope_project)})

    async def api_jobs_run(request: Request) -> JSONResponse:
        body, err = await _read_json_body(request)
        if err:
            return err
        assert body is not None

        raw_project = body.get("project_path")
        if raw_project:
            try:
                project_root = validate_project_dir(str(raw_project))
            except PathSecurityError as exc:
                return _error_response(403, exc.code, str(exc))
            except FileNotFoundError as exc:
                return _error_response(404, "project_not_found", str(exc))
        else:
            project_root, proj_err = _require_project()
            if proj_err:
                return proj_err
            assert project_root is not None

        role = body.get("role")
        prompt = body.get("prompt")
        if not isinstance(role, str) or role not in STANDARD_ROLES:
            return _error_response(
                400,
                "invalid_role",
                f"role must be one of: {', '.join(STANDARD_ROLES)}",
            )
        if not isinstance(prompt, str) or not prompt.strip():
            return _error_response(400, "invalid_prompt", "prompt must be a non-empty string")

        claude_transport = body.get("claude_transport")
        if claude_transport is not None and claude_transport not in VALID_TRANSPORTS:
            return _error_response(
                400,
                "invalid_claude_transport",
                f"claude_transport must be one of: {', '.join(VALID_TRANSPORTS)}",
            )

        allow_neon = body.get("allow_neon_fallback")
        if allow_neon is not None and not isinstance(allow_neon, bool):
            return _error_response(
                400, "invalid_allow_neon_fallback", "allow_neon_fallback must be a boolean"
            )

        model_override = body.get("model")
        if model_override is not None and (
            not isinstance(model_override, str) or not model_override.strip()
        ):
            return _error_response(400, "invalid_model", "model must be a non-empty string")

        effort_override = body.get("effort")
        if effort_override is not None and (
            not isinstance(effort_override, str) or effort_override not in VALID_EFFORTS
        ):
            return _error_response(
                400,
                "invalid_effort",
                f"effort must be one of: {', '.join(VALID_EFFORTS)}",
            )

        review_tag_id = body.get("review_tag_id")
        if review_tag_id is not None and not isinstance(review_tag_id, str):
            return _error_response(400, "invalid_review_tag_id", "review_tag_id must be a string")

        quota_snap = ctx.get_quota(refresh=False)
        try:
            summary = ctx.job_manager.start_job(
                role=role,
                prompt=prompt,
                project_root=project_root,
                usage=quota_snap,
                claude_transport=claude_transport,
                allow_neon_fallback=allow_neon,
                model_override=model_override,
                effort_override=effort_override,
                review_tag_id=review_tag_id,
            )
        except ValueError as exc:
            return _error_response(400, "job_start_failed", str(exc))

        return JSONResponse(summary, status_code=202)

    async def api_chats_list(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        return JSONResponse(
            {
                "project_path": str(root),
                "chats": list_chats(root),
            }
        )

    async def api_chats_create(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None

        raw_bytes = await request.body()
        if not raw_bytes or not raw_bytes.strip():
            body: dict[str, Any] = {}
        else:
            parsed_body, body_err = await _read_json_body(request)
            if body_err:
                return body_err
            assert parsed_body is not None
            body = parsed_body

        unknown = set(body.keys()) - {"title", "role"}
        if unknown:
            return _error_response(
                400,
                "unknown_chat_fields",
                f"Unsupported fields: {', '.join(sorted(unknown))}",
            )

        title = body.get("title")
        if title is not None and not isinstance(title, str):
            return _error_response(400, "invalid_title", "title must be a string")

        role = body.get("role", "leader")
        if not isinstance(role, str) or role not in STANDARD_ROLES:
            return _error_response(
                400,
                "invalid_role",
                f"role must be one of: {', '.join(STANDARD_ROLES)}",
            )

        try:
            chat = create_chat(root, title=title, role=role)
        except ValueError as exc:
            return _error_response(400, "invalid_chat", str(exc))

        ctx.event_bus.publish(
            "chat_updated",
            {
                "project_path": str(root),
                "chat_id": chat["chat_id"],
                "action": "created",
                "chat": chat_to_summary(chat),
            },
        )
        return JSONResponse(chat, status_code=201)

    async def api_chat_get(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        chat_id = request.path_params.get("chat_id", "")
        try:
            chat = load_chat(root, chat_id)
        except (ArtifactValidationError, PathSecurityError) as exc:
            return _error_response(400, exc.code, str(exc))
        except FileNotFoundError as exc:
            return _error_response(404, "chat_not_found", str(exc))
        return JSONResponse(chat)

    async def api_chat_patch(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        chat_id = request.path_params.get("chat_id", "")
        try:
            validate_chat_id(chat_id)
        except ArtifactValidationError as exc:
            return _error_response(400, exc.code, str(exc))

        body, body_err = await _read_json_body(request)
        if body_err:
            return body_err
        assert body is not None

        unknown = set(body.keys()) - {"title", "role"}
        if unknown:
            return _error_response(
                400,
                "unknown_chat_fields",
                f"Unsupported fields: {', '.join(sorted(unknown))}",
            )
        if not body:
            return _error_response(400, "empty_patch", "Provide title and/or role to update")

        try:
            chat = update_chat_meta(
                root,
                chat_id,
                title=body.get("title"),
                role=body.get("role"),
            )
        except (ArtifactValidationError, PathSecurityError) as exc:
            return _error_response(400, exc.code, str(exc))
        except ValueError as exc:
            return _error_response(400, "invalid_chat_update", str(exc))
        except FileNotFoundError as exc:
            return _error_response(404, "chat_not_found", str(exc))

        ctx.event_bus.publish(
            "chat_updated",
            {
                "project_path": str(root),
                "chat_id": chat["chat_id"],
                "action": "updated",
                "chat": chat_to_summary(chat),
            },
        )
        return JSONResponse(chat)

    async def api_chat_delete(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        chat_id = request.path_params.get("chat_id", "")
        try:
            deleted = delete_chat(root, chat_id)
        except (ArtifactValidationError, PathSecurityError) as exc:
            return _error_response(400, exc.code, str(exc))
        if not deleted:
            return _error_response(404, "chat_not_found", f"Chat not found: {chat_id}")

        ctx.event_bus.publish(
            "chat_updated",
            {
                "project_path": str(root),
                "chat_id": chat_id,
                "action": "deleted",
                "chat": None,
            },
        )
        return JSONResponse({"deleted": True, "chat_id": chat_id})

    async def api_chat_send_message(request: Request) -> JSONResponse:
        root, err = _require_project()
        if err:
            return err
        assert root is not None
        chat_id = request.path_params.get("chat_id", "")
        try:
            validate_chat_id(chat_id)
        except ArtifactValidationError as exc:
            return _error_response(400, exc.code, str(exc))

        body, body_err = await _read_json_body(request)
        if body_err:
            return body_err
        assert body is not None

        content = body.get("content")
        if not isinstance(content, str) or not content.strip():
            return _error_response(400, "invalid_content", "content must be a non-empty string")

        role_override = body.get("role")
        if role_override is not None and (
            not isinstance(role_override, str) or role_override not in STANDARD_ROLES
        ):
            return _error_response(
                400,
                "invalid_role",
                f"role must be one of: {', '.join(STANDARD_ROLES)}",
            )

        model_override = body.get("model")
        if model_override is not None and (
            not isinstance(model_override, str) or not model_override.strip()
        ):
            return _error_response(400, "invalid_model", "model must be a non-empty string")

        effort_override = body.get("effort")
        if effort_override is not None and (
            not isinstance(effort_override, str) or effort_override not in VALID_EFFORTS
        ):
            return _error_response(
                400,
                "invalid_effort",
                f"effort must be one of: {', '.join(VALID_EFFORTS)}",
            )

        claude_transport = body.get("claude_transport")
        if claude_transport is not None and claude_transport not in VALID_TRANSPORTS:
            return _error_response(
                400,
                "invalid_claude_transport",
                f"claude_transport must be one of: {', '.join(VALID_TRANSPORTS)}",
            )

        frontend_fallback_neon = body.get("frontend_fallback_neon")
        if frontend_fallback_neon is not None and not isinstance(frontend_fallback_neon, bool):
            return _error_response(
                400,
                "invalid_frontend_fallback_neon",
                "frontend_fallback_neon must be a boolean",
            )

        quota_snap = ctx.get_quota(refresh=False)
        try:
            result = ctx.job_manager.send_chat_message(
                project_root=root,
                chat_id=chat_id,
                content=content,
                usage=quota_snap,
                role_override=role_override,
                model_override=model_override,
                effort_override=effort_override,
                claude_transport=claude_transport,
                frontend_fallback_neon=frontend_fallback_neon,
            )
        except (ArtifactValidationError, PathSecurityError) as exc:
            return _error_response(400, exc.code, str(exc))
        except FileNotFoundError as exc:
            return _error_response(404, "chat_not_found", str(exc))
        except ValueError as exc:
            return _error_response(400, "chat_message_failed", str(exc))

        return JSONResponse(result, status_code=202)

    async def api_job_cancel(request: Request) -> JSONResponse:
        job_id = request.path_params["job_id"]
        summary = ctx.job_manager.cancel(job_id)
        if summary is None:
            return _error_response(404, "job_not_found", f"Unknown job_id: {job_id}")
        return JSONResponse(summary)

    async def api_job_stream(request: Request) -> Response:
        job_id = request.path_params["job_id"]
        if ctx.job_manager.get_job(job_id) is None:
            return _error_response(404, "job_not_found", f"Unknown job_id: {job_id}")

        raw_since = request.query_params.get("since_seq", "0")
        try:
            since_seq = max(0, int(raw_since))
        except ValueError:
            since_seq = 0

        return StreamingResponse(
            ctx.job_manager.stream_job(job_id, since_seq=since_seq),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async def api_events_stream(request: Request) -> StreamingResponse:
        once = (request.query_params.get("once") or "").strip().lower() in {"1", "true"}

        async def event_generator():
            loop = asyncio.get_running_loop()
            q = ctx.event_bus.subscribe(loop)
            try:
                initial_payload = {
                    "active_project": str(ctx.active_project) if ctx.active_project else None,
                    "state": ctx.get_state_or_default(),
                    "server_time": utc_now(),
                }
                yield _format_sse("connected", initial_payload)
                if once:
                    return
                while True:
                    if await request.is_disconnected():
                        return
                    try:
                        item = await asyncio.wait_for(q.get(), timeout=15.0)
                        yield _format_sse(item["event"], item["data"])
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            finally:
                ctx.event_bus.unsubscribe(loop, q)

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async def api_openapi_json(request: Request) -> Response:
        if not OPENAPI_CONTRACT_PATH.is_file():
            return _error_response(
                404, "openapi_missing", "openapi_contract.json not found on server"
            )
        raw = OPENAPI_CONTRACT_PATH.read_text(encoding="utf-8")
        return Response(content=raw, media_type="application/json")

    async def api_not_found(request: Request) -> JSONResponse:
        return _error_response(404, "not_found", f"Unknown API route: {request.url.path}")

    @asynccontextmanager
    async def lifespan(starlette_app: Starlette):
        yield
        ctx.job_manager.cancel_all()

    resolved_web_dir = Path(web_dir).resolve() if web_dir else DEFAULT_WEB_DIR
    resolved_web_dir.mkdir(parents=True, exist_ok=True)

    routes = [
        Route("/api/health", api_health, methods=["GET"]),
        Route("/api/projects", api_projects_list, methods=["GET"]),
        Route("/api/projects/select", api_projects_select, methods=["POST"]),
        Route("/api/projects/attach", api_projects_attach, methods=["POST"]),
        Route("/api/state", api_state_get, methods=["GET"]),
        Route("/api/state/config", api_state_config_patch, methods=["PATCH"]),
        Route("/api/models", api_models_get, methods=["GET"]),
        Route("/api/quota", api_quota_get, methods=["GET"]),
        Route("/api/artifacts", api_artifacts_list, methods=["GET"]),
        Route("/api/artifacts/{name:path}", api_artifact_get, methods=["GET"]),
        Route("/api/artifacts/{name:path}", api_artifact_put, methods=["PUT"]),
        Route("/api/git/status", api_git_status, methods=["GET"]),
        Route("/api/review/tags", api_review_tags, methods=["GET"]),
        Route("/api/jobs", api_jobs_list, methods=["GET"]),
        Route("/api/jobs/run", api_jobs_run, methods=["POST"]),
        Route("/api/jobs/{job_id}/cancel", api_job_cancel, methods=["POST"]),
        Route("/api/jobs/{job_id}/stream", api_job_stream, methods=["GET"]),
        Route("/api/chats", api_chats_list, methods=["GET"]),
        Route("/api/chats", api_chats_create, methods=["POST"]),
        Route("/api/chats/{chat_id:path}/messages", api_chat_send_message, methods=["POST"]),
        Route("/api/chats/{chat_id:path}", api_chat_get, methods=["GET"]),
        Route("/api/chats/{chat_id:path}", api_chat_patch, methods=["PATCH"]),
        Route("/api/chats/{chat_id:path}", api_chat_delete, methods=["DELETE"]),
        Route("/api/events", api_events_stream, methods=["GET"]),
        Route("/api/openapi.json", api_openapi_json, methods=["GET"]),
        Route("/api/{rest:path}", api_not_found, methods=["GET", "POST", "PUT", "PATCH", "DELETE"]),
        Mount("/", app=StaticFiles(directory=str(resolved_web_dir), html=True), name="web"),
    ]

    starlette_app = Starlette(routes=routes, lifespan=lifespan)
    starlette_app.state.ctx = ctx
    return starlette_app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("COWORK_WEB_HOST", DEFAULT_HOST)
    port = int(os.environ.get("COWORK_WEB_PORT", str(DEFAULT_PORT)))
    uvicorn.run(app, host=host, port=port)
