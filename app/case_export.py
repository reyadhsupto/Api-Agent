"""Readable CSV export of test cases, with selectable columns and optional results.

The column registry is the single source of truth for column keys, headers,
groups and default selection; the API route validates requested keys against
it and the export dialog lists the same keys.
"""

from __future__ import annotations

import csv
import io
import json
from dataclasses import dataclass, field
from typing import Callable

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


@dataclass
class ExportContext:
    """Project-level lookups and per-case results used to fill cells.

    Attributes:
        project_name: Name written in the Project column.
        collection_names: Request collection and case collection names by ID.
        endpoint_collections: Collection ID of each saved request by request ID.
        requirements: Business requirement text by requirement ID.
        results: Result fields per case ID (``status``, ``actual``, ``remarks``,
            ``by``, ``at``); empty when results are not exported.
    """

    project_name: str = ""
    collection_names: dict[str, str] = field(default_factory=dict)
    endpoint_collections: dict[str, str] = field(default_factory=dict)
    requirements: dict[str, dict] = field(default_factory=dict)
    results: dict[str, dict] = field(default_factory=dict)


@dataclass(frozen=True)
class Column:
    """One exportable column."""

    key: str
    header: str
    group: str
    default: bool
    cell: Callable[[dict, ExportContext], str]


def _is_flow(case: dict) -> bool:
    """Return whether a case is a multi-step flow."""
    return bool(case.get("is_flow") or isinstance(case.get("steps"), list) and case.get("case_kind") != "general")


def _is_manual(case: dict) -> bool:
    """Return whether a case is a general (manual) scenario."""
    return case.get("case_kind") == "general"


def _json(value) -> str:
    """Serialize a structured value compactly; empty for None."""
    if value is None:
        return ""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _enabled_rows(values) -> list[tuple[str, str]]:
    """Enabled key/value pairs from a dict or a list of ``{key, value, enabled}`` rows."""
    if isinstance(values, dict):
        return [(str(key), "" if value is None else str(value)) for key, value in values.items()]
    if isinstance(values, list):
        return [
            (str(row.get("key")), "" if row.get("value") is None else str(row.get("value")))
            for row in values
            if isinstance(row, dict) and str(row.get("key") or "").strip() and row.get("enabled", True)
        ]
    return []


def _ordered_steps(case: dict) -> list[dict]:
    """Flow steps sorted by ``step_order``, keeping source order for ties."""
    steps = [step for step in case.get("steps") or [] if isinstance(step, dict)]
    return [step for _, step in sorted(
        enumerate(steps),
        key=lambda pair: (pair[1].get("step_order") if isinstance(pair[1].get("step_order"), (int, float)) else pair[0], pair[0]),
    )]


def _request_line(request: dict) -> str:
    """``METHOD url`` for one request."""
    return f"{str(request.get('method') or 'GET').upper()} {request.get('url') or ''}".strip()


def request_data(request: dict) -> str:
    """Describe the data a request sends: enabled query params, then its body.

    Form bodies list one ``key: value`` line per enabled field, with file
    fields shown as an upload; other bodies are compact JSON or their text.
    """
    lines = [f"{key}={value}" for key, value in _enabled_rows(request.get("query_params"))]
    body_type = request.get("body_type")
    if body_type in {"urlencoded", "multipart"}:
        for row in request.get("body_fields") or []:
            if not isinstance(row, dict) or not str(row.get("key") or "").strip() or not row.get("enabled", True):
                continue
            value = "(file upload)" if row.get("kind") == "file" else str(row.get("value") or "")
            lines.append(f"{row['key']}: {value}")
    elif request.get("include_body", True) is not False and request.get("body") not in (None, "", {}, []):
        body = request.get("body")
        lines.append(body if isinstance(body, str) else _json(body))
    return "\n".join(lines)


def _assertion_configs(config) -> list[dict]:
    """Normalize one assertion config or a list of them."""
    if isinstance(config, dict):
        return [config]
    if isinstance(config, list):
        return [item for item in config if isinstance(item, dict)]
    return []


def describe_checks(assertions: dict | None, case: dict | None = None) -> str:
    """Enabled checks in plain words, such as ``HTTP 201; body contains "id"``.

    Status checks are on unless disabled; the other kinds are off unless
    enabled, matching how the executor evaluates them.
    """
    assertions = assertions if isinstance(assertions, dict) else {}
    case = case or {}
    parts = []
    for config in _assertion_configs(assertions.get("status")):
        expected = config.get("expected_status", case.get("expected_status"))
        if config.get("enabled", True) and expected not in (None, ""):
            parts.append(f"HTTP {expected}")
    if not _assertion_configs(assertions.get("status")) and case.get("expected_status"):
        parts.append(f"HTTP {case['expected_status']}")
    for config in _assertion_configs(assertions.get("body_contains")):
        value = config.get("value", case.get("expected_body_contains"))
        if config.get("enabled", False) and value not in (None, ""):
            parts.append(f'body contains "{value}"')
    for config in _assertion_configs(assertions.get("jsonpath")):
        path = config.get("path")
        if config.get("enabled", False) and path:
            expected = config.get("expected_value")
            parts.append(f"{path} = {expected}" if expected not in (None, "") else f"{path} is present")
    for config in _assertion_configs(assertions.get("response_schema")):
        if config.get("enabled", False):
            parts.append("response matches schema")
    return "; ".join(parts)


