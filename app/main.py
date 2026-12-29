"""
FastAPI application entry point with PostgreSQL-backed project storage.

Accepts:
    HTTP requests from the Next.js frontend.

Returns:
    JSON responses for project, endpoint, test case, and execution management.
"""

import json
import copy
import difflib
import io
import ipaddress
import logging
import os
import re
import threading
import time
import uuid
import zipfile
import xml.etree.ElementTree as ET
from typing import Literal
import requests
from contextlib import asynccontextmanager
from functools import lru_cache
from urllib.parse import parse_qsl, urlencode, urlsplit
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exception_handlers import http_exception_handler
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.schemas import (
    AuthLoginRequest,
    AuthRefreshRequest,
    CollectionGenerationEligibilityRequest,
    CollectionRunCreate,
    CurlParseRequest,
    ApiRequest,
    HttpAssertionExecutionRequest,
    FlowGenerateRequest,
    TestCaseGenerateRequest,
    ContractPreviewRequest,
    ContractImportRequest,
    CaseExportRequest,
    FlowDiscoveryRequest,
    DiscoveredFlowGenerateRequest,
    TestCaseRevisionRequest,
    TestCaseBulkDeleteRequest,
    GenerationFollowUpRequest,
    ManualTestResultRequest,
    BugCommentRequest,
    BugCreateRequest,
    BugUpdateRequest,
    RunAddCasesRequest,
    RunLifecycleRequest,
    RunResultRequest,
    ProjectChatThreadRequest,
    ProjectChatMessageRequest,
    ProjectBriefScopeRequest,
    ProjectBriefVersionRequest,
    ProjectBriefDraftRequest,
    KnowledgeHubDraftRequest,
    KnowledgeHubFeatureServicesRequest,
    KnowledgeHubVersionCompareRequest,
    KnowledgeHubUpdateRequest,
    ProjectKnowledgeEntryRequest,
    ProjectKnowledgeSubmissionRequest,
    ProjectKnowledgeReviewRequest,
    ProjectKnowledgeQuestionAnswerRequest,
    TestCaseGenerationJobRequest,
)
from app.auth import (
    ACCESS_TTL_SECONDS,
    configured_credentials,
    create_access_token,
    hash_password,
    new_refresh_token,
    refresh_expiry,
    refresh_token_hash,
    validate_access_token,
    validate_access_token_claims,
    verify_credentials,
    verify_password,
)
from app import case_export
from app.parser import parse_curl
from app.generator import (
    generate_test_cases, generate_flow_test_cases, generate_discovered_flow_test_cases,
    generate_test_case_revision, generate_general_test_cases, refine_generated_cases,
    openrouter_chat,
)
from app.contracts import (
    build_dependency_graph,
    fetch_public_document,
    parse_contract_document,
)
from app.script_facts import apply_script_mappings, is_variable_target, script_dependencies, script_mapping
from app.executor import (
    execute_test_case,
    execute_flow_test_case,
    evaluate_request_assertions,
    interpolate_request,
    interpolate_value,
    http_body_kwargs,
)
# Load environment variables from .env file
load_dotenv()
from app.storage import (
    ACTIVITY_SEARCH_MAX_CHARS, CASE_LIST_OMITTED_KEYS, ENDPOINT_COPY_OMITTED_KEYS,
    GENERATION_ACTIVITY_STATUSES, KNOWLEDGE_ACTIVITY_GROUPS, KNOWLEDGE_ACTIVITY_STATUSES,
    Database, InvalidCursorError,
)
from app.outbound import OutboundBlocked, guarded_request, read_body, validate_outbound_url
from app.quota import LLMQuotaExceeded, reset_current_user as reset_llm_quota_user, set_current_user as set_llm_quota_user

logger = logging.getLogger(__name__)


def _max_upload_bytes() -> int:
    """Return the largest multipart upload accepted, in bytes.

    Reads MAX_UPLOAD_BYTES; the default is 25 MB for all files in one request.

    Returns:
        int: Byte limit for the files in one multipart request.
    """
    try:
        value = int(os.getenv("MAX_UPLOAD_BYTES", "").strip())
    except ValueError:
        value = 0
    return value if value > 0 else 25 * 1024 * 1024


def _upload_too_large(limit: int) -> HTTPException:
    """Build the 413 error returned when uploads exceed the limit.

    Args:
        limit (int): The configured limit in bytes.

    Returns:
        HTTPException: A 413 with a readable size.
    """
    return HTTPException(
        status_code=413,
        detail=f"Uploaded files are larger than this server accepts ({limit // (1024 * 1024)} MB).",
    )


async def _read_http_payload(http_request: Request) -> tuple[dict, dict]:
    """Read JSON or transient multipart-envelope request data and file bytes.

    Multipart uploads are held in memory while the request is sent, so their
    combined size is capped by MAX_UPLOAD_BYTES (413 when exceeded).
    """
    if "multipart/form-data" not in (http_request.headers.get("content-type") or "").lower():
        payload = await http_request.json()
        return (payload if isinstance(payload, dict) else {}), {}
    limit = _max_upload_bytes()
    try:
        declared = int(http_request.headers.get("content-length") or 0)
    except ValueError:
        declared = 0
    if declared > limit + 1024 * 1024:
        raise _upload_too_large(limit)
    form = await http_request.form(max_files=50, max_fields=200)
    raw = form.get("request")
    if not isinstance(raw, str):
        raise HTTPException(status_code=422, detail="Multipart request is missing its JSON request field.")
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail="Multipart request metadata is invalid JSON.") from exc
    files = {}
    total = 0
    for name, item in form.multi_items():
        if name.startswith("upload_") and hasattr(item, "read") and hasattr(item, "filename"):
            chunks = []
            while True:
                chunk = await item.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise _upload_too_large(limit)
                chunks.append(chunk)
            files[name.removeprefix("upload_")] = (
                item.filename or "upload.bin", b"".join(chunks), item.content_type or "application/octet-stream",
            )
    return (payload if isinstance(payload, dict) else {}), files


@lru_cache(maxsize=1)
def get_database() -> Database:
    """Return the process-wide repository, initializing its schema on first use.

    Laziness matters for more than start-up time. Creating the wrapper runs
    schema DDL, so an eager module-level instance makes ``app.main`` impossible
    to import without a reachable PostgreSQL server. That would block OpenAPI
    generation, type generation, and any contract test, and two processes
    importing at once can deadlock on the ``ALTER TABLE`` lock it takes.

    Returns:
        Database: Shared repository instance for this process.
    """
    return Database()


class _DatabaseProxy:
    """Forward attribute access to the lazily created repository.

    Routes keep referring to the ``database`` name exactly as before; only the
    moment of construction changes. Attribute lookups resolve against
    :func:`get_database`, so the schema is created on first query rather than at
    import time.
    """

    def __getattr__(self, name: str):
        """Resolve one attribute against the shared repository.

        Args:
            name (str): Attribute requested by a route handler.

        Returns:
            Any: The attribute value from the process-wide ``Database``.
        """
        return getattr(get_database(), name)


database = _DatabaseProxy()

GENERAL_CASE_COLLECTION_ID = "__general_scenarios__"
GENERAL_CASE_COLLECTION_NAME = "General scenarios"


def _resolve_project_briefs(
    project_id: str, scope_ids: list[str], thread_id: str | None = None,
    legacy_brief: str | None = None, query: str = "", knowledge_coverage: str = "changed",
) -> dict:
    """Resolve the project page, selected feature pages, and linked services."""
    get_thread = getattr(database, "get_chat_thread", None)
    if thread_id and callable(get_thread) and not get_thread(project_id, thread_id):
        raise HTTPException(status_code=404, detail="Project chat thread not found.")
    list_scopes = getattr(database, "list_knowledge_hub_scopes", None)
    if not callable(list_scopes):
        return {"thread_id": thread_id, "briefs": [], "versions": [],
                "legacy_brief": str(legacy_brief or "").strip(), "knowledge_sources": [],
                "knowledge_context": {"coverage": knowledge_coverage, "facts": [], "fact_ids": [], "open_questions": []}}
    scopes = list_scopes(project_id)
    if scopes is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    scopes = [item for item in scopes if item.get("scope_type") != "legacy"]
    scope_ids_available = {str(item["id"]) for item in scopes}
    if any(str(item) not in scope_ids_available for item in scope_ids):
        raise HTTPException(status_code=404, detail="One or more selected brief scopes do not belong to this project.")
    scope_by_id = {str(item["id"]): item for item in scopes}
    expanded_scope_ids = list(dict.fromkeys(str(item) for item in scope_ids))
    for scope_id in list(expanded_scope_ids):
        selected = scope_by_id[str(scope_id)]
        if selected.get("scope_type") == "project":
            continue
        if not selected.get("current_version_id") or not str(selected.get("current_content") or "").strip():
            raise HTTPException(status_code=422, detail=f"Selected Knowledge Hub page '{selected.get('name')}' has no saved version.")
        if selected.get("scope_type") == "feature":
            for service_id in selected.get("microservice_scope_ids", []):
                if str(service_id) not in expanded_scope_ids:
                    expanded_scope_ids.append(str(service_id))
    if any(scope_id not in scope_ids_available for scope_id in expanded_scope_ids):
        raise HTTPException(status_code=404, detail="A linked Knowledge Hub page no longer belongs to this project.")
    briefs = database.get_current_project_brief_context(project_id, expanded_scope_ids)
    if briefs is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    context = {
        "thread_id": thread_id,
        "briefs": briefs,
        "knowledge_hub_pages": briefs,
        "versions": [{
            "scope_id": item["scope_id"], "scope_type": item["scope_type"],
            "scope_name": item["scope_name"], "version_id": item["version_id"],
            "version_number": item["version_number"], "content": item["content"],
        } for item in briefs],
        "legacy_brief": str(legacy_brief or "").strip(),
        "knowledge_sources": [],
    }
    context["knowledge_context"] = {"coverage": knowledge_coverage, "facts": [], "fact_ids": [], "open_questions": []}
    return context


def _format_project_briefs(context: dict) -> str:
    """Format selected immutable Knowledge Hub pages for prompts."""
    sections = []
    for item in context.get("briefs", []):
        label = "Project-wide Knowledge Hub" if item.get("scope_type") == "project" else (
            f"{item.get('scope_type', 'feature').title()} knowledge page: {item.get('scope_name', '')}"
        )
        sections.append(f"{label} (version {item.get('version_number')}):\n{item.get('content', '')}")
    if context.get("legacy_brief"):
        sections.append("Legacy chat brief (unversioned compatibility context):\n" + context["legacy_brief"])
    return "\n\n".join(sections)


def _format_knowledge_context(knowledge_context: dict | None) -> str:
    """Render exact reviewed fact snapshots and unresolved questions for prompts."""
    context = knowledge_context or {}
    blocks = []
    if context.get("facts"):
        blocks.append("Approved project knowledge (reviewed facts; use as sourced context):\n" + "\n".join(
            f"- [{item.get('status')}] {item.get('title')}: {item.get('content')} [fact_id: {item.get('id')}]"
            for item in context["facts"]
        ))
    if context.get("open_questions"):
        blocks.append("Open project questions (unresolved; ask rather than assume):\n" + "\n".join(
            f"- {item.get('question')}" for item in context["open_questions"]
        ))
    return "\n\n".join(blocks)


def _compose_generation_requirements(run_requirements: str | None, context: dict) -> str | None:
    """Combine durable brief context and this action's requirements for the model."""
    parts = []
    briefs = _format_project_briefs(context)
    if briefs:
        parts.append("Current saved Knowledge Hub pages (durable context):\n" + briefs)
    knowledge_text = _format_knowledge_context((context.get("knowledge_context") or {}))
    if knowledge_text:
        parts.append(knowledge_text)
    action_text = str(run_requirements or "").strip()
    if action_text:
        if not briefs and not knowledge_text:
            return action_text
        parts.append("Requirements for this generation action:\n" + action_text)
    if briefs and action_text:
        parts.append(
            "Context precedence: saved Knowledge Hub pages are the durable baseline. Treat an explicit, clear instruction "
            "in this generation request as a change for this run. If the intended change is ambiguous or "
            "conflicts without explaining which rule should apply, ask a concise clarification question instead "
            "of guessing. Do not rewrite or persist saved knowledge."
        )
    combined = "\n\n".join(parts)
    return combined or None


def _retrieved_project_context(project_id: str, query: str) -> tuple[list[dict], list[dict]]:
    """Return the project page and lexically relevant Hub pages and endpoints."""
    pages = database.list_knowledge_hub_scopes(project_id) or []
    pages = [item for item in pages if item.get("scope_type") != "legacy" and item.get("current_content")]
    project = _load_project(project_id, "endpoints", "collection_names") or {}
    stop_words = {
        "about", "after", "also", "and", "are", "can", "could", "does", "for", "from",
        "have", "help", "how", "into", "message", "please", "request", "sent", "show",
        "tell", "that", "the", "their", "them", "then", "these", "this", "those", "was",
        "what", "when", "where", "which", "with", "would", "you", "your", "endpoint", "api",
    }
    terms = {
        token for token in re.findall(r"[a-z0-9]+", query.casefold())
        if len(token) >= 3 and token not in stop_words
    }
    page_matches = []
    for page in pages:
        searchable = f"{page.get('name', '')} {page.get('current_content', '')}".casefold()
        matched_terms = terms & set(re.findall(r"[a-z0-9]+", searchable))
        if page.get("scope_type") == "project" or not terms or matched_terms:
            page_matches.append((page.get("scope_type") == "project", len(matched_terms), page))
    page_matches.sort(key=lambda item: (not item[0], -item[1], str(item[2].get("name") or "")))
    selected_pages = [item[2] for item in page_matches[:8]]
    page_by_id = {str(item.get("id")): item for item in pages}
    selected_page_ids = {str(item.get("id")) for item in selected_pages}
    for page in list(selected_pages):
        if page.get("scope_type") != "feature":
            continue
        for service_id in page.get("microservice_scope_ids", []):
            service = page_by_id.get(str(service_id))
            if service and str(service_id) not in selected_page_ids:
                selected_pages.append(service)
                selected_page_ids.add(str(service_id))
    knowledge = [{
        "kind": "knowledge_hub_page", "id": item["id"],
        "title": f"{str(item.get('scope_type') or 'feature').title()} · {item.get('name')}",
        "status": f"v{item.get('current_version_number') or 1}",
        "content": str(item.get("current_content") or "")[:10000],
    } for item in selected_pages[:12]]
    collection_names = {
        str(item.get("id")): str(item.get("name") or "")
        for item in project.get("collections", [])
    }
    endpoint_matches = []
    for endpoint in project.get("endpoints", []):
        searchable = " ".join(
            [str(endpoint.get(key) or "") for key in ("name", "url")]
            + [collection_names.get(str(endpoint.get("collection_id")), "")]
        ).casefold()
        endpoint_terms = set(re.findall(r"[a-z0-9]+", searchable))
        matched_terms = sorted(terms & endpoint_terms)
        # Require multiple independent matches, unless the one match is a
        # distinctive six-character term such as a product or integration name.
        if len(matched_terms) >= 2 or any(len(term) >= 6 for term in matched_terms):
            endpoint_matches.append((len(matched_terms), endpoint, matched_terms))
    endpoint_matches.sort(key=lambda match: (-match[0], str(match[1].get("name") or "")))
    endpoints = [{
        "id": item.get("id"),
        "name": item.get("name"),
        "method": item.get("method", "GET"),
        "url": item.get("url", ""),
        "collection_id": item.get("collection_id"),
        "collection_name": collection_names.get(str(item.get("collection_id")), "Uncategorized"),
        "matched_terms": matched_terms,
    } for _, item, matched_terms in endpoint_matches[:8]]
    return knowledge, endpoints


def _extract_knowledge_submission(project_id: str, submission: dict, model: str | None = None, reference: str = "") -> dict:
    """Extract reviewable fact proposals from source text without auto-approving them."""
    scopes = database.list_project_brief_scopes(project_id) or []
    scope_list = [{"id": item["id"], "type": item.get("scope_type"), "name": item.get("name")} for item in scopes]
    active_facts, fact_chars = [], 0
    for item in database.list_active_knowledge_facts(project_id, 100):
        if fact_chars + len(str(item.get("content") or "")) > 12000:
            continue
        active_facts.append(item)
        fact_chars += len(str(item.get("content") or ""))
    prompt = {
        "source_text": submission.get("source_text", ""),
        "reference_context": reference[-6000:],
        "default_scope_id": submission.get("scope_id"),
        "available_scopes": scope_list,
        "active_fact_targets": active_facts,
    }
    messages = [
        {"role": "system", "content": (
            "Extract durable product knowledge from the SOURCE TEXT only. Reference context may resolve pronouns "
            "but is never evidence for a fact. Return only valid JSON with keys gist, proposals, conflicts, questions. "
            "Each proposal has operation (add/update/supersede), target_fact_id (required only when correcting an "
            "active fact; otherwise null), title, content, and evidence_quote copied from source text. Do not invent "
            "fact IDs; use a target only when the exact active fact ID is supplied in reference context. Questions "
            "must be concise and identify missing or conflicting details. Keep gist under 60 words, each title short, "
            "each fact content under 35 words, and each exact evidence_quote under 20 words. Merge duplicate facts; "
            "do not repeat one fact as multiple proposals. proposals/conflicts/questions are arrays."
        )},
        {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)},
    ]
    raw = ""
    provider_metadata = {}
    try:
        result = openrouter_chat(messages, model, max_tokens=5000, return_details=True)
        if isinstance(result, dict):
            raw = str(result.get("content") or "")
            provider_metadata = {
                "provider": result.get("provider"),
                "model": result.get("model"),
                "finish_reason": result.get("finish_reason"),
                "usage": result.get("usage"),
            }
            if result.get("finish_reason") == "length":
                raise ValueError("The selected provider stopped the extraction response at its output token limit.")
        else:
            raw = str(result or "")
        candidate = raw.strip()
        if candidate.startswith("```"):
            candidate = re.sub(r"^```(?:json)?\s*|\s*```$", "", candidate, flags=re.IGNORECASE)
        extracted = json.loads(candidate)
        if not isinstance(extracted, dict) or not isinstance(extracted.get("proposals", []), list):
            raise ValueError("Knowledge extraction returned an invalid response shape.")
        active_by_id = {str(item.get("id")): item for item in active_facts}
        source_text = str(submission.get("source_text") or "")
        for item in extracted.get("proposals", []):
            if not isinstance(item, dict) or not str(item.get("content") or "").strip():
                raise ValueError("Knowledge extraction returned an incomplete fact proposal.")
            evidence = str(item.get("evidence_quote") or "").strip()
            if not evidence or evidence.casefold() not in source_text.casefold():
                raise ValueError("A proposed fact could not be tied to an exact quote from the submitted source.")
            item["operation"] = str(item.get("operation") or "add").lower()
            if item["operation"] not in {"add", "update", "supersede"}:
                item["operation"] = "add"
            target_id = str(item.get("target_fact_id") or "")
            if item["operation"] in {"update", "supersede"} and target_id not in active_by_id:
                raise ValueError("A correction proposal did not identify a current active fact.")
            if item["operation"] not in {"update", "supersede"}:
                item["target_fact_id"] = None
        saved = database.save_knowledge_extraction(
            project_id, submission["id"], extracted,
            prompt_messages=messages, raw_response=raw, provider_metadata=provider_metadata,
        )
        if saved is None:
            raise ValueError("Knowledge submission no longer exists.")
        return saved
    except json.JSONDecodeError as exc:
        error = ValueError(
            f"Knowledge extraction returned invalid JSON: {exc.msg} "
            f"(line {exc.lineno}, column {exc.colno})."
        )
        error.prompt_messages = messages
        error.raw_response = raw
        error.provider_metadata = provider_metadata
        raise error from exc
    except (TypeError, ValueError) as exc:
        error = ValueError(str(exc) or "Knowledge extraction returned an invalid response.")
        error.prompt_messages = messages
        error.raw_response = raw
        error.provider_metadata = provider_metadata
        raise error from exc
    except Exception as exc:
        exc.prompt_messages = messages
        exc.raw_response = raw
        exc.provider_metadata = provider_metadata
        raise


def _generate_or_raise(generator, **kwargs):
    """Run generation, log failures, and expose them as useful API errors."""
    try:
        return generator(**kwargs)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Test-case generation failed inside %s", getattr(generator, "__name__", "generator"))
        raise HTTPException(
            status_code=502,
            detail=f"Test-case generation failed: {exc}",
        ) from exc


def _project_endpoint_snapshot(project: dict | None) -> list[dict]:
    """Capture comparable request definitions and collection placement for a project."""
    collections_by_id = {
        str(item.get("id")): item
        for item in (project or {}).get("collections", []) if item.get("id")
    }
    snapshot = []
    for item in (project or {}).get("endpoints", []):
        collection_id = item.get("collection_id")
        collection = collections_by_id.get(str(collection_id))
        snapshot.append({
            "id": str(item.get("id", "")),
            "name": item.get("name", ""),
            "method": str(item.get("method", "GET")).upper(),
            "url": item.get("url", ""),
            "headers": _enabled_values(item.get("headers", {})),
            "query_params": _enabled_values(item.get("query_params", {})),
            "body": None if item.get("include_body") is False else copy.deepcopy(item.get("body")),
            "collection_id": str(collection_id) if collection_id else None,
            "collection_name": collection.get("name", "Unassigned collection") if collection else "Unassigned collection",
        })
    return snapshot


def _drop_unsupported_revision_mappings(test_case: dict) -> list[str]:
    """Remove revision mappings that the flow editor and executor cannot apply.

    Args:
        test_case (dict): Generated test case, possibly a flow.

    Returns:
        list[str]: Human-readable warnings for removed mapping destinations.
    """
    if not (test_case.get("is_flow") or isinstance(test_case.get("steps"), list)):
        return []
    warnings = []
    for step_index, step in enumerate(test_case.get("steps", []), start=1):
        if not isinstance(step, dict):
            continue
        mappings = step.get("variable_mappings", [])
        if not isinstance(mappings, list):
            continue
        retained = []
        for mapping in mappings:
            if not isinstance(mapping, dict):
                retained.append(mapping)
                continue
            target = mapping.get("to")
            if not isinstance(target, str):
                retained.append(mapping)
                continue
            supported = (
                target.startswith("headers.") and len(target) > len("headers.")
                or target.startswith("request.query.") and len(target) > len("request.query.")
                or target.startswith("request.path.") and len(target) > len("request.path.")
                or target == "request.body"
                or target.startswith("request.body.") and len(target) > len("request.body.")
                or is_variable_target(target)
            )
            if supported:
                retained.append(mapping)
            else:
                warnings.append(f"Flow step {step_index}: omitted unsupported mapping destination `{target}`.")
        step["variable_mappings"] = retained
    return warnings


def _record_generation_activity(
    project_id: str,
    mode: str,
    endpoints: list[dict],
    business_requirements: str | None,
    trace: dict,
    status: str,
    test_cases: list[dict] | None = None,
    error: str | None = None,
    project_chat_context: dict | None = None,
    project_brief_context: dict | None = None,
    effective_generation_context: str | None = None,
    knowledge_context: dict | None = None,
) -> dict | None:
    """Persist the generation input, outcome, and a comparable project snapshot."""
    coverage_summary = _finalize_coverage_summary(test_cases, trace)
    endpoint_snapshot = _project_endpoint_snapshot(_load_project(project_id, "endpoints", "collection_names"))
    record = getattr(database, "record_generation_activity", None)
    if not callable(record):
        return None
    try:
        activity = record(project_id, {
            "mode": mode,
            "business_requirements": business_requirements or "",
            "run_business_requirements": business_requirements or "",
            "effective_generation_context": effective_generation_context or "",
            "project_brief_context": project_brief_context or {"thread_id": None, "briefs": [], "versions": []},
            "knowledge_hub_context": project_brief_context or {"thread_id": None, "briefs": [], "versions": []},
            "endpoints": [{
                "id": item.get("id"), "name": item.get("name", ""),
                "method": item.get("method", "GET"), "url": item.get("url", ""),
            } for item in endpoints],
            "endpoint_snapshot": endpoint_snapshot,
            "prompt": trace.get("prompt", ""),
            "llm_response": trace.get("llm_response", ""),
            "provider_metadata": copy.deepcopy(trace.get("provider_metadata") or {}),
            "provider_attempts": copy.deepcopy(trace.get("provider_attempts") or []),
            "clarification_questions": trace.get("clarification_questions", []),
            "coverage_summary": coverage_summary,
            "status": status,
            "error": error or "",
            "generated_case_ids": [str(item.get("id")) for item in (test_cases or []) if item.get("id")],
            "project_chat_context": project_chat_context or {},
            "knowledge_context": copy.deepcopy(knowledge_context or (project_brief_context or {}).get("knowledge_context") or {}),
        })
    except Exception:
        logger.exception(
            "Could not persist generation activity project=%s mode=%s status=%s",
            project_id, mode, status,
        )
        raise
    logger.info(
        "Generation activity saved project=%s activity=%s mode=%s status=%s",
        project_id, (activity or {}).get("id", "unavailable"), mode, status,
    )
    return activity


def _finalize_coverage_summary(test_cases: list[dict] | None, trace: dict) -> dict:
    """Attach stable case IDs to model-reported requirement coverage and normalize metadata."""
    cases = [item for item in (test_cases or []) if isinstance(item, dict)]
    by_ref: dict[str, list[str]] = {}
    for case in cases:
        for key in ("technique_tags", "requirement_refs"):
            values = case.get(key)
            if not isinstance(values, list):
                values = []
            normalized = list(dict.fromkeys(str(value).strip() for value in values if str(value).strip()))
            case[key] = normalized
        for ref in case["requirement_refs"]:
            by_ref.setdefault(ref, []).append(str(case.get("id") or ""))

    raw_summary = trace.get("coverage_summary")
    if not isinstance(raw_summary, dict):
        raw_summary = {}
    requirements = raw_summary.get("requirements")
    if not isinstance(requirements, list):
        requirements = []
    normalized_requirements = []
    seen = set()
    for item in requirements:
        if not isinstance(item, dict):
            continue
        ref = str(item.get("ref") or item.get("id") or "").strip()
        if not ref or ref in seen:
            continue
        seen.add(ref)
        case_ids = by_ref.get(ref, [])
        status = str(item.get("status") or ("referenced" if case_ids else "uncovered")).lower()
        if status not in {"covered", "partial", "uncovered", "ambiguous", "referenced"}:
            status = "uncovered"
        if status == "covered" and not case_ids:
            status = "uncovered"
        normalized_requirements.append({
            "ref": ref,
            "statement": str(item.get("statement") or ""),
            "status": status,
            "note": str(item.get("note") or ""),
            "case_ids": case_ids,
            "case_names": [str(case.get("name") or "Untitled case") for case in cases
                           if str(case.get("id") or "") in case_ids],
        })
    for ref, case_ids in by_ref.items():
        if ref not in seen:
            normalized_requirements.append({
                "ref": ref, "statement": "", "status": "referenced",
                "note": "Linked from saved case metadata.", "case_ids": case_ids,
                "case_names": [str(case.get("name") or "Untitled case") for case in cases
                               if str(case.get("id") or "") in case_ids],
            })
    unsupported = raw_summary.get("unsupported_coverage")
    if not isinstance(unsupported, list):
        unsupported = []
    summary = {
        "available": bool(raw_summary),
        "requirements": normalized_requirements,
        "unsupported_coverage": list(dict.fromkeys(
            str(value).strip() for value in unsupported if str(value).strip()
        )),
    }
    if not raw_summary:
        summary["note"] = "The model did not return a structured coverage summary for this action."
    trace["coverage_summary"] = summary
    return summary


def _load_generation_examples(
    project_id: str, example_ids: list[str], project: dict | None = None,
) -> list[dict]:
    """Load selected generation examples and ensure every ID belongs to the project.

    Args:
        project_id (str): Project that owns the requested examples.
        example_ids (list[str]): Stable test-case IDs selected by the user.
        project (dict | None): Already loaded project aggregate, if available.

    Returns:
        list[dict]: Selected saved case payloads in the requested order.

    Raises:
        HTTPException: If the project or any selected case does not exist in it.
    """
    if not example_ids:
        return []
    project = project or _load_project(project_id, "test_cases")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    cases_by_id = {str(case.get("id")): case for case in project.get("test_cases", [])}
    missing_ids = [case_id for case_id in dict.fromkeys(example_ids) if case_id not in cases_by_id]
    if missing_ids:
        raise HTTPException(
            status_code=404,
            detail=f"Generation example test case(s) not found in project: {', '.join(missing_ids)}",
        )
    superseded = [case_id for case_id in dict.fromkeys(example_ids)
                  if cases_by_id[case_id].get("superseded_by_activity_id")]
    if superseded:
        raise HTTPException(
            status_code=422,
            detail=f"Superseded test case(s) cannot be used as examples: {', '.join(superseded)}",
        )
    return [cases_by_id[case_id] for case_id in dict.fromkeys(example_ids)]


def _enabled_values(values) -> dict:
    """Convert saved row-based values or legacy mappings into enabled key/value pairs."""
    if isinstance(values, dict):
        return values
    if isinstance(values, list):
        return {
            str(row.get("key", "")): row.get("value", "")
            for row in values
            if isinstance(row, dict) and row.get("enabled", True) and row.get("key")
        }
    return {}


def _effective_request(request_data: dict) -> dict:
    """Strip UI-only state and prepare an API request for generation or execution."""
    request = dict(request_data)
    request["headers"] = _enabled_values(request.get("headers", {}))
    request["query_params"] = _enabled_values(request.get("query_params", {}))
    if request.get("include_body") is False:
        request["body"] = None
        request["body_type"] = None
        request["body_fields"] = []
    for key in ("collection_id", "include_for_generation", "include_body"):
        request.pop(key, None)
    return request


def _postman_rows(values) -> list[dict]:
    """Convert saved header/query values to Postman rows with disabled state."""
    if isinstance(values, dict):
        return [{"key": key, "value": value, "enabled": True} for key, value in values.items()]
    if isinstance(values, list):
        return [row for row in values if isinstance(row, dict) and row.get("key")]
    return []


def _postman_events(scripts: object) -> list[dict]:
    """Return Postman ``event`` entries for saved scripts, skipping empty ones.

    Args:
        scripts (object): ``{"pre_request": str, "post_response": str}`` or None.

    Returns:
        list[dict]: ``prerequest`` and ``test`` events with ``exec`` lines.
    """
    if not isinstance(scripts, dict):
        return []
    events = []
    for key, listen in (("pre_request", "prerequest"), ("post_response", "test")):
        code = scripts.get(key)
        if isinstance(code, str) and code.strip():
            events.append({"listen": listen, "script": {"type": "text/javascript", "exec": code.split("\n")}})
    return events


def _postman_collection(collection: dict) -> dict:
    """Build a Postman Collection v2.1 payload from saved requests and scripts."""
    items = []
    for saved in collection.get("requests", []):
        headers = _postman_rows(saved.get("headers", {}))
        query = _postman_rows(saved.get("query_params", {}))
        parts = urlsplit(saved.get("url", ""))
        query.extend(
            {"key": key, "value": value, "enabled": True}
            for key, value in parse_qsl(parts.query, keep_blank_values=True)
            if not any(row.get("key") == key for row in query)
        )
        query_payload = [
            {
                "key": row["key"],
                "value": str(row.get("value", "")),
                "disabled": not row.get("enabled", True),
                **({"description": row["description"]} if row.get("description") else {}),
            }
            for row in query
        ]
        raw_url = saved.get("url", "")
        enabled_query = [row for row in query_payload if not row["disabled"]]
        if query_payload:
            raw_url = f"{parts.scheme}://{parts.netloc}{parts.path}"
            if enabled_query:
                raw_url += f"?{urlencode([(row['key'], row['value']) for row in enabled_query])}"
        url_value = {
            "raw": raw_url,
            "protocol": parts.scheme,
            "host": parts.hostname.split(".") if parts.hostname else [],
            "path": [segment for segment in parts.path.split("/") if segment],
            "query": query_payload,
        }
        if parts.port:
            url_value["port"] = str(parts.port)
        postman_request = {
            "method": saved.get("method", "GET").upper(),
            "header": [
                {
                    "key": row["key"],
                    "value": str(row.get("value", "")),
                    "disabled": not row.get("enabled", True),
                    **({"description": row["description"]} if row.get("description") else {}),
                }
                for row in headers
            ],
            "url": url_value,
        }
        if saved.get("body_type") in {"urlencoded", "multipart"}:
            fields = [field for field in saved.get("body_fields", []) if isinstance(field, dict)]
            postman_request["body"] = {
                "mode": "urlencoded" if saved.get("body_type") == "urlencoded" else "formdata",
                "urlencoded" if saved.get("body_type") == "urlencoded" else "formdata": [
                    {
                        "key": field.get("key", ""),
                        "value": field.get("value", "") if field.get("kind") != "file" else field.get("filename", ""),
                        "type": "file" if field.get("kind") == "file" else "text",
                        "disabled": not field.get("enabled", True),
                        **({"description": field["description"]} if field.get("description") else {}),
                    }
                    for field in fields
                ],
                "disabled": not saved.get("include_body", True),
            }
        elif saved.get("body") is not None:
            body = saved["body"]
            postman_request["body"] = {
                "mode": "raw",
                "raw": body if isinstance(body, str) else json.dumps(body, ensure_ascii=False),
                "disabled": not saved.get("include_body", True),
            }
        events = _postman_events(saved.get("scripts"))
        items.append({
            "name": saved.get("name") or "Untitled Request", "request": postman_request, "response": [],
            **({"event": events} if events else {}),
        })
    collection_events = _postman_events(collection.get("scripts"))
    return {
        "info": {
            "_postman_id": collection["id"],
            "name": collection["name"],
            "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        },
        "item": items,
        **({"event": collection_events} if collection_events else {}),
    }


def _assign_test_case_ids(project_id: str, test_cases: list[dict]) -> None:
    """Replace model-provided IDs with unique UUIDs and assign abbreviated case numbers."""
    seen = set()
    for test_case in test_cases:
        while True:
            test_case_id = str(uuid.uuid4())
            if test_case_id not in seen and database.find_test_case(test_case_id) is None:
                break
        test_case["id"] = test_case_id
        seen.add(test_case_id)
    _assign_case_numbers(project_id, test_cases)


ASSERTION_GROUPS = ("status", "body_contains", "body_contains_fields", "jsonpath", "response_schema")


def _drop_unknown_assertion_keys(test_cases: list[dict]) -> None:
    """Remove assertion keys the executor does not read from cases and flow steps.

    Models sometimes copy prompt hints (such as a script's ``test_names``) into
    an assertions object. The executor ignores them, so they are dropped before
    saving to keep stored cases to the four assertion types.
    """
    for test_case in test_cases:
        holders = [test_case]
        if isinstance(test_case.get("steps"), list):
            holders.extend(step for step in test_case["steps"] if isinstance(step, dict))
        for holder in holders:
            assertions = holder.get("assertions")
            if isinstance(assertions, dict):
                for key in [key for key in assertions if key not in ASSERTION_GROUPS]:
                    del assertions[key]


def _ensure_response_schema_defaults(test_cases: list[dict]) -> None:
    """Add an editable disabled schema assertion to generated tests and flow steps.

    Args:
        test_cases (list[dict]): Generated single tests and flow scenarios.

    Returns:
        None: Updates each generated case or step in place.
    """
    for test_case in test_cases:
        if test_case.get("is_flow") or isinstance(test_case.get("steps"), list):
            for step in test_case.get("steps", []):
                if not isinstance(step, dict):
                    continue
                assertions = step.get("assertions")
                if not isinstance(assertions, dict):
                    assertions = {}
                    step["assertions"] = assertions
                assertions.setdefault(
                    "response_schema", {"enabled": False, "schema": "{}"}
                )
        else:
            assertions = test_case.get("assertions")
            if not isinstance(assertions, dict):
                assertions = {}
                test_case["assertions"] = assertions
            assertions.setdefault(
                "response_schema", {"enabled": False, "schema": "{}"}
            )


def _project_abbreviation(project_name: str) -> str:
    """Derive a short uppercase abbreviation from a project name (e.g. 'Hybrid Dispatch' -> 'HD')."""
    words = [w for w in re.split(r"[^A-Za-z0-9]+", str(project_name or "").strip()) if w]
    if not words:
        return "TC"
    if len(words) == 1:
        return words[0][:3].upper()
    return "".join(w[0].upper() for w in words[:4])


def _assign_case_numbers(project_id: str | None, test_cases: list[dict]) -> list[dict]:
    """Assign visible project-wide ``<ABBR>_<NNN>`` numbers to unnumbered cases.

    Existing ``<ABBR>_TC_<NNN>`` values are recognized and left unchanged so
    previously saved cases keep their established names and references.
    """
    if not project_id or not test_cases:
        return test_cases
    project = _load_project(project_id, "test_cases")
    if not project:
        return test_cases
    abbr = _project_abbreviation(project.get("name", ""))
    pattern = re.compile(rf"^{re.escape(abbr)}(?:_TC)?_(\d+)\b", re.IGNORECASE)
    any_numbered_pattern = re.compile(r"^[A-Z0-9]{1,6}(?:_TC)?_\d+\b", re.IGNORECASE)
    max_num = 0
    for existing in project.get("test_cases", []):
        name = str(existing.get("name") or "")
        m = pattern.match(name)
        if m:
            max_num = max(max_num, int(m.group(1)))
    for tc in test_cases:
        name = str(tc.get("name") or "").strip()
        if any_numbered_pattern.match(name):
            m = pattern.match(name)
            if m:
                max_num = max(max_num, int(m.group(1)))
            continue
        max_num += 1
        prefix = f"{abbr}_{max_num:03d}"
        tc["case_number"] = prefix
        tc["name"] = f"{prefix}: {name}" if name else prefix
    return test_cases


def _validate_outbound_url(url: str) -> None:
    """Reject URLs this server must not request, as a 422.

    See ``app.outbound`` for the rules: http(s) only, no link-local or cloud
    metadata addresses, and any networks the operator blocks.
    """
    try:
        validate_outbound_url(url)
    except OutboundBlocked as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _resolve_project_variables(project_id: str | None, collection_id: str | None = None) -> dict[str, object]:
    """Merge collection variables and active environment variables for a project."""
    if not project_id:
        return {}
    fast_lookup = getattr(database, "get_project_variables", None)
    if callable(fast_lookup):
        return fast_lookup(project_id, collection_id)
    project = database.get_project(project_id)
    if not project:
        return {}
    merged: dict[str, object] = {}
    if collection_id:
        col = next((c for c in project.get("collections", []) if c.get("id") == collection_id), None)
        if col:
            for row in col.get("variables", []):
                if isinstance(row, dict) and row.get("enabled", True) and str(row.get("key") or "").strip():
                    merged[str(row["key"]).strip()] = row.get("value")
    for env in project.get("environments", []):
        if env.get("is_active"):
            for row in env.get("variables", []):
                if isinstance(row, dict) and row.get("enabled", True) and str(row.get("key") or "").strip():
                    merged[str(row["key"]).strip()] = row.get("value")
            break
    return merged


def _load_project(project_id: str | None, *sections: str) -> dict | None:
    """Load a project with only the named sections (see ``Database.get_project_parts``).

    Repositories without partial loads (test doubles) return the full project.
    """
    if not project_id:
        return None
    loader = getattr(database, "get_project_parts", None)
    if callable(loader):
        return loader(project_id, set(sections))
    return database.get_project(project_id)


def _project_exists(project_id: str) -> bool:
    """Return whether a project exists without loading its cases and endpoints.

    ``get_project`` reads every endpoint, case and execution, which is far too
    much for a 404 check. Test doubles without ``project_exists`` fall back to it.
    """
    check = getattr(database, "project_exists", None)
    if callable(check):
        return bool(check(project_id))
    return database.get_project(project_id) is not None


def _link_case_requirements(
    test_cases: list[dict], project_id: str | None, *,
    business_requirements: str, run_requirements: str, effective_context: str,
) -> None:
    """Point cases at one stored requirements snapshot instead of copying it into each.

    The effective generation context can be tens of kilobytes, and copying it
    into every case made each project load move megabytes of duplicate text.
    The snapshot is stored once (deduplicated by content hash) and each case
    keeps only its ``business_requirement_id``. When the database has no
    requirements store, as in some tests, the text stays inline as before.

    Args:
        test_cases: Cases to link; changed in place.
        project_id: Owning project, or None to keep the text inline.
        business_requirements: Requirements the user gave for this run.
        run_requirements: Run-specific requirements or release notes.
        effective_context: Full context the model generated from.
    """
    requirements = business_requirements or ""
    run_text = run_requirements or ""
    effective = effective_context or ""
    req_id: str | None = None
    if project_id and (requirements or run_text or effective):
        upsert = getattr(database, "upsert_business_requirement", None)
        if callable(upsert):
            req_id = upsert(
                project_id,
                content=requirements,
                run_requirements=run_text,
                effective_context=effective,
            )
    for test_case in test_cases:
        if req_id:
            test_case["business_requirement_id"] = req_id
            for key in ("business_requirements", "run_business_requirements", "generation_requirements"):
                test_case.pop(key, None)
        else:
            test_case["business_requirements"] = requirements
            test_case["run_business_requirements"] = run_text
            test_case["generation_requirements"] = effective


def _attach_generation_requirements(
    test_cases: list[dict], business_requirements: str | None,
    project_brief_context: dict | None = None,
    effective_generation_context: str | None = None,
    knowledge_context: dict | None = None,
    project_id: str | None = None,
) -> None:
    """Store run-specific requirements in business_requirements table and link ID on cases."""
    requirements = business_requirements or ""
    effective = effective_generation_context or requirements
    brief_versions = [{key: item.get(key) for key in (
        "scope_id", "scope_type", "scope_name", "version_id", "version_number",
    )} for item in (project_brief_context or {}).get("versions", [])]
    _link_case_requirements(
        test_cases, project_id,
        business_requirements=requirements,
        run_requirements=requirements,
        effective_context=effective,
    )
    for test_case in test_cases:
        test_case["project_brief_versions"] = copy.deepcopy(brief_versions)
        test_case["knowledge_hub_versions"] = copy.deepcopy(brief_versions)
        fact_context = knowledge_context or (project_brief_context or {}).get("knowledge_context") or {}
        test_case["knowledge_fact_ids"] = list(fact_context.get("fact_ids") or [])
        test_case["knowledge_fact_snapshot"] = copy.deepcopy(fact_context.get("facts") or [])


def _merge_revision_requirements(
    previous_requirements: str, previous_release_notes: str, new_requirement_changes: str,
) -> str:
    """Build the cumulative requirements saved on cases produced by a revision."""
    combined = previous_requirements.strip()
    prior_notes = previous_release_notes.strip()
    new_changes = new_requirement_changes.strip()
    if prior_notes and prior_notes.casefold() not in combined.casefold():
        section = f"Release changes from the previous revision:\n{prior_notes}"
        combined = f"{combined}\n\n{section}" if combined else section
    if new_changes:
        section = f"Release requirement changes:\n{new_changes}"
        combined = f"{combined}\n\n{section}" if combined else section
    return combined


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    """Bootstrap the super_admin user on startup and close DB pool on shutdown."""
    # Sync routes, background generation jobs and run automation share one
    # thread pool. Its default of 40 threads fills up with slow LLM calls, after
    # which even quick requests wait. THREADPOOL_SIZE raises it (default 100).
    try:
        import anyio.to_thread
        anyio.to_thread.current_default_thread_limiter().total_tokens = max(
            10, int(os.getenv("THREADPOOL_SIZE", "100") or 100))
    except (ImportError, ValueError):
        logger.warning("THREADPOOL_SIZE is not a whole number; keeping the default thread pool.")
    try:
        username, password, _ = configured_credentials()
        boot = database.ensure_bootstrap_super_admin(username, hash_password(password))
        if os.getenv("AUTH_RESET_BOOTSTRAP_PASSWORD", "").strip().lower() in {"1", "true", "yes"}:
            # Explicit recovery: reset the bootstrap admin to the configured password
            # and end its sessions. Unset the variable again after one start.
            database.update_user(boot["id"], password_hash=hash_password(password))
            database.revoke_user_refresh_tokens(username)
            logger.warning("Bootstrap super_admin password was reset from AUTH_PASSWORD.")
    except Exception as exc:  # pragma: no cover - startup resilience if DB not yet ready
        logger.warning("Bootstrap super_admin skipped during startup: %s", exc)
    yield
    close_fn = getattr(database, "close", None)
    if callable(close_fn):
        close_fn()


app = FastAPI(title="Api-Agent", version="0.1.0", lifespan=_lifespan)

# The browser reaches the API through the Next.js same-origin proxy, so no
# cross-origin access is needed by default. List extra origins, comma
# separated, in CORS_ALLOW_ORIGINS. Bearer tokens are not cookies, so
# credentials are never allowed cross-origin.
_CORS_ORIGINS = [item.strip() for item in os.getenv("CORS_ALLOW_ORIGINS", "").split(",") if item.strip()]
if _CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_CORS_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Accept"],
    )

_ACL_ROLE_LEVEL = {"viewer": 1, "editor": 2, "owner": 3}
_PROJECT_PATH_RE = re.compile(r"^/api/v1/projects/([^/]+)(?:/|$)")


def _require_super_admin(request: Request) -> dict:
    """Ensure the authenticated user holds the super_admin global role."""
    user = getattr(request.state, "auth_user", None)
    if not user or user.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Super admin privileges required.")
    return user


# --- Short-lived cache for the middleware's per-request account lookups (P2).
# Every API call needs the user record and, for project paths, the caller's
# project role. Holding them for a few seconds saves two database round trips
# per request. Any write that can change an account or membership clears the
# cache in this process (see _AUTH_CACHE_WRITE_PATHS); other workers see the
# change within AUTH_CACHE_SECONDS. Set AUTH_CACHE_SECONDS=0 to turn it off.
_AUTH_CACHE: dict[tuple, tuple[float, object]] = {}
_AUTH_CACHE_GUARD = threading.Lock()
_AUTH_CACHE_WRITE_PATHS = re.compile(
    r"^/api/v1/(admin/|auth/change-password|projects/?$|projects/[^/]+/?$|projects/[^/]+/members)"
)


def _auth_cache_seconds() -> float:
    """Return how long account lookups stay cached; 0 disables the cache."""
    try:
        return max(0.0, float(os.getenv("AUTH_CACHE_SECONDS", "5")))
    except ValueError:
        return 5.0


def _cached_auth_lookup(key: tuple, load):
    """Return a cached lookup result, calling ``load`` on a miss or expiry.

    The repository object is part of the key, so swapping it (tests) never
    serves another repository's answers.
    """
    ttl = _auth_cache_seconds()
    if ttl <= 0:
        return load()
    full_key = (id(database), *key)
    now = time.monotonic()
    with _AUTH_CACHE_GUARD:
        hit = _AUTH_CACHE.get(full_key)
        if hit and hit[0] > now:
            return hit[1]
    value = load()
    with _AUTH_CACHE_GUARD:
        if len(_AUTH_CACHE) > 10000:
            _AUTH_CACHE.clear()
        _AUTH_CACHE[full_key] = (now + ttl, value)
    return value


def _invalidate_auth_cache() -> None:
    """Forget every cached account and membership lookup in this process."""
    with _AUTH_CACHE_GUARD:
        _AUTH_CACHE.clear()


@app.middleware("http")
async def require_project_api_auth(request: Request, call_next):
    """Require a valid JWT, enforce RBAC admin checks, and enforce project-level ACLs."""
    path = request.url.path
    auth_public = {
        "/api/v1/auth/login",
        "/api/v1/auth/refresh",
        "/api/v1/auth/logout",
        "/api/v1/health",
    }
    if path.startswith("/api/v1/") and path not in auth_public:
        authorization = request.headers.get("authorization", "")
        scheme, _, token = authorization.partition(" ")
        claims = validate_access_token_claims(token) if scheme.lower() == "bearer" else None
        if not claims:
            return JSONResponse({"detail": "Authentication required or access token expired."}, status_code=401)
        # The token proves who the caller is; the account decides what they may do.
        # Reading it on every request means a deleted, disabled, or demoted account
        # loses access at once instead of when its token expires.
        username = claims["username"]
        user_rec = await run_in_threadpool(
            _cached_auth_lookup, ("user", username), lambda: database.get_user_by_username(username),
        )
        if not user_rec or not user_rec.get("is_active", True):
            return JSONResponse({"detail": "Your session has ended. Sign in again."}, status_code=401)
        claims["user_id"] = str(user_rec["id"])
        claims["role"] = str(user_rec.get("role") or "user")
        request.state.auth_username = claims["username"]
        request.state.auth_user = claims
        if path.startswith("/api/v1/admin/") and claims.get("role") != "super_admin":
            return JSONResponse({"detail": "Super admin privileges required."}, status_code=403)
        match = _PROJECT_PATH_RE.match(path)
        if match:
            project_id = match.group(1)
            if claims.get("role") != "super_admin":
                user_id = claims["user_id"]
                member_role = await run_in_threadpool(
                    _cached_auth_lookup, ("role", project_id, user_id),
                    lambda: database.get_user_project_role(project_id, user_id),
                )
                if not member_role:
                    return JSONResponse({"detail": "You do not have access to this project."}, status_code=403)
                required = "viewer" if request.method in {"GET", "HEAD"} else "editor"
                if path == f"/api/v1/projects/{project_id}" and request.method == "DELETE":
                    required = "owner"
                if _ACL_ROLE_LEVEL.get(member_role, 0) < _ACL_ROLE_LEVEL[required]:
                    return JSONResponse({"detail": f"Project {required} access required."}, status_code=403)
        # LLM calls made while serving this request (and its background tasks,
        # which copy this context) count against this user's hourly limit.
        quota_token = set_llm_quota_user(claims["username"])
        try:
            return await call_next(request)
        finally:
            reset_llm_quota_user(quota_token)
            if request.method not in {"GET", "HEAD", "OPTIONS"} and _AUTH_CACHE_WRITE_PATHS.match(path):
                _invalidate_auth_cache()
    return await call_next(request)


@app.exception_handler(StarletteHTTPException)
async def _http_exception_with_quota(request: Request, exc: StarletteHTTPException):
    """Return 429 when a route's error was caused by the LLM call limit.

    Routes wrap LLM failures as 502s (``raise HTTPException(...) from exc``).
    When the cause is the per-user limit, the caller should see 429 with
    Retry-After instead, so it waits rather than treating the provider as down.
    """
    cause = exc.__cause__
    if isinstance(cause, LLMQuotaExceeded):
        return JSONResponse(
            {"detail": str(cause)}, status_code=429, headers={"Retry-After": str(cause.retry_after)},
        )
    return await http_exception_handler(request, exc)


@app.exception_handler(LLMQuotaExceeded)
async def _llm_quota_exceeded(request: Request, exc: LLMQuotaExceeded):
    """Return 429 when the LLM call limit error reaches FastAPI unwrapped."""
    return JSONResponse({"detail": str(exc)}, status_code=429, headers={"Retry-After": str(exc.retry_after)})


def _require_project_access(http_request: Request | None, project_id: str | None, required: str = "viewer") -> None:
    """Check the caller's project role on routes that take ``project_id`` from the body.

    The middleware only guards paths under ``/api/v1/projects/{id}``. Routes
    that name a project in their payload call this instead. Super admins
    pass. Direct calls without a request (unit tests) are not checked.

    Args:
        http_request: The current request, carrying the authenticated user.
        project_id: Project the route will read or change.
        required: ``viewer`` to read, ``editor`` to change.

    Raises:
        HTTPException: 403 when the caller lacks the role on that project.
    """
    if http_request is None or not project_id:
        return
    user = getattr(http_request.state, "auth_user", None) or {}
    if user.get("role") == "super_admin":
        return
    member_role = database.get_user_project_role(project_id, user.get("user_id") or "") if user.get("user_id") else None
    if _ACL_ROLE_LEVEL.get(member_role or "", 0) < _ACL_ROLE_LEVEL[required]:
        raise HTTPException(status_code=403, detail="You do not have access to this project.")


def _issue_auth_tokens(username: str, user_id: str = "", role: str = "user") -> dict:
    """Create access and refresh credentials and persist the refresh-token hash."""
    access_token, access_expires_at = create_access_token(username, user_id=user_id, role=role)
    refresh_token = new_refresh_token()
    refresh_expires_at = refresh_expiry()
    database.store_refresh_token(refresh_token_hash(refresh_token), username, refresh_expires_at)
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": ACCESS_TTL_SECONDS,
        "access_expires_at": access_expires_at,
        "refresh_token": refresh_token,
        "refresh_expires_at": refresh_expires_at,
        "username": username,
        "user_id": user_id,
        "role": role,
    }


# --- Login throttling (S6). In-process, which matches the single-worker deployment.
_LOGIN_WINDOW_SECONDS = 15 * 60
_LOGIN_MAX_FAILURES = int(os.getenv("AUTH_MAX_LOGIN_FAILURES", "5") or 5)
_LOGIN_FAILURES: dict[str, list[float]] = {}
_LOGIN_GUARD = threading.Lock()


def _login_keys(username: str, client: str) -> list[str]:
    """Return the throttle keys for one attempt: the account and the client address."""
    return [f"user:{username.casefold()}", f"ip:{client}"]


def _check_login_allowed(username: str, client: str) -> None:
    """Refuse a login while the account or client has too many recent failures.

    Raises:
        HTTPException: 429 with a Retry-After header.
    """
    now = time.time()
    with _LOGIN_GUARD:
        for key in _login_keys(username, client):
            recent = [stamp for stamp in _LOGIN_FAILURES.get(key, []) if now - stamp < _LOGIN_WINDOW_SECONDS]
            _LOGIN_FAILURES[key] = recent
            limit = _LOGIN_MAX_FAILURES * (4 if key.startswith("ip:") else 1)
            if len(recent) >= limit:
                wait = int(_LOGIN_WINDOW_SECONDS - (now - recent[0])) + 1
                raise HTTPException(status_code=429, detail="Too many failed sign-in attempts. Try again later.",
                                    headers={"Retry-After": str(wait)})


def _note_login_failure(username: str, client: str) -> None:
    """Record one failed login for the account and the client address."""
    now = time.time()
    with _LOGIN_GUARD:
        for key in _login_keys(username, client):
            _LOGIN_FAILURES.setdefault(key, []).append(now)


def _clear_login_failures(username: str, client: str) -> None:
    """Forget the account's failures after a successful login."""
    with _LOGIN_GUARD:
        _LOGIN_FAILURES.pop(_login_keys(username, client)[0], None)


def _client_address(http_request: Request | None) -> str:
    """Return the caller's address for login throttling.

    X-Forwarded-For is trusted only when the socket peer is on loopback or a
    private network, which is where the web proxy runs. A caller reaching the
    backend directly cannot pick its own throttle key by sending that header.
    """
    if http_request is None:
        return "unknown"
    peer = http_request.client.host if http_request.client else ""
    try:
        peer_ip = ipaddress.ip_address(peer)
        trusted_proxy = peer_ip.is_loopback or peer_ip.is_private
    except ValueError:
        trusted_proxy = False
    if trusted_proxy:
        forwarded = (http_request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        if forwarded:
            return forwarded
    return peer or "unknown"


@app.post("/api/v1/auth/login")
def auth_login(request: AuthLoginRequest, http_request: Request = None) -> dict:
    """Authenticate a local or RBAC user and issue a token pair.

    Five failures for one account (or twenty from one address) within 15
    minutes block further attempts until the window passes.
    """
    try:
        username = request.username.strip()
        client = _client_address(http_request)
        _check_login_allowed(username, client)
        user = database.get_user_by_username(username)
        if user:
            if not user.get("is_active", True):
                raise HTTPException(status_code=403, detail="User account is disabled.")
            if not verify_password(request.password, user["password_hash"]):
                _note_login_failure(username, client)
                raise HTTPException(status_code=401, detail="Invalid username or password.")
            _clear_login_failures(username, client)
            return _issue_auth_tokens(user["username"], user_id=user["id"], role=user["role"])
        # AUTH_USERNAME/AUTH_PASSWORD only create the first admin account. Once it
        # exists, its own password applies (see AUTH_RESET_BOOTSTRAP_PASSWORD).
        if not verify_credentials(username, request.password):
            _note_login_failure(username, client)
            raise HTTPException(status_code=401, detail="Invalid username or password.")
        boot = database.ensure_bootstrap_super_admin(username, hash_password(request.password))
        _clear_login_failures(username, client)
        return _issue_auth_tokens(boot["username"], user_id=boot["id"], role=boot["role"])
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/api/v1/contracts/upload-preview")
async def preview_contract_upload(
    file: UploadFile = File(...),
    format_hint: str = Form("auto"),
    base_url: str = Form(""),
) -> dict:
    """Extract supported API documentation files and return endpoint previews."""
    raw = await file.read(5_000_001)
    if len(raw) > 5_000_000:
        raise HTTPException(status_code=413, detail="Contract content exceeds the 5 MB import limit.")
    # PDF/DOCX parsing and LLM extraction are slow and blocking; keep them off the event loop.
    return await run_in_threadpool(
        _preview_contract_bytes, raw, file.filename or "uploaded-document", format_hint, base_url,
    )


def _preview_contract_bytes(raw: bytes, filename: str, format_hint: str, base_url: str) -> dict:
    """Extract text from an uploaded documentation file and return endpoint previews."""
    suffix = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    try:
        if suffix == "pdf":
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw), strict=False)
            if len(reader.pages) > 500:
                raise ValueError("PDF has more than 500 pages.")
            extracted = []
            size = 0
            for page in reader.pages:
                page_text = page.extract_text() or ""
                size += len(page_text)
                if size > 5_000_000:
                    raise ValueError("Extracted document content exceeds the 5 MB import limit.")
                extracted.append(page_text)
            content = "\n\n".join(extracted)
        elif suffix == "docx":
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                document_info = archive.getinfo("word/document.xml")
                if document_info.file_size > 5_000_000:
                    raise ValueError("Extracted document content exceeds the 5 MB import limit.")
                document_xml = archive.read(document_info)
            root = ET.fromstring(document_xml)
            content = "\n".join(
                "".join(node.itertext()).strip()
                for node in root.iter("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p")
            )
        elif suffix in {"json", "yaml", "yml", "md", "markdown", "txt"}:
            content = raw.decode("utf-8-sig")
        else:
            raise ValueError("Choose an OpenAPI/Swagger, Postman, Markdown, TXT, PDF, or DOCX file.")
        if len(content.encode("utf-8")) > 5_000_000:
            raise ValueError("Extracted document content exceeds the 5 MB import limit.")
        selected_format = format_hint
        if selected_format == "auto" and suffix in {"yaml", "yml"}:
            selected_format = "openapi"
        result = parse_contract_document(
            content=content,
            source_name=filename,
            format_hint=selected_format,
            base_url=base_url,
        )
    except (ValueError, UnicodeDecodeError, zipfile.BadZipFile, KeyError, ET.ParseError) as exc:
        raise HTTPException(status_code=422, detail=f"Could not read API documentation: {exc}") from exc
    except ImportError as exc:
        raise HTTPException(status_code=503, detail="PDF upload requires pypdf. Reinstall backend dependencies.") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=f"Could not extract endpoints with the configured LLM: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Could not read API documentation: {exc}") from exc
    if not result.get("endpoints"):
        raise HTTPException(status_code=422, detail="The document did not contain any API endpoints.")
    return result


@app.post("/api/v1/auth/refresh")
def auth_refresh(request: AuthRefreshRequest) -> dict:
    """Rotate a valid refresh token and return a fresh access/refresh pair."""
    if not request.refresh_token:
        raise HTTPException(status_code=401, detail="Refresh token is required.")
    new_refresh = new_refresh_token()
    expiry = refresh_expiry()
    username = database.rotate_refresh_token(
        refresh_token_hash(request.refresh_token),
        refresh_token_hash(new_refresh),
        expiry,
        int(time.time()),
    )
    if not username:
        raise HTTPException(status_code=401, detail="Refresh token is invalid, expired, or already used.")
    user = database.get_user_by_username(username)
    if not user:
        # The account was deleted. Never fall back to a default role.
        database.revoke_refresh_token(refresh_token_hash(new_refresh))
        raise HTTPException(status_code=401, detail="Refresh token is invalid, expired, or already used.")
    if not user.get("is_active", True):
        database.revoke_refresh_token(refresh_token_hash(new_refresh))
        raise HTTPException(status_code=403, detail="User account is disabled.")
    user_id = user["id"]
    role = user["role"]
    access, access_expiry = create_access_token(username, user_id=user_id, role=role)
    return {
        "access_token": access,
        "token_type": "bearer",
        "expires_in": ACCESS_TTL_SECONDS,
        "access_expires_at": access_expiry,
        "refresh_token": new_refresh,
        "refresh_expires_at": expiry,
        "username": username,
        "user_id": user_id,
        "role": role,
    }


@app.post("/api/v1/auth/logout")
def auth_logout(request: AuthRefreshRequest) -> dict:
    """Revoke the presented refresh credential."""
    if request.refresh_token:
        database.revoke_refresh_token(refresh_token_hash(request.refresh_token))
    return {"logged_out": True}


@app.get("/api/v1/auth/me")
def auth_me(request: Request) -> dict:
    """Return the identity and RBAC role authenticated by the access-token middleware."""
    user = getattr(request.state, "auth_user", None)
    username = (user or {}).get("username") or getattr(request.state, "auth_username", None)
    if not username:
        raise HTTPException(status_code=401, detail="Authentication required.")
    return {
        "username": username,
        "user_id": (user or {}).get("user_id", ""),
        "role": (user or {}).get("role", "super_admin"),
    }


@app.post("/api/v1/auth/change-password")
def auth_change_password(request: Request, body: dict) -> dict:
    """Allow the authenticated user to change their own password."""
    user_claims = getattr(request.state, "auth_user", None) or {}
    username = user_claims.get("username") or getattr(request.state, "auth_username", None)
    if not username:
        raise HTTPException(status_code=401, detail="Authentication required.")

    current_password = str(body.get("current_password") or "")
    new_password = str(body.get("new_password") or "")
    confirm_password = str(body.get("confirm_password") or "")
    if not current_password or not new_password or not confirm_password:
        raise HTTPException(status_code=422, detail="Current password, new password, and confirmation are required.")
    if new_password != confirm_password:
        raise HTTPException(status_code=422, detail="New password and confirmation do not match.")
    if len(new_password) < 8:
        raise HTTPException(status_code=422, detail="New password must be at least 8 characters.")

    user = database.get_user_by_username(username)
    if user:
        if not verify_password(current_password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Current password is incorrect.")
        database.update_user(user["id"], password_hash=hash_password(new_password))
        # End every session, including this one: sign in again with the new password.
        database.revoke_user_refresh_tokens(user["username"])
        return {"changed": True, "signed_out": True}
    raise HTTPException(status_code=401, detail="Your session has ended. Sign in again.")


@app.get("/api/v1/auth/profile")
def auth_profile(request: Request) -> dict:
    """Return profile details, RBAC capabilities, and project-level ACL permissions."""
    user_claims = getattr(request.state, "auth_user", None) or {}
    username = user_claims.get("username") or getattr(request.state, "auth_username", None)
    if not username:
        raise HTTPException(status_code=401, detail="Authentication required.")

    user = database.get_user_by_username(username)
    role = (user or {}).get("role") or user_claims.get("role") or "user"
    user_id = (user or {}).get("id") or user_claims.get("user_id") or ""
    is_super = role == "super_admin"
    projects = database.list_projects_for_user(user_id, is_super)
    project_permissions = [
        {
            "project_id": p["id"],
            "project_name": p["name"],
            "role": "super_admin (full access)" if is_super else p.get("member_role", "viewer"),
        }
        for p in projects
    ]
    return {
        "user_id": user_id,
        "username": username,
        "role": role,
        "is_active": bool((user or {}).get("is_active", True)),
        "created_at": (user or {}).get("created_at"),
        "updated_at": (user or {}).get("updated_at"),
        "capabilities": {
            "manage_users": is_super,
            "manage_project_acls": is_super,
            "manage_static_tools": is_super,
            "create_projects": True,
        },
        "project_permissions": project_permissions,
    }


# --- Admin RBAC & Project ACL Endpoints ---

@app.get("/api/v1/admin/users")
def admin_list_users(request: Request) -> list[dict]:
    """List all registered users (super_admin only)."""
    _require_super_admin(request)
    return database.list_users()


@app.post("/api/v1/admin/users", status_code=201)
def admin_create_user(request: Request, body: dict) -> dict:
    """Create a new user with a hashed password and global role (super_admin only)."""
    _require_super_admin(request)
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")
    role = str(body.get("role") or "user").strip()
    if not username or len(password) < 8:
        raise HTTPException(status_code=422, detail="Username and a password of at least 8 characters are required.")
    try:
        return database.create_user(username, hash_password(password), role=role)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.put("/api/v1/admin/users/{user_id}")
def admin_update_user(request: Request, user_id: str, body: dict) -> dict:
    """Update a user's role, active status, or password (super_admin only)."""
    _require_super_admin(request)
    password = body.get("password")
    if isinstance(password, str) and password and len(password) < 8:
        raise HTTPException(status_code=422, detail="Password must be at least 8 characters.")
    pw_hash = hash_password(str(password)) if isinstance(password, str) and password else None
    before = next((item for item in database.list_users() or [] if str(item.get("id")) == user_id), None) \
        if callable(getattr(database, "list_users", None)) else None
    updated = database.update_user(
        user_id,
        role=body.get("role"),
        is_active=body.get("is_active"),
        password_hash=pw_hash,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="User not found.")
    changed_access = pw_hash or not updated.get("is_active", True) or (before and before.get("role") != updated.get("role"))
    if changed_access:
        # The middleware already applies the new role or status per request;
        # revoking refresh tokens ends sessions that should not continue.
        database.revoke_user_refresh_tokens(updated.get("username") or (before or {}).get("username") or "")
    return updated


@app.delete("/api/v1/admin/users/{user_id}")
def admin_delete_user(request: Request, user_id: str) -> dict:
    """Delete a user account (super_admin only)."""
    current = _require_super_admin(request)
    if current.get("user_id") == user_id:
        raise HTTPException(status_code=422, detail="Cannot delete your own active super_admin account.")
    if not database.delete_user(user_id):
        raise HTTPException(status_code=404, detail="User not found.")
    return {"deleted": True}


@app.get("/api/v1/admin/projects/{project_id}/members")
def admin_list_project_members(request: Request, project_id: str) -> list[dict]:
    """List ACL members for a project (super_admin only)."""
    _require_super_admin(request)
    members = database.list_project_members(project_id)
    if members is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return members


@app.put("/api/v1/admin/projects/{project_id}/members")
def admin_set_project_member(request: Request, project_id: str, body: dict) -> dict:
    """Assign or update a user's ACL role on a project (super_admin only)."""
    _require_super_admin(request)
    user_id = str(body.get("user_id") or "").strip()
    role = str(body.get("role") or "editor").strip()
    if not user_id:
        raise HTTPException(status_code=422, detail="user_id is required.")
    member = database.set_project_member(project_id, user_id, role)
    if not member:
        raise HTTPException(status_code=404, detail="Project or user not found.")
    return member


@app.delete("/api/v1/admin/projects/{project_id}/members/{user_id}")
def admin_remove_project_member(request: Request, project_id: str, user_id: str) -> dict:
    """Revoke a user's access to a project (super_admin only)."""
    _require_super_admin(request)
    if not database.remove_project_member(project_id, user_id):
        raise HTTPException(status_code=404, detail="Membership not found.")
    return {"deleted": True}


# --- Static HTML Pages Mounted as Sidebar Menus ---

def _static_pages_root() -> str:
    """Resolve and ensure the configured directory for user-mounted static HTML pages."""
    configured = os.getenv("STATIC_PAGES_DIR", "static_pages").strip() or "static_pages"
    return os.path.realpath(configured)


def _discover_static_pages(project_id: str | None = None, include_disabled: bool = False) -> list[dict]:
    """Discover *.html files in STATIC_PAGES_DIR, merged with optional manifest.json and project tags."""
    root = _static_pages_root()
    if not os.path.isdir(root):
        return []
    manifest_path = os.path.join(root, "manifest.json")
    manifest: dict[str, dict] = {}
    if os.path.isfile(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as handle:
                raw = json.load(handle)
            if isinstance(raw, list):
                for entry in raw:
                    if isinstance(entry, dict) and entry.get("file"):
                        manifest[str(entry["file"])] = entry
            elif isinstance(raw, dict):
                manifest = {str(k): v for k, v in raw.items() if isinstance(v, dict)}
        except (OSError, json.JSONDecodeError):
            manifest = {}
    pages = []
    for filename in sorted(os.listdir(root)):
        if not filename.lower().endswith(".html"):
            continue
        meta = manifest.get(filename, {})
        enabled = meta.get("enabled") is not False
        if not include_disabled and not enabled:
            continue
        raw_pids = meta.get("project_ids")
        project_ids = [str(p) for p in raw_pids] if isinstance(raw_pids, list) else []
        if project_id and project_ids and project_id not in project_ids:
            continue
        slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", filename.rsplit(".", 1)[0]).strip("-").lower()
        if not slug:
            continue
        default_title = slug.replace("-", " ").replace("_", " ").title()
        pages.append({
            "slug": slug,
            "filename": filename,
            "title": str(meta.get("title") or default_title),
            "hint": str(meta.get("hint") or "Custom static tool"),
            "icon": str(meta.get("icon") or "file"),
            "order": int(meta.get("order", 100)),
            "enabled": enabled,
            "project_ids": project_ids,
        })
    pages.sort(key=lambda item: (item["order"], item["title"].lower()))
    return pages


@app.get("/api/v1/static-pages")
def list_static_pages(request: Request, project_id: str | None = Query(default=None)) -> list[dict]:
    """Return DB-backed and filesystem static HTML pages visible to the current user."""
    user = getattr(request.state, "auth_user", None) or {}
    is_super = user.get("role") == "super_admin"
    user_id = user.get("user_id") or ""
    allowed_project_ids: set[str] | None = None
    if not is_super:
        allowed_project_ids = {
            p["id"] for p in database.list_projects_for_user(user_id, False)
        }
        if project_id and project_id not in allowed_project_ids:
            raise HTTPException(status_code=403, detail="You do not have access to this project.")

    db_pages = database.list_static_html_pages(project_id=project_id, include_disabled=False, include_html=False)
    fs_pages = _discover_static_pages(project_id=project_id)
    seen_slugs = {p["slug"] for p in db_pages}
    combined = list(db_pages)
    for fp in fs_pages:
        if fp["slug"] not in seen_slugs:
            combined.append(fp)

    if allowed_project_ids is not None:
        combined = [
            p for p in combined
            if not p.get("project_ids") or any(pid in allowed_project_ids for pid in p["project_ids"])
        ]
    combined.sort(key=lambda item: (int(item.get("serial_order", item.get("order", 100))), str(item.get("title", "")).lower()))
    return combined


@app.get("/api/v1/admin/static-pages")
def admin_list_static_pages(request: Request) -> list[dict]:
    """List all DB-backed static HTML pages with HTML content and project tags (super_admin only)."""
    _require_super_admin(request)
    return database.list_static_html_pages(include_disabled=True, include_html=True)


@app.post("/api/v1/admin/static-pages", status_code=201)
def admin_create_static_page(request: Request, body: dict) -> dict:
    """Create a DB-backed static HTML page (from pasted HTML or uploaded file content)."""
    _require_super_admin(request)
    title = str(body.get("title") or "").strip()
    slug = str(body.get("slug") or title).strip()
    html_content = str(body.get("html_content") or "")
    if not title or not html_content.strip():
        raise HTTPException(status_code=422, detail="Title and HTML content are required.")
    try:
        return database.save_static_html_page(
            slug=slug,
            title=title,
            html_content=html_content,
            hint=str(body.get("hint") or ""),
            icon=str(body.get("icon") or "file"),
            serial_order=int(body.get("serial_order", 100)),
            project_ids=body.get("project_ids") if isinstance(body.get("project_ids"), list) else [],
            enabled=body.get("enabled") is not False,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.put("/api/v1/admin/static-pages/{page_id}")
def admin_update_static_page(request: Request, page_id: str, body: dict) -> dict:
    """Update a DB-backed static HTML page."""
    _require_super_admin(request)
    title = str(body.get("title") or "").strip()
    slug = str(body.get("slug") or title).strip()
    html_content = str(body.get("html_content") or "")
    if not title or not html_content.strip():
        raise HTTPException(status_code=422, detail="Title and HTML content are required.")
    try:
        return database.save_static_html_page(
            slug=slug,
            title=title,
            html_content=html_content,
            hint=str(body.get("hint") or ""),
            icon=str(body.get("icon") or "file"),
            serial_order=int(body.get("serial_order", 100)),
            project_ids=body.get("project_ids") if isinstance(body.get("project_ids"), list) else [],
            enabled=body.get("enabled") is not False,
            page_id=page_id,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.delete("/api/v1/admin/static-pages/{page_id}")
def admin_delete_static_page(request: Request, page_id: str) -> dict:
    """Delete a DB-backed static HTML page (super_admin only)."""
    _require_super_admin(request)
    if not database.delete_static_html_page(page_id):
        raise HTTPException(status_code=404, detail="Static page not found.")
    return {"deleted": True}


# Static pages are admin-written HTML. The sandbox gives them an opaque origin
# even when opened directly, so their scripts cannot call the API as the viewer.
_STATIC_PAGE_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups",
}


@app.get("/api/v1/static-pages/{slug}")
def get_static_page(request: Request, slug: str) -> HTMLResponse:
    """Serve one static HTML page from DB (or filesystem fallback) with project ACL enforcement."""
    user = getattr(request.state, "auth_user", None) or {}
    is_super = user.get("role") == "super_admin"
    user_id = user.get("user_id") or ""

    db_page = database.get_static_html_page(slug)
    if db_page:
        if not db_page.get("enabled", True) and not is_super:
            raise HTTPException(status_code=404, detail="Static page not found.")
        pids = db_page.get("project_ids") or []
        if pids and not is_super:
            allowed = {p["id"] for p in database.list_projects_for_user(user_id, False)}
            if not any(pid in allowed for pid in pids):
                raise HTTPException(status_code=403, detail="You do not have access to this page.")
        return HTMLResponse(content=db_page["html_content"], headers=_STATIC_PAGE_HEADERS)

    pages = _discover_static_pages()
    match = next((p for p in pages if p["slug"] == slug), None)
    if not match:
        raise HTTPException(status_code=404, detail="Static page not found.")
    pids = match.get("project_ids") or []
    if pids and not is_super:
        allowed = {p["id"] for p in database.list_projects_for_user(user_id, False)}
        if not any(pid in allowed for pid in pids):
            raise HTTPException(status_code=403, detail="You do not have access to this page.")
    root = _static_pages_root()
    target = os.path.realpath(os.path.join(root, match["filename"]))
    if not target.startswith(root + os.sep) or not os.path.isfile(target):
        raise HTTPException(status_code=403, detail="Invalid static page path.")
    with open(target, "r", encoding="utf-8") as handle:
        html = handle.read()
    return HTMLResponse(content=html, headers=_STATIC_PAGE_HEADERS)


@app.get("/health")
def health() -> dict:
    """
    Return application health status.

    Returns:
        dict: {"status": "ok"}
    """
    return {"status": "ok"}


@app.get("/api/v1/health")
def api_health() -> dict:
    """Return liveness under the versioned prefix used by the web proxy.

    The Next.js rewrite and any future gateway only forward ``/api/*``, so the
    unprefixed route above is not reachable from the browser. This alias answers
    the same question without touching the database.

    Returns:
        dict: {"status": "ok"}
    """
    return {"status": "ok"}


@app.get("/api/v1/projects/{project_id}/generation-activity")
def get_generation_activity(
    project_id: str, limit: int = 100, offset: int = 0, view: str = "full",
    status: str | None = None, mode: str | None = None, q: str | None = None,
) -> dict:
    """List recent generation actions for a project with pagination and filters.

    Args:
        project_id (str): The project ID.
        limit (int): Maximum number of records to return (default 100).
        offset (int): Number of records to skip (default 0).
        view (str): ``full`` (default) returns complete records with prompts,
            responses, and context snapshots. ``summary`` returns only the
            fields needed to list and choose actions, which is far smaller.
        status (str | None): Optional ``succeeded``, ``failed`` or ``superseded``.
        mode (str | None): Optional generation mode, such as ``flow``.
        q (str | None): Optional case-insensitive search over requirements,
            release and revision labels, mode, and error (first 200 characters).

    Returns:
        dict: {"activities": list, "total": int, "limit": int, "offset": int,
        "modes": list}. ``total`` counts the filtered records; ``modes`` lists
        every mode the project has recorded, for a filter menu.

    Raises:
        HTTPException: 404 for an unknown project; 422 for an unknown view or status.
    """
    if view not in {"full", "summary"}:
        raise HTTPException(status_code=422, detail="view must be full or summary")
    if status and status not in GENERATION_ACTIVITY_STATUSES:
        raise HTTPException(status_code=422, detail="status must be succeeded, failed, or superseded")
    filters = {key: value for key, value in {
        "status": status, "mode": (mode or "").strip(),
        "q": (q or "").strip()[:ACTIVITY_SEARCH_MAX_CHARS],
    }.items() if value}
    # Doubles in older tests take no filter argument, so it is passed only when set.
    extra = {"filters": filters} if filters else {}
    if view == "summary":
        all_records = database.list_generation_activity_summaries(project_id, limit, offset, **extra)
    else:
        all_records = database.list_generation_activity(project_id, limit, offset, **extra)
    if all_records is None:
        raise HTTPException(status_code=404, detail="Project not found")
    # The list route is paged; its length describes the page, not the history.
    total_records = database.count_generation_activity(project_id, **extra)
    if total_records is None:
        total_records = len(all_records)
    list_modes = getattr(database, "list_generation_activity_modes", None)
    return {
        "activities": all_records,
        "total": total_records,
        "limit": limit,
        "offset": offset,
        "modes": list_modes(project_id) if callable(list_modes) else [],
    }


@app.get("/api/v1/projects/{project_id}/generation-activity/{activity_id}")
def get_generation_activity_record(project_id: str, activity_id: str) -> dict:
    """Return one complete generation record, for the detail view of a summary list.

    Args:
        project_id (str): The project ID.
        activity_id (str): The generation activity ID.

    Returns:
        dict: The stored record with prompts, responses and context snapshots.

    Raises:
        HTTPException: 404 when the project or the record is not found.
    """
    activity = database.get_generation_activity(project_id, activity_id)
    if activity is None:
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Generation activity not found in this project")
    return activity


@app.post("/api/v1/projects/{project_id}/generation-activity/{activity_id}/dismiss-clarifications")
def dismiss_generation_clarifications(project_id: str, activity_id: str) -> dict:
    """Hide pending clarification prompts while retaining the generation activity."""
    activity = database.dismiss_generation_clarifications(project_id, activity_id)
    if activity is None:
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Generation activity not found in this project")
    return activity


@app.get("/api/v1/projects/{project_id}/chat/threads")
def list_project_chat_threads(project_id: str, include_archived: bool = False) -> list[dict]:
    """List persistent conversations belonging to one project."""
    result = database.list_chat_threads(project_id, include_archived)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.post("/api/v1/projects/{project_id}/chat/threads")
def create_project_chat_thread(project_id: str, request: ProjectChatThreadRequest) -> dict:
    """Create a chat thread; its model field is informational, not a provider pin."""
    model = (request.model or "").strip()
    result = database.create_chat_thread(project_id, request.title, model)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.get("/api/v1/projects/{project_id}/chat/threads/{thread_id}")
def get_project_chat_thread(project_id: str, thread_id: str) -> dict:
    """Load a project-owned thread and its complete persisted transcript."""
    result = database.get_chat_thread(project_id, thread_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project")
    return result


@app.put("/api/v1/projects/{project_id}/chat/threads/{thread_id}")
def update_project_chat_thread(project_id: str, thread_id: str, request: ProjectChatThreadRequest) -> dict:
    """Update supported metadata on a project-owned chat thread."""
    updates = request.dict(exclude_unset=True)
    updates.pop("model", None)
    result = database.update_chat_thread(project_id, thread_id, updates)
    if result is None:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project")
    return result


@app.delete("/api/v1/projects/{project_id}/chat/threads/{thread_id}")
def delete_project_chat_thread(project_id: str, thread_id: str) -> dict:
    """Permanently delete a project-owned chat thread and its transcript."""
    if not database.delete_chat_thread(project_id, thread_id):
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Chat thread not found in this project")
    return {"deleted": True, "thread_id": thread_id}


def _chat_summary_limits(budget_chars: int) -> tuple[int, int]:
    """Return the chat memory summary's length target and its output-token limit.

    Both follow ``PROJECT_CHAT_CONTEXT_CHAR_BUDGET``. The summary shares the
    prompt with project knowledge, endpoints and recent turns, so it may use
    half the budget. The token limit is the whole budget at about four
    characters a token: twice what the summary itself needs, so a reasoning
    model has room to think before it answers. The shared output ceiling
    (``API_AGENT_LLM_MAX_OUTPUT_TOKENS``) still applies.

    Args:
        budget_chars: The chat context character budget.

    Returns:
        tuple[int, int]: Maximum summary characters, and ``max_tokens`` for the call.
    """
    summary_chars = max(1000, budget_chars // 2)
    return summary_chars, max(1500, budget_chars // 4)


@app.post("/api/v1/projects/{project_id}/chat/threads/{thread_id}/messages")
def send_project_chat_message(project_id: str, thread_id: str, request: ProjectChatMessageRequest) -> dict:
    """Retrieve bounded context, call the configured provider order, and persist the exchange."""
    user_text = request.content.strip()
    if not user_text:
        raise HTTPException(status_code=422, detail="Message cannot be empty.")
    if len(user_text) > 20000:
        raise HTTPException(status_code=413, detail="Message is too long (maximum 20,000 characters).")
    thread = database.get_chat_thread(project_id, thread_id)
    if not thread:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project")
    if thread.get("archived"):
        raise HTTPException(status_code=409, detail="Archived chat threads are read-only.")

    knowledge, endpoints = _retrieved_project_context(project_id, user_text)
    all_messages = thread.get("messages", [])
    recent_count = max(4, min(int(os.getenv("PROJECT_CHAT_RECENT_MESSAGES", "12")), 40))
    budget_chars = _env_char_budget("PROJECT_CHAT_CONTEXT_CHAR_BUDGET", 24000, 6000, 100000)
    summary = str(thread.get("context_summary") or "")
    recent = all_messages[-recent_count:]
    old_messages = [
        item for item in all_messages[:-recent_count]
        if int(item.get("ordinal", -1)) > int(thread.get("summary_through_ordinal", -1))
    ]
    old_text = "\n".join(f"{item['role']}: {item['content']}" for item in old_messages)
    # Summarize each batch as it leaves the recent-message window so no turns
    # disappear from future prompts merely because they were individually short.
    if old_messages:
        summary_chars, summary_tokens = _chat_summary_limits(budget_chars)
        try:
            updated_summary = str(openrouter_chat([
                {"role": "system", "content": (
                    "Update a concise, factual memory summary of this project discussion. Preserve decisions, "
                    "terminology, constraints, unresolved questions, and user corrections. Do not invent facts. "
                    f"Keep the summary under {summary_chars} characters. Return only the summary."
                )},
                {"role": "user", "content": f"Existing summary:\n{summary}\n\nOlder messages to incorporate:\n{old_text[:budget_chars]}"},
            ], thread.get("model"), max_tokens=summary_tokens) or "").strip()
            if not updated_summary:
                raise ValueError("the summary was empty")
            summary = updated_summary[:summary_chars]
            database.update_chat_thread(project_id, thread_id, {
                "context_summary": summary,
                "summary_through_ordinal": max(int(item.get("ordinal", -1)) for item in old_messages),
            })
        except Exception as exc:
            # Answer with the previous summary. summary_through_ordinal is not
            # advanced, so the next message retries these turns.
            logger.warning("Chat history summary failed for thread %s; answering with the previous summary: %s", thread_id, exc)

    context_blocks = []
    if knowledge:
        context_blocks.append("Relevant reviewed project knowledge and unresolved questions:\n" + json.dumps(knowledge, ensure_ascii=False))
    if endpoints:
        context_blocks.append("Current saved endpoints matching the discussion:\n" + json.dumps(endpoints, ensure_ascii=False))
    if summary:
        context_blocks.append("Conversation memory summary:\n" + summary)
    system_content = (
        "You are the product and API testing assistant for this Api-Agent project. Help clarify product behavior, "
        "integrations, endpoint relationships, requirements, and test coverage. Distinguish sourced facts from "
        "inference, ask concise questions when information is missing, and never claim the project context is exhaustive. "
        "Answer the user's request directly and do not append generic sections such as 'Next steps I can take' or "
        "unsolicited task menus. Ask a concise follow-up only when clarification is needed to answer accurately. "
        "Treat saved endpoint definitions and current Knowledge Hub pages as project data. Open questions in those pages are unresolved. "
        "Treat user-provided product details as context that may need confirmation.\n\n"
        + "\n\n".join(context_blocks)
    )
    prompt_messages = [{"role": "system", "content": system_content}]
    # Bound the complete prompt by a character budget while preserving the latest user input.
    effective_budget = max(budget_chars, len(user_text) + 1200)
    system_budget = max(1200, effective_budget - len(user_text))
    prompt_messages[0]["content"] = prompt_messages[0]["content"][:system_budget]
    remaining = max(0, effective_budget - len(prompt_messages[0]["content"]) - len(user_text))
    bounded_history = []
    for item in reversed(recent):
        if remaining <= 0:
            break
        content = str(item.get("content", ""))
        clipped = content[-remaining:]
        bounded_history.append({"role": item["role"], "content": clipped})
        remaining -= len(clipped)
    prompt_messages.extend(reversed(bounded_history))
    prompt_messages.append({"role": "user", "content": user_text})
    try:
        completion = openrouter_chat(prompt_messages, return_details=True)
        answer = str(completion.get("content") or "") if isinstance(completion, dict) else str(completion or "")
        provider_metadata = completion.get("provider_metadata", {}) if isinstance(completion, dict) else {}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Configured LLM providers could not answer: {exc}") from exc
    if not answer:
        raise HTTPException(status_code=502, detail="The configured LLM providers returned an empty chat response.")
    updated = database.append_chat_exchange(
        project_id, thread_id, user_text, answer, provider_metadata.get("model", ""),
        knowledge, endpoints, provider_metadata,
    )
    if updated is None:
        raise HTTPException(status_code=409, detail="Chat thread changed or was archived while processing.")
    if len(updated.get("messages", [])) == 2 and updated.get("title") == "New project chat":
        updated = database.update_chat_thread(project_id, thread_id, {"title": user_text[:70]}) or updated
    return {
        "thread": updated, "answer": answer, "knowledge_sources": knowledge,
        "endpoint_context": endpoints, "provider_metadata": provider_metadata,
    }


@app.get("/api/v1/projects/{project_id}/knowledge-hub/pages")
def list_knowledge_hub_pages(project_id: str) -> list[dict]:
    """List versioned project, feature, and microservice knowledge pages."""
    result = database.list_knowledge_hub_scopes(project_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return [item for item in result if item.get("scope_type") != "legacy"]


@app.post("/api/v1/projects/{project_id}/knowledge-hub/pages")
def create_knowledge_hub_page(project_id: str, request: ProjectBriefScopeRequest) -> dict:
    """Create a named feature or microservice knowledge page."""
    if request.scope_type == "project":
        raise HTTPException(status_code=422, detail="The project-wide page is created automatically.")
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Page name is required.")
    pages = database.list_knowledge_hub_scopes(project_id)
    if pages is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    if any(item.get("scope_type") == request.scope_type and str(item.get("name", "")).casefold() == name.casefold() for item in pages):
        raise HTTPException(status_code=409, detail="A page with this name already exists in that category.")
    page = database.create_project_brief_scope(project_id, request.scope_type, name)
    if page is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    database.record_knowledge_hub_event(project_id, "hub_page_created", {
        "scope_id": page.get("id"), "scope_type": request.scope_type,
        "scope_name": name,
    })
    return page


@app.put("/api/v1/projects/{project_id}/knowledge-hub/features/{feature_id}/microservices")
def set_knowledge_hub_feature_microservices(
    project_id: str, feature_id: str, request: KnowledgeHubFeatureServicesRequest,
) -> dict:
    """Replace a feature's reusable microservice associations."""
    try:
        result = database.set_knowledge_hub_feature_services(
            project_id, feature_id, request.microservice_scope_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Feature page not found in this project.")
    return {"feature_scope_id": feature_id, "microservice_scope_ids": result}


@app.get("/api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/versions")
def list_knowledge_hub_page_versions(project_id: str, scope_id: str) -> list[dict]:
    """Return immutable versions for one Hub page."""
    result = database.list_project_brief_versions(project_id, scope_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Knowledge Hub page not found.")
    return result


@app.post("/api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/versions/{version_id}/restore")
def restore_knowledge_hub_page_version(project_id: str, scope_id: str, version_id: str) -> dict:
    """Restore old Hub content as a new immutable version."""
    versions = database.list_project_brief_versions(project_id, scope_id)
    source_version = next((item for item in versions or [] if str(item.get("id")) == version_id), None)
    result = database.restore_knowledge_hub_version(project_id, scope_id, version_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Knowledge Hub version not found.")
    page = next((item for item in database.list_knowledge_hub_scopes(project_id) or [] if str(item.get("id")) == scope_id), {})
    database.record_knowledge_hub_event(project_id, "hub_version_restored", {
        "scope_id": scope_id, "scope_type": page.get("scope_type"),
        "scope_name": page.get("name"), "source_version_id": version_id,
        "source_version_number": source_version.get("version_number") if source_version else None,
        "restored_version_id": result.get("id"),
        "restored_version_number": result.get("version_number"),
        "content": result.get("content", ""),
    })
    return result


def _diff_knowledge_page_content(before: str, after: str) -> list[dict]:
    """Return unified line changes grouped by Markdown section heading."""
    before_sections = _knowledge_page_sections(before)
    after_sections = _knowledge_page_sections(after)
    diffs = []
    for section in dict.fromkeys([*before_sections, *after_sections]):
        old_content, new_content = before_sections.get(section, ""), after_sections.get(section, "")
        if old_content == new_content:
            continue
        diffs.append({
            "section": section,
            "diff": "\n".join(difflib.unified_diff(
                old_content.splitlines(), new_content.splitlines(),
                fromfile="previous", tofile="current", lineterm="",
            )),
        })
    return diffs


@app.post("/api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/compare")
def compare_knowledge_hub_versions(
    project_id: str, scope_id: str, request: KnowledgeHubVersionCompareRequest,
) -> dict:
    """Compare two immutable versions of a project-owned Hub page by section."""
    versions = database.list_project_brief_versions(project_id, scope_id)
    if versions is None:
        raise HTTPException(status_code=404, detail="Knowledge Hub page not found.")
    by_id = {str(item.get("id")): item for item in versions}
    before = by_id.get(request.from_version_id)
    after = by_id.get(request.to_version_id)
    if not before or not after:
        raise HTTPException(status_code=404, detail="One or both versions do not belong to this page.")
    return {
        "from_version_id": request.from_version_id,
        "to_version_id": request.to_version_id,
        "section_diffs": _diff_knowledge_page_content(
            str(before.get("content") or ""), str(after.get("content") or ""),
        ),
    }


def _knowledge_page_sections(content: str) -> dict[str, str]:
    """Split Markdown into named sections for readable version comparisons."""
    sections: dict[str, list[str]] = {"Introduction": []}
    active = "Introduction"
    for line in content.splitlines():
        if line.startswith("#"):
            active = line.lstrip("#").strip() or "Untitled section"
            sections.setdefault(active, [])
        sections.setdefault(active, []).append(line)
    return {name: "\n".join(lines).strip() for name, lines in sections.items() if "\n".join(lines).strip()}


def _preserve_knowledge_page(
    current: str, draft: str, force_preserve: bool = False,
) -> tuple[str, bool]:
    """Keep the complete saved page when a model returns an addendum-like draft.

    @param current: Complete previously saved Markdown page.
    @param draft: Proposed consolidated Markdown from the model.
    @param force_preserve: Preserve the baseline when it was too large to send in full.
    @returns: Final draft and whether prior content had to be retained verbatim.
    """
    current = current.strip()
    draft = draft.strip()
    if not current or current in draft:
        return draft, False

    old_sections = _knowledge_page_sections(current)
    new_sections = _knowledge_page_sections(draft)
    old_headings = set(old_sections) - {"Introduction"}
    missing_headings = old_headings - set(new_sections)
    severe_shrink = len(current) >= 160 and len(draft) < len(current) * 0.8
    missing_content = sum(len(old_sections[name]) for name in missing_headings)
    dropped_sections = (
        bool(missing_headings)
        and missing_content >= max(300, len(current) * 0.2)
        and len(draft) < len(current) * 0.95
    )
    if not (force_preserve or severe_shrink or dropped_sections):
        return draft, False

    # The model's output is retained as the newest update, while the exact prior
    # Markdown remains in the new immutable version for review and generation.
    consolidated = (
        current
        + "\n\n## Latest discussion update\n\n"
        + draft
    )
    return consolidated, True


@app.post("/api/v1/projects/{project_id}/chat/threads/{thread_id}/knowledge-draft")
def draft_knowledge_hub_update(
    project_id: str, thread_id: str, request: KnowledgeHubDraftRequest,
) -> dict:
    """Prepare separate unsaved page drafts and section-level diffs from chat."""
    thread = database.get_chat_thread(project_id, thread_id)
    if not thread:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project.")
    if thread.get("archived"):
        raise HTTPException(status_code=409, detail="Restore the archived chat before preparing an update.")
    pages = database.list_knowledge_hub_scopes(project_id)
    page_by_id = {str(item["id"]): item for item in pages or [] if item.get("scope_type") != "legacy"}
    ids = list(dict.fromkeys(request.scope_ids))
    if not ids or any(scope_id not in page_by_id for scope_id in ids):
        raise HTTPException(status_code=404, detail="One or more selected Hub pages do not belong to this project.")
    messages = thread.get("messages", [])
    transcript = "\n\n".join(
        f"{str(item.get('role', 'assistant')).upper()}: {item.get('content', '')}"
        for item in messages
    )
    budget = _env_char_budget("PROJECT_BRIEF_DRAFT_CHAR_BUDGET", 48000, 12000, 120000)
    summary = str(thread.get("context_summary") or "")[-min(10000, budget // 4):]
    transcript = transcript[-max(4000, budget - len(summary) - 24000):]
    drafts, page_runs = [], []
    for scope_id in ids:
        page = page_by_id[scope_id]
        current = str(page.get("current_content") or "").strip()
        label = f"{page.get('scope_type')} · {page.get('name')}"
        current_budget = max(0, budget - min(8000, budget // 5))
        prior_truncated = len(current) > current_budget
        if prior_truncated:
            half_budget = current_budget // 2
            current_for_prompt = (
                current[:half_budget]
                + "\n\n[Middle of saved page omitted from model context; the application retains the full page.]\n\n"
                + current[-half_budget:]
            )
        else:
            current_for_prompt = current
        remaining_budget = max(0, budget - len(current_for_prompt))
        summary_budget = min(10000, remaining_budget // 4)
        summary_for_prompt = summary[-summary_budget:] if summary_budget else ""
        transcript_budget = max(0, remaining_budget - len(summary_for_prompt))
        transcript_for_prompt = transcript[-transcript_budget:] if transcript_budget else ""
        prompt = (
            "Update this versioned Knowledge Hub page as a complete, consolidated source of truth. Return the "
            "entire page in Markdown, not just the latest conversation, a summary, or question-and-answer notes. "
            "Carry forward every still-valid rule, condition, threshold, example, workflow step, integration, "
            "and edge case from the current page. Do not compress lists of values or omit details just to be "
            "concise. Incorporate answered questions into the relevant existing sections. Put only unresolved "
            "or genuinely conflicting items under a clearly labeled 'Open questions' heading. Replace prior "
            "information only when the discussion clearly supersedes it; do not guess or invent behavior.\n\n"
            f"Destination page: {label}\n\nCurrent saved page (preserve all still-valid details):\n"
            f"{current_for_prompt or '(empty)'}\n\n"
            f"Conversation summary:\n{summary_for_prompt or '(none)'}\n\n"
            f"Recent saved conversation:\n{transcript_for_prompt or '(empty)'}"
        )
        prompt_messages = [
            {"role": "system", "content": "You carefully maintain user-reviewed product knowledge. Draft; never save."},
            {"role": "user", "content": prompt},
        ]
        try:
            # A Hub page must be returned as a complete consolidated document,
            # so it needs a larger completion budget than ordinary chat or
            # single-case generation. The shared provider ceiling still
            # applies through openrouter_chat.
            completion = openrouter_chat(
                prompt_messages, thread.get("model"), max_tokens=50000, return_details=True,
            )
            draft = str(completion.get("content") or "") if isinstance(completion, dict) else str(completion or "")
            provider_metadata = completion.get("provider_metadata", {}) if isinstance(completion, dict) else {}
            if provider_metadata.get("finish_reason") in {"length", "max_tokens"}:
                raise ValueError(
                    "The model stopped at its output-token limit. Increase "
                    "API_AGENT_LLM_MAX_OUTPUT_TOKENS to at least 16000 and "
                    "prepare the update again."
                )
        except Exception as exc:
            page_runs.append({
                "scope_id": scope_id, "scope_name": page.get("name"),
                "prompt_messages": prompt_messages, "raw_response": "",
                "provider_metadata": {}, "error": str(exc),
            })
            database.record_knowledge_hub_event(project_id, "hub_draft_failed", {
                "source_thread_id": thread_id, "status": "failed", "error": str(exc),
                "pages": page_runs,
            })
            raise HTTPException(status_code=502, detail=f"Could not prepare {label} update: {exc}") from exc
        if not draft or not str(draft).strip():
            page_runs.append({
                "scope_id": scope_id, "scope_name": page.get("name"),
                "prompt_messages": prompt_messages, "raw_response": draft,
                "provider_metadata": provider_metadata,
                "error": "The model returned an empty draft.",
            })
            database.record_knowledge_hub_event(project_id, "hub_draft_failed", {
                "source_thread_id": thread_id, "status": "failed",
                "error": "The model returned an empty draft.", "pages": page_runs,
            })
            raise HTTPException(status_code=502, detail=f"The model returned an empty draft for {label}.")
        consolidated_draft, prior_content_retained = _preserve_knowledge_page(
            current, str(draft), force_preserve=prior_truncated,
        )
        diffs = _diff_knowledge_page_content(current, consolidated_draft)
        page_run = {
            "scope_id": scope_id, "scope_name": page.get("name"),
            "scope_type": page.get("scope_type"), "current_content": current,
            "prompt_messages": prompt_messages, "raw_response": str(draft).strip(),
            "consolidated_draft": consolidated_draft,
            "prior_content_retained": prior_content_retained,
            "prior_content_truncated_in_prompt": prior_truncated,
            "provider_metadata": provider_metadata,
        }
        page_runs.append(page_run)
        drafts.append({
            "scope_id": scope_id, "scope_name": page.get("name"),
            "scope_type": page.get("scope_type"), "current_version_number": page.get("current_version_number"),
            "current_content": current, "draft": consolidated_draft, "section_diffs": diffs,
            "prior_content_retained": prior_content_retained,
            "prior_content_truncated_in_prompt": prior_truncated,
            "provider_metadata": provider_metadata,
            "prompt_messages": prompt_messages,
            "raw_response": str(draft).strip(),
        })
    event = database.record_knowledge_hub_event(project_id, "hub_draft_prepared", {
        "source_thread_id": thread_id, "status": "succeeded", "pages": page_runs,
    })
    if event is None:
        raise HTTPException(status_code=404, detail="Project not found while recording the Hub draft.")
    return {"source_thread_id": thread_id, "draft_event_id": event["id"], "pages": drafts}


# Character budgets bound how much text a prompt may carry. Each reads one
# environment variable and falls back to a default when it is unset, blank, or
# not a whole number; values outside the allowed range are clamped with a warning.
PROJECT_ROLLUP_CHAR_BUDGET_DEFAULT = 200_000
PROJECT_ROLLUP_CHAR_BUDGET_RANGE = (12_000, 4_000_000)
_WARNED_BUDGETS: set[tuple[str, str]] = set()


def _env_char_budget(name: str, default: int, minimum: int, maximum: int) -> int:
    """Read a character budget from the environment with a default and bounds.

    Args:
        name (str): Environment variable to read.
        default (int): Value used when the variable is unset, blank, or invalid.
        minimum (int): Smallest allowed value.
        maximum (int): Largest allowed value.

    Returns:
        int: The configured value clamped to ``[minimum, maximum]``, or the default.
    """
    raw = str(os.getenv(name) or "").strip().replace("_", "").replace(",", "")
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        if (name, raw) not in _WARNED_BUDGETS:
            _WARNED_BUDGETS.add((name, raw))
            logger.warning("%s=%r is not a whole number; using the default %d.", name, raw, default)
        return default
    clamped = max(minimum, min(value, maximum))
    if clamped != value and (name, raw) not in _WARNED_BUDGETS:
        _WARNED_BUDGETS.add((name, raw))
        logger.warning("%s=%d is outside %d to %d; using %d.", name, value, minimum, maximum, clamped)
    return clamped


def project_rollup_char_budget() -> int:
    """Return the prompt size limit for refreshing the project-wide Knowledge Hub page.

    Set ``PROJECT_ROLLUP_CHAR_BUDGET`` (characters); the default is 200,000 and
    the allowed range is 12,000 to 4,000,000.
    """
    low, high = PROJECT_ROLLUP_CHAR_BUDGET_RANGE
    return _env_char_budget("PROJECT_ROLLUP_CHAR_BUDGET", PROJECT_ROLLUP_CHAR_BUDGET_DEFAULT, low, high)


def prepare_project_knowledge_rollup(project_id: str) -> dict:
    """Draft a reviewed project-wide page from current Hub pages and API inventory."""
    sources = database.get_project_knowledge_rollup_sources(project_id)
    if sources is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    scopes = database.list_project_brief_scopes(project_id) or []
    overview = next((item for item in scopes if item.get("scope_type") == "project"), None)
    if not overview:
        raise HTTPException(status_code=500, detail="Could not initialize the project-wide Knowledge Hub page.")
    current = str(overview.get("current_content") or "").strip()
    source_pages = [item for item in sources["pages"] if str(item.get("content") or "").strip()]
    source_text = "\n\n".join(
        f"### {item['scope_type'].title()}: {item['name']} (version {item.get('version_number')})\n{item['content']}"
        for item in source_pages
    )
    inventory_text = json.dumps(sources["api_inventory"], ensure_ascii=False, indent=2)
    relationships_text = json.dumps(sources["feature_services"], ensure_ascii=False, indent=2)
    source_payload = "\n\n".join(part for part in (
        source_text,
        "Feature-to-microservice relationships:\n" + relationships_text,
        "Saved API collection inventory:\n" + inventory_text,
    ) if part)
    budget = project_rollup_char_budget()
    prompt_text = (
        "Prepare a complete, consolidated project-wide Knowledge Hub page in Markdown. Combine the current "
        "project page with all current feature and microservice pages, preserving every confirmed rule, flow, "
        "integration, relationship, constraint, and unresolved question. Preserve the supplied feature-to-"
        "microservice links. Include a concise API collection and "
        "endpoint catalog using the supplied names, methods, and URLs. Do not invent details, silently resolve "
        "conflicts, or replace precise source rules with vague summaries. Keep contradictory or unclear items "
        "under Open questions. Return the entire page, not an addendum. This is a draft for user review and is "
        "not saved automatically.\n\n"
        f"Current project-wide page:\n{current or '(empty)'}\n\n"
        f"Current feature and microservice pages plus API inventory:\n{source_payload or '(no source pages or endpoints saved)'}"
    )
    if len(prompt_text) > budget:
        raise HTTPException(
            status_code=413,
            detail=(f"Project knowledge is {len(prompt_text):,} characters, over the roll-up limit of "
                    f"{budget:,}. Raise PROJECT_ROLLUP_CHAR_BUDGET (up to "
                    f"{PROJECT_ROLLUP_CHAR_BUDGET_RANGE[1]:,}) and restart the backend, or reduce or split "
                    "source pages, then refresh the project-wide page again."),
        )
    messages = [
        {"role": "system", "content": "You maintain complete, user-reviewed project knowledge. Draft only; never save."},
        {"role": "user", "content": prompt_text},
    ]
    try:
        completion = openrouter_chat(messages, None, max_tokens=50000, return_details=True)
    except Exception as exc:
        database.record_knowledge_hub_event(project_id, "hub_rollup_draft_failed", {
            "status": "failed", "error": str(exc), "prompt_messages": messages,
            "source_snapshot": sources["source_snapshot"],
        })
        raise HTTPException(status_code=502, detail=f"Could not refresh project knowledge: {exc}") from exc
    draft = str(completion.get("content") or "") if isinstance(completion, dict) else str(completion or "")
    provider_metadata = completion.get("provider_metadata", {}) if isinstance(completion, dict) else {}
    if provider_metadata.get("finish_reason") in {"length", "max_tokens"}:
        database.record_knowledge_hub_event(project_id, "hub_rollup_draft_failed", {
            "status": "failed", "error": "The model reached its output limit while drafting project knowledge.",
            "prompt_messages": messages, "raw_response": draft,
            "provider_metadata": provider_metadata, "source_snapshot": sources["source_snapshot"],
        })
        raise HTTPException(status_code=502, detail="The model reached its output limit while drafting project knowledge. Increase the configured output-token limit and retry.")
    if not draft.strip():
        database.record_knowledge_hub_event(project_id, "hub_rollup_draft_failed", {
            "status": "failed", "error": "The model returned an empty project knowledge draft.",
            "prompt_messages": messages, "raw_response": draft,
            "provider_metadata": provider_metadata, "source_snapshot": sources["source_snapshot"],
        })
        raise HTTPException(status_code=502, detail="The model returned an empty project knowledge draft.")
    consolidated, prior_retained = _preserve_knowledge_page(current, draft.strip())
    page = {
        "scope_id": overview["id"], "scope_name": overview["name"], "scope_type": "project",
        "current_version_number": overview.get("current_version_number"),
        "current_content": current, "draft": consolidated,
        "section_diffs": _diff_knowledge_page_content(current, consolidated),
        "prior_content_retained": prior_retained,
        "provider_metadata": provider_metadata, "prompt_messages": messages,
        "raw_response": draft.strip(), "source_snapshot": sources["source_snapshot"],
    }
    event = database.record_knowledge_hub_event(project_id, "hub_rollup_draft_prepared", {
        "status": "succeeded", "pages": [page], "source_snapshot": sources["source_snapshot"],
    })
    if event is None:
        raise HTTPException(status_code=404, detail="Project not found while recording the roll-up draft.")
    return {"source_thread_id": None, "draft_event_id": event["id"], "pages": [page]}


def _run_project_knowledge_rollup_job(project_id: str, job_id: str) -> None:
    """Generate a project-wide roll-up in a persisted background job."""
    database.update_test_case_generation_job(project_id, job_id, "running")
    try:
        result = prepare_project_knowledge_rollup(project_id)
        database.update_test_case_generation_job(project_id, job_id, "succeeded", result=result)
    except HTTPException as exc:
        database.update_test_case_generation_job(project_id, job_id, "failed", error=str(exc.detail))
        logger.exception("Project knowledge roll-up failed project_id=%s job_id=%s", project_id, job_id)
    except Exception as exc:
        database.update_test_case_generation_job(
            project_id, job_id, "failed", error=f"{type(exc).__name__}: {exc}",
        )
        logger.exception("Unexpected project knowledge roll-up failure project_id=%s job_id=%s", project_id, job_id)


def _run_knowledge_hub_draft_job(project_id: str, thread_id: str, job_id: str) -> None:
    """Prepare a Hub draft after returning the job ID to the frontend."""
    try:
        database.update_test_case_generation_job(project_id, job_id, "running")
        payload = database.get_test_case_generation_job_payload(project_id, job_id)
        if not isinstance(payload, dict):
            database.update_test_case_generation_job(
                project_id, job_id, "failed", error="Knowledge draft job payload is unavailable.",
            )
            return
        request = KnowledgeHubDraftRequest.model_validate(payload.get("payload", {}))
        result = draft_knowledge_hub_update(project_id, thread_id, request)
        database.update_test_case_generation_job(project_id, job_id, "succeeded", result=result)
        logger.info("Knowledge Hub draft completed project_id=%s job_id=%s", project_id, job_id)
    except HTTPException as exc:
        message = str(exc.detail)
        database.update_test_case_generation_job(project_id, job_id, "failed", error=message)
        logger.exception("Knowledge Hub draft failed project_id=%s job_id=%s", project_id, job_id)
    except Exception as exc:
        message = f"{type(exc).__name__}: {exc}"
        database.update_test_case_generation_job(project_id, job_id, "failed", error=message)
        logger.exception("Unexpected Knowledge Hub draft failure project_id=%s job_id=%s", project_id, job_id)


@app.post(
    "/api/v1/projects/{project_id}/chat/threads/{thread_id}/knowledge-draft-jobs",
    status_code=202,
)
def start_knowledge_hub_draft_job(
    project_id: str,
    thread_id: str,
    request: KnowledgeHubDraftRequest,
    background_tasks: BackgroundTasks,
) -> dict:
    """Queue a Hub draft and return immediately so frontend proxies stay short-lived."""
    if database.get_chat_thread(project_id, thread_id) is None:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project.")
    job = database.create_test_case_generation_job(project_id, "KnowledgeDraft", {
        "mode": "KnowledgeDraft",
        "payload": {"scope_ids": list(dict.fromkeys(request.scope_ids))},
    })
    if job is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    background_tasks.add_task(_run_knowledge_hub_draft_job, project_id, thread_id, job["id"])
    return job


@app.get("/api/v1/projects/{project_id}/knowledge-draft-jobs/{job_id}")
def get_knowledge_hub_draft_job(project_id: str, job_id: str) -> dict:
    """Return status and result for a draft job owned by the requested project."""
    job = database.get_test_case_generation_job(project_id, job_id)
    if job is None or job.get("mode") != "KnowledgeDraft":
        raise HTTPException(status_code=404, detail="Knowledge draft job not found.")
    return job


@app.post("/api/v1/projects/{project_id}/knowledge-hub/project-rollup-jobs", status_code=202)
def start_project_knowledge_rollup_job(project_id: str, background_tasks: BackgroundTasks) -> dict:
    """Queue a reviewed project-wide Knowledge Hub roll-up draft."""
    overview = database.ensure_project_overview_scope(project_id)
    if overview is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    job = database.create_test_case_generation_job(project_id, "ProjectKnowledgeRollup", {
        "mode": "ProjectKnowledgeRollup", "payload": {},
    })
    if job is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    background_tasks.add_task(_run_project_knowledge_rollup_job, project_id, job["id"])
    return job


@app.get("/api/v1/projects/{project_id}/knowledge-hub/project-rollup-jobs/{job_id}")
def get_project_knowledge_rollup_job(project_id: str, job_id: str) -> dict:
    """Return status and result for one project-owned roll-up draft."""
    job = database.get_test_case_generation_job(project_id, job_id)
    if job is None or job.get("mode") != "ProjectKnowledgeRollup":
        raise HTTPException(status_code=404, detail="Project knowledge roll-up job not found.")
    return job


@app.post("/api/v1/projects/{project_id}/knowledge-hub/updates")
def save_knowledge_hub_update(project_id: str, request: KnowledgeHubUpdateRequest) -> dict:
    """Save all user-reviewed page versions in one database transaction."""
    try:
        saved = database.save_knowledge_hub_update(
            project_id, [item.dict() for item in request.pages], request.source_thread_id,
            request.draft_event_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if saved is None:
        raise HTTPException(status_code=404, detail="Project, source thread, or selected Hub page was not found.")
    return {"versions": saved}


@app.get("/api/v1/projects/{project_id}/brief-scopes")
def list_project_brief_scopes(project_id: str) -> list[dict]:
    """List project, feature, and service pages with project-roll-up freshness."""
    result = database.list_project_brief_scopes(project_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    sources = database.get_project_knowledge_rollup_sources(project_id)
    if sources is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    for scope in result:
        if scope.get("scope_type") == "project":
            stored = scope.get("current_source_snapshot") or {}
            scope["rollup_stale"] = (
                not scope.get("current_version_id")
                or stored != sources["source_snapshot"]
            )
            scope["rollup_source_snapshot"] = stored
    return result


@app.post("/api/v1/projects/{project_id}/brief-scopes")
def create_project_brief_scope(project_id: str, request: ProjectBriefScopeRequest) -> dict:
    """Create a named feature or microservice scope for durable briefs."""
    name = request.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Brief scope name is required.")
    existing = database.list_project_brief_scopes(project_id)
    if existing is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    if request.scope_type == "project":
        raise HTTPException(status_code=422, detail="The project overview is created automatically.")
    if any(item["scope_type"] == request.scope_type and item["name"].casefold() == name.casefold() for item in existing):
        raise HTTPException(status_code=409, detail="A brief with this name already exists in that scope type.")
    result = database.create_project_brief_scope(project_id, request.scope_type, name)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return result


@app.get("/api/v1/projects/{project_id}/brief-scopes/{scope_id}/versions")
def list_project_brief_versions(project_id: str, scope_id: str) -> list[dict]:
    """List immutable versions of one brief scope owned by the project."""
    result = database.list_project_brief_versions(project_id, scope_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Brief scope not found in this project.")
    return result


@app.post("/api/v1/projects/{project_id}/brief-scopes/{scope_id}/versions")
def save_project_brief_version(
    project_id: str, scope_id: str, request: ProjectBriefVersionRequest,
) -> dict:
    """Append a user-reviewed brief version and make it the current version."""
    if not request.content.strip():
        raise HTTPException(status_code=422, detail="Brief content is required.")
    result = database.save_project_brief_version(
        project_id, scope_id, request.content.strip(), request.source_thread_id,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Brief scope or source thread not found in this project.")
    return result


@app.post("/api/v1/projects/{project_id}/brief-scopes/{scope_id}/versions/{version_id}/restore")
def restore_project_brief_version(project_id: str, scope_id: str, version_id: str) -> dict:
    """Set an existing immutable version as current without deleting newer versions."""
    result = database.restore_project_brief_version(project_id, scope_id, version_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Brief version not found in this project.")
    return result


@app.post("/api/v1/projects/{project_id}/chat/threads/{thread_id}/brief-draft")
def draft_project_brief(
    project_id: str, thread_id: str, request: ProjectBriefDraftRequest,
) -> dict:
    """Draft an unsaved consolidated brief from one project chat thread."""
    thread = database.get_chat_thread(project_id, thread_id)
    if not thread:
        raise HTTPException(status_code=404, detail="Chat thread not found in this project.")
    if thread.get("archived"):
        raise HTTPException(status_code=409, detail="Restore the archived chat before drafting a brief.")
    if request.scope_id:
        scope = database.get_project_brief_scope(project_id, request.scope_id)
        if not scope:
            raise HTTPException(status_code=404, detail="Brief scope not found in this project.")
    else:
        scope_type = request.create_scope_type
        scope_name = str(request.create_scope_name or "").strip()
        if scope_type not in {"feature", "microservice"} or not scope_name:
            raise HTTPException(status_code=422, detail="Choose an existing scope or provide a new feature/microservice name.")
        scopes = database.list_project_brief_scopes(project_id) or []
        if any(item["scope_type"] == scope_type and item["name"].casefold() == scope_name.casefold() for item in scopes):
            raise HTTPException(status_code=409, detail="A brief with this name already exists in that scope type.")
        scope = database.create_project_brief_scope(project_id, scope_type, scope_name)
        if not scope:
            raise HTTPException(status_code=404, detail="Project not found.")

    messages = thread.get("messages", [])
    summary = str(thread.get("context_summary") or "")
    transcript = "\n\n".join(
        f"{item.get('role', 'assistant').upper()}: {item.get('content', '')}"
        for item in messages
    )
    draft_budget = _env_char_budget("PROJECT_BRIEF_DRAFT_CHAR_BUDGET", 48000, 12000, 120000)
    summary = summary[-min(10000, draft_budget // 4):]
    current = str(scope.get("current_content") or "")
    current = current[-min(18000, draft_budget // 3):]
    transcript_budget = max(4000, draft_budget - len(summary) - len(current))
    transcript = transcript[-transcript_budget:]
    scope_label = f"{scope.get('scope_type')} · {scope.get('name')}"
    prompt = (
        "Create a concise but sufficiently detailed, durable product brief from the supplied discussion. "
        "Separate confirmed behavior, business rules, workflows, integrations and relationships, constraints, "
        "acceptance criteria, and unresolved questions. Do not invent facts. When new statements supersede old "
        "rules, use the latest confirmed rule and list unresolved contradictions under Open questions. Retain "
        "current brief facts that the conversation does not change. Return only the draft in clear Markdown.\n\n"
        f"Brief scope: {scope_label}\n\n"
        f"Current brief to consolidate (may be empty):\n{current or 'None'}\n\n"
        f"Conversation memory summary:\n{summary or 'None'}\n\n"
        f"Complete saved conversation transcript:\n{transcript or 'No messages recorded.'}"
    )
    try:
        draft = openrouter_chat([
            {"role": "system", "content": "You are a careful product analyst producing a reviewed source-of-truth brief."},
            {"role": "user", "content": prompt},
        ], thread.get("model"), max_tokens=5000)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not draft project brief: {exc}") from exc
    if not draft:
        raise HTTPException(status_code=502, detail="The model returned an empty brief draft.")
    return {"scope": scope, "draft": draft, "source_thread_id": thread_id}


@app.get("/api/v1/projects/{project_id}/knowledge")
def list_project_knowledge(project_id: str, include_retired: bool = False) -> list[dict]:
    """List the project's knowledge hub entries."""
    result = database.list_knowledge_entries(project_id, include_retired)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.post("/api/v1/projects/{project_id}/knowledge")
def save_project_knowledge(project_id: str, request: ProjectKnowledgeEntryRequest) -> dict:
    """Create or update a project-scoped knowledge entry."""
    if not request.title.strip() or not request.content.strip():
        raise HTTPException(status_code=422, detail="Knowledge title and content are required.")
    result = database.save_knowledge_entry(project_id, request.dict())
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.get("/api/v1/projects/{project_id}/knowledge/ledger")
def get_project_knowledge_ledger(project_id: str) -> dict:
    """Return source-tracked facts and review queues for a project."""
    ledger = database.list_knowledge_ledger(project_id)
    if ledger is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return ledger


@app.get("/api/v1/projects/{project_id}/knowledge/activity")
def list_project_knowledge_activity(
    project_id: str, limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    group: str | None = Query(default=None),
    status: str | None = Query(default=None),
    q: str | None = Query(default=None),
) -> dict:
    """Return a paged summary of extraction and Knowledge Hub events.

    Args:
        project_id: The project ID.
        limit: Page size, 1 to 100.
        offset: Number of events to skip.
        group: Optional event group: drafts, saves, pages, or extraction.
        status: Optional completed, draft_ready, or failed.
        q: Optional search over source and page names (first 200 characters).

    Returns:
        ``{"events", "total", "limit", "offset"}``; ``total`` counts the filtered events.

    Raises:
        HTTPException: 404 for an unknown project; 422 for an unknown group or status.
    """
    if group and group not in KNOWLEDGE_ACTIVITY_GROUPS:
        raise HTTPException(status_code=422, detail="group must be drafts, saves, pages, or extraction")
    if status and status not in KNOWLEDGE_ACTIVITY_STATUSES:
        raise HTTPException(status_code=422, detail="status must be completed, draft_ready, or failed")
    filters = {key: value for key, value in {
        "group": group, "status": status, "q": (q or "").strip()[:ACTIVITY_SEARCH_MAX_CHARS],
    }.items() if value}
    extra = {"filters": filters} if filters else {}
    result = database.list_knowledge_activity(project_id, limit, offset, **extra)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.get("/api/v1/projects/{project_id}/knowledge/activity/{event_id}")
def get_project_knowledge_activity(project_id: str, event_id: str) -> dict:
    """Return the full prompt, response, and payload for one knowledge event."""
    result = database.get_knowledge_activity(project_id, event_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Knowledge activity not found")
    return result


@app.post("/api/v1/projects/{project_id}/knowledge/submissions")
def submit_project_knowledge(project_id: str, request: ProjectKnowledgeSubmissionRequest) -> dict:
    """Save user-provided text, extract proposals, and leave them pending review."""
    text = request.content.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Knowledge source text cannot be empty.")
    if len(text) > 50000:
        raise HTTPException(status_code=413, detail="Knowledge source text exceeds 50,000 characters.")
    scopes = database.list_project_brief_scopes(project_id)
    if scopes is None:
        raise HTTPException(status_code=404, detail="Project not found")
    overview = next((item for item in scopes if item.get("scope_type") == "project"), None)
    scope_id = request.scope_id or (overview or {}).get("id")
    submission = database.create_knowledge_submission(
        project_id, scope_id, "upload" if request.source_name.casefold().endswith((".md", ".txt")) else "pasted",
        request.source_name.strip() or "Pasted context", text, question_id=request.question_id,
    )
    if not submission:
        raise HTTPException(status_code=404, detail="Project, scope, or open question not found.")
    reference = ""
    if request.question_id:
        question = database.get_knowledge_question(project_id, request.question_id)
        reference = str((question or {}).get("question") or "")
    try:
        return _extract_knowledge_submission(project_id, submission, reference=reference)
    except Exception as exc:
        failed = database.save_knowledge_extraction(
            project_id, submission["id"], {}, str(exc),
            prompt_messages=getattr(exc, "prompt_messages", None),
            raw_response=getattr(exc, "raw_response", ""),
            provider_metadata=getattr(exc, "provider_metadata", None),
        )
        return failed or {**submission, "status": "failed", "extraction_error": str(exc)}


@app.post("/api/v1/projects/{project_id}/knowledge/submissions/{submission_id}/retry")
def retry_project_knowledge_extraction(project_id: str, submission_id: str) -> dict:
    """Retry extraction from the retained original source text."""
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    submission = database.get_knowledge_submission(project_id, submission_id)
    if not submission:
        raise HTTPException(status_code=404, detail="Knowledge submission not found")
    if submission.get("status") != "failed":
        raise HTTPException(status_code=409, detail="Only failed knowledge extractions can be retried.")
    reference = ""
    thread_id = str(submission.get("thread_id") or "")
    message_id = str(submission.get("message_id") or "")
    if thread_id and message_id:
        thread = database.get_chat_thread(project_id, thread_id) or {}
        messages = thread.get("messages") or []
        message_index = next(
            (index for index, item in enumerate(messages) if str(item.get("id") or "") == message_id),
            None,
        )
        if message_index is not None:
            # Match the original extraction's context window while retaining
            # the submitted user message as the only evidence source.
            nearby_messages = messages[max(0, message_index - 6):message_index]
            reference = "\n".join(
                f"{item.get('role', 'user')}: {item.get('content', '')}"
                for item in nearby_messages
            )
    try:
        return _extract_knowledge_submission(project_id, submission, thread.get("model") if thread_id else None, reference)
    except Exception as exc:
        failed = database.save_knowledge_extraction(
            project_id, submission_id, {}, str(exc),
            prompt_messages=getattr(exc, "prompt_messages", None),
            raw_response=getattr(exc, "raw_response", ""),
            provider_metadata=getattr(exc, "provider_metadata", None),
        )
        return failed or {**submission, "status": "failed", "extraction_error": str(exc)}


@app.post("/api/v1/projects/{project_id}/knowledge/submissions/{submission_id}/review")
def review_project_knowledge(project_id: str, submission_id: str, request: ProjectKnowledgeReviewRequest) -> dict:
    """Apply per-proposal approve/reject decisions and return the refreshed ledger."""
    try:
        result = database.review_knowledge_submission(project_id, submission_id, [item.dict() for item in request.decisions])
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Knowledge submission not found in this project")
    return result


@app.post("/api/v1/projects/{project_id}/knowledge/questions/{question_id}/answer")
def answer_project_knowledge_question(project_id: str, question_id: str, request: ProjectKnowledgeQuestionAnswerRequest) -> dict:
    """Treat an answer as a new source submission; it resolves only after review."""
    text = request.answer.strip()
    if not text:
        raise HTTPException(status_code=422, detail="An answer is required.")
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    question = database.get_knowledge_question(project_id, question_id)
    if not question or question.get("status") != "open":
        raise HTTPException(status_code=404, detail="Open project question not found")
    overview = database.get_project_overview_scope(project_id)
    submission = database.create_knowledge_submission(
        project_id, question.get("scope_id") or overview["id"], "question_answer", "Answer to project knowledge question",
        text, question_id=question_id,
    )
    try:
        return _extract_knowledge_submission(project_id, submission, reference=question.get("question", ""))
    except Exception as exc:
        failed = database.save_knowledge_extraction(
            project_id, submission["id"], {}, str(exc),
            prompt_messages=getattr(exc, "prompt_messages", None),
            raw_response=getattr(exc, "raw_response", ""),
            provider_metadata=getattr(exc, "provider_metadata", None),
        )
        return failed or {**submission, "status": "failed", "extraction_error": str(exc)}


@app.post("/api/v1/projects/{project_id}/knowledge/questions/{question_id}/dismiss")
def dismiss_project_knowledge_question(project_id: str, question_id: str) -> dict:
    """Dismiss an unresolved project question while retaining its audit event."""
    result = database.dismiss_knowledge_question(project_id, question_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Open project question not found")
    return {"dismissed": True, "question_id": question_id}


@app.post("/api/v1/projects/{project_id}/test-case-revisions")
def create_test_case_revision(project_id: str, request: TestCaseRevisionRequest) -> dict:
    """Generate and persist a complete new release suite without changing its baseline."""
    project = _load_project(project_id, "endpoints", "collection_names", "test_cases")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    brief_context = _resolve_project_briefs(
        project_id, getattr(request, "project_brief_scope_ids", []), getattr(request, "project_chat_thread_id", None),
        getattr(request, "project_chat_brief", None),
        query=f"{request.release_label}\n{request.release_notes}", knowledge_coverage=getattr(request, "knowledge_coverage", "changed"),
    )
    source = database.get_generation_activity(project_id, request.source_activity_id)
    if not source:
        raise HTTPException(status_code=404, detail="Source generation action not found in this project")
    if source.get("status") != "succeeded" or source.get("business_requirements") is None:
        raise HTTPException(status_code=422, detail="Choose a successful generation action with saved requirements.")
    cases_by_id = {str(item.get("id")): item for item in project.get("test_cases", [])}
    baseline_ids = list(dict.fromkeys(request.baseline_case_ids))
    if not baseline_ids:
        raise HTTPException(status_code=422, detail="Select at least one baseline test case.")
    if any(case_id not in cases_by_id for case_id in baseline_ids):
        raise HTTPException(status_code=404, detail="One or more baseline cases do not belong to this project.")
    keep_unchanged_ids = list(dict.fromkeys(request.keep_unchanged_case_ids))
    if any(case_id not in baseline_ids for case_id in keep_unchanged_ids):
        raise HTTPException(status_code=422, detail="Keep-unchanged cases must be part of the selected baseline.")
    if any(cases_by_id[case_id].get("superseded_by_activity_id") for case_id in baseline_ids):
        raise HTTPException(status_code=422, detail="Superseded cases cannot be included in a new revision.")
    endpoints_by_id = {str(item.get("id")): item for item in project.get("endpoints", [])}
    endpoint_ids = list(dict.fromkeys(request.endpoint_ids))
    if any(endpoint_id not in endpoints_by_id for endpoint_id in endpoint_ids):
        raise HTTPException(status_code=404, detail="One or more endpoints do not belong to this project.")

    baseline = [cases_by_id[case_id] for case_id in baseline_ids]
    general_baseline_collections = {
        (str(item.get("case_collection_id") or GENERAL_CASE_COLLECTION_ID),
         str(item.get("case_collection_name") or GENERAL_CASE_COLLECTION_NAME))
        for item in baseline if item.get("case_kind") == "general"
    }
    general_baseline_collection_ids = {collection_id for collection_id, _ in general_baseline_collections}
    available_general_collections = database.list_general_case_collections(project_id) or []
    general_collections_by_id = {
        str(item.get("id")): item for item in available_general_collections
    }
    requested_general_collection_id = str(request.new_general_case_collection_id or "").strip()
    if requested_general_collection_id and requested_general_collection_id not in general_collections_by_id:
        raise HTTPException(status_code=404, detail="The destination General collection was not found in this project.")
    if len(general_baseline_collection_ids) > 1 and not requested_general_collection_id:
        raise HTTPException(status_code=422, detail="Choose a destination collection for new General cases.")
    if requested_general_collection_id:
        destination_general_collection = general_collections_by_id[requested_general_collection_id]
        default_general_collection = (
            str(destination_general_collection["id"]), str(destination_general_collection["name"]),
        )
    elif len(general_baseline_collection_ids) == 1:
        collection_id = next(iter(general_baseline_collection_ids))
        collection = general_collections_by_id.get(collection_id)
        default_general_collection = (
            collection_id,
            str(collection.get("name") if collection else next(
                name for item_id, name in general_baseline_collections if item_id == collection_id
            )),
        )
    else:
        default_general_collection = (GENERAL_CASE_COLLECTION_ID, GENERAL_CASE_COLLECTION_NAME)
    baseline_endpoints = {}
    for baseline_case in baseline:
        for step in baseline_case.get("steps", []) if isinstance(baseline_case.get("steps"), list) else []:
            if not isinstance(step, dict) or not isinstance(step.get("endpoint"), dict):
                continue
            old_endpoint = step["endpoint"]
            old_id = step.get("endpoint_id", old_endpoint.get("id"))
            if old_id is not None:
                baseline_endpoints[str(old_id)] = old_endpoint
        source_endpoint_id = baseline_case.get("source_endpoint_id")
        request_data = baseline_case.get("request")
        if source_endpoint_id and isinstance(request_data, dict):
            baseline_endpoints.setdefault(str(source_endpoint_id), {
                **copy.deepcopy(request_data),
                "id": str(source_endpoint_id),
                "name": baseline_case.get("source_endpoint_name", ""),
            })
    effective_endpoints_by_id = {
        endpoint_id: _effective_request(endpoints_by_id[endpoint_id])
        for endpoint_id in endpoint_ids
    }
    endpoints = [effective_endpoints_by_id[endpoint_id] for endpoint_id in endpoint_ids]
    endpoint_snapshot = _project_endpoint_snapshot(project)
    previous_requirements = str(source.get("business_requirements") or "")
    previous_release_notes = str(source.get("release_notes") or "")
    revision_notes_for_prompt = request.release_notes
    project_brief_text = "\n\n".join(part for part in (
        _format_project_briefs(brief_context),
        _format_knowledge_context(brief_context.get("knowledge_context")),
    ) if part)
    cumulative_requirements = _merge_revision_requirements(
        previous_requirements, previous_release_notes, revision_notes_for_prompt,
    )
    keep_unchanged_set = set(keep_unchanged_ids)
    revision_baseline = [item for item in baseline if str(item.get("id")) not in keep_unchanged_set]
    trace = {"coverage_summary": copy.deepcopy(source.get("coverage_summary"))}
    try:
        if revision_baseline or endpoints or revision_notes_for_prompt.strip() or project_brief_text:
                revision_kwargs = {"prior_release_notes": previous_release_notes}
                if project_brief_text:
                    revision_kwargs["project_brief_context"] = project_brief_text
                revised = generate_test_case_revision(
                    revision_baseline, endpoints, previous_requirements,
                    revision_notes_for_prompt, trace, **revision_kwargs,
                )
        else:
            revised = []
        expected_sources = {str(item.get("id")) for item in revision_baseline}
        represented = [str(item.get("source_case_id")) for item in revised if item.get("source_case_id")]
        if set(represented) != expected_sources or len(represented) != len(expected_sources):
            raise ValueError("The returned suite must contain each AI-revised baseline source_case_id exactly once.")
        if any(source_id not in expected_sources for source_id in represented):
            raise ValueError("The model returned a source_case_id outside the AI-revised baseline.")
        revision_id = str(uuid.uuid4())
        generated = []
        normalization_warnings = []
        revised_by_source = {
            str(item["source_case_id"]): item for item in revised if item.get("source_case_id")
        }
        new_cases = []
        kept_cases = []
        new_case_collection = _shared_test_collection(baseline)
        for source_case_id in keep_unchanged_ids:
            kept = copy.deepcopy(cases_by_id[source_case_id])
            kept.update({
                "id": str(uuid.uuid4()), "revision_id": revision_id,
                "source_case_id": source_case_id,
            })
            kept_cases.append(kept)
        for case in revised:
            item = copy.deepcopy(case)
            normalization_warnings.extend(_drop_unsupported_revision_mappings(item))
            source_case_id = item.get("source_case_id")
            if source_case_id is not None and str(source_case_id) not in expected_sources:
                raise ValueError(f"Unknown source_case_id: {source_case_id}")
            source_case = cases_by_id.get(str(source_case_id)) if source_case_id else None
            for metadata_field in ("technique_tags", "requirement_refs"):
                if not item.get(metadata_field) and source_case:
                    item[metadata_field] = copy.deepcopy(source_case.get(metadata_field) or [])
                item.setdefault(metadata_field, [])
            item.update({
                "id": str(uuid.uuid4()), "revision_id": revision_id,
                "source_case_id": str(source_case_id) if source_case_id is not None else None,
                "business_requirements": cumulative_requirements,
                "release_notes": request.release_notes,
            })
            if (source_case or {}).get("case_kind") == "general" or item.get("case_kind") == "general":
                item["case_kind"] = "general"
                item["case_collection_id"] = (
                    (source_case or {}).get("case_collection_id") or default_general_collection[0]
                )
                item["case_collection_name"] = (
                    (source_case or {}).get("case_collection_name") or default_general_collection[1]
                )
            _carry_test_collection(item, source_case, new_case_collection)
            if item.get("is_flow") or isinstance(item.get("steps"), list):
                item["is_flow"] = True
                for step_index, step in enumerate(item["steps"], start=1):
                    endpoint_id = str(step.get("endpoint_id", ""))
                    if endpoint_id in endpoint_ids:
                        step["endpoint"] = copy.deepcopy(effective_endpoints_by_id[endpoint_id])
                    elif endpoint_id in baseline_endpoints:
                        step["endpoint"] = copy.deepcopy(baseline_endpoints[endpoint_id])
                    else:
                        raise ValueError(f"Flow step {step_index} must reference a selected current or baseline endpoint.")
                    step["step_id"] = str(uuid.uuid4())
                    step["step_order"] = step_index
            _validate_editable_test_case(item)
            if item.get("source_case_id"):
                revised_by_source[str(item["source_case_id"])] = item
            else:
                new_cases.append(item)
        for baseline_case in baseline:
            source_case_id = str(baseline_case.get("id"))
            if source_case_id in keep_unchanged_set:
                generated.append(next(item for item in kept_cases if item["source_case_id"] == source_case_id))
            else:
                generated.append(revised_by_source[source_case_id])
        generated.extend(new_cases)
        coverage_summary = _finalize_coverage_summary(generated, trace)
        new_case_ids = [str(item["id"]) for item in new_cases]
        brief_refs = [{key: item.get(key) for key in (
            "scope_id", "scope_type", "scope_name", "version_id", "version_number",
        )} for item in brief_context.get("versions", [])]
        for case in generated:
            case["project_brief_versions"] = copy.deepcopy(brief_refs)
            case["knowledge_hub_versions"] = copy.deepcopy(brief_refs)
            if str(case.get("source_case_id") or "") not in keep_unchanged_set:
                case["knowledge_fact_ids"] = list(brief_context.get("knowledge_context", {}).get("fact_ids") or [])
                case["knowledge_fact_snapshot"] = copy.deepcopy(brief_context.get("knowledge_context", {}).get("facts") or [])
        _link_case_requirements(
            generated, project_id,
            business_requirements=cumulative_requirements,
            run_requirements=request.release_notes,
            effective_context="\n\n".join(
                part for part in [cumulative_requirements, project_brief_text] if part
            ),
        )

        revision = database.save_test_case_revision(project_id, {
            "id": revision_id, "label": request.release_label.strip() or "Release revision",
            "source_activity_id": request.source_activity_id,
            "previous_requirements": previous_requirements,
            "previous_release_notes": previous_release_notes,
            "release_notes": request.release_notes,
            "endpoint_snapshot": endpoint_snapshot,
        }, generated)
        if revision is None:
            raise HTTPException(status_code=404, detail="Project not found")
        activity = database.record_generation_activity(project_id, {
            "mode": "Release revision", "business_requirements": cumulative_requirements,
            "run_business_requirements": request.release_notes,
            "effective_generation_context": "\n\n".join(
                part for part in [cumulative_requirements, project_brief_text] if part
            ),
            "project_brief_context": brief_context,
            "knowledge_hub_context": brief_context,
            "knowledge_context": copy.deepcopy(brief_context.get("knowledge_context") or {}),
            "previous_requirements": previous_requirements,
            "previous_release_notes": previous_release_notes, "release_notes": request.release_notes,
            "endpoints": [{"id": e.get("id"), "name": e.get("name", ""), "method": e.get("method", "GET"), "url": e.get("url", "")} for e in endpoints],
            "endpoint_snapshot": endpoint_snapshot,
            "prompt": trace.get("prompt", ""), "llm_response": trace.get("llm_response", ""),
            "provider_metadata": copy.deepcopy(trace.get("provider_metadata") or {}),
            "provider_attempts": copy.deepcopy(trace.get("provider_attempts") or []),
            "status": "succeeded", "error": "", "generated_case_ids": [item["id"] for item in generated],
            "revision_id": revision_id, "revision_label": revision["label"],
            "new_general_case_collection_id": default_general_collection[0],
            "new_general_case_collection_name": default_general_collection[1],
            "source_activity_id": request.source_activity_id, "source_case_ids": baseline_ids,
            "kept_unchanged_case_ids": [item["id"] for item in kept_cases],
            "kept_unchanged_source_case_ids": keep_unchanged_ids,
            "revised_source_case_ids": [item for item in baseline_ids if item not in keep_unchanged_set],
            "new_case_ids": new_case_ids,
            "warnings": normalization_warnings,
            "clarification_questions": trace.get("clarification_questions", []),
            "coverage_summary": coverage_summary,
            "project_chat_context": {"thread_id": brief_context.get("thread_id")},
        })
        return {
            "revision": revision, "test_cases": generated, "activity": activity,
            "warnings": normalization_warnings,
            "clarification_questions": trace.get("clarification_questions", []),
            "coverage_summary": coverage_summary,
        }
    except Exception as exc:
        logger.exception("Release revision failed project=%s", project_id)
        failure_text = str(exc.detail) if isinstance(exc, HTTPException) else str(exc)
        failed_activity = database.record_generation_activity(project_id, {
            "mode": "Release revision", "business_requirements": cumulative_requirements,
            "run_business_requirements": request.release_notes,
            "effective_generation_context": "\n\n".join(
                part for part in [cumulative_requirements, project_brief_text] if part
            ),
            "project_brief_context": brief_context,
            "knowledge_hub_context": brief_context,
            "knowledge_context": copy.deepcopy(brief_context.get("knowledge_context") or {}),
            "previous_requirements": previous_requirements,
            "previous_release_notes": previous_release_notes, "release_notes": request.release_notes,
            "project_chat_context": {"thread_id": brief_context.get("thread_id")},
            "new_general_case_collection_id": default_general_collection[0],
            "new_general_case_collection_name": default_general_collection[1],
            "endpoints": [{"id": e.get("id"), "name": e.get("name", ""), "method": e.get("method", "GET"), "url": e.get("url", "")} for e in endpoints],
            "endpoint_snapshot": endpoint_snapshot,
            "prompt": trace.get("prompt", ""), "llm_response": trace.get("llm_response", ""),
            "provider_metadata": copy.deepcopy(trace.get("provider_metadata") or {}),
            "provider_attempts": copy.deepcopy(trace.get("provider_attempts") or []),
            "status": "failed", "error": failure_text, "generated_case_ids": [],
            "source_activity_id": request.source_activity_id,
        })
        logger.error(
            "Generation activity saved project=%s activity=%s mode=Release revision status=failed",
            project_id, (failed_activity or {}).get("id", "unavailable"),
        )
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(status_code=502, detail=f"Could not generate complete release suite: {failure_text}") from exc


@app.post("/api/v1/projects/{project_id}/generation-activity/follow-up")
def follow_up_generation(project_id: str, request: GenerationFollowUpRequest) -> dict:
    """Create linked refined cases and supersede prior output only after success."""
    project = _load_project(project_id, "endpoints", "collection_names", "test_cases")
    source = database.get_generation_activity(project_id, request.source_activity_id)
    if not project or not source:
        raise HTTPException(status_code=404, detail="Project or source generation activity not found")
    if source.get("status") != "succeeded":
        raise HTTPException(status_code=422, detail="Only successful generation actions can be refined.")
    source_brief_context = source.get("project_brief_context") or {"thread_id": None, "briefs": [], "versions": []}
    source_knowledge_context = source.get("knowledge_context") or {}
    source_brief_refs = [{key: item.get(key) for key in (
        "scope_id", "scope_type", "scope_name", "version_id", "version_number",
    )} for item in source_brief_context.get("versions", [])]
    case_by_id = {str(item.get("id")): item for item in project.get("test_cases", [])}
    source_cases = [case_by_id[item_id] for item_id in source.get("generated_case_ids", []) if item_id in case_by_id]
    if not source_cases:
        raise HTTPException(status_code=422, detail="The source action has no remaining saved cases to refine.")
    is_revision_follow_up = source.get("mode") == "Release revision"
    if not is_revision_follow_up and any(item.get("superseded_by_activity_id") for item in source_cases):
        raise HTTPException(status_code=422, detail="This generation output was already refined.")
    protected_ids = {str(item) for item in source.get("kept_unchanged_case_ids", [])} if is_revision_follow_up else set()
    source_cases_to_refine = [item for item in source_cases if str(item.get("id")) not in protected_ids]
    answers = {str(key): str(value).strip() for key, value in request.answers.items() if str(value).strip()}
    if not answers:
        raise HTTPException(status_code=422, detail="Provide at least one clarification answer.")
    source_general_collections = {
        (str(item.get("case_collection_id") or GENERAL_CASE_COLLECTION_ID),
         str(item.get("case_collection_name") or GENERAL_CASE_COLLECTION_NAME))
        for item in source_cases if item.get("case_kind") == "general"
    }
    default_general_collection = (
        next(iter(source_general_collections)) if len(source_general_collections) == 1
        else (GENERAL_CASE_COLLECTION_ID, GENERAL_CASE_COLLECTION_NAME)
    )
    carried_collection_id = str(source.get("new_general_case_collection_id") or "")
    carried_collection = next((item for item in (database.list_general_case_collections(project_id) or [])
                               if str(item.get("id")) == carried_collection_id), None)
    if carried_collection:
        default_general_collection = (
            str(carried_collection["id"]), str(carried_collection["name"]),
        )
    trace = {
        "coverage_summary": copy.deepcopy(source.get("coverage_summary"))
        if not source_cases_to_refine else None
    }
    try:
        refined_output = (
            refine_generated_cases(source_cases_to_refine, answers, trace)
            if source_cases_to_refine else []
        )
        source_cases_by_id = {str(item.get("id")): item for item in source_cases_to_refine}
        new_case_collection = _shared_test_collection(source_cases)
        represented_sources = []
        refined_by_source = {}
        new_cases = []
        for index, case in enumerate(refined_output):
            if not isinstance(case, dict):
                raise ValueError(f"Refined test case {index + 1} must be an object.")
            raw_source_ref = case.get("source_case_id")
            source_ref = str(raw_source_ref or case.get("id") or "")
            original = source_cases_by_id.get(source_ref) if raw_source_ref or source_ref else None
            if original:
                case["source_case_id"] = original.get("id")
                represented_sources.append(str(original.get("id")))
                for metadata_field in ("technique_tags", "requirement_refs"):
                    if not case.get(metadata_field):
                        case[metadata_field] = copy.deepcopy(original.get(metadata_field) or [])
            elif raw_source_ref:
                raise ValueError(f"Refined output references an unknown source case: {raw_source_ref}")
            for metadata_field in ("technique_tags", "requirement_refs"):
                case.setdefault(metadata_field, [])
            case["id"] = str(uuid.uuid4())
            case["follow_up_of"] = request.source_activity_id
            case["project_brief_versions"] = copy.deepcopy(source_brief_refs)
            case["knowledge_hub_versions"] = copy.deepcopy(source_brief_refs)
            case["knowledge_fact_ids"] = list(source_knowledge_context.get("fact_ids") or [])
            case["knowledge_fact_snapshot"] = copy.deepcopy(source_knowledge_context.get("facts") or [])
            if (
                (original and original.get("case_kind") == "general")
                or case.get("case_kind") == "general"
                or isinstance(case.get("manual_steps"), list)
            ):
                case["case_kind"] = "general"
                case["case_collection_id"] = (
                    (original or {}).get("case_collection_id") or default_general_collection[0]
                )
                case["case_collection_name"] = (
                    (original or {}).get("case_collection_name") or default_general_collection[1]
                )
                case["manual_steps"] = (
                    case.get("manual_steps") or case.get("steps")
                    or (original or {}).get("manual_steps", [])
                )
                case.pop("steps", None)
                _validate_editable_test_case(case)
            else:
                if case.get("is_flow") or isinstance(case.get("steps"), list):
                    case["is_flow"] = True
                    for step_index, step in enumerate(case.get("steps", []), start=1):
                        step["step_id"] = str(uuid.uuid4())
                        step["step_order"] = step_index
                _validate_editable_test_case(case)
            _carry_test_collection(case, original, new_case_collection)
            if original:
                refined_by_source[str(original.get("id"))] = case
            else:
                new_cases.append(case)
        if (
            len(represented_sources) != len(source_cases_to_refine)
            or len(set(represented_sources)) != len(source_cases_to_refine)
            or set(represented_sources) != set(source_cases_by_id)
        ):
            raise ValueError("The refined output must retain each unlocked source case once and may add new cases.")
        source_requirements = str(source.get("business_requirements") or "")
        _link_case_requirements(
            [*refined_by_source.values(), *new_cases], project_id,
            business_requirements=source_requirements,
            run_requirements=str(source.get("run_business_requirements", source_requirements) or ""),
            effective_context=str(source.get("effective_generation_context", source_requirements) or ""),
        )
        refined = []
        revision_id = str(uuid.uuid4()) if is_revision_follow_up else None
        for original in source_cases:
            original_id = str(original.get("id"))
            if original_id in protected_ids:
                preserved = copy.deepcopy(original)
                preserved.update({
                    "id": str(uuid.uuid4()), "source_case_id": original_id,
                    "follow_up_of": request.source_activity_id,
                })
                if revision_id:
                    preserved["revision_id"] = revision_id
                refined.append(preserved)
            elif original_id in refined_by_source:
                refined.append(refined_by_source[original_id])
        refined.extend(new_cases)
        _assign_test_case_ids(project_id, refined)
        coverage_summary = _finalize_coverage_summary(refined, trace)
        revision = None
        if source.get("mode") == "Release revision":
            for case in refined:
                case["revision_id"] = revision_id
            revision = database.save_test_case_revision(project_id, {
                "id": revision_id,
                "label": f"{source.get('revision_label') or 'Revision'} clarification",
                "source_activity_id": request.source_activity_id,
                "previous_requirements": source.get("previous_requirements", ""),
                "previous_release_notes": source.get("previous_release_notes", ""),
                "release_notes": source.get("release_notes", ""),
                "endpoint_snapshot": _project_endpoint_snapshot(project),
            }, refined)
        activity_payload = {
            "mode": source.get("mode", "Generation"),
            "business_requirements": source.get("business_requirements", ""),
            "run_business_requirements": source.get("run_business_requirements", source.get("business_requirements", "")),
            "effective_generation_context": source.get("effective_generation_context", source.get("business_requirements", "")),
            "project_brief_context": source_brief_context,
            "knowledge_context": copy.deepcopy(source_knowledge_context),
            "previous_requirements": source.get("previous_requirements", ""),
            "previous_release_notes": source.get("previous_release_notes", ""),
            "release_notes": source.get("release_notes", ""),
            "new_general_case_collection_id": default_general_collection[0],
            "new_general_case_collection_name": default_general_collection[1],
            "endpoints": source.get("endpoints", []),
            "endpoint_snapshot": _project_endpoint_snapshot(project),
            "prompt": trace.get("prompt", ""), "llm_response": trace.get("llm_response", ""),
            "provider_metadata": copy.deepcopy(trace.get("provider_metadata") or {}),
            "provider_attempts": copy.deepcopy(trace.get("provider_attempts") or []),
            "status": "succeeded", "error": "",
            "generated_case_ids": [case["id"] for case in refined],
            "clarification_questions": trace.get("clarification_questions", []),
            "coverage_summary": coverage_summary,
            "questions_answered": source.get("clarification_questions", []),
            "clarification_answers": answers,
            "follow_up_of": request.source_activity_id,
            "revision_id": revision_id,
            "revision_label": revision.get("label") if revision else source.get("revision_label"),
            "supersedes_activity_id": None if is_revision_follow_up else request.source_activity_id,
            "archived_case_ids": [] if is_revision_follow_up else [str(item["id"]) for item in source_cases],
            "archived_case_summaries": [] if is_revision_follow_up else [{
                "id": str(item.get("id")), "name": item.get("name", "Untitled case"),
                "type": item.get("type", "test"), "description": item.get("description", ""),
                "is_flow": bool(item.get("is_flow") or isinstance(item.get("steps"), list)),
                "case_kind": item.get("case_kind", "api"),
            } for item in source_cases],
            "kept_unchanged_case_ids": [
                str(item["id"]) for item in refined if str(item.get("source_case_id")) in protected_ids
            ],
            "kept_unchanged_source_case_ids": [
                str(item["id"]) for item in source_cases if str(item.get("id")) in protected_ids
            ],
            "revised_source_case_ids": [str(item["id"]) for item in source_cases_to_refine],
        }
        if is_revision_follow_up:
            activity = database.record_generation_activity(project_id, activity_payload)
        else:
            activity = database.save_follow_up_generation(
                project_id, refined, activity_payload,
                [str(item["id"]) for item in source_cases],
            )
            if activity is None:
                raise HTTPException(status_code=404, detail="Project not found")
        return {
            "test_cases": refined,
            "clarification_questions": trace.get("clarification_questions", []),
            "coverage_summary": coverage_summary,
            "activity": activity,
            "revision": revision,
            "archived_case_ids": activity_payload["archived_case_ids"],
        }
    except Exception as exc:
        logger.exception("Generation clarification failed project=%s source_activity=%s", project_id, request.source_activity_id)
        failure_text = str(exc.detail) if isinstance(exc, HTTPException) else str(exc)
        failed_activity = database.record_generation_activity(project_id, {
            "mode": source.get("mode", "Generation"), "status": "failed", "error": failure_text,
            "follow_up_of": request.source_activity_id,
            "questions_answered": source.get("clarification_questions", []),
            "clarification_answers": answers, "prompt": trace.get("prompt", ""),
            "llm_response": trace.get("llm_response", ""),
            "provider_metadata": copy.deepcopy(trace.get("provider_metadata") or {}),
            "provider_attempts": copy.deepcopy(trace.get("provider_attempts") or []),
            "generated_case_ids": [],
        })
        logger.error(
            "Generation activity saved project=%s activity=%s mode=%s status=failed",
            project_id, (failed_activity or {}).get("id", "unavailable"), source.get("mode", "Generation"),
        )
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(status_code=502, detail=f"Could not refine generated cases: {failure_text}") from exc


@app.get("/api/v1/projects/{project_id}/test-cases/{test_case_id}/history")
def get_test_case_history(project_id: str, test_case_id: str, limit: int = 100) -> dict:
    """Return project-scoped execution history for one saved test case."""
    found = database.find_test_case(test_case_id, project_id)
    if not found:
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Test case not found")
    return {
        "test_case_id": test_case_id,
        "executions": database.list_test_case_executions(project_id, test_case_id, limit) or [],
    }


# --- Project Management ---

@app.post("/api/v1/projects")
def create_project(request_body: dict, request: Request) -> dict:
    """
    Create a new project with a name and grant the creator owner ACL.
    """
    created = database.create_project(
        request_body.get("name", "Untitled Project"),
        request_body.get("description", ""),
    )
    user = getattr(request.state, "auth_user", None)
    if user and user.get("user_id"):
        database.set_project_member(created["id"], user["user_id"], "owner")
    return created


@app.get("/api/v1/projects")
def list_projects(request: Request) -> list:
    """
    List projects visible to the authenticated user.
    """
    user = getattr(request.state, "auth_user", None)
    if not user:
        return database.list_projects()
    is_super = user.get("role") == "super_admin"
    user_id = user.get("user_id") or ""
    if not user_id and not is_super:
        rec = database.get_user_by_username(user.get("username", ""))
        user_id = rec["id"] if rec else ""
    return database.list_projects_for_user(user_id, is_super)


@app.get("/api/v1/projects/{project_id}")
def get_project(project_id: str) -> dict:
    """
    Get a project by ID.

    Args:
        project_id (str): The project ID.

    Returns:
        dict: The project with all endpoints, test cases, and executions.

    Raises:
        HTTPException: If project not found.
    """
    project = database.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@app.get("/api/v1/projects/{project_id}/summary")
def get_project_summary(project_id: str) -> dict:
    """Return project metadata and child counts without loading project payloads."""
    summary = database.get_project_summary(project_id)
    if not summary:
        raise HTTPException(status_code=404, detail="Project not found")
    return summary


@app.get("/api/v1/projects/{project_id}/test-case-revisions")
def list_project_revisions(project_id: str) -> list[dict]:
    """Return revision metadata and memberships as a separate project slice."""
    revisions = database.list_project_revisions(project_id)
    if revisions is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return revisions


@app.get("/api/v1/projects/{project_id}/executions")
def list_project_executions(project_id: str, limit: int = 5000, offset: int = 0) -> dict:
    """Return execution records only for explicit history/activity consumers."""
    executions = database.list_project_executions(project_id, limit=limit, offset=offset)
    if executions is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return executions


@app.get("/api/v1/projects/{project_id}/case-status")
def list_case_statuses(project_id: str) -> dict:
    """Return each test case's latest execution status and time, for status badges.

    Pages that only colour cases by their last outcome use this instead of
    downloading full execution records. ``last_run_at`` maps a case id to the
    time of that latest execution.
    """
    read_outcomes = getattr(database, "latest_case_outcomes", None)
    if read_outcomes is None:
        statuses = database.latest_case_statuses(project_id)
        if statuses is None:
            raise HTTPException(status_code=404, detail="Project not found")
        return {"statuses": statuses, "last_run_at": {}}
    outcomes = read_outcomes(project_id)
    if outcomes is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return {
        "statuses": {case_id: item["status"] for case_id, item in outcomes.items()},
        "last_run_at": {case_id: item["created_at"] for case_id, item in outcomes.items() if item.get("created_at")},
    }


@app.put("/api/v1/projects/{project_id}")
def update_project(project_id: str, request: dict) -> dict:
    """
    Update a project's name or description.

    Args:
        project_id (str): The project ID.
        request (dict): Fields to update (name, description).

    Returns:
        dict: The updated project.

    Raises:
        HTTPException: If project not found.
    """
    project = database.update_project(project_id, request)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@app.put("/api/v1/projects/{project_id}/generation-order")
def update_project_generation_order(project_id: str, request: dict) -> dict:
    """Persist the order used to build flows from saved project requests.

    Args:
        project_id (str): Project whose generation order is being changed.
        request (dict): Payload containing the ordered `request_ids` list.

    Returns:
        dict: Canonical generation-order request IDs.

    Raises:
        HTTPException: If the project is missing or IDs are invalid.
    """
    request_ids = request.get("request_ids", [])
    if not isinstance(request_ids, list) or not all(isinstance(item, str) for item in request_ids):
        raise HTTPException(status_code=422, detail="request_ids must be a list of request ID strings.")
    try:
        saved_order = database.set_generation_order(project_id, request_ids)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if saved_order is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"generation_order_ids": saved_order}


@app.get("/api/v1/projects/{project_id}/test-runs")
def list_project_test_runs(project_id: str) -> list:
    """List reusable test runs scoped to one project.

    Args:
        project_id (str): Project whose saved runs should be returned.

    Returns:
        list: Saved run records with ordered case IDs.

    Raises:
        HTTPException: If the project does not exist.
    """
    runs = database.list_test_runs(project_id)
    if runs is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return runs


def _save_project_test_run(project_id: str, request: dict, run_id: str | None = None) -> dict:
    """Validate and persist one named run with ordered case membership.

    Args:
        project_id (str): Project that owns the run.
        request (dict): Request body containing name and case_ids.
        run_id (str | None): Existing run ID to update, if provided.

    Returns:
        dict: Saved run record.

    Raises:
        HTTPException: For invalid input, duplicate names, or missing records.
    """
    name = request.get("name")
    case_ids = request.get("case_ids")
    if not isinstance(name, str):
        raise HTTPException(status_code=422, detail="Test run name is required.")
    if not isinstance(case_ids, list) or not all(isinstance(case_id, str) for case_id in case_ids):
        raise HTTPException(status_code=422, detail="case_ids must be a list of test-case ID strings.")
    try:
        saved = database.save_test_run(project_id, name, case_ids, run_id)
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return saved


@app.post("/api/v1/projects/{project_id}/test-runs")
def create_project_test_run(project_id: str, request: dict) -> dict:
    """Create a named reusable selection of project test cases.

    Args:
        project_id (str): Project that owns the new run.
        request (dict): Name and ordered list of case IDs.

    Returns:
        dict: Saved run record.
    """
    return _save_project_test_run(project_id, request)


@app.put("/api/v1/projects/{project_id}/test-runs/{run_id}")
def update_project_test_run(project_id: str, run_id: str, request: dict) -> dict:
    """Update a named run's name or ordered case membership.

    Args:
        project_id (str): Project that owns the run.
        run_id (str): Stable run ID to update.
        request (dict): Replacement name and ordered list of case IDs.

    Returns:
        dict: Updated run record.
    """
    return _save_project_test_run(project_id, request, run_id)


@app.delete("/api/v1/projects/{project_id}/test-runs/{run_id}")
def delete_project_test_run(project_id: str, run_id: str) -> dict:
    """Delete a reusable run without deleting its referenced test cases.

    Args:
        project_id (str): Project that owns the run.
        run_id (str): Stable run ID to delete.

    Returns:
        dict: Deletion confirmation.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    if not database.delete_test_run(project_id, run_id):
        raise HTTPException(status_code=404, detail="Test run not found")
    return {"message": "Test run deleted"}


# Upload bytes live only in this API process while a run is active. They are
# never persisted, so a restarted API cannot re-run cases that need them.
_EXECUTION_RUN_FILES: dict[str, dict] = {}
# When each run's uploads were stored, so a run paused and never resumed does
# not hold its files forever (RUN_UPLOAD_RETENTION_HOURS, default 24).
_EXECUTION_RUN_FILES_AT: dict[str, float] = {}


def _hold_run_files(run_id: str, files: dict) -> None:
    """Keep a run's upload bytes in memory and drop any that have expired."""
    _prune_run_files()
    _EXECUTION_RUN_FILES[run_id] = files
    _EXECUTION_RUN_FILES_AT[run_id] = time.monotonic()


def _prune_run_files() -> None:
    """Forget upload bytes held longer than RUN_UPLOAD_RETENTION_HOURS."""
    try:
        hours = float(os.getenv("RUN_UPLOAD_RETENTION_HOURS", "24") or 24)
    except ValueError:
        hours = 24.0
    cutoff = time.monotonic() - hours * 3600
    for run_id in [key for key, stamp in list(_EXECUTION_RUN_FILES_AT.items()) if stamp < cutoff]:
        _EXECUTION_RUN_FILES.pop(run_id, None)
        _EXECUTION_RUN_FILES_AT.pop(run_id, None)

# Run records are read-modify-write JSON documents. The background automation
# job and tester verdicts both write them, so each run has an in-process lock
# and every writer re-reads the latest record inside it.
_RUN_LOCKS: dict[str, threading.Lock] = {}
_RUN_LOCKS_GUARD = threading.Lock()

RUN_VERDICTS = ("passed", "failed", "blocked", "skipped")
_VERDICTS_NEEDING_REASON = {"failed", "blocked", "skipped"}
_ACTIVE_RUN_STATUSES = {"queued", "running"}
# A tester-set hold freezes a run: ``paused`` until resumed, ``completed`` until reopened.
_RUN_HOLD_STATES = {"paused", "completed"}


def _run_lock(run_id: str) -> threading.Lock:
    """Return the lock that serialises writes to one execution run.

    Args:
        run_id (str): Execution run ID.

    Returns:
        threading.Lock: The run's lock, created on first use.
    """
    with _RUN_LOCKS_GUARD:
        return _RUN_LOCKS.setdefault(run_id, threading.Lock())


def _persist_execution_job(project_id: str, run: dict) -> dict:
    """Persist the complete state of one project-scoped execution job."""
    saved = database.save_workspace_record(project_id, "test-execution-runs", run)
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return saved


def _execution_timestamp() -> str:
    """Return a UTC ISO-8601 timestamp for execution-run progress records."""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _get_workspace_record(project_id: str, record_type: str, record_id: str | None) -> dict | None:
    """Return one workspace record by ID with a primary-key read, or None.

    Falls back to scanning the list for repositories without the keyed read
    (test doubles).
    """
    if not record_id:
        return None
    get_one = getattr(database, "get_workspace_record", None)
    if callable(get_one):
        return get_one(project_id, record_type, str(record_id))
    return next((item for item in database.list_workspace_records(project_id, record_type) or []
                 if str(item.get("id")) == str(record_id)), None)


TEST_COLLECTION_MISSING = (
    "The chosen test case collection no longer exists. Choose another collection or create a new one."
)


def _resolve_test_collection(project_id: str | None, collection_id: str | None) -> dict | None:
    """Return the test case collection that should receive generated cases.

    Args:
        project_id: Project that owns the collection.
        collection_id: ``test-case-collections`` record ID, or empty for none.

    Returns:
        ``{"id", "name"}`` of the collection, or None when none was chosen.

    Raises:
        HTTPException: 422 when a collection is chosen without a project or
            the collection does not exist in the project.
    """
    clean = str(collection_id or "").strip()
    if not clean:
        return None
    if not project_id:
        raise HTTPException(status_code=422, detail="A project is required to save cases into a test case collection.")
    record = _get_workspace_record(project_id, "test-case-collections", clean)
    if not record:
        raise HTTPException(status_code=422, detail=TEST_COLLECTION_MISSING)
    return {"id": str(record.get("id") or clean), "name": str(record.get("name") or clean).strip() or clean}


def _assign_test_collection(test_cases: list[dict], collection: dict | None) -> None:
    """Put every case in one test case collection; no collection leaves them unchanged."""
    if not collection:
        return
    for case in test_cases:
        case["test_collection_id"] = collection["id"]
        case["test_collection_name"] = collection["name"]


def _shared_test_collection(cases: list[dict]) -> dict | None:
    """Return the test case collection every API case shares, or None.

    New API cases added by a refinement or a release revision join that
    collection, so a revision of one collection stays in it.
    """
    api_cases = [case for case in cases if case.get("case_kind") != "general"]
    ids = {str(case.get("test_collection_id") or "") for case in api_cases}
    if len(ids) != 1 or "" in ids:
        return None
    first = api_cases[0]
    return {"id": str(first["test_collection_id"]),
            "name": str(first.get("test_collection_name") or first["test_collection_id"])}


def _carry_test_collection(case: dict, source_case: dict | None, fallback: dict | None) -> None:
    """Keep a rewritten case in its source case's test case collection.

    A case with a source takes that source's collection (or none). A new API
    case takes ``fallback``. Collection fields the model wrote are dropped.

    Args:
        case: Case returned by the model, changed in place.
        source_case: Saved case it rewrites, if any.
        fallback: Collection for new API cases, from ``_shared_test_collection``.
    """
    case.pop("test_collection_id", None)
    case.pop("test_collection_name", None)
    if source_case is not None:
        if source_case.get("test_collection_id"):
            case["test_collection_id"] = source_case["test_collection_id"]
            case["test_collection_name"] = source_case.get("test_collection_name") or source_case["test_collection_id"]
        return
    if fallback and case.get("case_kind") != "general":
        _assign_test_collection([case], fallback)


def _load_execution_run(project_id: str, run_id: str) -> dict:
    """Return the stored run record without derived fields.

    Raises:
        HTTPException: 404 for an unknown project or run.
    """
    get_one = getattr(database, "get_workspace_record", None)
    if callable(get_one):
        run = get_one(project_id, "test-execution-runs", run_id)
        if run is not None:
            return run
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Test run not found")
    rows = database.list_workspace_records(project_id, "test-execution-runs")
    if rows is None:
        raise HTTPException(status_code=404, detail="Project not found")
    run = next((item for item in rows if item.get("id") == run_id), None)
    if run is None:
        raise HTTPException(status_code=404, detail="Test run not found")
    return run


def _case_kind(test_case: dict | None, fallback: str | None = None) -> str:
    """Classify a case as ``manual``, ``flow``, or ``api`` for run views."""
    if isinstance(test_case, dict):
        if test_case.get("case_kind") == "general":
            return "manual"
        return "flow" if test_case.get("is_flow") else "api"
    return fallback if fallback in {"manual", "flow", "api"} else "api"


def _case_needs_upload(test_case: dict | None) -> bool:
    """Return whether a case sends a multipart file field that must be chosen per run."""
    if not isinstance(test_case, dict):
        return False
    requests_ = [step.get("endpoint") for step in test_case.get("steps") or [] if isinstance(step, dict)] \
        if test_case.get("is_flow") else [test_case.get("request")]
    for request_ in requests_:
        if not isinstance(request_, dict) or request_.get("body_type") != "multipart":
            continue
        for field in request_.get("body_fields") or []:
            if isinstance(field, dict) and field.get("enabled", True) and field.get("kind") == "file" \
                    and str(field.get("key") or "").strip():
                return True
    return False


def _run_case_rows(run: dict, bugs: list[dict] | None = None, lookup=None) -> list[dict]:
    """Build one row per case in a run from automated outcomes and tester verdicts.

    The final status is the tester verdict when there is one, otherwise the
    latest automated outcome, otherwise ``not_executed``. Outcomes recorded by
    the old pausing flow with ``manual_result`` count as tester verdicts.

    Args:
        run (dict): Stored run record.
        bugs (list[dict] | None): Bug reports logged against this run.
        lookup (callable | None): Optional ``case_id -> test case`` lookup for
            runs saved without case snapshots.

    Returns:
        list[dict]: Rows in run order with ``case_id``, ``name``,
        ``case_kind``, ``status``, ``source``, ``automated``, ``verdict``,
        ``overridden``, ``needs_upload``, and ``bug_ids``.
    """
    snapshots = run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}
    kinds = run.get("case_kinds") if isinstance(run.get("case_kinds"), dict) else {}
    names = run.get("case_names") if isinstance(run.get("case_names"), dict) else {}
    results = run.get("results") if isinstance(run.get("results"), dict) else {}
    automated: dict[str, dict] = {}
    legacy_manual: dict[str, dict] = {}
    for outcome in run.get("outcomes") or []:
        if not isinstance(outcome, dict):
            continue
        case_id = str(outcome.get("test_case_id") or "")
        if outcome.get("manual_result"):
            legacy_manual[case_id] = outcome
        else:
            automated[case_id] = outcome
    bug_index: dict[str, list[str]] = {}
    for bug in bugs or []:
        for case_id in bug.get("case_ids") or []:
            bug_index.setdefault(str(case_id), []).append(str(bug.get("id") or ""))
    rows = []
    for index, raw_id in enumerate(run.get("case_ids") or []):
        case_id = str(raw_id)
        snapshot = snapshots.get(case_id)
        if not isinstance(snapshot, dict) and lookup is not None and case_id not in kinds:
            snapshot = lookup(case_id)
        verdict = results.get(case_id) if isinstance(results.get(case_id), dict) else None
        if verdict is not None and verdict.get("status") not in RUN_VERDICTS:
            verdict = None
        if verdict is None and case_id in legacy_manual:
            old = legacy_manual[case_id]
            verdict = {"status": old.get("status"), "failure_reason": old.get("failure_reason") or "",
                       "remarks": "", "by": "", "at": "", "history": []}
        auto = automated.get(case_id)
        if verdict is not None:
            status, source = str(verdict.get("status")), "tester"
        elif auto is not None:
            status, source = str(auto.get("status") or "error"), "automated"
            if status not in {"passed", "failed", "error"}:
                status = "error"
        else:
            status, source = "not_executed", None
        rows.append({
            "case_id": case_id, "index": index,
            "name": str((snapshot or {}).get("name") or names.get(case_id) or case_id),
            "case_kind": _case_kind(snapshot, kinds.get(case_id)),
            "status": status, "source": source, "automated": auto, "verdict": verdict,
            "overridden": verdict is not None and auto is not None,
            "needs_upload": _case_needs_upload(snapshot),
            "bug_ids": bug_index.get(case_id, []),
        })
    return rows


def _percent(part: int, whole: int) -> float | None:
    """Return ``part / whole`` as a percentage rounded to one decimal, or None when whole is 0."""
    return round(part * 100 / whole, 1) if whole else None


def _run_summary(rows: list[dict], bugs: list[dict] | None = None) -> dict:
    """Compute run metrics from case rows and the bugs logged against the run.

    Executed means passed or failed (an automated ``error`` counts as failed).
    Not executed means not yet run, blocked, or skipped. Pass and fail rates
    are shares of executed cases; the execution rate is a share of all cases.

    Args:
        rows (list[dict]): Output of ``_run_case_rows``.
        bugs (list[dict] | None): Bug reports whose ``run_id`` is this run.

    Returns:
        dict: Counts, rates, automation progress, and bug counts.
    """
    counts = {key: 0 for key in ("passed", "failed", "error", "blocked", "skipped", "not_executed")}
    for row in rows:
        counts[row["status"] if row["status"] in counts else "error"] += 1
    total = len(rows)
    failed = counts["failed"] + counts["error"]
    executed = counts["passed"] + failed
    bugs = bugs or []
    automated_rows = [row for row in rows if row["case_kind"] != "manual"]
    return {
        "total": total,
        "executed": executed,
        "passed": counts["passed"],
        "failed": failed,
        "errors": counts["error"],
        "blocked": counts["blocked"],
        "skipped": counts["skipped"],
        "pending": counts["not_executed"],
        "not_executed": counts["not_executed"] + counts["blocked"] + counts["skipped"],
        "execution_rate": _percent(executed, total),
        "pass_rate": _percent(counts["passed"], executed),
        "fail_rate": _percent(failed, executed),
        "manual_total": total - len(automated_rows),
        "automation_total": len(automated_rows),
        "automation_done": sum(1 for row in automated_rows if row["automated"] is not None),
        "tester_verdicts": sum(1 for row in rows if row["source"] == "tester"),
        "overridden": sum(1 for row in rows if row["overridden"]),
        "bugs_recorded": len(bugs),
        "open_bugs": sum(1 for bug in bugs if str(bug.get("status") or "Open").lower() not in _CLOSED_BUG_STATUSES),
    }


def _final_run_status(run: dict) -> str:
    """Return the status a run has once automation is not active.

    ``in_progress`` while any case is still not executed; otherwise
    ``failed`` when a case failed or errored, else ``passed``. Blocked and
    skipped cases do not fail a run.
    """
    rows = _run_case_rows(run)
    if any(row["status"] == "not_executed" for row in rows):
        return "in_progress"
    return "failed" if any(row["status"] in {"failed", "error"} for row in rows) else "passed"


def _run_hold_state(run: dict) -> str | None:
    """Return ``paused`` or ``completed`` when a tester has put the run on hold, else None."""
    hold = run.get("hold")
    state = hold.get("state") if isinstance(hold, dict) else None
    return state if state in _RUN_HOLD_STATES else None


def _ensure_run_editable(run: dict) -> None:
    """Refuse result changes on a paused or completed run.

    Raises:
        HTTPException: 409 naming the action that unlocks the run.
    """
    state = _run_hold_state(run)
    if state == "paused":
        raise HTTPException(status_code=409, detail="This run is paused. Resume it to change results.")
    if state == "completed":
        raise HTTPException(status_code=409, detail="This run is completed. Reopen it to change results.")


def _automation_unfinished(run: dict) -> bool:
    """Return whether the run's automation stopped before reaching its last case."""
    return not run.get("automation_finished_at") and int(run.get("next_index") or 0) < len(run.get("case_ids") or [])


def _refresh_run_status(run: dict) -> dict:
    """Update ``status`` and ``completed`` in place unless automation is active or the run is on hold."""
    state = _run_hold_state(run)
    if state:
        run["status"] = state
    elif run.get("status") not in _ACTIVE_RUN_STATUSES and run.get("status") != "waiting_manual":
        run["status"] = _final_run_status(run)
        if run["status"] in {"passed", "failed"} and not run.get("finished_at"):
            run["finished_at"] = _execution_timestamp()
        if run["status"] == "in_progress":
            run["finished_at"] = None
    run["completed"] = sum(1 for row in _run_case_rows(run) if row["status"] != "not_executed")
    return run


def _run_bugs(project_id: str, run_id: str) -> list[dict]:
    """Return bug reports logged against one run, filtered in the database when it can."""
    matching = getattr(database, "list_workspace_records_matching", None)
    if callable(matching):
        return matching(project_id, "bug-reports", "run_id", run_id) or []
    return [bug for bug in database.list_workspace_records(project_id, "bug-reports") or []
            if bug.get("run_id") == run_id]


def _save_automation_progress(
    project_id: str, run_id: str, fields: dict, finish: bool = False, token: str | None = None,
    latest_cases: dict | None = None,
) -> bool:
    """Merge automation fields into the latest run record under the run lock.

    Tester verdicts saved while automation runs are kept because only the
    given fields are replaced. A run put on hold keeps its status; the
    progress is saved and the caller is told to stop. When the run's
    ``automation_token`` no longer matches ``token``, a newer automation task
    owns the run (it was resumed), so nothing is saved.

    Cases can be added to a run while automation works on it. When
    ``latest_cases`` is given it receives the stored ``case_ids`` and
    ``case_snapshots``, so the caller picks up added cases. A finishing save
    that finds cases past ``next_index`` does not finish the run; it sets
    ``latest_cases["more"]`` so the caller runs them first.

    Returns:
        bool: True while automation should continue.
    """
    with _run_lock(run_id):
        latest = _load_execution_run(project_id, run_id)
        if latest.get("automation_token") != token:
            return False
        held = _run_hold_state(latest)
        if held:
            fields = {key: value for key, value in fields.items() if key != "status"}
        stored_ids = list(latest.get("case_ids") or [])
        if finish and not held and int(fields.get("next_index") or 0) < len(stored_ids):
            # Cases were added after the loop's last check: save progress and keep going.
            finish = False
            fields = {key: value for key, value in fields.items() if key != "automation_finished_at"}
            if latest_cases is not None:
                latest_cases["more"] = True
        if latest_cases is not None:
            latest_cases["case_ids"] = stored_ids
            latest_cases["case_snapshots"] = latest.get("case_snapshots") if isinstance(latest.get("case_snapshots"), dict) else {}
        latest.update(fields)
        if finish and not held:
            latest["status"] = "automation_done"
            _refresh_run_status(latest)
        else:
            latest["completed"] = sum(1 for row in _run_case_rows(latest) if row["status"] != "not_executed")
        _persist_execution_job(project_id, latest)
        return not held


def _continue_execution_job(project_id: str, run_id: str, execution_files: dict | None = None) -> None:
    """Run every automated case in a persisted run; manual cases wait for testers.

    Case membership and definitions are copied when a run starts, so edits
    made during a long run do not change what it executes. General (manual)
    cases are skipped here and stay ``not_executed`` until a tester records a
    verdict, in any order.
    """
    try:
        run = _load_execution_run(project_id, run_id)
    except HTTPException:
        return
    if run.get("status") not in _ACTIVE_RUN_STATUSES:
        return
    finished = True
    try:
        finished = _run_automation(project_id, run_id, run, execution_files)
        if not finished:
            logger.info("Stopped automation for run %s because the run was paused, completed, or resumed.", run_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        # The run was deleted while automation was working on it.
        logger.info("Stopped automation for run %s because the run was deleted.", run_id)
    finally:
        # Keep upload files for a paused run so resuming can still send them.
        if finished:
            _EXECUTION_RUN_FILES.pop(run_id, None)


def _run_automation(project_id: str, run_id: str, run: dict, execution_files: dict | None) -> bool:
    """Execute the run's automated cases in order, saving progress after each one.

    Stops after the current case when the run is paused or completed, or when
    a resumed run has handed automation to a newer task.

    Returns:
        bool: True when every case was reached, False when automation stopped early.

    Raises:
        HTTPException: 404 from a progress save when the run has been deleted.
    """
    run_files = execution_files if execution_files is not None else _EXECUTION_RUN_FILES.get(run_id, {})
    snapshots = run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}
    outcomes = list(run.get("outcomes") or [])
    case_ids = list(run.get("case_ids") or [])
    index = int(run.get("next_index") or 0)
    token = run.get("automation_token")
    if not _save_automation_progress(project_id, run_id, {
        "status": "running", "waiting_case_id": None,
        "automation_started_at": run.get("automation_started_at") or _execution_timestamp(),
    }, token=token):
        return False
    while True:
        while index < len(case_ids):
            case_id = str(case_ids[index])
            test_case = snapshots.get(case_id)
            index += 1
            if isinstance(test_case, dict) and test_case.get("case_kind") == "general":
                continue
            if not isinstance(test_case, dict):
                outcomes.append({"test_case_id": case_id, "status": "error", "error": "Saved case snapshot is missing.",
                                 "at": _execution_timestamp()})
            else:
                outcomes.append(_execute_run_case(project_id, case_id, test_case, run_files))
            latest: dict = {}
            if not _save_automation_progress(project_id, run_id, {
                "status": "running", "next_index": index, "outcomes": outcomes, "updated_at": _execution_timestamp(),
            }, token=token, latest_cases=latest):
                return False
            # Pick up cases added to the run while this one executed.
            case_ids, snapshots = latest.get("case_ids", case_ids), latest.get("case_snapshots", snapshots)
        latest = {}
        finished = _save_automation_progress(project_id, run_id, {
            "next_index": index, "outcomes": outcomes, "waiting_case_id": None,
            "automation_finished_at": _execution_timestamp(),
        }, finish=True, token=token, latest_cases=latest)
        if not (finished and latest.get("more")):
            return finished
        case_ids, snapshots = latest["case_ids"], latest["case_snapshots"]


def _execute_run_case(project_id: str, case_id: str, test_case: dict, run_files: dict) -> dict:
    """Execute one automated case snapshot and return its run outcome."""
    try:
        result = _execute_test_case_data({
            "project_id": project_id, "test_case_id": case_id,
            "test_case": test_case, "allow_superseded_snapshot": True,
        }, run_files)
        return {
            "test_case_id": case_id, "status": result.get("status", "error"),
            "http_status": result.get("response_status"),
            "elapsed_ms": result.get("latency_ms"),
            "assertions_passed": result.get("assertions_passed"),
            "assertion_detail": str(result.get("assertion_detail") or "")[:2000],
            "steps": result.get("step_results", []),
            "at": _execution_timestamp(),
        }
    except Exception as exc:
        detail = exc.detail if isinstance(exc, HTTPException) else str(exc)
        return {"test_case_id": case_id, "status": "error", "error": str(detail), "at": _execution_timestamp()}


@app.post("/api/v1/projects/{project_id}/test-execution-runs")
async def start_project_execution_run(
    project_id: str, http_request: Request, background_tasks: BackgroundTasks,
) -> dict:
    """Start a backend-owned run from one or more suites and an optional plan.

    Only reading the upload runs on the event loop; the database work runs in
    the thread pool so a large run does not stall other requests.
    """
    request, execution_files = await _read_http_payload(http_request)
    return await run_in_threadpool(
        _start_execution_run, project_id, request, execution_files, http_request, background_tasks,
    )


def _find_cases(project_id: str, case_ids: list[str]) -> dict[str, dict]:
    """Load many cases of one project, in one query when the repository supports it."""
    batch = getattr(database, "find_test_cases", None)
    if callable(batch):
        return batch(project_id, case_ids)
    found = {}
    for case_id in case_ids:
        hit = database.find_test_case(case_id, project_id)
        if hit is not None:
            found[case_id] = copy.deepcopy(hit[1])
    return found


def _start_execution_run(
    project_id: str, request: dict, execution_files: dict, http_request: Request, background_tasks: BackgroundTasks,
) -> dict:
    """Validate the selection, snapshot its cases and queue automation for a new run."""
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    suite_ids = request.get("suite_ids", [])
    plan_id = request.get("plan_id")
    if not isinstance(suite_ids, list) or not all(isinstance(item, str) for item in suite_ids):
        raise HTTPException(status_code=422, detail="suite_ids must be a list of suite IDs.")
    suites = {item["id"]: item for item in (database.list_test_runs(project_id) or [])}
    missing = [item for item in suite_ids if item not in suites]
    if missing:
        raise HTTPException(status_code=404, detail="One or more selected suites were not found.")
    plan = None
    if plan_id:
        plan = _get_workspace_record(project_id, "test-plans", plan_id)
        if plan is None:
            raise HTTPException(status_code=404, detail="Test Plan not found.")
    ordered_ids = list(dict.fromkeys(
        [case_id for suite_id in suite_ids for case_id in suites[suite_id].get("case_ids", [])]
        + (plan.get("case_ids", []) if plan else [])
    ))
    if not ordered_ids:
        raise HTTPException(status_code=422, detail="Choose at least one non-empty suite or Test Plan.")
    found = _find_cases(project_id, ordered_ids)
    gone = next((case_id for case_id in ordered_ids if case_id not in found), None)
    if gone is not None:
        raise HTTPException(status_code=409, detail=f"Case {gone} is no longer available.")
    # The batch read returns fresh objects, so no deep copy is needed.
    snapshots: dict[str, dict] = {case_id: found[case_id] for case_id in ordered_ids}
    run_id = str(uuid.uuid4())
    user = getattr(http_request.state, "auth_user", None) or {}
    run = {
        "id": run_id, "name": str(request.get("name") or "Test run").strip() or "Test run",
        "status": "queued", "total": len(ordered_ids), "completed": 0,
        "case_ids": ordered_ids, "case_snapshots": snapshots, "next_index": 0,
        "outcomes": [], "results": {}, "suite_ids": suite_ids,
        "suite_names": [suites[item]["name"] for item in suite_ids],
        "plan_id": plan_id, "plan_name": plan.get("name") if plan else None,
        "started_by": user.get("username") or getattr(http_request.state, "auth_username", None) or "",
        "automation_token": str(uuid.uuid4()), "hold": None, "lifecycle": [],
    }
    saved = _persist_execution_job(project_id, run)
    if execution_files:
        _hold_run_files(run_id, execution_files)
    background_tasks.add_task(_continue_execution_job, project_id, run_id, execution_files)
    return saved


def _run_view(project_id: str, run: dict, detailed: bool, bugs: list[dict] | None = None) -> dict:
    """Return a run with derived ``summary`` (and ``rows`` and ``bugs`` when detailed).

    ``bugs`` may be passed in when the caller already loaded them, so a run
    list costs one bug query instead of one per run.
    """
    if bugs is None:
        bugs = _run_bugs(project_id, str(run.get("id")))
    bugs = [_normalize_bug(item) for item in bugs]
    lookup = None
    if detailed:
        # Runs saved before snapshots existed name live cases; read them in one query.
        snapshots = run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}
        kinds = run.get("case_kinds") if isinstance(run.get("case_kinds"), dict) else {}
        missing = [str(case_id) for case_id in run.get("case_ids") or []
                   if str(case_id) not in snapshots and str(case_id) not in kinds]
        live = _find_cases(project_id, missing) if missing else {}

        def lookup(case_id: str) -> dict | None:
            """Return the live case prefetched for a run saved without snapshots."""
            return live.get(case_id)
    rows = _run_case_rows(run, bugs, lookup)
    view = {**run, "summary": _run_summary(rows, bugs)}
    if run.get("status") == "waiting_manual":
        view["legacy_paused"] = True
    if detailed:
        view.update({"rows": rows, "bugs": bugs})
    else:
        view.pop("case_snapshots", None)
    return view


@app.get("/api/v1/projects/{project_id}/test-execution-runs")
def list_project_execution_runs(project_id: str) -> list[dict]:
    """List execution runs with summary metrics, without case snapshots.

    The runs page polls this every two seconds while automation runs, so the
    database trims each record first and bugs are read once for all runs.
    """
    slim = getattr(database, "list_execution_run_summaries", None)
    rows = slim(project_id) if callable(slim) else database.list_workspace_records(project_id, "test-execution-runs")
    if rows is None:
        raise HTTPException(status_code=404, detail="Project not found")
    bugs_by_run: dict[str, list[dict]] = {}
    for bug in database.list_workspace_records(project_id, "bug-reports") or []:
        if bug.get("run_id"):
            bugs_by_run.setdefault(str(bug["run_id"]), []).append(bug)
    return [_run_view(project_id, run, detailed=False, bugs=bugs_by_run.get(str(run.get("id")), [])) for run in rows]


@app.get("/api/v1/projects/{project_id}/test-execution-runs/{run_id}")
def get_project_execution_run(project_id: str, run_id: str) -> dict:
    """Return one run with case rows, summary metrics, and the bugs logged against it."""
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return _run_view(project_id, _load_execution_run(project_id, run_id), detailed=True)


def _delete_execution_run(project_id: str, run_id: str) -> dict:
    """Delete one execution run and everything held for it in this process.

    Runs under the run's lock, so it never interleaves with an automation or
    tester write. Bugs logged from the run are kept and marked with
    ``run_deleted_at``; their ``run_id`` and ``run_name`` stay for traceability.
    A running automation task stops at its next progress save.

    Raises:
        HTTPException: 404 for an unknown project or run.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    with _run_lock(run_id):
        if not database.delete_workspace_record(project_id, "test-execution-runs", run_id):
            raise HTTPException(status_code=404, detail="Test run not found")
        _EXECUTION_RUN_FILES.pop(run_id, None)
        deleted_at = _execution_timestamp()
        bugs_updated = 0
        for bug in _run_bugs(project_id, run_id):
            if bug.get("run_deleted_at"):
                continue
            database.save_workspace_record(project_id, "bug-reports", {**bug, "run_deleted_at": deleted_at})
            bugs_updated += 1
    with _RUN_LOCKS_GUARD:
        _RUN_LOCKS.pop(run_id, None)
    return {"deleted": True, "id": run_id, "bugs_updated": bugs_updated}


@app.delete("/api/v1/projects/{project_id}/test-execution-runs/{run_id}")
def delete_project_execution_run(project_id: str, run_id: str) -> dict:
    """Delete a test run; its bugs stay in Bug Reports, marked as from a deleted run."""
    return _delete_execution_run(project_id, run_id)


def _request_username(http_request: Request | None) -> str:
    """Return the signed-in username for audit fields, or an empty string."""
    if http_request is None:
        return ""
    user = getattr(http_request.state, "auth_user", None) or {}
    return str(user.get("username") or getattr(http_request.state, "auth_username", None) or "")


def _resume_if_legacy_paused(project_id: str, run: dict, background_tasks: BackgroundTasks | None) -> None:
    """Restart automation for a run paused by the old manual-checkpoint flow."""
    if run.get("status") != "waiting_manual":
        return
    run.update({"status": "queued", "waiting_case_id": None})
    if background_tasks is not None:
        background_tasks.add_task(_continue_execution_job, project_id, str(run["id"]))


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/results")
def record_run_results(
    project_id: str, run_id: str, request: RunResultRequest,
    http_request: Request = None, background_tasks: BackgroundTasks = None,
) -> dict:
    """Record a tester verdict for one or more cases in a run.

    Failed, blocked, and skipped need a reason. Earlier verdicts stay in the
    case's history, and an automated result stays beside the tester verdict.
    General cases marked passed or failed also update the case's own manual
    status and execution history.

    Raises:
        HTTPException: 404 for an unknown run; 422 for a missing reason or a
        case that is not in the run.
    """
    reason = request.failure_reason.strip()
    if request.status in _VERDICTS_NEEDING_REASON and not reason:
        raise HTTPException(status_code=422, detail=f"Give a reason for marking cases {request.status}.")
    case_ids = list(dict.fromkeys(str(item) for item in request.case_ids))
    actor = _request_username(http_request)
    now = _execution_timestamp()
    with _run_lock(run_id):
        run = _load_execution_run(project_id, run_id)
        _ensure_run_editable(run)
        members = {str(item) for item in run.get("case_ids") or []}
        unknown = [item for item in case_ids if item not in members]
        if unknown:
            raise HTTPException(status_code=422, detail="One or more cases are not part of this run.")
        snapshots = run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}
        results = dict(run.get("results") or {})
        for case_id in case_ids:
            previous = results.get(case_id) if isinstance(results.get(case_id), dict) else {}
            entry = {"status": request.status, "failure_reason": reason if request.status != "passed" else "",
                     "remarks": request.remarks.strip(), "by": actor, "at": now}
            results[case_id] = {**entry, "history": [*(previous.get("history") or []), entry]}
            snapshot = snapshots.get(case_id)
            if snapshot is None:
                found = database.find_test_case(case_id, project_id)
                snapshot = found[1] if found else None
            if request.status in {"passed", "failed"} and _case_kind(snapshot, (run.get("case_kinds") or {}).get(case_id)) == "manual":
                try:
                    mark_manual_test_result(project_id, case_id, ManualTestResultRequest(
                        status=request.status, failure_reason=reason[:2000]), allow_superseded_snapshot=True)
                except HTTPException:
                    pass  # The case may have been deleted since the run started.
        run["results"] = results
        _resume_if_legacy_paused(project_id, run, background_tasks)
        _refresh_run_status(run)
        _persist_execution_job(project_id, run)
    return get_project_execution_run(project_id, run_id)


@app.delete("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/results/{case_id}")
def clear_run_result(project_id: str, run_id: str, case_id: str, http_request: Request = None) -> dict:
    """Remove a tester verdict so the case shows its automated result or not executed again."""
    with _run_lock(run_id):
        run = _load_execution_run(project_id, run_id)
        _ensure_run_editable(run)
        results = dict(run.get("results") or {})
        current = results.get(case_id)
        if not isinstance(current, dict) or current.get("status") not in RUN_VERDICTS:
            raise HTTPException(status_code=404, detail="This case has no verdict to clear.")
        cleared = {"status": "cleared", "failure_reason": "", "remarks": "",
                   "by": _request_username(http_request), "at": _execution_timestamp()}
        results[case_id] = {"status": None, "history": [*(current.get("history") or []), cleared]}
        run["results"] = results
        # Legacy pausing-flow verdicts live in outcomes; drop them so clearing works there too.
        run["outcomes"] = [item for item in run.get("outcomes") or []
                           if not (isinstance(item, dict) and item.get("manual_result")
                                   and str(item.get("test_case_id")) == case_id)]
        _refresh_run_status(run)
        _persist_execution_job(project_id, run)
    return get_project_execution_run(project_id, run_id)


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/cases/{case_id}/rerun")
def rerun_run_case(project_id: str, run_id: str, case_id: str) -> dict:
    """Execute one automated case of a run again and record the new automated outcome.

    Raises:
        HTTPException: 404 for an unknown run; 422 for a case outside the run
        or a manual case; 409 while automation is active or when the case
        needs upload files the API no longer holds.
    """
    run = _load_execution_run(project_id, run_id)
    _ensure_run_editable(run)
    if run.get("status") in _ACTIVE_RUN_STATUSES:
        raise HTTPException(status_code=409, detail="Wait for automation to finish before running a case again.")
    if case_id not in {str(item) for item in run.get("case_ids") or []}:
        raise HTTPException(status_code=422, detail="This case is not part of the run.")
    snapshots = run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}
    test_case = snapshots.get(case_id)
    if test_case is None:
        found = database.find_test_case(case_id, project_id)
        test_case = found[1] if found else None
    if not isinstance(test_case, dict):
        raise HTTPException(status_code=404, detail="The case snapshot for this run is missing.")
    if test_case.get("case_kind") == "general":
        raise HTTPException(status_code=422, detail="Manual cases are marked by a tester, not run again.")
    run_files = _EXECUTION_RUN_FILES.get(run_id, {})
    if _case_needs_upload(test_case) and not run_files:
        raise HTTPException(status_code=409, detail="This case uploads files. Start a new run to choose them again.")
    outcome = {**_execute_run_case(project_id, case_id, test_case, run_files), "rerun": True}
    with _run_lock(run_id):
        latest = _load_execution_run(project_id, run_id)
        _ensure_run_editable(latest)
        latest["outcomes"] = [*(latest.get("outcomes") or []), outcome]
        _refresh_run_status(latest)
        _persist_execution_job(project_id, latest)
    return get_project_execution_run(project_id, run_id)


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/resume")
def resume_execution_run(project_id: str, run_id: str, background_tasks: BackgroundTasks) -> dict:
    """Resume automation for a run paused by the old manual-checkpoint flow."""
    with _run_lock(run_id):
        run = _load_execution_run(project_id, run_id)
        if run.get("status") != "waiting_manual":
            raise HTTPException(status_code=409, detail="This run is not paused.")
        _resume_if_legacy_paused(project_id, run, background_tasks)
        _persist_execution_job(project_id, run)
    return get_project_execution_run(project_id, run_id)


def _change_run_lifecycle(
    project_id: str, run_id: str, request: RunLifecycleRequest, actor: str,
    background_tasks: BackgroundTasks | None,
) -> None:
    """Apply one pause, resume, complete, or reopen action to a run under its lock.

    Pausing or completing stops automation after the current case. Resuming
    or reopening restarts automation from the next case when it had not
    finished, under a new ``automation_token`` so an older task still
    finishing its case cannot write over the new one.

    Raises:
        HTTPException: 404 for an unknown run; 409 when the action does not
        fit the run's state; 422 for a missing reason.
    """
    reason = request.reason.strip()
    category = request.category.strip()
    with _run_lock(run_id):
        run = _load_execution_run(project_id, run_id)
        state = _run_hold_state(run)
        pending = sum(1 for row in _run_case_rows(run) if row["status"] == "not_executed")
        if request.action == "pause":
            if state == "paused":
                raise HTTPException(status_code=409, detail="This run is already paused.")
            if state == "completed":
                raise HTTPException(status_code=409, detail="This run is completed. Reopen it before pausing.")
            if not reason:
                raise HTTPException(status_code=422, detail="Give a reason for pausing the run.")
        elif request.action == "complete":
            if state == "completed":
                raise HTTPException(status_code=409, detail="This run is already completed.")
            if pending and not reason:
                raise HTTPException(status_code=422, detail=(
                    f"{pending} {'case has' if pending == 1 else 'cases have'} no result yet. "
                    "Give a reason for completing the run now."))
        elif request.action == "resume" and state != "paused":
            raise HTTPException(status_code=409, detail="This run is not paused.")
        elif request.action == "reopen" and state != "completed":
            raise HTTPException(status_code=409, detail="This run is not completed.")

        now = _execution_timestamp()
        event = {"action": request.action, "category": category, "reason": reason, "by": actor, "at": now,
                 "not_executed": pending}
        previous_hold = run.get("hold") if isinstance(run.get("hold"), dict) else {}
        # Remembered across pause then complete, so reopening restarts automation that a pause stopped.
        automation_was_active = run.get("status") in _ACTIVE_RUN_STATUSES or bool(previous_hold.get("automation_was_active"))
        if request.action in {"pause", "complete"}:
            hold_state = "paused" if request.action == "pause" else "completed"
            hold = {"state": hold_state, "category": category, "reason": reason, "by": actor, "at": now,
                    "automation_was_active": automation_was_active}
            if hold_state == "completed":
                outcome = _final_run_status({**run, "hold": None})
                hold["result"] = "incomplete" if outcome == "in_progress" else outcome
                run["finished_at"] = now
                _EXECUTION_RUN_FILES.pop(run_id, None)
            run["hold"] = hold
            run["status"] = hold_state
        else:
            run["hold"] = None
            if automation_was_active and _automation_unfinished(run):
                run["status"] = "queued"
                run["automation_token"] = str(uuid.uuid4())
                if background_tasks is not None:
                    background_tasks.add_task(_continue_execution_job, project_id, run_id)
            else:
                run["status"] = "automation_done"
                run["finished_at"] = None
                _refresh_run_status(run)
        run["lifecycle"] = [*(run.get("lifecycle") or []), event]
        run["updated_at"] = now
        run["completed"] = sum(1 for row in _run_case_rows(run) if row["status"] != "not_executed")
        _persist_execution_job(project_id, run)


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/lifecycle")
def change_run_lifecycle(
    project_id: str, run_id: str, request: RunLifecycleRequest,
    background_tasks: BackgroundTasks, http_request: Request = None,
) -> dict:
    """Pause, resume, complete, or reopen a test run, with the reason kept in its activity.

    A paused or completed run keeps its results but refuses new verdicts and
    re-runs until it is resumed or reopened. Completing a run early leaves its
    remaining cases not executed.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    _change_run_lifecycle(project_id, run_id, request, _request_username(http_request), background_tasks)
    return get_project_execution_run(project_id, run_id)


def _is_server_run(run: dict) -> bool:
    """Return whether a run was started on the server rather than driven by the Test Cases page.

    Server runs carry an ``automation_token`` (or, before tokens, case
    snapshots and a ``next_index``); browser-driven runs carry none of them
    until cases are added on the run page.
    """
    return bool(run.get("automation_token") or run.get("case_snapshots") or "next_index" in run)


def _merge_client_run_save(existing: dict, request: dict) -> dict:
    """Merge a whole-record save from the browser into a stored run.

    Only runs that the Test Cases page drives in the browser are saved this
    way. A run started on the server, or one that had cases added on its
    run page, changes only through its run routes, so a whole-record save
    cannot replace its cases or results. A paused or completed run refuses
    the save.

    Args:
        existing (dict): Stored run record.
        request (dict): Record sent by the client.

    Returns:
        dict: The record to save.

    Raises:
        HTTPException: 409 for a server-run run or a run on hold.
    """
    if _is_server_run(existing):
        raise HTTPException(status_code=409, detail="This run is managed on its run page. Use the run's actions to change it.")
    _ensure_run_editable(existing)
    merged = dict(request)
    for key in ("results", "started_by", "hold", "lifecycle"):
        if key not in merged and key in existing:
            merged[key] = existing[key]
    return merged


def _add_cases_to_run(
    project_id: str, run_id: str, request: RunAddCasesRequest, actor: str,
    background_tasks: BackgroundTasks | None,
) -> dict:
    """Append saved cases to a started run, under its lock.

    Each new case is copied as it is now, like the cases copied when the run
    started. Cases already in the run are skipped. Automated cases run in
    the background: an automation task already working picks them up, and
    otherwise a new task starts from the first added case.

    Returns:
        dict: ``added`` (count) and ``skipped`` (cases already in the run).

    Raises:
        HTTPException: 404 for an unknown run or case; 409 for a paused or
        completed run, or while the Test Cases page is running it; 422 when
        nothing is new or a case needs upload files the run does not hold.
    """
    with _run_lock(run_id):
        run = _load_execution_run(project_id, run_id)
        _ensure_run_editable(run)
        server_run = _is_server_run(run)
        active = run.get("status") in _ACTIVE_RUN_STATUSES
        if active and not server_run:
            raise HTTPException(status_code=409, detail="This run is executing on the Test Cases page. Add cases once it finishes.")
        present = {str(item) for item in run.get("case_ids") or []}
        wanted = [item for item in dict.fromkeys(str(value).strip() for value in request.case_ids) if item]
        new_ids = [item for item in wanted if item not in present]
        if not new_ids:
            raise HTTPException(status_code=422, detail="Every chosen case is already in this run.")
        found = _find_cases(project_id, new_ids)
        if any(case_id not in found for case_id in new_ids):
            raise HTTPException(status_code=404, detail="One or more chosen cases no longer exist.")
        snapshots: dict[str, dict] = {case_id: found[case_id] for case_id in new_ids}
        uploads = [case["name"] for case in snapshots.values() if _case_needs_upload(case)]
        if uploads and not _EXECUTION_RUN_FILES.get(run_id):
            raise HTTPException(status_code=422, detail=(
                f"{', '.join(uploads[:3])}{' and others' if len(uploads) > 3 else ''} upload files, "
                "which this run does not hold. Start a new run to choose the files."))

        first_new = len(run.get("case_ids") or [])
        run["case_ids"] = [*(run.get("case_ids") or []), *new_ids]
        run["case_snapshots"] = {**(run.get("case_snapshots") if isinstance(run.get("case_snapshots"), dict) else {}),
                                 **snapshots}
        for key, values in (("case_names", {key: case.get("name") for key, case in snapshots.items()}),
                            ("case_kinds", {key: _case_kind(case) for key, case in snapshots.items()})):
            if isinstance(run.get(key), dict):
                run[key] = {**run[key], **values}
        run["total"] = len(run["case_ids"])
        now = _execution_timestamp()
        run["case_changes"] = [*(run.get("case_changes") or []), {
            "action": "add", "count": len(new_ids), "names": [case.get("name") for case in snapshots.values()][:20],
            "source": request.source.strip(), "by": actor, "at": now,
        }]
        run["updated_at"] = now
        automated = any(case.get("case_kind") != "general" for case in snapshots.values())
        if automated and not active:
            # Start automation at the first added case; earlier cases keep their outcomes.
            run["next_index"] = first_new
            run["automation_finished_at"] = None
            run["automation_token"] = str(uuid.uuid4())
            run["status"] = "queued"
            if background_tasks is not None:
                background_tasks.add_task(_continue_execution_job, project_id, run_id)
        elif not active:
            run["status"] = "automation_done"
            _refresh_run_status(run)
        run["completed"] = sum(1 for row in _run_case_rows(run) if row["status"] != "not_executed")
        _persist_execution_job(project_id, run)
    return {"added": len(new_ids), "skipped": len(wanted) - len(new_ids)}


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/cases")
def add_cases_to_run(
    project_id: str, run_id: str, request: RunAddCasesRequest,
    background_tasks: BackgroundTasks, http_request: Request = None,
) -> dict:
    """Add saved test cases to a started run; the run keeps its earlier results.

    Returns the run as the run page shows it, plus ``added`` and ``skipped``.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    counts = _add_cases_to_run(project_id, run_id, request, _request_username(http_request), background_tasks)
    return {**get_project_execution_run(project_id, run_id), **counts}


@app.post("/api/v1/projects/{project_id}/test-execution-runs/{run_id}/manual-result")
def record_run_manual_checkpoint(
    project_id: str, run_id: str, request: ManualTestResultRequest, background_tasks: BackgroundTasks,
    http_request: Request = None,
) -> dict:
    """Older clients: record a verdict for the case a legacy paused run waits on."""
    run = _load_execution_run(project_id, run_id)
    case_id = str(run.get("waiting_case_id") or "")
    if run.get("status") != "waiting_manual" or not case_id:
        raise HTTPException(status_code=409, detail="This run is not waiting for that General case.")
    reason = (request.failure_reason or request.note).strip()
    if request.status == "failed" and not reason:
        reason = "Marked failed without a reason."
    return record_run_results(project_id, run_id, RunResultRequest(
        case_ids=[case_id], status=request.status, failure_reason=reason,
    ), http_request, background_tasks)


# Project QA records use a shared JSON-backed repository table. Keep the record
# types allowlisted here so callers cannot address internal database categories.
_WORKSPACE_RECORD_TYPES = {
    "requirements", "test-case-collections", "test-plans", "bug-reports",
    "qa-release-mails", "test-execution-runs",
}


@app.get("/api/v1/projects/{project_id}/workspace-records/{record_type}")
def list_workspace_records(project_id: str, record_type: str) -> list[dict]:
    """List one allowlisted category of project QA records."""
    if record_type not in _WORKSPACE_RECORD_TYPES:
        raise HTTPException(status_code=404, detail="Workspace record type not found")
    rows = database.list_workspace_records(project_id, record_type)
    if rows is None:
        raise HTTPException(status_code=404, detail="Project not found")
    if record_type == "qa-release-mails":
        # Drafts saved before Release Sign-off had no kind; they are release mails.
        rows = [row if row.get("kind") else {**row, "kind": "release_mail"} for row in rows]
    return rows


@app.post("/api/v1/projects/{project_id}/workspace-records/{record_type}")
def save_workspace_record(project_id: str, record_type: str, request: dict, http_request: Request = None) -> dict:
    """Create or update a project-scoped QA record after basic shape validation."""
    if record_type not in _WORKSPACE_RECORD_TYPES:
        raise HTTPException(status_code=404, detail="Workspace record type not found")
    if not isinstance(request, dict):
        raise HTTPException(status_code=422, detail="Record body must be an object")
    name_fields = {
        "requirements": "title", "test-case-collections": "name", "test-plans": "name",
        "bug-reports": "title", "qa-release-mails": "project_name", "test-execution-runs": "name",
    }
    field = name_fields[record_type]
    if not str(request.get(field) or "").strip():
        raise HTTPException(status_code=422, detail=f"{field} is required")
    if record_type in {"requirements", "test-plans"}:
        _require_saved_cases(project_id, request.get("case_ids"))
    if record_type == "requirements":
        request = {**request, "status": request.get("status") or "active"}
    elif record_type == "bug-reports":
        # Whole-record saves from older clients keep the bug's number and history.
        existing = _get_workspace_record(project_id, record_type, request.get("id"))
        if existing:
            request = {**{key: existing[key] for key in _BUG_KEPT_FIELDS if key in existing}, **request}
            for key in ("number", "history", "reporter"):
                if key in existing:
                    request[key] = existing[key]
            request = _normalize_bug(request)
            request.pop("key", None)
        else:
            with _BUGS_LOCK:
                return _create_bug_record(project_id, request, _request_username(http_request))
    elif record_type == "qa-release-mails":
        kind = request.get("kind") or "release_mail"
        if kind not in RELEASE_DOC_KINDS:
            raise HTTPException(status_code=422, detail="kind must be uat_report, signoff_mail, or release_mail")
        request = {**request, "kind": kind, "approvers": _clean_approvers(request.get("approvers"))}
    elif record_type == "test-execution-runs":
        allowed = {"queued", "running", "waiting_manual", "in_progress", "passed", "failed", "error", "cancelled",
                   "paused", "completed"}
        if request.get("status") not in allowed:
            raise HTTPException(status_code=422, detail="Invalid execution run status")
        # Clients that save whole run records (Test Cases "Run selected") do not
        # send tester verdicts or snapshots; keep the stored ones.
        existing = _get_workspace_record(project_id, record_type, request.get("id"))
        if existing:
            request = _merge_client_run_save(existing, request)
        if request.get("status") in {"passed", "failed", "in_progress"}:
            request = _refresh_run_status({**request, "status": "automation_done"})
    saved = database.save_workspace_record(project_id, record_type, request)
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return saved


def _require_saved_cases(project_id: str, case_ids) -> None:
    """Reject a Test Plan or requirement that lists cases the project no longer has.

    A page left open while someone deletes a case would otherwise save the
    deleted ID back, and a run started from that plan would then fail.
    """
    if case_ids is None:
        return
    if not isinstance(case_ids, list) or not all(isinstance(item, str) for item in case_ids):
        raise HTTPException(status_code=422, detail="case_ids must be a list of test-case ID strings.")
    existing = getattr(database, "existing_test_case_ids", None)
    if not case_ids or not callable(existing):
        return
    missing = set(case_ids) - existing(project_id, case_ids)
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"{len(missing)} linked test case(s) no longer exist. Reload the page and save again.",
        )


@app.delete("/api/v1/projects/{project_id}/workspace-records/{record_type}/{record_id}")
def delete_workspace_record(project_id: str, record_type: str, record_id: str) -> dict:
    """Delete one project-owned draft or record without touching related cases."""
    if record_type not in _WORKSPACE_RECORD_TYPES:
        raise HTTPException(status_code=404, detail="Workspace record type not found")
    if record_type == "test-execution-runs":
        # Same path as the run route, so automation and linked bugs are handled.
        return _delete_execution_run(project_id, record_id)
    if record_type == "test-case-collections":
        # A collection goes with its cases, as on the collection route.
        return _cascade_delete(project_id, "test", record_id)
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    if not database.delete_workspace_record(project_id, record_type, record_id):
        raise HTTPException(status_code=404, detail="Workspace record not found")
    return {"deleted": True, "id": record_id}


@app.post("/api/v1/projects/{project_id}/test-case-revisions/{revision_id}/append-manual")
def append_manual_case_to_revision(project_id: str, revision_id: str, request: dict) -> dict:
    """Create a new immutable revision containing a copied baseline plus a manual case."""
    project = _load_project(project_id, "test_cases", "test_case_revisions")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    source = next((item for item in project.get("test_case_revisions", []) if item.get("id") == revision_id), None)
    if source is None:
        raise HTTPException(status_code=404, detail="Revision not found")
    case = request.get("test_case")
    if not isinstance(case, dict) or not str(case.get("name") or "").strip():
        raise HTTPException(status_code=422, detail="A named manual test case is required")
    cases_by_id = {str(item.get("id")): item for item in project.get("test_cases", [])}
    copied = []
    for old_id in source.get("case_ids", []):
        original = cases_by_id.get(str(old_id))
        if original is None:
            continue
        clone = copy.deepcopy(original)
        clone["id"] = str(uuid.uuid4())
        clone["source_case_id"] = str(original.get("source_case_id") or original["id"])
        clone["revision_id"] = None
        copied.append(clone)
    new_case = copy.deepcopy(case)
    new_case["id"] = str(uuid.uuid4())
    new_case["revision_id"] = None
    if new_case.get("source_case_id"):
        new_case["source_case_id"] = str(new_case["source_case_id"])
    _assign_case_numbers(project_id, [new_case])
    copied.append(new_case)
    label = str(request.get("label") or (str(source.get("label") or "Release") + " + manual case")).strip()
    saved = database.save_test_case_revision(project_id, {
        "label": label,
        "source_activity_id": "manual:" + revision_id,
        "previous_requirements": source.get("previous_requirements", ""),
        "previous_release_notes": source.get("release_notes", ""),
        "release_notes": "Manual case added from revision " + str(source.get("label") or revision_id),
    }, copied)
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    for item in copied:
        item["revision_id"] = saved["id"]
    database.save_test_cases(project_id, copied)
    return {"revision": saved, "test_cases": copied}


@app.post("/api/v1/projects/{project_id}/test-cases/{test_case_id}/duplicate")
def duplicate_test_case(project_id: str, test_case_id: str, request: dict) -> dict:
    """Duplicate a saved case into a compatible collection or a new revision."""
    project = _load_project(project_id, "test_cases", "test_case_revisions")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    original = next((item for item in project.get("test_cases", []) if str(item.get("id")) == test_case_id), None)
    if original is None:
        raise HTTPException(status_code=404, detail="Test case not found")

    clone = copy.deepcopy(original)
    clone["id"] = str(uuid.uuid4())
    clone["source_case_id"] = test_case_id
    clone.pop("case_number", None)
    clone.pop("revision_id", None)
    for field in ("manual_status", "manual_failure_reason", "superseded_by_activity_id", "created_at", "updated_at"):
        clone.pop(field, None)
    # Step IDs scope execution history and mappings; copies need their own IDs.
    for step in clone.get("steps", []) if isinstance(clone.get("steps"), list) else []:
        if isinstance(step, dict):
            step["step_id"] = str(uuid.uuid4())
    original_name = re.sub(r"^[A-Z0-9]{1,6}(?:_TC)?_\d+\s*:\s*", "", str(original.get("name") or "Untitled case"), flags=re.IGNORECASE)
    clone["name"] = original_name + " (Copy)"

    destination_type = str(request.get("destination_type") or "collection")
    if destination_type == "revision":
        revision_id = str(request.get("revision_id") or "")
        if not any(str(item.get("id")) == revision_id for item in project.get("test_case_revisions", [])):
            raise HTTPException(status_code=404, detail="Baseline revision not found")
        result = append_manual_case_to_revision(project_id, revision_id, {
            "test_case": clone,
            "label": str(request.get("release_label") or "").strip() or None,
        })
        return {"revision": result["revision"], "test_case": result["test_cases"][-1]}

    if destination_type != "collection":
        raise HTTPException(status_code=422, detail="Choose a supported duplicate destination.")
    collection_id = str(request.get("collection_id") or "").strip()
    if clone.get("case_kind") == "general":
        collections = database.list_general_case_collections(project_id) or []
        collection = next((item for item in collections if str(item.get("id")) == collection_id), None)
        if collection_id and collection is None:
            raise HTTPException(status_code=404, detail="General test-case collection not found")
        clone["case_collection_id"] = collection_id or GENERAL_CASE_COLLECTION_ID
        clone["case_collection_name"] = collection.get("name") if collection else GENERAL_CASE_COLLECTION_NAME
    else:
        collection = _resolve_test_collection(project_id, collection_id or None)
        if collection:
            clone["test_collection_id"] = collection["id"]
            clone["test_collection_name"] = collection["name"]
        else:
            clone.pop("test_collection_id", None)
            clone.pop("test_collection_name", None)
    _assign_case_numbers(project_id, [clone])
    _validate_editable_test_case(clone)
    if not database.save_test_cases(project_id, [clone]):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"test_case": clone}


# --- Bug tracking ---
# Bugs are ``bug-reports`` workspace records. Each gets a project-wide number
# (BUG-12) when created, and every change of status, assignee, severity,
# priority, or linked cases is appended to its ``history`` together with
# comments. Closing, Won't fix, Duplicate, and Reopened need a note.

BUG_STATUSES = ("Open", "In Progress", "Fixed", "Ready for retest", "Closed", "Reopened", "Won't fix", "Duplicate")
_BUG_STATUS_BY_KEY = {**{item.lower(): item for item in BUG_STATUSES}, "resolved": "Fixed"}
_BUG_STATUSES_NEEDING_NOTE = {"Closed", "Won't fix", "Duplicate", "Reopened"}
_BUG_TEXT_FIELDS = ("title", "description", "steps_to_reproduce", "expected_result", "actual_result", "environment")
_BUG_KEPT_FIELDS = ("number", "history", "reporter", "resolution", "closed_at", "closed_by", "fixed_at",
                    "duplicate_of", "reopen_count", "deleted_cases", "run_id", "run_name", "run_deleted_at")
_BUGS_LOCK = threading.Lock()


def _bug_status(value: object) -> str:
    """Return a known bug status; older ``Resolved`` becomes ``Fixed`` and anything unknown is ``Open``."""
    return _BUG_STATUS_BY_KEY.get(str(value or "").strip().lower(), "Open")


def _normalize_bug(bug: dict) -> dict:
    """Fill the fields every bug view relies on, without changing what is stored elsewhere."""
    item = dict(bug)
    item["status"] = _bug_status(item.get("status"))
    item["severity"] = item.get("severity") if item.get("severity") in _SEVERITY_ORDER else "Major"
    item["priority"] = item.get("priority") if item.get("priority") in {"Critical", "High", "Medium", "Low"} else "Medium"
    item["assignee"] = str(item.get("assignee") or "")
    item["case_ids"] = list(dict.fromkeys(str(value) for value in item.get("case_ids") or []))
    item["history"] = [entry for entry in item.get("history") or [] if isinstance(entry, dict)]
    number = item.get("number")
    item["number"] = int(number) if isinstance(number, int) or str(number or "").isdigit() else None
    item["key"] = f"BUG-{item['number']}" if item["number"] else ""
    return item


def _next_bug_number(bugs: list[dict]) -> int:
    """Return one more than the highest bug number in the project."""
    numbers = [int(item["number"]) for item in bugs if str(item.get("number") or "").isdigit()]
    return max(numbers, default=0) + 1


def _history_entry(kind: str, actor: str, **fields) -> dict:
    """Return one history entry stamped with who and when."""
    return {"id": str(uuid.uuid4()), "type": kind, "by": actor, "at": _execution_timestamp(), **fields}


def _save_bug(project_id: str, bug: dict) -> dict:
    """Persist a bug and return it normalized.

    Raises:
        HTTPException: 404 for an unknown project.
    """
    stored = {key: value for key, value in bug.items() if key != "key"}
    saved = database.save_workspace_record(project_id, "bug-reports", stored)
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return _normalize_bug(saved)


def _create_bug_record(project_id: str, payload: dict, actor: str) -> dict:
    """Number, stamp, and save a new bug. Call with ``_BUGS_LOCK`` held so numbers stay unique."""
    bugs = database.list_workspace_records(project_id, "bug-reports")
    if bugs is None:
        raise HTTPException(status_code=404, detail="Project not found")
    bug = _normalize_bug({**payload, "number": _next_bug_number(bugs)})
    bug.update({"status": "Open", "reporter": actor or str(payload.get("reporter") or "")})
    bug["history"] = [_history_entry("created", actor, to="Open",
                                     note=f"Found in run \"{payload.get('run_name')}\"" if payload.get("run_id") else "")]
    return _save_bug(project_id, bug)


def _list_bugs(project_id: str) -> list[dict]:
    """Return the project's bugs newest first, numbering any saved before numbers existed.

    Older bugs get numbers once, in the order they were created, and keep them.

    Raises:
        HTTPException: 404 for an unknown project.
    """
    with _BUGS_LOCK:
        bugs = database.list_workspace_records(project_id, "bug-reports")
        if bugs is None:
            raise HTTPException(status_code=404, detail="Project not found")
        unnumbered = sorted((item for item in bugs if not str(item.get("number") or "").isdigit()),
                            key=lambda item: (str(item.get("created_at") or ""), str(item.get("id"))))
        if unnumbered:
            next_number = _next_bug_number(bugs)
            numbered = {}
            for offset, bug in enumerate(unnumbered):
                saved = database.save_workspace_record(project_id, "bug-reports", {**bug, "number": next_number + offset})
                numbered[str(bug.get("id"))] = saved or bug
            bugs = [numbered.get(str(item.get("id")), item) for item in bugs]
    return sorted((_normalize_bug(item) for item in bugs), key=lambda item: item["number"] or 0, reverse=True)


def _load_bug(project_id: str, bug_id: str) -> dict:
    """Return one stored bug.

    Raises:
        HTTPException: 404 for an unknown project or bug.
    """
    bug = _get_workspace_record(project_id, "bug-reports", bug_id)
    if bug is not None:
        return bug
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    raise HTTPException(status_code=404, detail="Bug not found")


@app.get("/api/v1/projects/{project_id}/members")
def list_project_members_for_assignment(project_id: str) -> list[dict]:
    """List the project's members by username and role, for assigning bugs."""
    members = database.list_project_members(project_id)
    if members is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return [{"username": str(item.get("username") or ""), "role": str(item.get("role") or "")}
            for item in members if item.get("username")]


@app.get("/api/v1/projects/{project_id}/bugs")
def list_project_bugs(project_id: str) -> list[dict]:
    """List bugs newest first, with number, status, assignee, linked cases, and history."""
    return _list_bugs(project_id)


@app.post("/api/v1/projects/{project_id}/bugs")
def create_project_bug(project_id: str, request: BugCreateRequest, http_request: Request = None) -> dict:
    """Report a bug. It starts Open with the next project-wide number."""
    payload = request.model_dump()
    payload.update({key: payload[key].strip() for key in _BUG_TEXT_FIELDS})
    payload["case_ids"] = list(dict.fromkeys(str(item) for item in request.case_ids))
    if not request.run_id:
        payload.pop("run_id", None)
        payload.pop("run_name", None)
    with _BUGS_LOCK:
        return _create_bug_record(project_id, payload, _request_username(http_request))


@app.patch("/api/v1/projects/{project_id}/bugs/{bug_id}")
def update_project_bug(project_id: str, bug_id: str, request: BugUpdateRequest, http_request: Request = None) -> dict:
    """Change a bug's details, links, assignee, severity, priority, or status, keeping each change in its history.

    Raises:
        HTTPException: 404 for an unknown project or bug; 422 when a status
        that needs a note has none, or ``duplicate_of`` is not another bug.
    """
    actor = _request_username(http_request)
    note = request.note.strip()
    with _BUGS_LOCK:
        bug = _normalize_bug(_load_bug(project_id, bug_id))
        entries: list[dict] = []
        edited = [field for field in _BUG_TEXT_FIELDS
                  if getattr(request, field) is not None and getattr(request, field).strip() != str(bug.get(field) or "")]
        for field in edited:
            bug[field] = getattr(request, field).strip()
        if edited:
            entries.append(_history_entry("edit", actor, fields=edited))
        for field in ("severity", "priority", "assignee"):
            value = getattr(request, field)
            if value is not None and value.strip() != bug[field]:
                entries.append(_history_entry("change", actor, field=field, **{"from": bug[field], "to": value.strip()}))
                bug[field] = value.strip()
        if request.case_ids is not None:
            wanted = list(dict.fromkeys(str(item) for item in request.case_ids))
            added = [item for item in wanted if item not in bug["case_ids"]]
            removed = [item for item in bug["case_ids"] if item not in wanted]
            if added or removed:
                entries.append(_history_entry("links", actor, added=len(added), removed=len(removed)))
                bug["case_ids"] = wanted
        if request.status is not None and request.status != bug["status"]:
            target = request.status
            if target in _BUG_STATUSES_NEEDING_NOTE and not note:
                raise HTTPException(status_code=422, detail=(
                    "Say why the bug is reopened." if target == "Reopened" else f"Add a resolution note for {target}."))
            if target == "Duplicate":
                if not request.duplicate_of or request.duplicate_of == bug_id:
                    raise HTTPException(status_code=422, detail="Choose the bug this one duplicates.")
                original = _normalize_bug(_load_bug(project_id, request.duplicate_of))
                bug["duplicate_of"] = {"id": original["id"], "key": original["key"], "title": original.get("title", "")}
            now = _execution_timestamp()
            if target.lower() in _CLOSED_BUG_STATUSES:
                bug.update({"resolution": note, "closed_at": now, "closed_by": actor})
            elif target == "Reopened":
                bug.update({"resolution": "", "closed_at": None, "closed_by": "", "duplicate_of": None,
                            "reopen_count": int(bug.get("reopen_count") or 0) + 1})
            if target == "Fixed":
                bug["fixed_at"] = now
            entries.append(_history_entry("status", actor, note=note, **{"from": bug["status"], "to": target}))
            bug["status"] = target
        elif note:
            entries.append(_history_entry("comment", actor, text=note))
        if not entries:
            return bug
        bug["history"] = [*bug["history"], *entries]
        return _save_bug(project_id, bug)


@app.post("/api/v1/projects/{project_id}/bugs/{bug_id}/comments")
def comment_on_project_bug(project_id: str, bug_id: str, request: BugCommentRequest, http_request: Request = None) -> dict:
    """Add a comment to a bug's history."""
    with _BUGS_LOCK:
        bug = _normalize_bug(_load_bug(project_id, bug_id))
        bug["history"] = [*bug["history"], _history_entry("comment", _request_username(http_request), text=request.text.strip())]
        return _save_bug(project_id, bug)


# --- Release Sign-off documents ---
# One set of release details drives three plain-text documents: the UAT report
# (with a hand-filled sign-off block), the sign-off mail, and the release mail.
# Drafts of all three are stored as ``qa-release-mails`` records with a ``kind``;
# records saved before kinds existed are release mails.

RELEASE_DOC_KINDS = ("uat_report", "signoff_mail", "release_mail")
SIGNOFF_PURPOSES = ("request", "confirm")
SIGNOFF_DECISIONS = ("Pending", "Approved", "Approved with conditions", "Rejected")

_RELEASE_TEXT_FIELDS = (
    "project_name", "release_name", "uat_start", "uat_end", "environment",
    "in_scope", "out_of_scope", "test_strategy", "automated_coverage",
    "known_issues", "open_defects", "overall_summary", "platforms_covered", "validated_areas",
    "clarifications", "scenarios_executed", "passed", "failed", "manual", "not_run", "pass_rate",
    "requirements_coverage", "test_scenarios", "release_recommendation", "signoff_due",
    "test_case_documentation_link", "regression_cases_link", "work_ticket_link",
)

_RELEASE_SHARED_RULES = (
    "Use ordinary text, numbering, and hyphen bullets only; do not use Markdown bold, headings, tables, HTML, "
    "or code fences so the result pastes cleanly into Gmail. Preserve the user's supplied ordering and wording "
    "where practical. Include every supplied known issue, open defect, and clarification without softening or "
    "omitting it. Use only facts from the input; never invent a passed result, zero blockers, percentage, count, "
    "approval, sign-off decision, deployment readiness, date, name, or platform. For missing values, leave a clear "
    "editable placeholder such as [Add test count] or [Add release recommendation]. Do not invent endpoint details."
)

_RELEASE_STRUCTURES = {
    "release_mail": (
        "Write a professional QA release email that follows this exact plain-text structure and order:\n"
        "Hi Team,\n\n"
        "Testing of [project] has been completed across [platforms], aligning with the defined requirements.\n\n"
        "[overall result summary]\n\n"
        "In Scope:\n[numbered scope and endpoint list]\n"
        "Out of Scope:\n[numbered exclusions]\n"
        "The following areas have been validated:\n[grouped platform headings and nested hyphen bullets]\n"
        "Known issues and limitations:\n[hyphen bullets]\n"
        "The following items require further confirmation/clarification:\n[hyphen bullets]\n"
        "Total Test Scenarios Executed: [value]\n"
        "Requirements Coverage: [value]\n"
        "Platforms Covered: [value]\n"
        "Test Scenarios: [value]\n"
        "Test Cases: [label and exact documentation URL]\n"
        "Regression Suite: [label and exact URL]\n"
        "Work Ticket: [label and exact URL]\n\n"
        "[release recommendation]\n\n"
        "Keep the greeting, section headings, hierarchy, and metrics as shown. Group validation details by the "
        "supplied platform/service names."
    ),
    "uat_report": (
        "Write a User Acceptance Testing (UAT) report in this exact plain-text structure and order:\n"
        "UAT Report: [project] [release name]\n\n"
        "1. Release details\n- Project, release, UAT window (start to end), environment\n"
        "2. Summary\n[overall result summary in two to four sentences]\n"
        "3. Scope\nIn scope: [numbered list]\nOut of scope: [numbered list]\nTest strategy: [text]\n"
        "4. Execution summary\n- Scenarios executed, passed, failed, manual checks, not run, pass rate\n"
        "- Automated coverage, platforms covered, validated areas grouped by platform\n"
        "5. Defects\n[open defects as hyphen bullets, grouped by severity as supplied]\n"
        "6. Requirements coverage\n[value]\n"
        "7. Known issues and risks\n[hyphen bullets]\n"
        "8. Open clarifications\n[hyphen bullets]\n"
        "9. Recommendation\n[release recommendation]\n"
        "10. Sign-off\nOne block per approver, in the supplied order:\n"
        "Name: [name]\nRole: [role]\nDecision: [decision exactly as supplied]\nDate: [date, or ____ when empty]\n"
        "Comments: [comments, or None]\n"
        "Write Decision: Pending and Date: ____ for any approver without a decision. If no approvers are supplied, "
        "write one block with [Add approver] placeholders.\n"
        "11. References\nTest cases, regression suite, and work ticket with their exact URLs.\n\n"
        "Keep the numbered section headings exactly as shown."
    ),
    "signoff_mail:request": (
        "Write an email asking the listed approvers to sign off the UAT for this release, in this plain-text order:\n"
        "Hi [approver first names],\n\n"
        "One sentence stating that UAT of [project] [release name] is complete in [environment] and is ready for "
        "sign-off.\n\n"
        "Results: scenarios executed, passed, failed, not run, pass rate, requirements coverage.\n"
        "Open defects and known issues: hyphen bullets, or 'None reported' only if the input says so.\n"
        "Items needing clarification: hyphen bullets.\n"
        "Approvers: one line per approver with name and role.\n\n"
        "Ask each approver to reply with Approved, Approved with conditions (stating the conditions), or Rejected "
        "(stating the reason) by the sign-off due date. Link the test case documentation and work ticket.\n\n"
        "Thanks,\n[Add sender name]"
    ),
    "signoff_mail:confirm": (
        "Write an email recording the UAT sign-off outcome for this release, in this plain-text order:\n"
        "Hi Team,\n\n"
        "One sentence giving the overall sign-off state, derived strictly from the approvers' recorded decisions: "
        "signed off only when every approver is Approved or Approved with conditions; otherwise state which approvers "
        "rejected or are still pending.\n\n"
        "Sign-off record: one line per approver with name, role, decision exactly as supplied, date, and comments.\n"
        "Conditions to meet before release: every condition from Approved with conditions decisions, as hyphen "
        "bullets.\n"
        "Known issues accepted for this release: hyphen bullets.\n"
        "Next steps: the release recommendation as supplied.\n\n"
        "Never describe a Rejected or Pending approver as having signed off.\n\n"
        "Thanks,\n[Add sender name]"
    ),
}


def _clean_approvers(raw: object) -> list[dict]:
    """Normalise approver rows from a request body.

    Args:
        raw (object): The ``approvers`` value sent by the client.

    Returns:
        list[dict]: Rows with string name, role, decision, date, and comments.
        Rows without a name are dropped; unknown decisions become Pending.
    """
    if not isinstance(raw, list):
        return []
    rows = []
    for item in raw:
        if not isinstance(item, dict) or not str(item.get("name") or "").strip():
            continue
        decision = str(item.get("decision") or "Pending").strip()
        rows.append({
            "name": str(item.get("name") or "").strip(),
            "role": str(item.get("role") or "").strip(),
            "decision": decision if decision in SIGNOFF_DECISIONS else "Pending",
            "date": str(item.get("date") or "").strip(),
            "comments": str(item.get("comments") or "").strip(),
        })
    return rows


def _release_doc_messages(kind: str, purpose: str, context: dict) -> list[dict]:
    """Build the chat messages that draft one release document.

    Args:
        kind (str): One of ``RELEASE_DOC_KINDS``.
        purpose (str): ``request`` or ``confirm``; used for sign-off mails only.
        context (dict): Cleaned release details, including ``approvers``.

    Returns:
        list[dict]: A system message with the document structure and shared
        rules, and a user message carrying the details as JSON.
    """
    key = kind + ":" + purpose if kind == "signoff_mail" else kind
    return [
        {"role": "system", "content": _RELEASE_STRUCTURES[key] + "\n\n" + _RELEASE_SHARED_RULES},
        {"role": "user", "content": json.dumps(context, ensure_ascii=False)},
    ]


@app.post("/api/v1/projects/{project_id}/release-documents/generate")
def generate_release_document(project_id: str, request: dict) -> dict:
    """Draft a UAT report, sign-off mail, or release mail from shared release details.

    Args:
        project_id (str): Project that owns the release.
        request (dict): ``kind``, optional ``signoff_purpose``, the release
            detail fields, and ``approvers``.

    Returns:
        dict: The cleaned details, ``kind``, ``signoff_purpose``, drafted
        ``content``, ``prompt_messages``, and ``provider_metadata``.

    Raises:
        HTTPException: 404 for an unknown project, 422 for an unknown kind or
        purpose or missing required inputs, 502 when no provider can draft it.
    """
    project = _load_project(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    kind = str(request.get("kind") or "release_mail")
    if kind not in RELEASE_DOC_KINDS:
        raise HTTPException(status_code=422, detail="kind must be uat_report, signoff_mail, or release_mail")
    purpose = str(request.get("signoff_purpose") or "request") if kind == "signoff_mail" else ""
    if kind == "signoff_mail" and purpose not in SIGNOFF_PURPOSES:
        raise HTTPException(status_code=422, detail="signoff_purpose must be request or confirm")
    context: dict = {key: str(request.get(key) or "").strip() for key in _RELEASE_TEXT_FIELDS}
    context["approvers"] = _clean_approvers(request.get("approvers"))
    if not context["project_name"]:
        context["project_name"] = project.get("name", "")
    if kind == "signoff_mail":
        if not context["approvers"]:
            raise HTTPException(status_code=422, detail="Add at least one approver before drafting a sign-off mail")
    elif not context["in_scope"] and not context["test_strategy"]:
        raise HTTPException(status_code=422, detail="Add in-scope details or a test strategy before drafting")
    messages = _release_doc_messages(kind, purpose, context)
    try:
        result = openrouter_chat(messages, return_details=True)
    except Exception as exc:
        logger.exception("Release document draft failed for project=%s kind=%s", project_id, kind)
        raise HTTPException(status_code=502, detail="Could not draft the document") from exc
    return {
        **context,
        "kind": kind,
        "signoff_purpose": purpose,
        "content": result.get("content", "") if isinstance(result, dict) else str(result or ""),
        "prompt_messages": messages,
        "provider_metadata": result.get("provider_metadata", {}) if isinstance(result, dict) else {},
    }


@app.post("/api/v1/projects/{project_id}/qa-release-mails/generate")
def generate_qa_release_mail(project_id: str, request: dict) -> dict:
    """Draft a QA release email; kept so existing clients keep working.

    Args:
        project_id (str): Project that owns the release.
        request (dict): Release detail fields.

    Returns:
        dict: Same shape as ``generate_release_document`` with ``kind`` set to
        ``release_mail``.
    """
    return generate_release_document(project_id, {**request, "kind": "release_mail", "signoff_purpose": ""})


# Bugs that no longer need work. Fixed and Ready for retest stay open until a tester closes them.
_CLOSED_BUG_STATUSES = {"closed", "won't fix", "duplicate"}
_SEVERITY_ORDER = ("Blocker", "Critical", "Major", "Minor")


@app.get("/api/v1/projects/{project_id}/release-documents/prefill")
def prefill_release_details(
    project_id: str,
    run_id: str | None = Query(default=None),
    plan_id: str | None = Query(default=None),
) -> dict:
    """Compute release detail values from saved project data, without an LLM.

    Args:
        project_id (str): Project to read.
        run_id (str | None): Test run whose outcomes give execution counts.
        plan_id (str | None): Test Plan that scopes requirements coverage and
            supplies scope text.

    Returns:
        dict: ``fields`` (release detail values as strings; empty when there is
        no data) and ``source`` (the run and plan names used).

    Raises:
        HTTPException: 404 for an unknown project, run, or plan; 422 when
        neither a run nor a plan is given.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    if not run_id and not plan_id:
        raise HTTPException(status_code=422, detail="Choose a test run or a Test Plan")
    fields: dict[str, str] = {}
    source: dict[str, str] = {}

    plan = None
    if plan_id:
        plan = _get_workspace_record(project_id, "test-plans", plan_id)
        if plan is None:
            raise HTTPException(status_code=404, detail="Test Plan not found.")
        source["plan"] = str(plan.get("name") or "")
        scope = str(plan.get("name") or "").strip()
        if str(plan.get("description") or "").strip():
            scope += "\n" + str(plan.get("description")).strip()
        fields["in_scope"] = scope

    if run_id:
        run = _load_execution_run(project_id, run_id)
        source["run"] = str(run.get("name") or "")
        # Same numbers as the run page, so the report and the run agree.
        summary = _run_summary(_run_case_rows(run))
        fields.update({
            "scenarios_executed": f"{summary['executed']} of {summary['total']}",
            "passed": str(summary["passed"]),
            "failed": str(summary["failed"]),
            "manual": str(summary["tester_verdicts"]),
            "not_run": str(summary["not_executed"]),
            "pass_rate": f"{summary['pass_rate']:g}%" if summary["pass_rate"] is not None else "",
        })
        hold = run.get("hold") if isinstance(run.get("hold"), dict) else {}
        if hold.get("state") == "paused" or (hold.get("state") == "completed" and summary["not_executed"]):
            what = "paused" if hold.get("state") == "paused" else "completed early"
            why = ": ".join(part for part in (str(hold.get("category") or "").strip(),
                                              str(hold.get("reason") or "").strip()) if part)
            fields["known_issues"] = (
                f"Test run \"{run.get('name') or 'Test run'}\" was {what} on {str(hold.get('at') or '')[:10]} "
                f"with {summary['not_executed']} of {summary['total']} cases not run."
                + (f" Reason: {why}." if why else "")
            )

    requirements = database.list_workspace_records(project_id, "requirements") or []
    if plan is not None and plan.get("requirement_ids"):
        wanted = set(plan.get("requirement_ids") or [])
        requirements = [item for item in requirements if item.get("id") in wanted]
    if requirements:
        plan_cases = set(plan.get("case_ids") or []) if plan is not None else None
        covered = 0
        for item in requirements:
            linked = set(item.get("case_ids") or [])
            if plan_cases is not None:
                linked &= plan_cases
            covered += 1 if linked else 0
        percent = round(covered * 100 / len(requirements))
        fields["requirements_coverage"] = f"{covered} of {len(requirements)} requirements linked to cases ({percent}%)"

    bugs = [
        item for item in database.list_workspace_records(project_id, "bug-reports") or []
        if str(item.get("status") or "Open").lower() not in _CLOSED_BUG_STATUSES
    ]
    if bugs:
        def severity_rank(item: dict) -> int:
            """Order bugs from most to least severe; unknown severities last."""
            value = str(item.get("severity") or "Major")
            return _SEVERITY_ORDER.index(value) if value in _SEVERITY_ORDER else len(_SEVERITY_ORDER)

        fields["open_defects"] = "\n".join(
            f"- [{item.get('severity') or 'Major'}] {item.get('title') or 'Untitled bug'} "
            f"({item.get('status') or 'Open'}, {item.get('priority') or 'Medium'} priority)"
            for item in sorted(bugs, key=severity_rank)
        )
    return {"fields": fields, "source": source}


@app.delete("/api/v1/projects/{project_id}")
def delete_project(project_id: str) -> dict:
    """
    Delete a project and all its data.

    Args:
        project_id (str): The project ID.

    Returns:
        dict: Confirmation message.

    Raises:
        HTTPException: If project not found.
    """
    if not database.delete_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"message": "Project deleted"}


# --- Endpoint Management ---

@app.post("/api/v1/curl/parse")
def parse_curl_endpoint(request: CurlParseRequest) -> dict:
    """
    Parse a raw cURL command into structured request components.

    Args:
        request (CurlParseRequest): Contains the raw cURL string.

    Returns:
        dict: Parsed request components.
    """
    try:
        parsed = parse_curl(request.curl)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Could not parse cURL: {exc}") from exc
    return parsed


@app.get("/api/v1/projects/{project_id}/collections")
def list_collections(project_id: str, include_requests: bool = True) -> list:
    """List collection metadata, optionally including saved request payloads."""
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return database.list_collections(project_id, include_requests=include_requests)


@app.get("/api/v1/projects/{project_id}/endpoints")
def list_project_endpoints(
    project_id: str,
    collection_id: str | None = None,
    limit: int = 5000,
    offset: int = 0,
    search: str | None = None,
    cursor: str | None = None,
) -> dict:
    """List one page of saved endpoint payloads, apart from collection metadata.

    Pass the response's ``next_cursor`` back as ``cursor`` for the next page;
    it is null on the last page. A page holds at most 5000 rows.
    """
    try:
        endpoints = database.list_project_endpoints(
            project_id, collection_id=collection_id, limit=limit, offset=offset,
            search=search, cursor=cursor,
        )
    except InvalidCursorError as error:
        raise HTTPException(status_code=422, detail="Invalid cursor") from error
    if endpoints is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return endpoints


@app.post("/api/v1/projects/{project_id}/collections")
def create_collection(project_id: str, request: dict) -> dict:
    """Create a named request collection in a project."""
    name = str(request.get("name", "")).strip()
    if not name:
        raise HTTPException(status_code=422, detail="Collection name is required")
    if len(name) > 100:
        raise HTTPException(status_code=422, detail="Collection name must be 100 characters or fewer")
    collection = database.create_collection(project_id, name)
    if collection is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return collection


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}")
def update_collection(project_id: str, collection_id: str, request: dict) -> dict:
    """Rename a saved collection."""
    name = str(request.get("name", "")).strip()
    if not name:
        raise HTTPException(status_code=422, detail="Collection name is required")
    collection = database.update_collection(project_id, collection_id, {"name": name})
    if collection is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    return collection


@app.delete("/api/v1/projects/{project_id}/collections/{collection_id}")
def delete_collection(project_id: str, collection_id: str) -> dict:
    """Delete a collection and its requests."""
    if not database.delete_collection(project_id, collection_id):
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"message": "Collection deleted"}


SCRIPT_MAX_CHARS = 100_000
_SCRIPT_KEYS = ("pre_request", "post_response")


def _normalize_scripts(value: object) -> dict:
    """Validate request or collection scripts and keep only the two known keys.

    Scripts are stored as text and run only in the browser sandbox (see
    ``web/public/script-sandbox/runtime.js``); the backend never executes them.

    Args:
        value (object): ``{"pre_request": str, "post_response": str}``; None means no scripts.

    Returns:
        dict: Both keys as strings, empty when unset.

    Raises:
        HTTPException: 422 when the value is not an object, a script is not
        text, or a script is longer than ``SCRIPT_MAX_CHARS``.
    """
    if value is None:
        return {key: "" for key in _SCRIPT_KEYS}
    if not isinstance(value, dict):
        raise HTTPException(status_code=422, detail="scripts must be an object.")
    normalized = {}
    for key in _SCRIPT_KEYS:
        script = value.get(key)
        if script is None:
            script = ""
        if not isinstance(script, str):
            raise HTTPException(status_code=422, detail=f"scripts.{key} must be text.")
        if len(script) > SCRIPT_MAX_CHARS:
            raise HTTPException(
                status_code=422,
                detail=f"scripts.{key} is longer than {SCRIPT_MAX_CHARS:,} characters.",
            )
        normalized[key] = script
    return normalized


def _with_normalized_scripts(request: dict) -> dict:
    """Return a saved-request payload whose ``scripts`` field, if any, is validated."""
    if "scripts" not in request:
        return request
    return {**request, "scripts": _normalize_scripts(request.get("scripts"))}


@app.post("/api/v1/projects/{project_id}/collections/{collection_id}/requests")
def save_collection_request(project_id: str, collection_id: str, request: dict) -> dict:
    """Save or update a request in a collection."""
    request = _with_normalized_scripts(request)
    try:
        saved = database.save_request(project_id, collection_id, request)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if saved is None:
        raise HTTPException(status_code=404, detail="Project or collection not found")
    return saved


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/requests/{request_id}")
def update_collection_request(project_id: str, collection_id: str, request_id: str, request: dict) -> dict:
    """Update a saved request without changing its collection membership."""
    request = _with_normalized_scripts(request)
    collection = database.get_collection(project_id, collection_id)
    if collection is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    saved = database.update_request(project_id, request_id, request)
    if saved is None or saved.get("collection_id") != collection_id:
        raise HTTPException(status_code=404, detail="Request not found")
    return saved


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/generation-eligibility")
def set_collection_generation_eligibility(
    project_id: str, collection_id: str,
    request: CollectionGenerationEligibilityRequest,
) -> dict:
    """Atomically include or exclude all requests in a collection from generation."""
    result = database.set_collection_generation_eligibility(
        project_id, collection_id, request.enabled,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Collection not found in this project.")
    return result


@app.delete("/api/v1/projects/{project_id}/collections/{collection_id}/requests/{request_id}")
def delete_collection_request(project_id: str, collection_id: str, request_id: str) -> dict:
    """Delete a saved request from its collection."""
    collection = database.get_collection(project_id, collection_id)
    if collection is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    request = next((item for item in collection["requests"] if item["id"] == request_id), None)
    if not request or not database.delete_request(project_id, request_id):
        raise HTTPException(status_code=404, detail="Request not found")
    return {"message": "Request deleted"}


@app.get("/api/v1/projects/{project_id}/collections/{collection_id}/export")
def export_collection(project_id: str, collection_id: str) -> dict:
    """Export a saved collection in Postman Collection v2.1 format."""
    collection = database.get_collection(project_id, collection_id)
    if collection is None:
        raise HTTPException(status_code=404, detail="Collection not found")
    return _postman_collection(collection)


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/variables")
def update_collection_variables(project_id: str, collection_id: str, body: dict) -> dict:
    """Replace Postman-style collection variables for one collection."""
    variables = body.get("variables")
    if not isinstance(variables, list):
        raise HTTPException(status_code=422, detail="variables must be a list.")
    updated = database.update_collection_variables(project_id, collection_id, variables)
    if not updated:
        raise HTTPException(status_code=404, detail="Collection not found")
    return updated


_AUTH_FIELDS = ("token", "username", "password", "apiKeyHeader", "apiKey")


def _normalize_auth(auth: object, scope: str) -> dict:
    """Validate an auth object and keep only its known string fields.

    Args:
        auth (object): Raw auth value from a request body.
        scope (str): ``collection`` (none, bearer, basic, apiKey) or ``request``
            (the same modes plus ``inherit``).

    Returns:
        dict: ``{"mode": ...}`` plus any supplied credential fields as strings.

    Raises:
        HTTPException: If the value is not an object or the mode is unsupported.
    """
    if not isinstance(auth, dict):
        raise HTTPException(status_code=422, detail="auth must be an object.")
    modes = {"none", "bearer", "basic", "apiKey"} | ({"inherit"} if scope == "request" else set())
    mode = str(auth.get("mode") or ("inherit" if scope == "request" else "none"))
    if mode not in modes:
        raise HTTPException(status_code=422, detail=f"Unsupported {scope} authentication mode.")
    normalized = {"mode": mode}
    for field in _AUTH_FIELDS:
        if field in auth:
            normalized[field] = str(auth.get(field) or "")
    return normalized


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/auth")
def update_collection_auth(project_id: str, collection_id: str, body: dict) -> dict:
    """Replace the saved parent authentication for one collection."""
    normalized = _normalize_auth(body.get("auth"), "collection")
    updated = database.update_collection_auth(project_id, collection_id, normalized)
    if not updated:
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"id": collection_id, "project_id": project_id, "auth": updated.get("auth", normalized)}


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/scripts")
def update_collection_scripts(project_id: str, collection_id: str, body: dict) -> dict:
    """Replace the pre-request and post-response scripts of one collection.

    They run in the browser before and after every request of the collection,
    ahead of each request's own scripts.
    """
    normalized = _normalize_scripts(body.get("scripts"))
    updated = database.update_collection_scripts(project_id, collection_id, normalized)
    if not updated:
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"id": collection_id, "project_id": project_id, "scripts": updated.get("scripts", normalized)}


@app.get("/api/v1/projects/{project_id}/environments")
def list_project_environments(project_id: str) -> list[dict]:
    """List environments configured for one project."""
    envs = database.list_environments(project_id)
    if envs is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return envs


@app.post("/api/v1/projects/{project_id}/environments", status_code=201)
def create_project_environment(project_id: str, body: dict) -> dict:
    """Create a new environment with variables inside a project."""
    name = str(body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Environment name is required.")
    variables = body.get("variables") if isinstance(body.get("variables"), list) else []
    env = database.create_environment(project_id, name, variables)
    if not env:
        raise HTTPException(status_code=404, detail="Project not found")
    return env


@app.put("/api/v1/projects/{project_id}/environments/{env_id}")
def update_project_environment(project_id: str, env_id: str, body: dict) -> dict:
    """Update an environment's name and/or variables."""
    env = database.update_environment(
        project_id,
        env_id,
        name=body.get("name"),
        variables=body.get("variables") if isinstance(body.get("variables"), list) else None,
    )
    if not env:
        raise HTTPException(status_code=404, detail="Environment not found")
    return env


@app.delete("/api/v1/projects/{project_id}/environments/{env_id}")
def delete_project_environment(project_id: str, env_id: str) -> dict:
    """Delete an environment from a project."""
    if not database.delete_environment(project_id, env_id):
        raise HTTPException(status_code=404, detail="Environment not found")
    return {"deleted": True}


@app.post("/api/v1/projects/{project_id}/environments/{env_id}/activate")
def activate_project_environment(project_id: str, env_id: str) -> dict:
    """Activate one environment (pass 'none' to deactivate all)."""
    target = None if env_id == "none" else env_id
    if not database.activate_environment(project_id, target):
        raise HTTPException(status_code=404, detail="Project or environment not found")
    return {"active_environment_id": target}


@app.post("/api/v1/projects/{project_id}/collections/{collection_id}/folders", status_code=201)
def create_collection_folder(project_id: str, collection_id: str, body: dict) -> dict:
    """Create a folder inside a collection."""
    name = str(body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Folder name is required.")
    folder = database.create_folder(project_id, collection_id, name)
    if not folder:
        raise HTTPException(status_code=404, detail="Collection not found")
    return folder


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/folders/{folder_id}")
def update_collection_folder(project_id: str, collection_id: str, folder_id: str, body: dict) -> dict:
    """Rename a folder inside a collection."""
    name = str(body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=422, detail="Folder name is required.")
    folder = database.update_folder(project_id, collection_id, folder_id, name)
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    return folder


@app.delete("/api/v1/projects/{project_id}/collections/{collection_id}/folders/{folder_id}")
def delete_collection_folder(project_id: str, collection_id: str, folder_id: str) -> dict:
    """Delete a folder and its contained endpoints."""
    if not database.delete_folder(project_id, collection_id, folder_id):
        raise HTTPException(status_code=404, detail="Folder not found")
    return {"deleted": True}


@app.put("/api/v1/projects/{project_id}/collections/{collection_id}/endpoints/{endpoint_id}/move")
def move_collection_endpoint(project_id: str, collection_id: str, endpoint_id: str, body: dict) -> dict:
    """Move an endpoint into a folder or back to the collection root (folder_id=null)."""
    folder_id = body.get("folder_id")
    updated = database.move_endpoint(project_id, collection_id, endpoint_id, folder_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Endpoint not found")
    return updated


@app.get("/api/v1/projects/{project_id}/endpoints/{endpoint_id}/responses")
def list_endpoint_responses(project_id: str, endpoint_id: str) -> list[dict]:
    """List saved responses for a saved endpoint."""
    rows = database.list_endpoint_responses(project_id, endpoint_id)
    if rows is None:
        raise HTTPException(status_code=404, detail="Endpoint not found")
    return rows


@app.post("/api/v1/projects/{project_id}/endpoints/{endpoint_id}/responses", status_code=201)
def save_endpoint_response(project_id: str, endpoint_id: str, body: dict) -> dict:
    """Save an HTTP response example for a saved endpoint."""
    saved = database.save_endpoint_response(project_id, endpoint_id, body)
    if not saved:
        raise HTTPException(status_code=404, detail="Endpoint not found")
    return saved


COLLECTION_RUN_MAX_BYTES = 5 * 1024 * 1024


@app.post("/api/v1/projects/{project_id}/collection-runs", status_code=201)
def create_collection_run(project_id: str, body: CollectionRunCreate, request: Request) -> dict:
    """Keep a finished collection run in the project's run history.

    Only the newest 200 runs of a project are kept. The browser masks
    credentials and trims bodies before sending.

    Raises:
        HTTPException: 404 for an unknown project; 413 when the run is larger than 5 MB.
    """
    data = body.model_dump()
    size = len(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    if size > COLLECTION_RUN_MAX_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"The run is too large to keep ({size // 1024} KB; the limit is {COLLECTION_RUN_MAX_BYTES // 1024} KB).",
        )
    saved = database.save_collection_run(project_id, data, getattr(request.state, "auth_username", None))
    if saved is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return saved


@app.get("/api/v1/projects/{project_id}/collection-runs")
def list_collection_runs(project_id: str, limit: int = 50, cursor: str | None = None) -> dict:
    """List a project's collection runs, newest first, without their results.

    Pass ``next_cursor`` back as ``cursor`` for the next page; it is null on the last page.
    """
    try:
        page = database.list_collection_runs(project_id, limit=limit, cursor=cursor)
    except InvalidCursorError as error:
        raise HTTPException(status_code=422, detail="Invalid cursor") from error
    if page is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return page


@app.get("/api/v1/projects/{project_id}/collection-runs/{run_id}")
def get_collection_run(project_id: str, run_id: str) -> dict:
    """Return one collection run with its settings and per-request results."""
    run = database.get_collection_run(project_id, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return run


@app.delete("/api/v1/projects/{project_id}/collection-runs/{run_id}")
def delete_collection_run(project_id: str, run_id: str) -> dict:
    """Delete one collection run from the history."""
    if not database.delete_collection_run(project_id, run_id):
        raise HTTPException(status_code=404, detail="Run not found")
    return {"deleted": True}


@app.delete("/api/v1/projects/{project_id}/endpoints/{endpoint_id}/responses/{response_id}")
def delete_endpoint_response(project_id: str, endpoint_id: str, response_id: str) -> dict:
    """Delete one saved response for an endpoint."""
    if not database.delete_endpoint_response(project_id, endpoint_id, response_id):
        raise HTTPException(status_code=404, detail="Saved response not found")
    return {"deleted": True}


@app.post("/api/v1/contracts/preview")
def preview_contract(request: ContractPreviewRequest) -> dict:
    """Parse a contract or prose document and return every endpoint for review.

    Args:
        request (ContractPreviewRequest): Source content/URL and parser options.

    Returns:
        dict: Endpoint previews, source metadata, dependencies, and candidates.

    Raises:
        HTTPException: If source fetching, parsing, or LLM extraction fails.
    """
    content = request.content
    content_type = ""
    if request.source_type == "url":
        try:
            content, content_type = fetch_public_document(request.content)
        except (ValueError, requests.RequestException) as exc:
            raise HTTPException(status_code=422, detail=f"Could not fetch documentation: {exc}") from exc
    if len(content.encode("utf-8")) > 5_000_000:
        raise HTTPException(status_code=413, detail="Contract content exceeds the 5 MB import limit.")
    try:
        source_name = request.source_name or (request.content if request.source_type == "url" else "")
        result = parse_contract_document(
            content=content,
            source_name=source_name,
            format_hint=request.format_hint,
            base_url=request.base_url,
            source_id=request.source_id,
            is_html="text/html" in content_type.lower(),
        )
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"Could not parse API documentation: {exc}") from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=f"Could not extract endpoints with the configured LLM: {exc}") from exc
    if not result["endpoints"]:
        raise HTTPException(status_code=422, detail="The source did not contain any API endpoints.")
    return result


@app.post("/api/v1/projects/{project_id}/contracts/import")
def import_contract_requests(project_id: str, request: ContractImportRequest) -> dict:
    """Persist reviewed endpoints and return their dependency candidates.

    Args:
        project_id (str): Project receiving the imported requests.
        request (ContractImportRequest): Destination collection and reviewed endpoints.

    Returns:
        dict: Imported requests, dependency evidence, and candidate paths.

    Raises:
        HTTPException: If the project/collection is missing or data is invalid.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    imported_variables = [
        {
            "key": str(row.get("key") or "").strip(),
            "value": "" if row.get("value") is None else str(row.get("value")),
            "enabled": bool(row.get("enabled", True)),
            **({"description": str(row["description"])} if row.get("description") else {}),
        }
        for row in request.variables
        if isinstance(row, dict) and str(row.get("key") or "").strip()
    ]
    collection_auth = _normalize_auth(request.collection_auth, "collection") if request.collection_auth else None
    if collection_auth and collection_auth["mode"] == "none":
        collection_auth = None
    collection_scripts = _normalize_scripts(request.collection_scripts) if request.collection_scripts else None
    # Existing collection and active environment values win over imported ones,
    # matching what the collection will resolve to after the import.
    variables = {
        **{row["key"]: row["value"] for row in imported_variables if row["enabled"]},
        **_resolve_project_variables(project_id, request.collection_id),
    }
    endpoints = []
    for raw_endpoint in request.endpoints:
        endpoint = dict(raw_endpoint)
        endpoint.pop("_base_url_required", None)
        url = str(endpoint.get("url", ""))
        method = str(endpoint.get("method", "GET")).upper()
        resolved_url = str(interpolate_value(url, variables))
        if not resolved_url.startswith(("http://", "https://")):
            lead = re.match(r"^\{\{([^{}]+)\}\}", resolved_url)
            hint = f"Set a value for {{{{{lead.group(1).strip()}}}}} or an API base URL." if lead else "Set an API base URL and preview again."
            raise HTTPException(
                status_code=422,
                detail=f"Endpoint {endpoint.get('name', '')!r} needs an absolute URL once variables are filled in. {hint}",
            )
        if "auth" in endpoint:
            endpoint["auth"] = _normalize_auth(endpoint.get("auth"), "request")
        if "scripts" in endpoint:
            endpoint["scripts"] = _normalize_scripts(endpoint.get("scripts"))
        if method not in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"}:
            raise HTTPException(status_code=422, detail=f"Unsupported HTTP method: {method}")
        endpoint["method"] = method
        if method in {"GET", "DELETE"}:
            endpoint["body"] = None
            endpoint["include_body"] = False
            contract = endpoint.get("contract")
            if isinstance(contract, dict):
                contract["request_fields"] = [
                    field for field in contract.get("request_fields", [])
                    if not str(field.get("target", "")).startswith("request.body.")
                ]
        endpoints.append(endpoint)
    if not endpoints:
        raise HTTPException(status_code=422, detail="Select at least one endpoint to import.")
    extras = {}
    if imported_variables:
        extras["variables"] = imported_variables
    if collection_auth:
        extras["collection_auth"] = collection_auth
    if collection_scripts and any(collection_scripts.values()):
        extras["collection_scripts"] = collection_scripts
    try:
        stored = database.import_requests(project_id, request.collection_id, endpoints, **extras)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if stored is None:
        raise HTTPException(status_code=404, detail="Destination collection not found")
    summary = {
        "folders_created": 0, "folders_reused": 0,
        "variables_added": [], "variables_kept": [], "auth_applied": False,
        "scripts_applied": False,
    }
    if isinstance(stored, dict):
        saved = list(stored.get("imported") or [])
        summary.update({key: stored[key] for key in summary if key in stored})
    else:
        saved = list(stored)
    project = _load_project(project_id, "endpoints")
    source_ids = {item.get("contract", {}).get("source_id") for item in saved}
    source_id = next(iter(source_ids)) if len(source_ids) == 1 else None
    graph = build_dependency_graph(project.get("endpoints", []))
    candidates = [item for item in graph["candidate_flows"] if item.get("source_id") == source_id]
    source_endpoint_ids = {item["id"] for item in saved}
    dependencies = [
        item for item in graph["dependencies"]
        if item.get("from") in source_endpoint_ids and item.get("to") in source_endpoint_ids
    ]
    collection = next((c for c in project.get("collections", []) if c.get("id") == request.collection_id), None)
    record_activity = getattr(database, "record_generation_activity", None)
    if callable(record_activity):
        record_activity(project_id, {
            "id": str(uuid.uuid4()),
            "mode": "Collection Import",
            "status": "succeeded",
            "collection_id": request.collection_id,
            "collection_name": collection.get("name") if collection else request.collection_id,
            "source_id": source_id,
            "imported_count": len(saved),
            **summary,
            "endpoints": [{"id": ep.get("id"), "name": ep.get("name"), "method": ep.get("method"), "url": ep.get("url")} for ep in saved],
            "endpoint_snapshot": [{"id": ep.get("id"), "name": ep.get("name"), "method": ep.get("method"), "url": ep.get("url")} for ep in saved],
            "dependencies_count": len(dependencies),
            "candidate_flows_count": len(candidates),
            "generated_case_ids": [],
        })
    return {
        "imported": saved, "source_id": source_id, "dependencies": dependencies,
        "candidate_flows": candidates, **summary,
    }


@app.post("/api/v1/projects/{project_id}/contracts/flow-candidates")
def discover_contract_flows(project_id: str, request: FlowDiscoveryRequest) -> dict:
    """Rebuild graph edges and ranked paths from saved contract metadata.

    Args:
        project_id (str): Project owning the imported contract operations.
        request (FlowDiscoveryRequest): Source ID to analyze.

    Returns:
        dict: Dependency evidence and ranked candidate flows.

    Raises:
        HTTPException: If the project or imported source is missing.
    """
    project = _load_project(project_id, "endpoints")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    endpoints = [
        item for item in project.get("endpoints", [])
        if item.get("contract", {}).get("source_id") == request.source_id
    ]
    if not endpoints:
        raise HTTPException(status_code=404, detail="No imported contract endpoints found for this source.")
    graph = build_dependency_graph(endpoints)
    return {"source_id": request.source_id, **graph}


@app.post("/api/v1/projects/{project_id}/contracts/generate-flows")
def generate_contract_flows(project_id: str, request: DiscoveredFlowGenerateRequest) -> dict:
    """Generate flow cases from selected dependency paths and persist them.

    Args:
        project_id (str): Project where generated cases are stored.
        request (DiscoveredFlowGenerateRequest): Selected candidates and business context.

    Returns:
        list: Validated, persisted flow test cases.

    Raises:
        HTTPException: If candidates are invalid or LLM output cannot form valid flows.
    """
    project = _load_project(project_id, "endpoints", "test_cases")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    brief_context = _resolve_project_briefs(
        project_id, getattr(request, "project_brief_scope_ids", []), getattr(request, "project_chat_thread_id", None),
        query=request.business_requirements or "", knowledge_coverage=getattr(request, "knowledge_coverage", "changed"),
    )
    effective_context = _compose_generation_requirements(request.business_requirements, brief_context)
    test_collection = _resolve_test_collection(project_id, getattr(request, "test_collection_id", None))
    endpoints = [
        item for item in project.get("endpoints", [])
        if item.get("contract", {}).get("source_id") == request.source_id
    ]
    if not endpoints:
        raise HTTPException(status_code=404, detail="No imported contract endpoints found for this source.")
    graph = build_dependency_graph(endpoints)
    candidates_by_id = {item["id"]: item for item in graph["candidate_flows"]}
    selected_ids = list(dict.fromkeys(request.candidate_ids))
    if not selected_ids or any(candidate_id not in candidates_by_id for candidate_id in selected_ids):
        raise HTTPException(status_code=422, detail="Choose one or more valid dependency flow candidates.")
    candidates = [candidates_by_id[item] for item in selected_ids]
    trace = {}
    try:
        test_cases = generate_discovered_flow_test_cases(
            endpoints=endpoints,
            candidates=candidates,
            business_requirements=effective_context,
            trace=trace,
        )
    except (ValueError, RuntimeError) as exc:
        _record_generation_activity(
            project_id, "Discovered Flow", endpoints, request.business_requirements,
            trace, "failed", error=str(exc), project_brief_context=brief_context,
            effective_generation_context=effective_context,
        )
        raise HTTPException(status_code=502, detail=f"LLM returned invalid flow data: {exc}") from exc
    if not isinstance(test_cases, list) or not test_cases:
        raise HTTPException(status_code=502, detail="LLM returned no usable flow scenarios.")
    _attach_generation_requirements(
        test_cases, request.business_requirements, brief_context, effective_context,
        project_id=project_id,
    )
    candidates_by_id = {item["id"]: item for item in candidates}
    endpoints_by_id = {item["id"]: _effective_request(item) for item in endpoints}
    for test_case in test_cases:
        if not isinstance(test_case, dict):
            raise HTTPException(status_code=502, detail="LLM flow scenarios must be JSON objects.")
        candidate = candidates_by_id.get(test_case.get("candidate_id"))
        if candidate is None:
            raise HTTPException(status_code=502, detail="LLM flow references an unknown candidate.")
        steps = test_case.get("steps")
        if not isinstance(steps, list) or len(steps) != len(candidate["endpoint_ids"]):
            raise HTTPException(status_code=502, detail="LLM flow steps do not match the selected dependency path.")
        edges = {(edge["from"], edge["to"]): edge for edge in candidate["dependencies"]}
        for index, (step, endpoint_id) in enumerate(zip(steps, candidate["endpoint_ids"]), start=1):
            if not isinstance(step, dict):
                raise HTTPException(status_code=502, detail="LLM flow steps must be JSON objects.")
            if step.get("endpoint_id") != endpoint_id:
                raise HTTPException(status_code=502, detail="LLM flow endpoint order does not match its selected dependency path.")
            step["step_order"] = index
            step["endpoint"] = endpoints_by_id[endpoint_id]
            step.setdefault("assertions", {})
            mappings = step.get("variable_mappings", [])
            if not isinstance(mappings, list) or any(not isinstance(mapping, dict) for mapping in mappings):
                raise HTTPException(status_code=502, detail="LLM variable mappings must be an array of JSON objects.")
            if index > 1:
                producer_id = candidate["endpoint_ids"][index - 2]
                edge = edges[(producer_id, endpoint_id)]
                allowed = {(item["response_field"], item["request_field"]) for item in edge["evidence"]}
                script_evidence = [item for item in edge["evidence"] if item.get("via") == "script"]
                script_targets = {item["request_field"] for item in script_evidence}
                kept = [
                    mapping for mapping in mappings
                    if (mapping.get("from"), mapping.get("to")) in allowed and mapping.get("to") not in script_targets
                ]
                # Script evidence is explicit, so its mappings are always added
                # in their exact form (including any transform).
                producer_name = str(endpoints_by_id[producer_id].get("name") or "")
                kept.extend(script_mapping(item, None, producer_name) for item in script_evidence)
                step["variable_mappings"] = kept
            else:
                step["variable_mappings"] = []
        test_case["is_flow"] = True
        test_case.setdefault("id", str(uuid.uuid4()))
    _drop_unknown_assertion_keys(test_cases)
    _ensure_response_schema_defaults(test_cases)
    _assign_test_collection(test_cases, test_collection)
    _assign_test_case_ids(project_id, test_cases)
    if not database.save_test_cases(project_id, test_cases):
        raise HTTPException(status_code=404, detail="Project not found")
    activity = _record_generation_activity(
        project_id, "Discovered Flow", endpoints, request.business_requirements,
        trace, "succeeded", test_cases=test_cases, project_brief_context=brief_context,
        effective_generation_context=effective_context,
    )
    return {"test_cases": test_cases, "clarification_questions": trace.get("clarification_questions", []), "coverage_summary": trace.get("coverage_summary"), "activity": activity}


def _send_api_request_data(request: ApiRequest, files: dict, http_request: Request | None = None) -> dict:
    """Send one parsed API request, optionally including transient upload bytes.

    Project and collection variables are filled in only for a caller who can
    open that project; they often hold API tokens.
    """
    _require_project_access(http_request, request.project_id, "viewer")
    variables = _resolve_project_variables(request.project_id, request.collection_id)
    resolved = interpolate_request(request.model_dump(), variables)
    url = str(resolved.get("url") or "")
    _validate_outbound_url(url)
    method = str(resolved.get("method") or "GET").upper()
    if method not in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"}:
        raise HTTPException(status_code=400, detail="Unsupported HTTP method.")
    started = time.perf_counter()
    try:
        outbound_headers = resolved.get("headers") or {}
        if resolved.get("body_type") in {"multipart", "urlencoded"}:
            outbound_headers = {key: value for key, value in outbound_headers.items() if str(key).lower() != "content-type"}
        if resolved.get("body_type") == "urlencoded":
            outbound_headers["Content-Type"] = "application/x-www-form-urlencoded"
        response = guarded_request(
            method,
            url,
            headers=outbound_headers,
            params=resolved.get("query_params") or {},
            **http_body_kwargs(resolved, files),
            timeout=request.timeout_seconds,
        )
        body_text, body_truncated = read_body(response)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Request failed: {exc}") from exc
    return {
        "status": response.status_code,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
        "headers": dict(response.headers),
        "body": body_text,
        "body_truncated": body_truncated,
        "url": response.url,
    }


@app.post("/api/v1/http/send")
def send_api_request(request: ApiRequest, http_request: Request = None) -> dict:
    """Send one JSON request through the backend proxy."""
    return _send_api_request_data(request, {}, http_request)


@app.post("/api/v1/http/send/multipart")
async def send_api_request_multipart(http_request: Request) -> dict:
    """Send request metadata and transient file uploads through the proxy."""
    payload, files = await _read_http_payload(http_request)
    return await run_in_threadpool(_send_api_request_data, ApiRequest.model_validate(payload), files, http_request)


def _execute_http_assertions_data(
    request: HttpAssertionExecutionRequest, files: dict, http_request: Request | None = None,
) -> dict:
    """Send a temporary request and evaluate assertions with optional uploads."""
    api_request = request.request
    _require_project_access(http_request, api_request.project_id, "viewer")
    variables = _resolve_project_variables(api_request.project_id, api_request.collection_id)
    resolved = interpolate_request(api_request.model_dump(), variables)
    url = str(resolved.get("url") or "")
    _validate_outbound_url(url)
    method = str(resolved.get("method") or "GET").upper()
    if method not in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"}:
        raise HTTPException(status_code=400, detail="Unsupported HTTP method.")

    started = time.perf_counter()
    try:
        outbound_headers = resolved.get("headers") or {}
        if resolved.get("body_type") in {"multipart", "urlencoded"}:
            outbound_headers = {key: value for key, value in outbound_headers.items() if str(key).lower() != "content-type"}
        if resolved.get("body_type") == "urlencoded":
            outbound_headers["Content-Type"] = "application/x-www-form-urlencoded"
        response = guarded_request(
            method,
            url,
            headers=outbound_headers,
            params=resolved.get("query_params") or {},
            **http_body_kwargs(resolved, files),
            timeout=api_request.timeout_seconds,
        )
        body_text, body_truncated = read_body(response)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Request failed: {exc}") from exc

    assertion_result = evaluate_request_assertions(
        response.status_code, body_text, request.assertions
    )
    return {
        "status": response.status_code,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
        "headers": dict(response.headers),
        "body": body_text,
        "body_truncated": body_truncated,
        "url": response.url,
        "assertion_results": assertion_result["results"],
        "assertions_passed": assertion_result["passed"],
    }


@app.post("/api/v1/http/execute-assertions")
def execute_http_assertions(request: HttpAssertionExecutionRequest, http_request: Request = None) -> dict:
    """Send one JSON request and evaluate supplied assertions."""
    return _execute_http_assertions_data(request, {}, http_request)


@app.post("/api/v1/http/execute-assertions/multipart")
async def execute_http_assertions_multipart(http_request: Request) -> dict:
    """Send request metadata and transient file uploads, then evaluate assertions."""
    payload, files = await _read_http_payload(http_request)
    return await run_in_threadpool(
        _execute_http_assertions_data, HttpAssertionExecutionRequest.model_validate(payload), files, http_request)


@app.post("/api/v1/projects/{project_id}/endpoints")
def add_endpoint(project_id: str, request: dict) -> dict:
    """
    Add an endpoint to a project.

    Args:
        project_id (str): The project ID.
        request (dict): The endpoint data.

    Returns:
        dict: The added endpoint.

    Raises:
        HTTPException: If project not found.
    """
    endpoint = {
        **request,
        "id": request.get("id", str(uuid.uuid4())),
        "include": request.get("include", True),
        "method": request.get("method", "GET"),
        "url": request.get("url", ""),
        "headers": request.get("headers", {}),
        "query_params": request.get("query_params", {}),
        "path_params": request.get("path_params", {}),
        "body": request.get("body"),
    }
    saved = database.add_endpoint(project_id, endpoint)
    if not saved:
        raise HTTPException(status_code=404, detail="Project not found")
    return saved


@app.put("/api/v1/projects/{project_id}/endpoints")
def replace_endpoints(project_id: str, request: dict) -> dict:
    """Replace the project's endpoints with the supplied ordered collection."""
    endpoints = request.get("endpoints", [])
    try:
        if not database.replace_endpoints(project_id, endpoints):
            raise HTTPException(status_code=404, detail="Project not found")
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"message": f"Saved {len(endpoints)} endpoint(s)", "endpoints": endpoints}


@app.put("/api/v1/projects/{project_id}/endpoints/{endpoint_id}")
def update_endpoint(project_id: str, endpoint_id: str, request: dict) -> dict:
    """
    Update an endpoint in a project.

    Args:
        project_id (str): The project ID.
        endpoint_id (str): The endpoint ID.
        request (dict): Fields to update.

    Returns:
        dict: The updated endpoint.

    Raises:
        HTTPException: If project or endpoint not found.
    """
    endpoint = database.update_endpoint(project_id, endpoint_id, request)
    if endpoint is None:
        if not _project_exists(project_id):
            raise HTTPException(status_code=404, detail="Project not found")
        raise HTTPException(status_code=404, detail="Endpoint not found")
    return endpoint


@app.delete("/api/v1/projects/{project_id}/endpoints/{endpoint_id}")
def delete_endpoint(project_id: str, endpoint_id: str) -> dict:
    """
    Delete an endpoint from a project.

    Args:
        project_id (str): The project ID.
        endpoint_id (str): The endpoint ID.

    Returns:
        dict: Confirmation message.

    Raises:
        HTTPException: If project not found.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    database.delete_endpoint(project_id, endpoint_id)
    return {"message": "Endpoint deleted"}


# --- Test Case Management ---

@app.post("/api/v1/test-cases/generate")
def generate_test_cases_endpoint(request: TestCaseGenerateRequest, http_request: Request = None) -> dict:
    """
    Generate test cases for one or more request definitions in one LLM action.

    Args:
        request (TestCaseGenerateRequest): One legacy request or a request batch.

    Returns:
        list: Generated test cases.
    """
    project_id = request.project_id
    _require_project_access(http_request, project_id, "editor")
    if getattr(request, "project_chat_thread_id", None) and not project_id:
        raise HTTPException(status_code=422, detail="A project is required to use project chat context.")
    brief_context = _resolve_project_briefs(
        project_id, getattr(request, "project_brief_scope_ids", []), getattr(request, "project_chat_thread_id", None),
        getattr(request, "project_chat_brief", None),
        query=request.business_requirements or "", knowledge_coverage=getattr(request, "knowledge_coverage", "changed"),
    ) if project_id else {"thread_id": None, "briefs": [], "versions": [], "legacy_brief": ""}
    effective_context = _compose_generation_requirements(request.business_requirements, brief_context)
    if request.mode == "General":
        requirements = (effective_context or "").strip()
        if not requirements:
            raise HTTPException(status_code=422, detail="Add run-specific business requirements or save a project brief.")
        project = _load_project(project_id) if project_id else None
        if project_id and project is None:
            raise HTTPException(status_code=404, detail="Project not found")
        trace = {}
        try:
            test_cases = _generate_or_raise(
                generate_general_test_cases, business_requirements=requirements, trace=trace,
            )
        except HTTPException as exc:
            activity = _record_generation_activity(
                project_id, "General", [], request.business_requirements, trace, "failed", error=str(exc.detail),
                project_chat_context={"thread_id": brief_context.get("thread_id")},
                project_brief_context=brief_context,
                effective_generation_context=effective_context,
            ) if project_id else None
            raise
        _attach_generation_requirements(
            test_cases, request.business_requirements, brief_context, effective_context,
            project_id=project_id,
        )
        collection_id = str(request.case_collection_id or GENERAL_CASE_COLLECTION_ID)
        collection_name = str(request.case_collection_name or "").strip() or GENERAL_CASE_COLLECTION_NAME
        if project_id:
            collection = database.get_or_create_general_case_collection(project_id, collection_name)
            if collection:
                collection_id = collection["id"]
        for case in test_cases:
            case["case_kind"] = "general"
            case["case_collection_id"] = collection_id
            case["case_collection_name"] = collection_name
            case["id"] = str(uuid.uuid4())
            case["manual_steps"] = [str(step) for step in case["manual_steps"]]
        _assign_test_case_ids(project_id, test_cases)
        if project_id and not database.save_test_cases(project_id, test_cases):
            raise HTTPException(status_code=404, detail="Project not found")
        activity = _record_generation_activity(
            project_id, "General", [], request.business_requirements, trace, "succeeded", test_cases=test_cases,
            project_chat_context={"thread_id": brief_context.get("thread_id")},
            project_brief_context=brief_context,
            effective_generation_context=effective_context,
        ) if project_id else None
        return {"test_cases": test_cases, "clarification_questions": trace.get("clarification_questions", []), "coverage_summary": trace.get("coverage_summary"), "activity": activity}

    # Checked before the model call, so a deleted collection costs nothing.
    test_collection = _resolve_test_collection(project_id, getattr(request, "test_collection_id", None))
    supplied_endpoints = request.endpoints or (
        [request.parsed_curl] if request.parsed_curl is not None else []
    )
    if request.endpoint_ids and not project_id:
        raise HTTPException(status_code=422, detail="A project is required to resolve saved endpoint IDs.")
    if request.endpoint_ids and not supplied_endpoints:
        supplied_endpoints = [{} for _ in request.endpoint_ids]
    if not supplied_endpoints:
        raise HTTPException(status_code=400, detail="Provide at least one endpoint to generate tests.")
    if request.endpoints and len(supplied_endpoints) > 1 and any(not item.get("id") for item in supplied_endpoints):
        raise HTTPException(status_code=422, detail="Each endpoint in a batch must include its saved endpoint ID.")

    should_load_project = bool(
        request.project_id or request.source_endpoint_id or request.example_test_case_ids or request.endpoint_ids
        or any(item.get("id") for item in supplied_endpoints)
    )
    project = _load_project(project_id, "endpoints", "test_cases") if project_id and should_load_project else None
    if request.project_id and project is None:
        raise HTTPException(status_code=404, detail="Project not found")

    saved_endpoints_by_id = {
        str(item.get("id")): item
        for item in (project or {}).get("endpoints", []) if item.get("id") is not None
    }
    if request.endpoint_ids:
        if len(set(request.endpoint_ids)) != len(request.endpoint_ids):
            raise HTTPException(status_code=422, detail="Endpoint IDs must be unique.")
        missing_ids = [endpoint_id for endpoint_id in request.endpoint_ids if endpoint_id not in saved_endpoints_by_id]
        if missing_ids:
            raise HTTPException(
                status_code=404,
                detail="Saved endpoint(s) not found in project: " + ", ".join(missing_ids),
            )
        supplied_endpoints = [saved_endpoints_by_id[endpoint_id] for endpoint_id in request.endpoint_ids]

    endpoints = []
    for item in supplied_endpoints:
        source_id = item.get("id") or request.source_endpoint_id
        source_endpoint = saved_endpoints_by_id.get(str(source_id)) if source_id else None
        if source_id and project and source_endpoint is None:
            raise HTTPException(status_code=404, detail=f"Source endpoint {source_id} not found in project")
        endpoint = _effective_request(source_endpoint or item)
        if source_id:
            endpoint["id"] = str(source_id)
        endpoints.append(endpoint)

    examples = _load_generation_examples(project_id, request.example_test_case_ids, project)
    business_requirements = effective_context
    generation_args = {
        "business_requirements": business_requirements,
        "example_test_cases": examples,
    }
    trace = {}
    generation_args["trace"] = trace
    if request.endpoints or request.endpoint_ids:
        generation_args["endpoints"] = endpoints
    else:
        generation_args["parsed_curl"] = endpoints[0]
    try:
        test_cases = _generate_or_raise(generate_test_cases, **generation_args)
    except HTTPException as exc:
        _record_generation_activity(
            project_id, "Single", endpoints, request.business_requirements,
            trace, "failed", error=str(exc.detail),
            project_chat_context={"thread_id": brief_context.get("thread_id")},
            project_brief_context=brief_context,
            effective_generation_context=effective_context,
        )
        raise
    _attach_generation_requirements(
        test_cases, request.business_requirements, brief_context, effective_context,
        project_id=request.project_id,
    )

    endpoints_by_id = {
        str(item["id"]): item for item in endpoints if item.get("id") is not None
    }
    assigned_endpoint_ids = set()
    for tc in test_cases:
        source_id = str(tc.get("source_endpoint_id") or "")
        source_endpoint = endpoints_by_id.get(source_id)
        if source_endpoint is None and len(endpoints) == 1:
            source_endpoint = endpoints[0]
        if source_endpoint is None:
            request_data = tc.get("request") or {}
            matches = [
                item for item in endpoints
                if str(item.get("method", "GET")).upper() == str(request_data.get("method", "GET")).upper()
                and item.get("url") == request_data.get("url")
            ]
            if len(matches) == 1:
                source_endpoint = matches[0]
        if source_endpoint is None:
            raise HTTPException(
                status_code=502,
                detail="LLM cases must identify a selected source_endpoint_id for every endpoint.",
            )
        if source_endpoint.get("id") is not None:
            source_id = str(source_endpoint["id"])
            tc["source_endpoint_id"] = source_id
            tc["source_endpoint_name"] = (
                source_endpoint.get("name") or source_endpoint.get("url") or "Unnamed endpoint"
            )
            assigned_endpoint_ids.add(source_id)
        if not tc.get("id"):
            tc["id"] = str(uuid.uuid4())
        if "assertions" not in tc:
            tc["assertions"] = {
                "status": {"enabled": True, "expected_status": tc.get("expected_status", 200)},
                "body_contains": {"enabled": tc.get("expected_body_contains") is not None, "value": tc.get("expected_body_contains", "") or ""},
                "jsonpath": {"enabled": False, "path": "", "expected_value": ""},
            }
    _drop_unknown_assertion_keys(test_cases)
    _ensure_response_schema_defaults(test_cases)
    expected_endpoint_ids = set(endpoints_by_id)
    if len(expected_endpoint_ids) > 1 and assigned_endpoint_ids != expected_endpoint_ids:
        missing_ids = sorted(expected_endpoint_ids - assigned_endpoint_ids)
        raise HTTPException(
            status_code=502,
            detail=f"LLM did not generate cases for every selected endpoint: {', '.join(missing_ids)}",
        )
    _assign_test_collection(test_cases, test_collection)
    _assign_test_case_ids(project_id, test_cases)
    if not database.save_test_cases(project_id, test_cases):
        raise HTTPException(status_code=404, detail="Project not found")
    activity = _record_generation_activity(
        project_id, "Single", endpoints, request.business_requirements,
        trace, "succeeded", test_cases=test_cases,
        project_chat_context={"thread_id": brief_context.get("thread_id")},
        project_brief_context=brief_context,
        effective_generation_context=effective_context,
    )
    return {"test_cases": test_cases, "clarification_questions": trace.get("clarification_questions", []), "coverage_summary": trace.get("coverage_summary"), "activity": activity}


@app.post("/api/v1/test-cases/generate-flow")
def generate_flow_test_cases_standalone(request: FlowGenerateRequest, http_request: Request = None) -> dict:
    """
    Generate flow test cases without a project (standalone mode).

    Args:
        request (dict): Contains 'endpoints' (list of endpoint dicts) and optional 'business_requirements'.

    Returns:
        list: Generated flow test cases.
    """
    endpoints = [_effective_request(item) for item in request.endpoints]
    project_id = request.project_id
    _require_project_access(http_request, project_id, "editor")
    brief_context = _resolve_project_briefs(
        project_id, getattr(request, "project_brief_scope_ids", []), getattr(request, "project_chat_thread_id", None),
        getattr(request, "project_chat_brief", None),
        query=request.business_requirements or "", knowledge_coverage=getattr(request, "knowledge_coverage", "changed"),
    ) if project_id else {"thread_id": None, "briefs": [], "versions": [], "legacy_brief": ""}
    effective_context = _compose_generation_requirements(request.business_requirements, brief_context)

    if not endpoints:
        raise HTTPException(status_code=400, detail="No endpoints provided")
    examples = _load_generation_examples(project_id, request.example_test_case_ids)

    trace = {}
    try:
        test_cases = _generate_or_raise(
            generate_flow_test_cases,
            endpoints=endpoints,
            business_requirements=effective_context,
            example_test_cases=examples,
            trace=trace,
        )
    except HTTPException as exc:
        _record_generation_activity(
            project_id, "Flow", endpoints, request.business_requirements, trace,
            "failed", error=str(exc.detail),
            project_chat_context={"thread_id": brief_context.get("thread_id")},
            project_brief_context=brief_context,
            effective_generation_context=effective_context,
        )
        raise
    _attach_generation_requirements(
        test_cases, request.business_requirements, brief_context, effective_context,
        project_id=project_id,
    )
    for tc in test_cases:
        if not tc.get("id"):
            tc["id"] = str(uuid.uuid4())
        tc["is_flow"] = True
        if "assertions" not in tc:
            tc["assertions"] = {
                "status": {"enabled": True, "expected_status": tc.get("expected_status", 200)},
                "body_contains": {"enabled": tc.get("expected_body_contains") is not None, "value": tc.get("expected_body_contains", "") or ""},
                "jsonpath": {"enabled": False, "path": "", "expected_value": ""},
            }
    _ensure_response_schema_defaults(test_cases)
    _assign_test_case_ids(project_id, test_cases)
    if not database.save_test_cases(project_id, test_cases):
        raise HTTPException(status_code=404, detail="Project not found")
    activity = _record_generation_activity(
        project_id, "Flow", endpoints, request.business_requirements, trace,
        "succeeded", test_cases=test_cases,
        project_chat_context={"thread_id": brief_context.get("thread_id")},
        project_brief_context=brief_context,
        effective_generation_context=effective_context,
    )
    return {"test_cases": test_cases, "clarification_questions": trace.get("clarification_questions", []), "coverage_summary": trace.get("coverage_summary"), "activity": activity}


@app.post("/api/v1/projects/{project_id}/test-cases/generate-flow")
def generate_flow_test_cases_project(project_id: str, request: FlowGenerateRequest) -> dict:
    """
    Generate flow test cases for a project (sequence of endpoints).

    Args:
        project_id (str): The project ID.
        request (dict): Contains endpoint_ids (ordered list), endpoints (full data), and optional business_requirements.

    Returns:
        list: Generated flow test cases.

    Raises:
        HTTPException: If project not found.
    """
    project = _load_project(project_id, "endpoints", "test_cases")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    brief_context = _resolve_project_briefs(
        project_id, getattr(request, "project_brief_scope_ids", []), getattr(request, "project_chat_thread_id", None),
        getattr(request, "project_chat_brief", None),
        query=request.business_requirements or "", knowledge_coverage=getattr(request, "knowledge_coverage", "changed"),
    )
    effective_context = _compose_generation_requirements(request.business_requirements, brief_context)
    examples = _load_generation_examples(project_id, request.example_test_case_ids, project)
    test_collection = _resolve_test_collection(project_id, getattr(request, "test_collection_id", None))
    endpoint_ids = request.endpoint_ids
    if endpoint_ids:
        if len(set(endpoint_ids)) != len(endpoint_ids):
            raise HTTPException(status_code=422, detail="Endpoint IDs must be unique.")
        endpoints_by_id = {
            str(endpoint.get("id")): endpoint
            for endpoint in project.get("endpoints", [])
            if endpoint.get("id") is not None
        }
        missing_ids = [endpoint_id for endpoint_id in endpoint_ids if endpoint_id not in endpoints_by_id]
        if missing_ids:
            raise HTTPException(
                status_code=404,
                detail="Saved endpoint(s) not found in project: " + ", ".join(missing_ids),
            )
        saved_ordered = [endpoints_by_id[endpoint_id] for endpoint_id in endpoint_ids]
        ordered = [_effective_request(item) for item in saved_ordered]
    else:
        # Compatibility with older clients that submit endpoint definitions.
        saved_ordered = []
        ordered = [_effective_request(item) for item in request.endpoints]

    if not ordered:
        raise HTTPException(status_code=400, detail="No valid endpoints found. Please add and save endpoints to the project first, or select at least one endpoint.")

    trace = {}
    try:
        test_cases = _generate_or_raise(
            generate_flow_test_cases,
            endpoints=ordered,
            business_requirements=effective_context,
            example_test_cases=examples,
            trace=trace,
        )
    except HTTPException as exc:
        _record_generation_activity(
            project_id, "Flow", ordered, request.business_requirements, trace,
            "failed", error=str(exc.detail),
            project_chat_context={"thread_id": brief_context.get("thread_id")},
            project_brief_context=brief_context,
            effective_generation_context=effective_context,
        )
        raise
    _attach_generation_requirements(
        test_cases, request.business_requirements, brief_context, effective_context,
        project_id=project_id,
    )
    for tc in test_cases:
        if not tc.get("id"):
            tc["id"] = str(uuid.uuid4())
        tc["is_flow"] = True
        if "assertions" not in tc:
            tc["assertions"] = {
                "status": {"enabled": True, "expected_status": tc.get("expected_status", 200)},
                "body_contains": {"enabled": tc.get("expected_body_contains") is not None, "value": tc.get("expected_body_contains", "") or ""},
                "jsonpath": {"enabled": False, "path": "", "expected_value": ""},
            }
    if saved_ordered:
        # Mappings a saved post-response script implies are added in code, so
        # they do not depend on the model noticing them.
        apply_script_mappings(
            test_cases, script_dependencies(saved_ordered),
            {str(item.get("id")): str(item.get("name") or "") for item in saved_ordered},
        )
    _drop_unknown_assertion_keys(test_cases)
    _ensure_response_schema_defaults(test_cases)
    _assign_test_collection(test_cases, test_collection)
    _assign_test_case_ids(project_id, test_cases)
    if not database.save_test_cases(project_id, test_cases):
        raise HTTPException(status_code=404, detail="Project not found")
    activity = _record_generation_activity(
        project_id, "Flow", ordered, request.business_requirements, trace,
        "succeeded", test_cases=test_cases,
        project_chat_context={"thread_id": brief_context.get("thread_id")},
        project_brief_context=brief_context,
        effective_generation_context=effective_context,
    )
    return {"test_cases": test_cases, "clarification_questions": trace.get("clarification_questions", []), "coverage_summary": trace.get("coverage_summary"), "activity": activity}


def _run_test_case_generation_job(project_id: str, job_id: str) -> None:
    """Run persisted generation work and store either the complete response or error."""
    database.update_test_case_generation_job(project_id, job_id, "running")
    payload = database.get_test_case_generation_job_payload(project_id, job_id)
    if not isinstance(payload, dict):
        database.update_test_case_generation_job(project_id, job_id, "failed", error="Generation job payload is unavailable.")
        return
    mode = payload.get("mode")
    body = payload.get("payload", {})
    try:
        if mode == "Flow":
            body["project_id"] = project_id
            response = generate_flow_test_cases_project(
                project_id, FlowGenerateRequest.model_validate(body),
            )
        elif mode == "Revision":
            response = create_test_case_revision(
                project_id, TestCaseRevisionRequest.model_validate(body),
            )
        elif mode == "FollowUp":
            response = follow_up_generation(
                project_id, GenerationFollowUpRequest.model_validate(body),
            )
        else:
            body["project_id"] = project_id
            body["mode"] = mode
            response = generate_test_cases_endpoint(TestCaseGenerateRequest.model_validate(body))
        database.update_test_case_generation_job(project_id, job_id, "succeeded", result=response)
        logger.info("Generation job completed project_id=%s job_id=%s mode=%s", project_id, job_id, mode)
    except HTTPException as exc:
        message = str(exc.detail)
        database.update_test_case_generation_job(project_id, job_id, "failed", error=message)
        logger.exception("Generation job failed project_id=%s job_id=%s mode=%s", project_id, job_id, mode)
    except Exception as exc:
        message = f"{type(exc).__name__}: {exc}"
        database.update_test_case_generation_job(project_id, job_id, "failed", error=message)
        logger.exception("Unexpected generation job failure project_id=%s job_id=%s mode=%s", project_id, job_id, mode)


@app.post("/api/v1/projects/{project_id}/test-case-generation-jobs", status_code=202)
def start_test_case_generation_job(
    project_id: str, request: TestCaseGenerationJobRequest, background_tasks: BackgroundTasks,
) -> dict:
    """Queue project generation so browser/proxy request timeouts cannot lose its response."""
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    body = dict(request.payload)
    if request.mode == "Flow":
        normalized = FlowGenerateRequest.model_validate(body).model_dump()
    elif request.mode == "Revision":
        normalized = TestCaseRevisionRequest.model_validate(body).model_dump()
    elif request.mode == "FollowUp":
        normalized = GenerationFollowUpRequest.model_validate(body).model_dump()
    else:
        body["mode"] = request.mode
        normalized = TestCaseGenerateRequest.model_validate(body).model_dump()
    if request.mode in {"Single", "Flow"}:
        # Refuse at once rather than failing the background job later.
        _resolve_test_collection(project_id, normalized.get("test_collection_id"))
    job = database.create_test_case_generation_job(project_id, request.mode, {
        "mode": request.mode, "payload": normalized,
    })
    if job is None:
        raise HTTPException(status_code=404, detail="Project not found")
    background_tasks.add_task(_run_test_case_generation_job, project_id, job["id"])
    return job


@app.get("/api/v1/projects/{project_id}/test-case-generation-jobs/{job_id}")
def get_test_case_generation_job(project_id: str, job_id: str) -> dict:
    """Poll one project-owned generation job for completion or a clear error."""
    job = database.get_test_case_generation_job(project_id, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Generation job not found")
    return job


def _test_case_revision_group_key(test_case: dict) -> str:
    """Return the stable collection scope used when comparing revision recency."""
    if test_case.get("case_kind") == "general":
        return "general:" + str(test_case.get("case_collection_id") or GENERAL_CASE_COLLECTION_ID)
    if test_case.get("test_collection_id"):
        return "test:" + str(test_case["test_collection_id"])
    return "project"


def _is_historical_revision_case(project: dict, test_case: dict) -> bool:
    """Return whether a case belongs to an older snapshot in its collection scope."""
    revision_id = str(test_case.get("revision_id") or "")
    if not revision_id:
        return False
    target_group = _test_case_revision_group_key(test_case)
    case_by_id = {str(item.get("id")): item for item in project.get("test_cases", [])}
    latest_revision_id = None
    revisions = sorted(
        project.get("test_case_revisions", []),
        key=lambda item: int(item.get("ordinal") or 0),
    )
    for revision in revisions:
        member_ids = [str(value) for value in revision.get("case_ids", [])]
        if any(
            member_id in case_by_id
            and _test_case_revision_group_key(case_by_id[member_id]) == target_group
            for member_id in member_ids
        ):
            latest_revision_id = str(revision.get("id") or "")
    return latest_revision_id != revision_id


def _restore_omitted_fields(incoming: dict, stored: dict) -> dict:
    """Copy back stored fields that the lighter case list leaves out.

    ``GET /test-cases?view=list`` leaves generation provenance out of each
    case, and the imported ``contract`` and ``source_excerpt`` out of its
    request copy and each flow step's endpoint. A client that saves such a
    row would otherwise erase them. Only keys the incoming case lacks are
    restored: whatever the client sends wins. Flow steps are matched by
    ``step_id``; new steps are left as they are.

    Args:
        incoming: The case the client sent; changed in place.
        stored: The saved case with the same id.

    Returns:
        The incoming case.
    """
    if not isinstance(incoming, dict) or not isinstance(stored, dict):
        return incoming
    for key in CASE_LIST_OMITTED_KEYS:
        if key not in incoming and key in stored:
            incoming[key] = copy.deepcopy(stored[key])

    def restore_copy(target: object, source: object) -> None:
        """Restore the omitted keys of one endpoint copy."""
        if not isinstance(target, dict) or not isinstance(source, dict):
            return
        for key in ENDPOINT_COPY_OMITTED_KEYS:
            if key not in target and key in source:
                target[key] = copy.deepcopy(source[key])

    restore_copy(incoming.get("request"), stored.get("request"))
    incoming_steps, stored_steps = incoming.get("steps"), stored.get("steps")
    if isinstance(incoming_steps, list) and isinstance(stored_steps, list):
        stored_by_step_id = {
            str(step["step_id"]): step for step in stored_steps
            if isinstance(step, dict) and step.get("step_id")
        }
        for step in incoming_steps:
            if isinstance(step, dict) and step.get("step_id"):
                match = stored_by_step_id.get(str(step["step_id"]))
                if match:
                    restore_copy(step.get("endpoint"), match.get("endpoint"))
    return incoming


@app.post("/api/v1/projects/{project_id}/test-cases/save")
def save_test_cases(project_id: str, request: dict) -> dict:
    """
    Save generated test cases to a project.

    Args:
        project_id (str): The project ID.
        request (dict): Contains 'test_cases' list.

    Returns:
        dict: Confirmation with count.

    Raises:
        HTTPException: If project not found.
    """
    # One read of the cases and revisions serves every check; the project is
    # not reloaded after saving, the new total is counted from what changed.
    project = _load_project(project_id, "test_cases", "test_case_revisions")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    stored = {str(item.get("id")): item for item in project.get("test_cases", [])}
    new_tcs = request.get("test_cases", [])
    for tc in new_tcs:
        if not tc.get("id"):
            tc["id"] = str(uuid.uuid4())
        existing = stored.get(str(tc["id"]))
        if existing and existing.get("superseded_by_activity_id"):
            raise HTTPException(status_code=409, detail="Superseded test cases cannot be reactivated or edited.")
        if existing and _is_historical_revision_case(project, existing):
            raise HTTPException(status_code=409, detail="Historical revision cases are read-only. Create a new revision to change them.")
        if existing:
            # The case list leaves some stored fields out; keep them.
            _restore_omitted_fields(tc, existing)
    newly_created = [tc for tc in new_tcs if str(tc["id"]) not in stored]
    _assign_case_numbers(project_id, newly_created)
    if not database.save_test_cases(project_id, new_tcs):
        raise HTTPException(status_code=404, detail="Project not found")
    added = {str(tc["id"]) for tc in new_tcs} - set(stored)
    return {"message": f"Saved {len(new_tcs)} test case(s)", "count": len(stored) + len(added)}


@app.get("/api/v1/projects/{project_id}/general-case-collections")
def list_general_case_collections(project_id: str) -> list[dict]:
    """List project-scoped collections used by requirements-only scenarios."""
    result = database.list_general_case_collections(project_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@app.post("/api/v1/projects/{project_id}/general-case-collections")
def create_general_case_collection(project_id: str, request: dict) -> dict:
    """Create a named General scenario collection before generating cases."""
    name = str(request.get("name") or "").strip()
    try:
        result = database.create_general_case_collection(project_id, name)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


# --- Cascade deletes of revisions and case collections ---
# A revision or a case collection is deleted together with its cases. Before
# deleting, the UI asks for the impact: what is deleted, which suites, plans,
# requirements, revisions, and bugs lose links, and which revision becomes the
# latest again. Test runs keep their own case snapshots and are not changed.

_CASCADE_KINDS = {"revision", "general", "test"}
_CASCADE_NAME_LIMIT = 200


def _case_collection_names(project_id: str, project: dict) -> tuple[dict[str, str], dict[str, str]]:
    """Return names of general collections and test-case collections by ID, including ones only cases mention."""
    cases = project.get("test_cases") or []
    general = {str(item.get("id")): str(item.get("name") or item.get("id"))
               for item in project.get("general_case_collections") or []}
    for case in cases:
        if case.get("case_kind") == "general":
            general.setdefault(str(case.get("case_collection_id") or GENERAL_CASE_COLLECTION_ID),
                               str(case.get("case_collection_name") or GENERAL_CASE_COLLECTION_NAME))
    test = {str(item.get("id")): str(item.get("name") or item.get("id"))
            for item in database.list_workspace_records(project_id, "test-case-collections") or []}
    for case in cases:
        if case.get("test_collection_id"):
            test.setdefault(str(case["test_collection_id"]), str(case.get("test_collection_name") or case["test_collection_id"]))
    return general, test


def _revision_group_label(group: str, general: dict[str, str], test: dict[str, str]) -> str:
    """Name a revision scope the way the Test Cases collection filter does."""
    kind, _, ident = group.partition(":")
    if kind == "general":
        return "General · " + general.get(ident, GENERAL_CASE_COLLECTION_NAME)
    if kind == "test":
        return "Test cases · " + test.get(ident, ident)
    return "API test cases"


def _latest_revision_by_group(revisions: list[dict], cases_by_id: dict[str, dict]) -> dict[str, dict]:
    """Return the newest revision holding a case of each scope, as ``_is_historical_revision_case`` decides it."""
    latest: dict[str, dict] = {}
    for revision in sorted(revisions, key=lambda item: int(item.get("ordinal") or 0)):
        for member in revision.get("case_ids") or []:
            case = cases_by_id.get(str(member))
            if case is not None:
                latest[_test_case_revision_group_key(case)] = revision
    return latest


def _trimmed_lists(records: list[dict], deleted: set[str], label_key: str) -> list[dict]:
    """Return records whose ``case_ids`` lose cases, with how many go and how many stay."""
    changed = []
    for record in records:
        members = [str(value) for value in record.get("case_ids") or []]
        removed = sum(1 for value in members if value in deleted)
        if removed:
            changed.append({"id": record.get("id"), "name": str(record.get(label_key) or record.get("id") or ""),
                            "removed": removed, "remaining": len(members) - removed})
    return changed


def _plan_case_cascade(project_id: str, kind: str, target_id: str) -> dict:
    """Work out everything a revision or collection delete removes or changes.

    Args:
        project_id: Owning project.
        kind: ``revision``, ``general`` (General collection), or ``test`` (test-case collection).
        target_id: Revision or collection ID.

    Returns:
        dict: The impact shown in the confirmation dialog, plus ``case_ids``
        and ``case_names`` used by the delete itself.

    Raises:
        HTTPException: 404 for an unknown project, kind, revision, or collection.
    """
    if kind not in _CASCADE_KINDS:
        raise HTTPException(status_code=404, detail="Unknown collection type")
    project = _load_project(project_id, "test_cases", "test_case_revisions", "general_case_collections")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    cases = project.get("test_cases") or []
    cases_by_id = {str(item.get("id")): item for item in cases}
    revisions = project.get("test_case_revisions") or []
    general_names, test_names = _case_collection_names(project_id, project)
    target_revision = None
    if kind == "revision":
        target_revision = next((item for item in revisions if str(item.get("id")) == target_id), None)
        if target_revision is None:
            raise HTTPException(status_code=404, detail="Revision not found")
        name = str(target_revision.get("label") or "Revision")
        wanted = [str(value) for value in target_revision.get("case_ids") or []] + [
            str(item.get("id")) for item in cases if str(item.get("revision_id") or "") == target_id]
    elif kind == "general":
        if target_id not in general_names:
            raise HTTPException(status_code=404, detail="Collection not found")
        name = general_names[target_id]
        wanted = [str(item.get("id")) for item in cases if item.get("case_kind") == "general"
                  and str(item.get("case_collection_id") or GENERAL_CASE_COLLECTION_ID) == target_id]
    else:
        if target_id not in test_names:
            raise HTTPException(status_code=404, detail="Collection not found")
        name = test_names[target_id]
        wanted = [str(item.get("id")) for item in cases if str(item.get("test_collection_id") or "") == target_id]
    case_ids = [case_id for case_id in dict.fromkeys(wanted) if case_id in cases_by_id]
    deleted = set(case_ids)

    revisions_deleted = [target_revision] if target_revision else []
    revisions_trimmed = []
    for revision in revisions:
        if revision is target_revision:
            continue
        members = [str(value) for value in revision.get("case_ids") or []]
        removed = sum(1 for value in members if value in deleted)
        if not removed:
            continue
        if removed == len(members):
            revisions_deleted.append(revision)
        else:
            revisions_trimmed.append({"id": revision.get("id"), "name": str(revision.get("label") or ""),
                                      "removed": removed, "remaining": len(members) - removed})
    dropped_revision_ids = {str(item.get("id")) for item in revisions_deleted}

    before = _latest_revision_by_group(revisions, cases_by_id)
    remaining = {key: value for key, value in cases_by_id.items() if key not in deleted}
    after = _latest_revision_by_group(
        [item for item in revisions if str(item.get("id")) not in dropped_revision_ids], remaining)
    groups_left = {_test_case_revision_group_key(item) for item in remaining.values()}
    latest_changes = []
    for group, revision in before.items():
        now_latest = after.get(group)
        if group in groups_left and (now_latest or {}).get("id") != revision.get("id"):
            latest_changes.append({
                "group": _revision_group_label(group, general_names, test_names),
                "was": str(revision.get("label") or ""),
                "now": str(now_latest.get("label") or "") if now_latest else None,
            })

    older = sum(1 for case_id in case_ids if cases_by_id[case_id].get("superseded_by_activity_id") or (
        cases_by_id[case_id].get("revision_id")
        and str((before.get(_test_case_revision_group_key(cases_by_id[case_id])) or {}).get("id") or "")
        != str(cases_by_id[case_id].get("revision_id"))))
    count_executions = getattr(database, "count_case_executions", None)
    slim_runs = getattr(database, "list_execution_run_summaries", None)
    runs = (slim_runs(project_id) if callable(slim_runs)
            else database.list_workspace_records(project_id, "test-execution-runs")) or []
    runs_with_cases = [run for run in runs if deleted.intersection(str(value) for value in run.get("case_ids") or [])]
    case_names = {case_id: str(cases_by_id[case_id].get("name") or "Untitled case") for case_id in case_ids}
    return {
        "kind": kind, "id": target_id, "name": name,
        "case_ids": case_ids, "case_names": case_names,
        "cases": {
            "total": len(case_ids), "older": older, "current": len(case_ids) - older,
            "manual": sum(1 for case_id in case_ids if cases_by_id[case_id].get("case_kind") == "general"),
            "executions": count_executions(project_id, case_ids) if callable(count_executions) else 0,
            "names": [case_names[case_id] for case_id in case_ids[:_CASCADE_NAME_LIMIT]],
        },
        "revisions_deleted": [{"id": item.get("id"), "name": str(item.get("label") or "")}
                              for item in revisions_deleted if item is not target_revision],
        "revisions_trimmed": revisions_trimmed,
        "latest_changes": latest_changes,
        "suites": _trimmed_lists(database.list_test_runs(project_id) or [], deleted, "name"),
        "plans": _trimmed_lists(database.list_workspace_records(project_id, "test-plans") or [], deleted, "name"),
        "requirements": _trimmed_lists(database.list_workspace_records(project_id, "requirements") or [], deleted, "title"),
        "bugs": _trimmed_lists(database.list_workspace_records(project_id, "bug-reports") or [], deleted, "title"),
        "runs": {"total": len(runs_with_cases),
                 "active": sum(1 for run in runs_with_cases if run.get("status") in _ACTIVE_RUN_STATUSES)},
    }


def _impact_view(plan: dict) -> dict:
    """Return the plan without the internal ID lists used by the delete."""
    return {key: value for key, value in plan.items() if key not in {"case_ids", "case_names"}}


def _cascade_delete(project_id: str, kind: str, target_id: str) -> dict:
    """Delete a revision or case collection with its cases and return what changed."""
    plan = _plan_case_cascade(project_id, kind, target_id)
    cascade = getattr(database, "cascade_delete_cases", None)
    if not callable(cascade):
        raise HTTPException(status_code=501, detail="This storage cannot delete revisions or collections.")
    result = cascade(
        project_id, plan["case_ids"],
        revision_ids=[target_id] if kind == "revision" else [],
        general_collection_id=target_id if kind == "general" else None,
        test_collection_id=target_id if kind == "test" else None,
        case_names=plan["case_names"],
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return {"deleted": True, "kind": kind, "id": target_id, "name": plan["name"], "counts": result,
            "latest_changes": plan["latest_changes"]}


@app.get("/api/v1/projects/{project_id}/test-case-revisions/{revision_id}/delete-impact")
def get_revision_delete_impact(project_id: str, revision_id: str) -> dict:
    """Describe what deleting a revision removes and changes, without deleting anything."""
    return _impact_view(_plan_case_cascade(project_id, "revision", revision_id))


@app.delete("/api/v1/projects/{project_id}/test-case-revisions/{revision_id}")
def delete_test_case_revision(project_id: str, revision_id: str) -> dict:
    """Delete a revision and its cases; the previous revision becomes the latest again."""
    return _cascade_delete(project_id, "revision", revision_id)


@app.get("/api/v1/projects/{project_id}/case-collections/{kind}/{collection_id}/delete-impact")
def get_case_collection_delete_impact(project_id: str, kind: str, collection_id: str) -> dict:
    """Describe what deleting a General (``general``) or test-case (``test``) collection removes and changes."""
    if kind not in {"general", "test"}:
        raise HTTPException(status_code=404, detail="Unknown collection type")
    return _impact_view(_plan_case_cascade(project_id, kind, collection_id))


@app.delete("/api/v1/projects/{project_id}/case-collections/{kind}/{collection_id}")
def delete_case_collection(project_id: str, kind: str, collection_id: str) -> dict:
    """Delete a General or test-case collection with every case in it, in every revision."""
    if kind not in {"general", "test"}:
        raise HTTPException(status_code=404, detail="Unknown collection type")
    return _cascade_delete(project_id, kind, collection_id)


@app.get("/api/v1/projects/{project_id}/test-cases")
def get_test_cases(
    project_id: str,
    limit: int = 50,
    offset: int = 0,
    include_total: bool = True,
    cursor: str | None = None,
    view: Literal["full", "list"] = "full",
) -> Response:
    """
    Get one page of a project's test cases.

    Args:
        project_id (str): The project ID.
        limit (int): Maximum number of test cases to return (default 50, at most 5000).
        offset (int): Number of test cases to skip when no cursor is given (default 0).
        include_total (bool): Whether to count every case of the project.
        cursor (str | None): A previous page's ``next_cursor``, for the page after it.
        view (str): ``full`` returns stored cases whole. ``list`` leaves out
            generation provenance and the imported contract copies; saving a
            list row keeps the stored values.

    Returns:
        dict: {"test_cases": list, "total": int, "limit": int, "offset": int,
        "next_cursor": str | None}

    Raises:
        HTTPException: 404 if the project is not found, 422 for a malformed cursor.
    """
    try:
        cases = database.list_project_test_cases_json(
            project_id, limit=limit, offset=offset, include_total=include_total,
            cursor=cursor, view=view,
        )
    except InvalidCursorError as error:
        raise HTTPException(status_code=422, detail="Invalid cursor") from error
    if cases is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return Response(content=cases, media_type="application/json")

@app.get("/api/v1/projects/{project_id}/test-cases/export")
def export_test_cases(
    project_id: str,
    limit: int = 1000,
    offset: int = 0,
    selected_case_ids: list[str] | None = Query(default=None),
) -> StreamingResponse:
    """
    Export test cases as CSV for a project.

    Args:
        project_id (str): The project ID.
        limit (int): Maximum number of test cases to export (default 1000).
        offset (int): Number of test cases to skip (default 0).
        selected_case_ids (list[str] | None): Optional case IDs to export.

    Returns:
        StreamingResponse: CSV containing test case definitions; flow steps are JSON in one cell.

    Raises:
        HTTPException: If project not found.
    """
    project = _load_project(project_id, "test_cases")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    all_cases = project.get("test_cases", [])
    if selected_case_ids is not None:
        selected_ids = set(selected_case_ids)
        all_cases = [case for case in all_cases if str(case.get("id", "")) in selected_ids]
    paginated = all_cases[offset:offset + limit]

    requirements = getattr(database, "get_business_requirements_map", None)
    ctx = case_export.ExportContext(requirements=requirements(project_id) if callable(requirements) else {})
    data = case_export.build_csv(paginated, case_export.TECHNICAL_COLUMNS, ctx, bom=False)
    return StreamingResponse(
        io.BytesIO(data),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="test_cases_{project_id}.csv"'},
    )


@app.post("/api/v1/projects/{project_id}/test-cases/export")
def export_test_cases_report(project_id: str, request: CaseExportRequest) -> StreamingResponse:
    """Export chosen columns of chosen cases as CSV, optionally with execution results.

    Columns are written in the registry order of ``app.case_export.COLUMNS``.
    Results come from each case's newest execution or run verdict
    (``latest``) or from one run (``run``); result columns are left out when
    ``results`` is ``none``.

    Args:
        project_id (str): Project owning the cases.
        request (CaseExportRequest): Cases, columns and results source.

    Returns:
        StreamingResponse: UTF-8 CSV with a byte order mark, as an attachment.

    Raises:
        HTTPException: 404 for an unknown project or run; 422 for unknown or
        no columns, or ``run`` without ``run_id``.
    """
    unknown = [key for key in request.columns if key not in case_export.COLUMNS_BY_KEY]
    if unknown:
        raise HTTPException(status_code=422, detail="Unknown export columns: " + ", ".join(unknown[:5]))
    columns = [key for key in request.columns if request.results != "none" or key not in case_export.RESULT_COLUMNS]
    if not columns:
        raise HTTPException(status_code=422, detail="Choose at least one column to export.")
    if request.results == "run" and not request.run_id:
        raise HTTPException(status_code=422, detail="Choose the test run whose results to export.")
    project = _load_project(project_id, "test_cases", "collection_names")
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    cases = project.get("test_cases", [])
    if request.case_ids is not None:
        by_id = {str(case.get("id")): case for case in cases}
        cases = [by_id[case_id] for case_id in dict.fromkeys(request.case_ids) if case_id in by_id]
    case_ids = [str(case.get("id")) for case in cases]
    results: dict[str, dict] = {}
    if request.results == "run":
        results = case_export.run_results(case_ids, _load_execution_run(project_id, str(request.run_id)))
    elif request.results == "latest":
        read_latest = getattr(database, "latest_case_results", None)
        executions = read_latest(project_id, case_ids) if callable(read_latest) else {}
        list_runs = getattr(database, "list_execution_run_summaries", None)
        runs = list_runs(project_id) if callable(list_runs) else database.list_workspace_records(project_id, "test-execution-runs")
        results = case_export.latest_results(case_ids, executions, runs or [])
    endpoint_ids = [str(case.get("source_endpoint_id") or "") for case in cases]
    endpoint_ids += [
        str(step.get("endpoint_id") or (step.get("endpoint") or {}).get("id") or "")
        for case in cases if case.get("is_flow") for step in case.get("steps") or [] if isinstance(step, dict)
    ]
    lookup = getattr(database, "endpoint_collection_ids", None)
    needs_lookup = "feature" in columns
    requirements = getattr(database, "get_business_requirements_map", None)
    ctx = case_export.ExportContext(
        project_name=str(project.get("name") or ""),
        collection_names={str(item.get("id")): str(item.get("name") or "") for item in project.get("collections") or []},
        endpoint_collections=lookup(project_id, [item for item in endpoint_ids if item]) if callable(lookup) and needs_lookup else {},
        requirements=requirements(project_id) if callable(requirements) and "business_requirements" in columns else {},
        results=results,
    )
    data = case_export.build_csv(cases, columns, ctx)
    slug = re.sub(r"[^A-Za-z0-9]+", "-", str(project.get("name") or "project")).strip("-").lower()[:60] or "project"
    filename = f"{slug}-test-cases-{time.strftime('%Y-%m-%d', time.gmtime())}.csv"
    return StreamingResponse(
        io.BytesIO(data),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )




@app.delete("/api/v1/projects/{project_id}/test-cases")
def clear_test_cases(project_id: str) -> dict:
    """Clear saved test cases and their execution history from a project.

    Suites, Test Plans and requirements are emptied of the deleted cases, and
    bugs keep a note of them, so no record points at a missing case.
    """
    project = _load_project(project_id, "test_cases")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    cases = project.get("test_cases", [])
    if _delete_cases_with_references(project_id, cases) is None and not database.clear_test_cases(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    return {"message": "Test cases cleared"}


def _delete_cases_with_references(project_id: str, cases: list[dict]) -> int | None:
    """Delete cases and trim them from suites, Test Plans, requirements and bugs.

    Revisions keep their records, as the delete dialogs promise. Returns the
    number of deleted cases, or None when the storage has no cascade delete
    (older test doubles), so the caller can fall back to a plain delete.
    """
    cascade = getattr(database, "cascade_delete_cases", None)
    if not callable(cascade):
        return None
    ids = [str(item.get("id")) for item in cases if item.get("id")]
    names = {str(item.get("id")): str(item.get("name") or "Untitled case") for item in cases if item.get("id")}
    result = cascade(project_id, ids, case_names=names, drop_empty_revisions=False)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return int(result.get("cases", 0))


@app.post("/api/v1/projects/{project_id}/test-cases/bulk-delete")
def delete_selected_test_cases(project_id: str, request: TestCaseBulkDeleteRequest) -> dict:
    """Delete an explicitly selected set of current cases and their executions."""
    project = _load_project(project_id, "test_cases", "test_case_revisions")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    selected_ids = list(dict.fromkeys(request.test_case_ids))
    cases_by_id = {str(item.get("id")): item for item in project.get("test_cases", [])}
    missing_ids = [case_id for case_id in selected_ids if case_id not in cases_by_id]
    if missing_ids:
        raise HTTPException(status_code=404, detail="One or more selected test cases were not found.")
    if any(_is_historical_revision_case(project, cases_by_id[case_id]) for case_id in selected_ids):
        raise HTTPException(
            status_code=409,
            detail="Historical revision cases are read-only. Deselect them before deleting selected cases.",
        )
    try:
        deleted_count = _delete_cases_with_references(project_id, [cases_by_id[case_id] for case_id in selected_ids])
        if deleted_count is None:
            deleted_count = database.delete_test_cases(project_id, selected_ids)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if deleted_count is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return {"message": "Selected test cases deleted.", "deleted_count": deleted_count}


@app.delete("/api/v1/projects/{project_id}/test-cases/{test_case_id}")
def delete_test_case(project_id: str, test_case_id: str) -> dict:
    """
    Delete a test case from a project.

    Args:
        project_id (str): The project ID.
        test_case_id (str): The test case ID.

    Returns:
        dict: Confirmation message.

    Raises:
        HTTPException: If project not found.
    """
    project = _load_project(project_id, "test_cases", "test_case_revisions")
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    test_case = next((item for item in project.get("test_cases", []) if str(item.get("id")) == test_case_id), None)
    if test_case is None:
        raise HTTPException(status_code=404, detail="Test case not found")
    if _is_historical_revision_case(project, test_case):
        raise HTTPException(status_code=409, detail="Historical revision cases are read-only. Create a new revision to change them.")
    if _delete_cases_with_references(project_id, [test_case]) is None:
        database.delete_test_case(project_id, test_case_id)
    return {"message": "Test case deleted"}


@app.put("/api/v1/projects/{project_id}/test-cases/{test_case_id}")
def update_test_case(project_id: str, test_case_id: str, request: dict) -> dict:
    """
    Update a test case in a project.

    Args:
        project_id (str): The project ID.
        test_case_id (str): The test case ID.
        request (dict): Fields to update.

    Returns:
        dict: The updated test case.

    Raises:
        HTTPException: If project or test case not found.
    """
    if not _project_exists(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    if not isinstance(request, dict):
        raise HTTPException(status_code=422, detail="Test case payload must be a JSON object.")
    if request.get("id") not in (None, test_case_id):
        raise HTTPException(status_code=422, detail="Test case ID cannot be changed during an update.")
    existing = database.find_test_case(test_case_id, project_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Test case not found")
    # Only revision cases can be historical, so the full project is loaded only for them.
    if existing[1].get("revision_id") and _is_historical_revision_case(
        _load_project(project_id, "test_cases", "test_case_revisions") or {}, existing[1],
    ):
        raise HTTPException(status_code=409, detail="Historical revision cases are read-only. Create a new revision to change them.")
    if existing[1].get("superseded_by_activity_id"):
        raise HTTPException(status_code=409, detail="Superseded test cases are read-only.")
    merged = copy.deepcopy(existing[1])
    merged.update(request)
    merged["id"] = test_case_id
    _validate_editable_test_case(merged)
    return database.update_test_case(project_id, test_case_id, merged)


def _validate_editable_test_case(test_case: dict) -> None:
    """Validate editable request and flow-step data before persistence or execution."""
    if test_case.get("case_kind") == "general":
        steps = test_case.get("manual_steps")
        if not isinstance(steps, list) or not steps or any(not isinstance(item, str) or not item.strip() for item in steps):
            raise HTTPException(status_code=422, detail="A general test case needs ordered human-readable manual steps.")
        for field in ("expected_result", "test_data"):
            value = test_case.get(field)
            if value is None:
                continue
            if not isinstance(value, str):
                raise HTTPException(status_code=422, detail=f"{field} must be text.")
            if len(value) > 4000:
                raise HTTPException(status_code=422, detail=f"{field} must be 4000 characters or fewer.")
        for field in ("request", "assertions", "variable_mappings", "expected_status", "expected_body_contains", "is_flow"):
            test_case.pop(field, None)
        test_case.setdefault("case_collection_id", GENERAL_CASE_COLLECTION_ID)
        test_case.setdefault("case_collection_name", GENERAL_CASE_COLLECTION_NAME)
        return
    if test_case.get("is_flow"):
        steps = test_case.get("steps")
        if not isinstance(steps, list) or not steps:
            raise HTTPException(status_code=422, detail="A flow must contain at least one request step.")
        for index, step in enumerate(steps, start=1):
            if not isinstance(step, dict):
                raise HTTPException(status_code=422, detail=f"Flow step {index} must be a JSON object.")
            endpoint = step.get("endpoint")
            if not isinstance(endpoint, dict) or not isinstance(endpoint.get("url"), str) or not endpoint["url"].strip():
                raise HTTPException(status_code=422, detail=f"Flow step {index} needs a request URL.")
            method = endpoint.get("method", "GET")
            if not isinstance(method, str) or not method.strip() or not method.replace("-", "").isalnum():
                raise HTTPException(status_code=422, detail=f"Flow step {index} has an invalid request method.")
            step["step_order"] = index
            step.setdefault(
                "step_id",
                str(uuid.uuid5(uuid.NAMESPACE_URL, f"api-agent:{test_case.get('id')}:{index}")),
            )
            mappings = step.get("variable_mappings", [])
            if not isinstance(mappings, list):
                raise HTTPException(status_code=422, detail=f"Flow step {index} mappings must be a list.")
            # A first step has no earlier response. Drop any stale or LLM-added
            # mappings there so generated legacy flows remain executable.
            if index == 1:
                step["variable_mappings"] = []
                continue
            normalized_mappings = []
            for mapping in mappings:
                if not isinstance(mapping, dict):
                    raise HTTPException(status_code=422, detail=f"Flow step {index} mappings must contain JSON objects.")
                source = mapping.get("from")
                target = mapping.get("to")
                if not str(source or "").strip() and not str(target or "").strip():
                    continue
                mapping_index = len(normalized_mappings) + 1
                if not isinstance(source, str) or not isinstance(target, str) or not source.strip() or not target.strip():
                    raise HTTPException(status_code=422, detail=f"Flow step {index} mapping {mapping_index} needs a source and destination.")
                json_path = source.split(":", 1)[1] if ":" in source and source.split(":", 1)[0].isdigit() else source
                if not json_path.startswith("$"):
                    raise HTTPException(status_code=422, detail=f"Flow step {index} mapping {mapping_index} source must be a JSONPath, optionally prefixed with a step number.")
                if ":" in source and source.split(":", 1)[0].isdigit():
                    source_step = int(source.split(":", 1)[0])
                    if source_step < 1 or source_step >= index:
                        raise HTTPException(status_code=422, detail=f"Flow step {index} mapping {mapping_index} must reference an earlier step.")
                target_supported = (
                    target.startswith("headers.") and len(target) > len("headers.")
                    or target.startswith("request.query.") and len(target) > len("request.query.")
                    or target.startswith("request.path.") and len(target) > len("request.path.")
                    or target == "request.body"
                    or target.startswith("request.body.")
                    or is_variable_target(target)
                )
                if not target_supported:
                    raise HTTPException(status_code=422, detail=f"Flow step {index} mapping {mapping_index} has an unsupported destination.")
                if mapping.get("transform") is not None and not isinstance(mapping.get("transform"), str):
                    raise HTTPException(status_code=422, detail=f"Flow step {index} mapping {mapping_index} transform must be text.")
                normalized_mappings.append(mapping)
            step["variable_mappings"] = normalized_mappings
    else:
        request = test_case.get("request")
        if not isinstance(request, dict):
            raise HTTPException(status_code=422, detail="A single test case needs a request object.")
        if not isinstance(request.get("url"), str) or not request["url"].strip():
            raise HTTPException(status_code=422, detail="Request URL is required.")
        method = request.get("method", "GET")
        if not isinstance(method, str) or not method.strip() or not method.replace("-", "").isalnum():
            raise HTTPException(status_code=422, detail="Request method is invalid.")


# --- Test Case Execution ---

@app.post("/api/v1/projects/{project_id}/test-cases/{test_case_id}/manual-result")
def mark_manual_test_result(
    project_id: str, test_case_id: str, request: ManualTestResultRequest,
    allow_superseded_snapshot: bool = False,
) -> dict:
    """Append a manual outcome and optional failure reason for a general case."""
    found = database.find_test_case(test_case_id, project_id)
    if not found:
        raise HTTPException(status_code=404, detail="Test case not found")
    _, test_case = found
    if test_case.get("superseded_by_activity_id") and not allow_superseded_snapshot:
        raise HTTPException(status_code=409, detail="Superseded test cases are read-only.")
    if test_case.get("case_kind") != "general":
        raise HTTPException(status_code=422, detail="Manual outcomes are available only for general test cases.")
    failure_reason = (request.failure_reason or request.note).strip() if request.status == "failed" else ""
    assertion_detail = failure_reason or (
        "Marked failed manually without a reason." if request.status == "failed"
        else "Marked passed manually."
    )
    result = {
        "status": request.status,
        "manual_result": True,
        "failure_reason": failure_reason,
        "assertion_detail": assertion_detail,
        "test_case_snapshot": copy.deepcopy(test_case),
    }
    database.append_execution(project_id, test_case_id, result)
    updated = database.update_test_case(project_id, test_case_id, {
        "manual_status": request.status,
        "manual_failure_reason": failure_reason,
    })
    if updated is None:
        raise HTTPException(status_code=404, detail="Test case not found")
    return {
        "test_case_id": test_case_id, "status": request.status, "manual_result": True,
        "failure_reason": failure_reason, "assertion_detail": assertion_detail,
    }

def _case_variables(project_id: str, test_case: dict) -> tuple[dict, list[dict]]:
    """Resolve the variables a saved case runs with.

    A single case uses the collection of its source request; each flow step
    uses the collection of its own request. The active environment is laid
    over both, as on Send.

    Args:
        project_id (str): Project owning the case.
        test_case (dict): Saved single or flow test case.

    Returns:
        tuple[dict, list[dict]]: Variables for a single case, and one map per
        flow step (empty for single cases).
    """
    steps = [step if isinstance(step, dict) else {} for step in test_case.get("steps") or []] \
        if test_case.get("is_flow") else []
    endpoint_ids = [str(test_case.get("source_endpoint_id") or "")]
    for step in steps:
        endpoint = step.get("endpoint") if isinstance(step.get("endpoint"), dict) else {}
        if not endpoint.get("collection_id"):
            endpoint_ids.append(str(step.get("endpoint_id") or endpoint.get("id") or ""))
    lookup = getattr(database, "endpoint_collection_ids", None)
    known = lookup(project_id, [value for value in endpoint_ids if value]) if callable(lookup) else {}
    cache: dict[str, dict] = {}

    def resolve(collection_id: str | None) -> dict:
        """Return cached variables for one collection (or the environment only)."""
        key = collection_id or ""
        if key not in cache:
            cache[key] = _resolve_project_variables(project_id, collection_id or None)
        return cache[key]

    single = {} if steps else resolve(known.get(endpoint_ids[0]))
    per_step = []
    for step in steps:
        endpoint = step.get("endpoint") if isinstance(step.get("endpoint"), dict) else {}
        collection_id = endpoint.get("collection_id") or known.get(str(step.get("endpoint_id") or endpoint.get("id") or ""))
        per_step.append(resolve(collection_id))
    return single, per_step


def _template_values(values: object) -> dict[str, str]:
    """Map header or query names to saved values that hold a ``{{variable}}``."""
    if isinstance(values, dict):
        rows = [{"key": key, "value": value} for key, value in values.items()]
    elif isinstance(values, list):
        rows = [row for row in values if isinstance(row, dict) and row.get("enabled", True)]
    else:
        rows = []
    return {
        str(row.get("key")): str(row.get("value"))
        for row in rows
        if row.get("key") and "{{" in str(row.get("value") or "")
    }


def _restore_templates(sent: object, template: dict | None) -> object:
    """Put the saved ``{{variable}}`` text back over resolved header/query values.

    Results are stored in run history, so variable values such as tokens are
    replaced by the placeholder the request was saved with.
    """
    if not isinstance(sent, dict) or not isinstance(template, dict):
        return sent
    restored = dict(sent)
    for field, saved in (("request_headers", template.get("headers")), ("request_query_params", template.get("query_params"))):
        templates = _template_values(saved)
        values = restored.get(field)
        if templates and isinstance(values, dict):
            restored[field] = {key: templates.get(key, value) for key, value in values.items()}
    return restored


def _execute_test_case_data(request: dict, execution_files: dict, http_request: Request | None = None) -> dict:
    """
    Execute a single test case and capture full request/response details.

    Args:
        request (dict): Contains test_case_id, project_id, and optional assertions.

    Returns:
        dict: Execution result with assertion detail.

    Raises:
        HTTPException: If test case or project not found.
    """
    test_case_id = request.get("test_case_id")
    project_id = request.get("project_id")
    assertions = request.get("assertions", {})

    if not test_case_id:
        raise HTTPException(status_code=400, detail="test_case_id is required")

    if http_request is not None and not project_id:
        raise HTTPException(status_code=422, detail="project_id is required")
    found = database.find_test_case(test_case_id, project_id)
    if not found:
        raise HTTPException(status_code=404, detail="Test case not found")
    owning_project_id, test_case = found
    # The result is saved to the case's project, so running it needs editor access there.
    _require_project_access(http_request, owning_project_id, "editor")
    if test_case.get("superseded_by_activity_id") and not request.get("allow_superseded_snapshot"):
        raise HTTPException(status_code=409, detail="Superseded test cases cannot be executed.")
    if test_case.get("case_kind") == "general":
        raise HTTPException(status_code=422, detail="General scenarios are manual and cannot be HTTP executed.")
    supplied_case = request.get("test_case")
    if supplied_case is not None:
        if not isinstance(supplied_case, dict) or supplied_case.get("id") != test_case_id:
            raise HTTPException(status_code=422, detail="Execution test case must match the saved test-case ID.")
        # A case-list row lacks some stored fields; the snapshot keeps them.
        test_case = _restore_omitted_fields(copy.deepcopy(supplied_case), test_case)
    _validate_editable_test_case(test_case)
    execution_snapshot = copy.deepcopy(test_case)

    # Detect flow test cases and execute sequentially with variable substitution
    variables, step_variables = _case_variables(owning_project_id, test_case)
    try:
        if test_case.get("is_flow"):
            if any(step_variables):
                result = execute_flow_test_case(
                    test_case, assertions=assertions, files=execution_files, step_variables=step_variables,
                )
            else:
                result = execute_flow_test_case(test_case, assertions=assertions, files=execution_files)
        elif variables:
            result = execute_test_case(test_case, assertions=assertions, files=execution_files, variables=variables)
        else:
            result = execute_test_case(test_case, assertions=assertions, files=execution_files)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if test_case.get("is_flow"):
        steps = test_case.get("steps") or []
        result = {**result, "step_results": [
            _restore_templates(step_result, (steps[index] if index < len(steps) and isinstance(steps[index], dict) else {}).get("endpoint"))
            for index, step_result in enumerate(result.get("step_results") or [])
        ]} if result.get("step_results") else result
    else:
        result = _restore_templates(result, test_case.get("request"))
    database.append_execution(owning_project_id, test_case_id, {
        **result, "test_case_snapshot": execution_snapshot,
        "execution_assertions": copy.deepcopy(assertions),
    })
    return result


@app.post("/api/v1/test-cases/execute")
def execute_test_case_endpoint(request: dict, http_request: Request = None) -> dict:
    """Execute one saved case without file uploads."""
    return _execute_test_case_data(request, {}, http_request)


@app.post("/api/v1/test-cases/execute/multipart")
async def execute_test_case_multipart_endpoint(http_request: Request) -> dict:
    """Execute one saved case with transient multipart file uploads."""
    request, files = await _read_http_payload(http_request)
    return await run_in_threadpool(_execute_test_case_data, request, files, http_request)


@app.get("/api/v1/memory/state")
def memory_state(request: Request) -> dict:
    """
    Return the IDs of the projects the caller can open, for UI hydration.

    There is no shared current project: each browser remembers its own
    selection. ``current_project_id`` stays in the response, always null,
    for older clients.

    Returns:
        dict: projects, current_project_id.
    """
    return {"projects": [project["id"] for project in list_projects(request)], "current_project_id": None}