def case_steps(case: dict, _ctx: ExportContext | None = None) -> str:
    """Numbered steps: manual steps, the request line, or one line per flow step."""
    if _is_manual(case):
        steps = [str(step).strip() for step in case.get("manual_steps") or [] if str(step).strip()]
        return "\n".join(f"{index}. {step}" for index, step in enumerate(steps, start=1))
    if _is_flow(case):
        lines = []
        for index, step in enumerate(_ordered_steps(case), start=1):
            endpoint = step.get("endpoint") if isinstance(step.get("endpoint"), dict) else {}
            label = str(step.get("description") or endpoint.get("name") or "").strip()
            line = _request_line(endpoint)
            lines.append(f"{index}. {label}: {line}" if label else f"{index}. {line}")
        return "\n".join(lines)
    request = case.get("request") if isinstance(case.get("request"), dict) else {}
    return f"1. Send {_request_line(request)}" if request else ""


def test_data(case: dict, _ctx: ExportContext | None = None) -> str:
    """Manual test data, the request's data, or ``Step n:`` lines for a flow."""
    if _is_manual(case):
        return str(case.get("test_data") or "")
    if _is_flow(case):
        lines = []
        for index, step in enumerate(_ordered_steps(case), start=1):
            data = request_data(step.get("endpoint") if isinstance(step.get("endpoint"), dict) else {})
            if data:
                lines.append(f"Step {index}: " + data.replace("\n", "\n  "))
        return "\n".join(lines)
    return request_data(case.get("request") if isinstance(case.get("request"), dict) else {})


def expected_outcome(case: dict, _ctx: ExportContext | None = None) -> str:
    """Manual expected result, the case checks, or ``Step n:`` checks for a flow."""
    if _is_manual(case):
        return str(case.get("expected_result") or "")
    if _is_flow(case):
        lines = []
        for index, step in enumerate(_ordered_steps(case), start=1):
            checks = describe_checks(step.get("assertions"))
            if checks:
                lines.append(f"Step {index}: {checks}")
        return "\n".join(lines)
    return describe_checks(case.get("assertions"), case)


def feature(case: dict, ctx: ExportContext) -> str:
    """Feature pages the case was generated from, else its case or request collection."""
    names = []
    for version in case.get("knowledge_hub_versions") or []:
        if isinstance(version, dict) and version.get("scope_type") == "feature":
            name = str(version.get("scope_name") or "").strip()
            if name and name not in names:
                names.append(name)
    if names:
        return "; ".join(names)
    if _is_manual(case):
        return str(case.get("case_collection_name") or "")
    endpoint_id = str(case.get("source_endpoint_id") or "")
    if not endpoint_id and _is_flow(case):
        first = next(iter(_ordered_steps(case)), {})
        endpoint_id = str(first.get("endpoint_id") or (first.get("endpoint") or {}).get("id") or "")
    collection_id = ctx.endpoint_collections.get(endpoint_id, "")
    return ctx.collection_names.get(collection_id, "")


def case_type(case: dict, _ctx: ExportContext | None = None) -> str:
    """API, Flow, or Manual."""
    return "Manual" if _is_manual(case) else "Flow" if _is_flow(case) else "API"


def _result(field_name: str) -> Callable[[dict, ExportContext], str]:
    """Cell reader for one result field."""
    def cell(case: dict, ctx: ExportContext) -> str:
        """Return the case's result field, or empty."""
        return str((ctx.results.get(str(case.get("id"))) or {}).get(field_name) or "")
    return cell


def _business_requirements(case: dict, ctx: ExportContext) -> str:
    """Linked business requirement text, else the case's own requirements text."""
    req_id = case.get("business_requirement_id")
    if req_id and str(req_id) in ctx.requirements:
        return str(ctx.requirements[str(req_id)].get("content", ""))
    return str(case.get("business_requirements") or "")


def _technical_request(case: dict) -> dict:
    """The single-case request used by the technical columns."""
    return {} if _is_flow(case) else (case.get("request") or {})


COLUMNS: list[Column] = [
    Column("case_id", "Case ID", "case", True, lambda c, _: str(c.get("id") or "")),
    Column("project", "Project", "case", True, lambda _c, ctx: ctx.project_name),
    Column("feature", "Feature", "case", True, feature),
    Column("title", "Case title", "case", True, lambda c, _: str(c.get("name") or "")),
    Column("steps", "Case steps", "case", True, case_steps),
    Column("overview", "Case overview", "case", True, lambda c, _: str(c.get("description") or "")),
    Column("test_data", "Test data", "case", True, test_data),
    Column("expected", "Expected outcome", "case", True, expected_outcome),
    Column("actual", "Actual outcome", "results", True, _result("actual")),
    Column("status", "Execution status", "results", True, _result("status")),
    Column("remarks", "Remarks", "results", True, _result("remarks")),
    Column("executed_by", "Executed by", "results", False, _result("by")),
    Column("executed_at", "Executed at", "results", False, _result("at")),
    Column("case_type", "Case type", "more", False, case_type),
    Column("requirement_refs", "Requirement refs", "more", False,
           lambda c, _: "; ".join(str(item) for item in c.get("requirement_refs") or [])),
    Column("technique_tags", "Technique tags", "more", False,
           lambda c, _: "; ".join(str(item) for item in c.get("technique_tags") or [])),
    Column("source_request", "Source request", "more", False, lambda c, _: str(c.get("source_endpoint_name") or "")),
    # Technical columns keep the original export's names and JSON cells.
    Column("test_case_id", "test_case_id", "technical", False, lambda c, _: str(c.get("id") or "")),
    Column("name", "name", "technical", False, lambda c, _: str(c.get("name") or "")),
    Column("type", "type", "technical", False, lambda c, _: str(c.get("type") or "")),
    Column("description", "description", "technical", False, lambda c, _: str(c.get("description") or "")),
    Column("business_requirements", "business_requirements", "technical", False, _business_requirements),
    Column("technique_tags_json", "technique_tags_json", "technical", False, lambda c, _: _json(c.get("technique_tags") or [])),
    Column("requirement_refs_json", "requirement_refs_json", "technical", False, lambda c, _: _json(c.get("requirement_refs") or [])),
    Column("is_flow", "is_flow", "technical", False, lambda c, _: str(_is_flow(c))),
    Column("source_endpoint_id", "source_endpoint_id", "technical", False, lambda c, _: str(c.get("source_endpoint_id") or "")),
    Column("source_endpoint_name", "source_endpoint_name", "technical", False, lambda c, _: str(c.get("source_endpoint_name") or "")),
    Column("request_method", "request_method", "technical", False,
           lambda c, _: str(_technical_request(c).get("method", "GET")) if _technical_request(c) else ""),
    Column("request_url", "request_url", "technical", False, lambda c, _: str(_technical_request(c).get("url", ""))),
    Column("request_headers_json", "request_headers_json", "technical", False, lambda c, _: _json(_technical_request(c).get("headers"))),
    Column("request_query_params_json", "request_query_params_json", "technical", False,
           lambda c, _: _json(_technical_request(c).get("query_params"))),
    Column("request_body_json", "request_body_json", "technical", False, lambda c, _: _json(_technical_request(c).get("body"))),
    Column("assertions_json", "assertions_json", "technical", False,
           lambda c, _: "" if _is_manual(c) else _json(c.get("assertions"))),
    Column("steps_json", "steps_json", "technical", False,
           lambda c, _: _json(c.get("steps")) if _is_flow(c) else _json(c.get("manual_steps")) if _is_manual(c) else ""),
]
COLUMNS_BY_KEY = {column.key: column for column in COLUMNS}
DEFAULT_COLUMNS = [column.key for column in COLUMNS if column.default]
TECHNICAL_COLUMNS = [column.key for column in COLUMNS if column.group == "technical"]
RESULT_COLUMNS = {column.key for column in COLUMNS if column.group == "results"}


def guard_cell(value: str) -> str:
    """Prefix a cell that a spreadsheet would run as a formula with an apostrophe."""
    return "'" + value if value.startswith(FORMULA_PREFIXES) else value


def build_csv(cases: list[dict], columns: list[str], ctx: ExportContext, *, bom: bool = True, guard: bool = True) -> bytes:
    """Write the selected columns for each case as CSV bytes.

    Args:
        cases (list[dict]): Cases in export order.
        columns (list[str]): Registry keys; written in registry order.
        ctx (ExportContext): Lookups and results.
        bom (bool): Start with a UTF-8 byte order mark so Excel reads UTF-8.
        guard (bool): Neutralize cells that would run as spreadsheet formulas.

    Returns:
        bytes: UTF-8 CSV.
    """
    wanted = set(columns)
    chosen = [column for column in COLUMNS if column.key in wanted]
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([column.header for column in chosen])
    for case in cases:
        cells = [column.cell(case, ctx) for column in chosen]
        writer.writerow([guard_cell(cell) for cell in cells] if guard else cells)
    data = output.getvalue().encode("utf-8")
    return (b"\xef\xbb\xbf" + data) if bom else data


def _status_label(status: object) -> str:
    """Capitalized execution status, such as ``Passed``."""
    text = str(status or "").strip().replace("_", " ")
    return text[:1].upper() + text[1:] if text else ""


def automated_actual(outcome: dict) -> str:
    """Actual outcome of an automated or recorded result: HTTP status, then detail or error."""
    parts = []
    http_status = outcome.get("http_status", outcome.get("response_status"))
    if isinstance(http_status, int):
        parts.append(f"HTTP {http_status}")
    for key in ("failure_reason", "assertion_detail", "error"):
        text = str(outcome.get(key) or "").strip()
        if text and text not in parts:
            parts.append(text)
            if key == "failure_reason":
                break
    return "\n".join(parts)


def _timestamp_key(value: object) -> str:
    """Comparable UTC timestamp text: ``YYYY-MM-DDTHH:MM:SS`` plus fraction."""
    text = str(value or "").strip().replace(" ", "T")
    for suffix in ("Z", "+00:00"):
        if text.endswith(suffix):
            text = text[: -len(suffix)]
    return text


def latest_results(case_ids: list[str], executions: dict[str, dict], runs: list[dict]) -> dict[str, dict]:
    """Each case's latest result: its newest execution or newest run verdict.

    Args:
        case_ids (list[str]): Cases being exported.
        executions (dict[str, dict]): Newest execution per case (``status``,
            ``response_status``, ``assertion_detail``, ``failure_reason``,
            ``created_at``).
        runs (list[dict]): Run records with their ``results`` verdicts.

    Returns:
        dict[str, dict]: Result fields per case; cases never run are
        ``Not executed``.
    """
    wanted = set(case_ids)
    verdicts: dict[str, tuple[dict, dict]] = {}
    for run in runs or []:
        for case_id, entry in (run.get("results") or {}).items():
            if case_id not in wanted or not isinstance(entry, dict) or not entry.get("status"):
                continue
            current = verdicts.get(case_id)
            if current is None or _timestamp_key(entry.get("at")) > _timestamp_key(current[0].get("at")):
                verdicts[case_id] = (entry, run)
    results = {}
    for case_id in case_ids:
        execution = executions.get(case_id)
        verdict = verdicts.get(case_id)
        if verdict and (not execution or _timestamp_key(verdict[0].get("at")) >= _timestamp_key(execution.get("created_at"))):
            entry, run = verdict
            results[case_id] = {
                "status": _status_label(entry.get("status")),
                "actual": str(entry.get("failure_reason") or ""),
                "remarks": str(entry.get("remarks") or ""),
                "by": str(entry.get("by") or ""), "at": str(entry.get("at") or ""),
                "run": str(run.get("name") or ""),
            }
        elif execution:
            results[case_id] = {
                "status": _status_label(execution.get("status")), "actual": automated_actual(execution),
                "remarks": "", "by": "", "at": str(execution.get("created_at") or ""),
            }
        else:
            results[case_id] = {"status": "Not executed", "actual": "", "remarks": "", "by": "", "at": ""}
    return results


def run_results(case_ids: list[str], run: dict) -> dict[str, dict]:
    """Result fields per case from one run: its verdict, else its automated outcome.

    Cases outside the run are ``Not in run``; cases without a result are
    ``Not executed``.
    """
    members = {str(item) for item in run.get("case_ids") or []}
    outcomes = {}
    for outcome in run.get("outcomes") or []:
        if isinstance(outcome, dict) and outcome.get("test_case_id"):
            outcomes[str(outcome["test_case_id"])] = outcome  # the last outcome wins
    results = {}
    for case_id in case_ids:
        if case_id not in members:
            results[case_id] = {"status": "Not in run", "actual": "", "remarks": "", "by": "", "at": ""}
            continue
        verdict = (run.get("results") or {}).get(case_id)
        outcome = outcomes.get(case_id)
        if isinstance(verdict, dict) and verdict.get("status"):
            results[case_id] = {
                "status": _status_label(verdict.get("status")),
                "actual": str(verdict.get("failure_reason") or "") or (automated_actual(outcome) if outcome else ""),
                "remarks": str(verdict.get("remarks") or ""),
                "by": str(verdict.get("by") or ""), "at": str(verdict.get("at") or ""),
            }
        elif outcome:
            results[case_id] = {
                "status": _status_label(outcome.get("status")), "actual": automated_actual(outcome),
                "remarks": "", "by": str(run.get("started_by") or ""), "at": str(outcome.get("at") or ""),
            }
        else:
            results[case_id] = {"status": "Not executed", "actual": "", "remarks": "", "by": "", "at": ""}
    return results
