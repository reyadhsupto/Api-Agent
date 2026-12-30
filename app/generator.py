"""
Generates AI-powered test cases from a parsed cURL.

Accepts:
    parsed_curl (dict): Parsed request components.
    business_requirements (str | None): Optional business rules.

Returns:
    list[dict]: Test cases with type, name, description, request, expected values.
"""

import ast
import logging
import os
import re
import json
import requests

from app.quota import consume_llm_call
from app.script_facts import prompt_script_summary, saved_variable_names
from urllib.parse import parse_qsl, urlsplit, urlunsplit


logger = logging.getLogger(__name__)
LLM_HTTP_TIMEOUT_SECONDS = 20 * 60


MANUAL_TEXT_FIELDS = ("expected_result", "test_data")


def _normalize_manual_fields(case: dict) -> None:
    """Keep a general case's expected_result and test_data as trimmed strings.

    Missing values become empty strings; lists become one line per item and
    other values are JSON-encoded, so a model's structured answer still reads.
    """
    for key in MANUAL_TEXT_FIELDS:
        value = case.get(key)
        if value is None:
            case[key] = ""
        elif isinstance(value, list):
            case[key] = "\n".join(str(item).strip() for item in value if str(item).strip())
        elif not isinstance(value, str):
            case[key] = json.dumps(value, ensure_ascii=False)
        else:
            case[key] = value.strip()


_STRICT_JSON_INSTRUCTION = (
    "Output strict JSON using only JSON values. Never use JavaScript or other executable syntax, "
    "including .repeat(), string concatenation with +, template literals, comments, undefined, or NaN. "
    "Represent boundary inputs as ordinary quoted JSON strings or numbers; keep example values concise. "
    "For example, do not write `\"a\".repeat(255) + \"@example.com\"`; use a short literal such as `\"aaa@example.com\"`."
)


def _output_token_limit() -> int:
    """Read a shared configurable generation ceiling for supported providers."""
    try:
        return min(max(int(os.getenv("API_AGENT_LLM_MAX_OUTPUT_TOKENS", "6000")), 256), 50000)
    except ValueError:
        return 16000


def generate_test_cases(
    parsed_curl: dict | None = None,
    business_requirements: str | None = None,
    example_test_cases: list[dict] | None = None,
    endpoints: list[dict] | None = None,
    trace: dict | None = None,
) -> list:
    """
    Generate test cases using free-tier LLM providers with fallback.

    Args:
        parsed_curl (dict | None): One request, retained for older clients.
        business_requirements (str | None): Optional business logic text.
        example_test_cases (list[dict] | None): Existing cases used as generation examples.
        endpoints (list[dict] | None): Requests to cover in one generation action.

    Returns:
        list: Generated test case dictionaries.
    """
    prompt = _build_prompt(
        endpoints if endpoints is not None else (parsed_curl or {}),
        business_requirements,
        example_test_cases,
    )
    generated_text = _call_llm_with_fallback(prompt, trace)
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": generated_text})
    cases, questions = _parse_generation_output(generated_text, trace=trace)
    if trace is not None:
        trace["clarification_questions"] = questions
    return cases


def generate_general_test_cases(
    business_requirements: str,
    trace: dict | None = None,
) -> list[dict]:
    """Generate human-readable scenarios that testers execute and mark manually."""
    prompt = (
        "Create general software test scenarios from the business requirements only. "
        "These are manual scenarios and must not contain HTTP requests, endpoints, assertions, "
        "response mappings, or executable API data. Each case needs name, type, description, "
        "ordered manual_steps as an array of concise human-readable strings, expected_result (the "
        "observable outcome that makes the scenario pass, as a short string), test_data (the input "
        "values the tester uses, as a short string, or an empty string when none are needed), "
        "technique_tags, and requirement_refs. Keep each independent scenario separate: distinct input values, "
        "boundaries, outcomes, and requirement behaviors must not be combined into one case. "
        "Return a JSON object with test_cases and clarification_questions. Ask concise questions "
        "when requirements are ambiguous; otherwise use an empty clarification_questions array. "
        "Also return coverage_summary with requirements (ref, statement, status, note) and "
        "unsupported_coverage. Preserve explicit requirement IDs exactly; for unnumbered atomic "
        "requirements assign stable REQ-001 style labels within this response. Report uncovered "
        "or ambiguous requirements. Only claim branch/statement coverage if the supplied context "
        "supports it; otherwise list it as unsupported. "
        f"{_STRICT_JSON_INSTRUCTION}\nBusiness requirements:\n{business_requirements}"
    )
    raw = _call_llm_with_fallback(prompt, trace)
    cases, questions = _parse_generation_output(raw, validate=False, trace=trace)
    for case in cases:
        if not isinstance(case, dict):
            raise ValueError("Each general scenario must be a JSON object.")
        steps = case.get("manual_steps") or case.get("steps")
        if not isinstance(steps, list) or not steps or any(not isinstance(step, str) or not step.strip() for step in steps):
            raise ValueError("Each general scenario needs one or more human-readable manual_steps.")
        case["manual_steps"] = [step.strip() for step in steps]
        _normalize_manual_fields(case)
        case.pop("steps", None)
        case.pop("request", None)
        case.pop("assertions", None)
        case.pop("variable_mappings", None)
        case.pop("expected_status", None)
        case.pop("expected_body_contains", None)
        case.pop("is_flow", None)
        case["case_kind"] = "general"
    _validate_general_cases(cases)
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": raw, "clarification_questions": questions})
    return cases


def refine_generated_cases(
    cases: list[dict], answers: dict[str, str], trace: dict | None = None,
) -> list[dict]:
    """Create a new, refined output using user answers while preserving source output."""
    prompt = (
        "Refine the supplied test cases using the user's answers to the clarification questions. "
        "Return a complete refined case set in the same order. For each revised case, copy its input id into source_case_id; set source_case_id null for newly added cases. Preserve each original case kind and structure. "
        "Keep independent scenarios separate; never combine distinct input values, branches, or expected outcomes into one test case. Preserve technique_tags and requirement_refs unless the clarification changes their meaning. "
        "Ask additional clarification_questions only if important ambiguity remains; otherwise return an empty array. "
        "For general cases, retain manual_steps, expected_result and test_data and omit request/assertion/mapping data. For API cases, "
        "retain executable request or flow structure. Return JSON with test_cases, clarification_questions, "
        "and coverage_summary (requirements and unsupported_coverage); report remaining gaps honestly. "
        f"{_STRICT_JSON_INSTRUCTION}\nOriginal cases:\n{json.dumps(cases, ensure_ascii=False)}\n"
        f"Clarification answers:\n{json.dumps(answers, ensure_ascii=False)}"
    )
    raw = _call_llm_with_fallback(prompt, trace)
    refined, questions = _parse_generation_output(raw, validate=False, trace=trace)
    for original, updated in zip(cases, refined):
        if isinstance(original, dict) and isinstance(updated, dict) and original.get("source_case_id"):
            updated.setdefault("source_case_id", original["source_case_id"])
    if any(item.get("case_kind") == "general" for item in cases if isinstance(item, dict)):
        for index, case in enumerate(refined):
            original = cases[index] if index < len(cases) else {}
            if original.get("case_kind") == "general" or case.get("case_kind") == "general" or "manual_steps" in case:
                case["case_kind"] = "general"
                case["manual_steps"] = case.get("manual_steps") or case.get("steps") or original.get("manual_steps", [])
                for key in MANUAL_TEXT_FIELDS:
                    if key not in case and isinstance(original, dict) and key in original:
                        case[key] = original[key]
                _normalize_manual_fields(case)
                case.pop("steps", None)
                for key in ("request", "assertions", "variable_mappings", "expected_status", "expected_body_contains", "is_flow"):
                    case.pop(key, None)
        _validate_general_cases([item for item in refined if item.get("case_kind") == "general"])
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": raw, "clarification_questions": questions})
    return refined


def _validate_general_cases(cases: list[dict]) -> None:
    """Validate the manual-only shape used by requirements-based scenarios."""
    if not cases:
        raise ValueError("LLM response must contain at least one general test scenario.")
    for index, case in enumerate(cases, start=1):
        if not isinstance(case.get("name"), str) or not case["name"].strip():
            raise ValueError(f"General test case {index} needs a name.")
        for field in ("type", "description"):
            if not isinstance(case.get(field), str) or not case[field].strip():
                raise ValueError(f"General test case {index} needs a non-empty {field}.")
        steps = case.get("manual_steps")
        if not isinstance(steps, list) or not steps or any(not isinstance(item, str) or not item.strip() for item in steps):
            raise ValueError(f"General test case {index} needs ordered manual_steps.")


def _normalize_clarification_questions(value) -> list[str]:
    """Normalize model clarification strings or question objects for the UI."""
    if not isinstance(value, list):
        raise ValueError("clarification_questions must be an array.")
    questions = []
    for index, item in enumerate(value, start=1):
        if isinstance(item, str):
            question = item.strip()
        elif isinstance(item, dict):
            question = str(item.get("question") or item.get("text") or "").strip()
            context = str(item.get("context") or "").strip()
            if question and context:
                question = f"{question} (Context: {context})"
        else:
            raise ValueError(
                f"Clarification question {index} must be a string or an object with a question field."
            )
        if not question:
            raise ValueError(f"Clarification question {index} is empty or missing its question text.")
        questions.append(question)
    return questions


def _parse_generation_output(
    text: str, validate: bool = True, trace: dict | None = None,
) -> tuple[list, list[str]]:
    """Normalize an envelope or legacy array into test cases and questions."""
    parsed = _parse_generated_json(text)
    if isinstance(parsed, list):
        cases, questions = parsed, []
        coverage_summary = None
    elif isinstance(parsed, dict):
        cases = parsed.get("test_cases")
        questions = _normalize_clarification_questions(parsed.get("clarification_questions", []))
        coverage_summary = parsed.get("coverage_summary")
        if not isinstance(cases, list):
            raise ValueError("Generation response object must contain a test_cases array.")
    else:
        raise ValueError("Generation response must be a JSON array or object envelope.")
    if validate:
        _validate_generated_cases(cases)
    for case in cases:
        if isinstance(case, dict):
            case["technique_tags"] = _string_list(case.get("technique_tags", case.get("tags", [])))
            case["requirement_refs"] = _string_list(
                case.get("requirement_refs", case.get("requirement_ids", []))
            )
    if trace is not None:
        trace["coverage_summary"] = coverage_summary if isinstance(coverage_summary, dict) else None
    return cases, questions


def _string_list(value) -> list[str]:
    """Normalize optional model metadata to a de-duplicated list of strings."""
    if not isinstance(value, list):
        return []
    result = []
    for item in value:
        text = str(item).strip()
        if text and text not in result:
            result.append(text)
    return result


def generate_test_case_revision(
    baseline_cases: list[dict],
    endpoints: list[dict],
    previous_requirements: str,
    release_notes: str,
    trace: dict | None = None,
    prior_release_notes: str = "",
    project_brief_context: str = "",
) -> list[dict]:
    """Generate a complete release suite from an immutable case baseline."""
    endpoint_context = [{
        "id": str(item.get("id", "")), "name": item.get("name", ""),
        "method": item.get("method", "GET"), "url": item.get("url", ""),
        "headers": item.get("headers", {}), "query_params": item.get("query_params", {}),
        "body": item.get("body"),
    } for item in endpoints]
    baseline_context = []
    for case in baseline_cases:
        clean = {key: case.get(key) for key in (
            "id", "name", "type", "description", "is_flow", "source_endpoint_id",
            "source_endpoint_name", "request", "steps", "manual_steps", "case_kind",
            "assertions", "business_requirements", "case_collection_id", "case_collection_name",
            "technique_tags", "requirement_refs",
        ) if key in case}
        baseline_context.append(clean)
    prompt = (
        "You are revising a complete test suite for a new software release. Return every baseline case, "
        "updated where the changed endpoints or release notes require it, and add useful cases for new behavior. "
        "Do not mutate or omit baseline cases merely to reduce output. For every retained/revised baseline case, "
        "copy its exact id into source_case_id. New cases must use source_case_id null. Assign unique temporary ids. "
        "Keep one independent scenario per case. Never combine boundary values or distinct expected outcomes in one case; below, exactly-at, and above-threshold values are separate cases. Preserve each baseline case's technique_tags and requirement_refs unless its behavior changes. Establish coverage of atomic requirements first, then add only justified dependency-driven flows and supplementary edge/branch cases. Do not merge cases to reduce output. "
        "Preserve general/manual cases as case_kind general with ordered human-readable manual_steps and no request, mapping, or assertion data. For each API single case, use a request object. For each API flow, use ordered steps with step_order, endpoint_id, "
        "endpoint, assertions, and variable_mappings. Use selected endpoints for updated behavior and preserve baseline "
        "endpoint definitions for unchanged requests not selected. Preserve useful assertions and mappings, update obsolete "
        "behavior, and include unchanged cases. Flow mappings transfer a prior response value directly into a later "
        "request only: `to` must be `headers.NAME`, `request.query.NAME`, `request.path.NAME`, `request.body`, or "
        "`request.body.FIELD` (nested body fields are allowed). Never use `vars.*`, temporary variables, or any other "
        "destination. The first flow step must have an empty `variable_mappings` list because it has no prior response. "
        "Omit a mapping if its value is not needed by a later request.\n"
        f"{_STRICT_JSON_INSTRUCTION}\n"
        f"Prior business requirements (read-only context):\n{previous_requirements or 'None recorded'}\n"
        f"Previous release notes (carry-forward context):\n{prior_release_notes or 'None recorded'}\n"
        f"Current saved project briefs (durable context; do not treat as new release changes):\n{project_brief_context or 'None selected'}\n"
        f"New release notes (supplement prior requirements):\n{release_notes or 'None provided'}\n"
        "Treat explicit release changes as scoped updates. If they conflict with saved requirements or briefs "
        "without making the intended behavior clear, ask a concise clarification question rather than guessing. "
        "Never alter the stored briefs.\n"
        f"Selected current endpoints (optional; this list may be empty):\n{json.dumps(endpoint_context, ensure_ascii=False, separators=(',', ':'))}\n"
        f"Baseline cases:\n{json.dumps(baseline_context, ensure_ascii=False, separators=(',', ':'))}\n"
        "Return a JSON object with test_cases, clarification_questions, and coverage_summary. clarification_questions must be an array of concise strings, not objects; use an empty array when no clarification is needed. coverage_summary.requirements contains {ref, statement, status, note}; unsupported_coverage lists claims that lack evidence. Preserve explicit requirement IDs exactly; use stable REQ-001 labels for unnumbered requirements, continuing baseline labels and assigning new labels after them. Link each case with requirement_refs and technique_tags. Report uncovered/ambiguous requirements. Do not claim branch/statement coverage without supplied logic/source. Every case must contain id, source_case_id, name, type, description, technique_tags, requirement_refs, case_kind and either an API request plus assertions, an API flow with is_flow true and ordered steps, or a general case with manual_steps and no API data. Flow step_order starts at 1 and is contiguous."
    )
    generated_text = _call_llm_with_fallback(prompt, trace)
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": generated_text})
    cases, questions = _parse_generation_output(generated_text, validate=False, trace=trace)
    if trace is not None:
        trace["clarification_questions"] = questions
    baseline_by_id = {str(item.get("id")): item for item in baseline_cases}
    endpoint_catalog = {str(item.get("id")): item for item in endpoints if item.get("id") is not None}
    for baseline_case in baseline_cases:
        for step in baseline_case.get("steps", []) if isinstance(baseline_case.get("steps"), list) else []:
            endpoint = step.get("endpoint") if isinstance(step, dict) else None
            if isinstance(endpoint, dict) and endpoint.get("id") is not None:
                endpoint_catalog.setdefault(str(endpoint["id"]), endpoint)
            elif isinstance(step, dict) and step.get("endpoint_id") is not None and isinstance(endpoint, dict):
                endpoint_catalog.setdefault(str(step["endpoint_id"]), endpoint)
        source_endpoint_id = baseline_case.get("source_endpoint_id")
        request_data = baseline_case.get("request")
        if source_endpoint_id and isinstance(request_data, dict):
            endpoint_catalog.setdefault(str(source_endpoint_id), {
                **request_data,
                "id": str(source_endpoint_id),
                "name": baseline_case.get("source_endpoint_name", ""),
            })
    for case_index, case in enumerate(cases, start=1):
        original = baseline_by_id.get(str(case.get("source_case_id"))) if isinstance(case, dict) else None
        if original and original.get("case_kind") == "general":
            case["case_kind"] = "general"
            case["manual_steps"] = case.get("manual_steps") or case.get("steps") or original.get("manual_steps", [])
            case.pop("steps", None)
            for field in ("request", "assertions", "variable_mappings", "expected_status", "expected_body_contains", "is_flow"):
                case.pop(field, None)
            continue
        if not isinstance(case, dict) or not (case.get("is_flow") or isinstance(case.get("steps"), list)):
            continue
        for step_index, step in enumerate(case.get("steps", []), start=1):
            if not isinstance(step, dict):
                continue
            reference = str(step.get("endpoint_id", ""))
            endpoint = endpoint_catalog.get(reference)
            if endpoint is None and isinstance(step.get("endpoint"), dict):
                proposed = step["endpoint"]
                endpoint = next((item for item in endpoint_catalog.values()
                                 if str(item.get("method", "GET")).upper() == str(proposed.get("method", "GET")).upper()
                                 and item.get("url") == proposed.get("url")), None)
            if endpoint is None:
                raise ValueError(f"Revision flow {case_index}, step {step_index} references an unknown baseline or selected endpoint.")
            step["endpoint_id"] = str(endpoint.get("id", reference))
            step["endpoint"] = dict(endpoint)
    _validate_generated_cases(cases)
    return cases


def _validate_generated_cases(test_cases: list) -> list:
    """Validate parsed LLM cases and reject malformed output instead of fabricating cases."""
    if not isinstance(test_cases, list) or not test_cases:
        raise ValueError("LLM response must be a non-empty JSON array.")

    for index, test_case in enumerate(test_cases, start=1):
        if not isinstance(test_case, dict):
            raise ValueError(f"LLM test case {index} must be a JSON object.")
        if test_case.get("case_kind") == "general" or isinstance(test_case.get("manual_steps"), list):
            steps = test_case.get("manual_steps")
            if not isinstance(steps, list) or not steps or any(not isinstance(step, str) or not step.strip() for step in steps):
                raise ValueError(f"General test case {index} needs ordered human-readable manual_steps.")
            test_case["case_kind"] = "general"
            continue
        if test_case.get("is_flow") or "steps" in test_case:
            steps = test_case.get("steps")
            if not isinstance(steps, list) or not steps:
                raise ValueError(f"Flow test case {index} must contain a non-empty steps array.")
            step_orders = []
            for step_index, step in enumerate(steps, start=1):
                if not isinstance(step, dict):
                    raise ValueError(f"Flow test case {index}, step {step_index} must be a JSON object.")
                step_order = step.get("step_order")
                if isinstance(step_order, bool) or not isinstance(step_order, int):
                    raise ValueError(
                        f"Flow test case {index}, step {step_index} has invalid step_order; expected integer {step_index}."
                    )
                step_orders.append(step_order)
                if step_order != step_index:
                    raise ValueError(
                        f"Flow test case {index}, step {step_index} has step_order {step_order}; expected {step_index}."
                    )
                endpoint = step.get("endpoint")
                if not isinstance(endpoint, dict) or not endpoint.get("url"):
                    raise ValueError(
                        f"Flow test case {index}, step {step_index} is missing endpoint.url."
                    )
            if len(set(step_orders)) != len(step_orders):
                raise ValueError(f"Flow test case {index} contains duplicate step_order values.")
    return test_cases


def _example_case_summaries(test_cases: list[dict] | None) -> list[dict]:
    """Build compact request, scenario, and assertion context from chosen examples.

    Args:
        test_cases (list[dict] | None): Existing cases selected as generation examples.

    Returns:
        list[dict]: Prompt-safe summaries without execution results or auth headers.
    """
    summaries = []
    for case in test_cases or []:
        summary = {
            "type": case.get("type"),
            "name": case.get("name"),
            "description": case.get("description"),
            "assertions": case.get("assertions", {}),
            "technique_tags": case.get("technique_tags", []),
            "requirement_refs": case.get("requirement_refs", []),
        }
        if case.get("business_requirements"):
            summary["business_requirements"] = case["business_requirements"]
        if case.get("is_flow") or isinstance(case.get("steps"), list):
            summary["is_flow"] = True
            summary["steps"] = []
            for step in case.get("steps", []):
                endpoint = step.get("endpoint", {}) if isinstance(step, dict) else {}
                summary["steps"].append({
                    "method": endpoint.get("method"),
                    "url": endpoint.get("url"),
                    "description": step.get("description"),
                    "assertions": step.get("assertions", {}),
                    "variable_mappings": step.get("variable_mappings", []),
                })
        else:
            request = case.get("request", {}) or {}
            summary["request"] = {
                "method": request.get("method"),
                "url": request.get("url"),
                "query_params": request.get("query_params", {}),
                "body": request.get("body"),
            }
        summaries.append(summary)
    return summaries


EXAMPLES_CHAR_BUDGET_DEFAULT = 24000
EXAMPLES_CHAR_BUDGET_RANGE = (2000, 200000)
_WARNED_EXAMPLE_BUDGETS: set[str] = set()


def examples_char_budget() -> int:
    """Return how many characters of example cases a generation prompt may hold.

    Read from ``GENERATION_EXAMPLES_CHAR_BUDGET``. Unset, blank, or non-numeric
    values use the default; other values are clamped to the allowed range,
    with one warning in the log.

    Returns:
        int: The character budget for the examples block.
    """
    raw = str(os.getenv("GENERATION_EXAMPLES_CHAR_BUDGET") or "").strip().replace("_", "").replace(",", "")
    if not raw:
        return EXAMPLES_CHAR_BUDGET_DEFAULT
    low, high = EXAMPLES_CHAR_BUDGET_RANGE
    try:
        value = int(raw)
    except ValueError:
        if raw not in _WARNED_EXAMPLE_BUDGETS:
            _WARNED_EXAMPLE_BUDGETS.add(raw)
            logger.warning("GENERATION_EXAMPLES_CHAR_BUDGET=%r is not a whole number; using %d.",
                           raw, EXAMPLES_CHAR_BUDGET_DEFAULT)
        return EXAMPLES_CHAR_BUDGET_DEFAULT
    clamped = max(low, min(value, high))
    if clamped != value and raw not in _WARNED_EXAMPLE_BUDGETS:
        _WARNED_EXAMPLE_BUDGETS.add(raw)
        logger.warning("GENERATION_EXAMPLES_CHAR_BUDGET=%d is outside %d to %d; using %d.", value, low, high, clamped)
    return clamped


def _examples_prompt_text(example_test_cases: list[dict] | None, intro: str) -> str:
    """Write the examples block of a prompt, keeping it within the character budget.

    Examples are kept in the order chosen. When the next one would pass the
    budget, it and the rest are left out, and the block says how many were used,
    so choosing a whole collection cannot overflow the model's context.

    Args:
        example_test_cases: Saved cases chosen as examples.
        intro: Sentence that introduces the examples.

    Returns:
        str: The block, or an empty string when there are no examples.
    """
    summaries = _example_case_summaries(example_test_cases)
    if not summaries:
        return ""
    budget = examples_char_budget()
    kept: list[str] = []
    used = 2  # The enclosing brackets.
    for summary in summaries:
        text = json.dumps(summary, ensure_ascii=False, separators=(',', ':'))
        size = used + len(text) + (1 if kept else 0)  # A comma before every example but the first.
        if size > budget:
            break
        kept.append(text)
        used = size
    note = ""
    if len(kept) < len(summaries):
        note = (f"(The first {len(kept)} of {len(summaries)} chosen examples are shown; "
                "the rest were left out to fit the prompt size limit.)\n")
        logger.info("Generation examples trimmed to %d of %d to fit %d characters.", len(kept), len(summaries), budget)
    return f"\n{intro}\n{note}[{','.join(kept)}]\n"


def _build_prompt(
    parsed_curl: dict | list[dict],
    business_requirements: str | None,
    example_test_cases: list[dict] | None = None,
) -> str:
    """
    Build the LLM prompt for test case generation.

    Args:
        parsed_curl (dict | list[dict]): One request or a list of requests.
        business_requirements (str | None): Optional business logic text.
        example_test_cases (list[dict] | None): Existing cases used as examples.

    Returns:
        str: The prompt string.
    """
    endpoint_context = []
    for endpoint in parsed_curl if isinstance(parsed_curl, list) else [parsed_curl]:
        summary = {
            "method": endpoint.get("method", "GET"),
            "url": endpoint.get("url", ""),
            "headers": endpoint.get("headers", {}),
            "query_params": endpoint.get("query_params", {}),
            "body": endpoint.get("body"),
        }
        if endpoint.get("id") is not None:
            summary["source_endpoint_id"] = str(endpoint["id"])
        if endpoint.get("name"):
            summary["name"] = endpoint["name"]
        script = prompt_script_summary(endpoint)
        checks = {
            key: script[key] for key in ("expected_statuses", "checked_fields", "test_names")
            if script and script.get(key)
        }
        if checks:
            summary["script_checks"] = checks
        endpoint_context.append(summary)

    examples_text = _examples_prompt_text(
        example_test_cases,
        "Existing test cases to use as examples of scenario style and coverage. "
        "Generate additional cases for the target request; do not copy or return these examples:",
    )

    return (
        "You are a senior software test engineer specializing in backend application testing. Generate independent single-request test cases "
        "for every endpoint in the supplied list. First decompose the supplied requirements into atomic behaviors and ensure each is represented "
        "by one or more independently executable cases. Each case tests one scenario and one meaningful input/outcome combination. "
        "Never combine multiple boundary values or outcomes into one case: for example, below, exactly-at, and above-threshold values are three cases. "
        "Use BVA as a technique tag for boundary cases. Do not create multi-request flows in Single mode. Cover relevant positive, negative, edge, "
        "and evidence-supported race scenarios. The current executor runs requests sequentially, so do not claim concurrent race coverage unless "
        "the test is still independently executable and explicitly describes the external concurrency requirement.\n"
        f"{_STRICT_JSON_INSTRUCTION}\n"
        "Generate concise cases per endpoint based on distinct requirement behaviors; do not pad the suite with redundant cases or omit any endpoint. When an "
        "endpoint has source_endpoint_id, copy that exact ID into every case for it. Keep the "
        "request method and URL aligned with the endpoint; vary request data only as needed by the scenario. "
        "An endpoint's optional script_checks come from its saved post-response script (expected status codes, "
        "response fields it checks, and its test names); treat them as evidence of the expected successful "
        "behaviour, not as the only cases to write.\n"
        "For every independent required field, rule, branch, or boundary, create separate cases for distinct conditions and expected outcomes. "
        "A single case must not list multiple alternative values as separate steps. Include additional edge or negative cases only when relevant.\n"
        f"\nEndpoints:\n{json.dumps(endpoint_context, ensure_ascii=False, separators=(',', ':'))}\n"
        f"Business Requirements: {business_requirements or 'None provided'}\n"
        f"{examples_text}\n"
        "Return a JSON object with test_cases, clarification_questions, and coverage_summary. Ask concise questions for important ambiguity in requirements or endpoint behavior while still providing the best draft; otherwise use an empty questions array. coverage_summary has requirements, an array of {ref, statement, status, note}, and unsupported_coverage, an array of coverage claims that cannot be supported by the supplied context. Preserve explicit requirement IDs exactly; assign stable REQ-001 style references to atomic requirements without IDs. Link every case using requirement_refs. Report uncovered and ambiguous requirements rather than implying full coverage. Only claim branch/statement coverage when supplied logic or source supports the claim. Each test case has:\n"
        "- id: unique string like \"tc_1\"\n"
        "- source_endpoint_id: exact endpoint ID when one is supplied\n"
        "- type: one of \"positive\", \"negative\", \"edge\", \"race\"\n"
        "- technique_tags: array such as [\"BVA\", \"negative\"]\n"
        "- requirement_refs: array of explicit requirement IDs or generated REQ-001 labels\n"
        "- name: descriptive test name\n"
        "- description: what this test validates\n"
        "- request: the full request object with method, url, headers, body\n"
        "- expected_status: expected HTTP status code (integer)\n"
        "- expected_body_contains: string that should appear in response body (optional)\n"
    )


_DEFAULT_PROVIDER_ORDER = ("anthropic", "amd", "openrouter", "groq", "cohere", "huggingface")
_SUPPORTED_PROVIDERS = set(_DEFAULT_PROVIDER_ORDER)

ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages"
ANTHROPIC_API_VERSION = "2026-10-21"
ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01"
# Models that accept the server-side refusal fallback in its "default" form.
_ANTHROPIC_FALLBACK_MODELS = {
    "claude-opus-5-5", "claude-opus-5", "claude-fable-5-2", "claude-fable-5-1", "claude-sonnet-5-5",
}
_ANTHROPIC_EFFORTS = {"low", "medium", "high", "xhigh", "max"}


def _configured_provider_order() -> list[str]:
    """Return the validated provider precedence from the environment."""
    configured = os.getenv("LLM_PROVIDER_ORDER", ",".join(_DEFAULT_PROVIDER_ORDER))
    providers = [item.strip().lower() for item in configured.split(",") if item.strip()]
    unknown = sorted(set(providers) - _SUPPORTED_PROVIDERS)
    if unknown:
        raise RuntimeError(
            "LLM_PROVIDER_ORDER contains unsupported provider(s): "
            f"{', '.join(unknown)}. Supported providers: {', '.join(_DEFAULT_PROVIDER_ORDER)}."
        )
    if not providers:
        raise RuntimeError("LLM_PROVIDER_ORDER must contain at least one provider name.")
    return list(dict.fromkeys(providers))


def _provider_api_key(provider: str) -> str | None:
    """Read the API key for a provider without exposing it in errors or logs."""
    variable = {
        "anthropic": "ANTHROPIC_API_KEY",
        "amd": "AMD_API_KEY",
        "openrouter": "OPENROUTER_API_KEY",
        "groq": "GROQ_API_KEY",
        "cohere": "COHERE_API_KEY",
        "huggingface": "HUGGINGFACE_API_KEY",
    }[provider]
    return os.getenv(variable) or None


def _provider_model(provider: str) -> str:
    """Read the configured model ID for a provider."""
    defaults = {
        "anthropic": "claude-opus-5-5",
        "amd": "Gemma-4-31B-IT",
        "openrouter": "nvidia/nemotron-3-ultra-550b-a55b:free",
        "cohere": "command-r",
        "huggingface": "meta-llama/Llama-3.1-8B-Instruct",
    }
    variable = {
        "anthropic": "ANTHROPIC_MODEL",
        "amd": "AMD_MODEL",
        "openrouter": "OPENROUTER_MODEL",
        "cohere": "COHERE_MODEL",
        "huggingface": "HUGGINGFACE_MODEL",
    }.get(provider)
    return ((os.getenv(variable) or defaults[provider]).strip() if variable else "")


def _raise_for_provider_status(response: requests.Response, provider: str, api_key: str) -> None:
    """Raise for a non-2xx provider response, keeping the provider's own reason.

    ``response.raise_for_status()`` reports only the status and URL. The
    provider's JSON error message (``error.message``, ``error`` or ``message``)
    says what was wrong, so it is added, shortened to 300 characters, with the
    API key removed in case the provider echoed it.

    Args:
        response: The provider's HTTP response.
        provider: Provider name, for the message.
        api_key: The key sent, removed from the message if present.

    Raises:
        requests.HTTPError: When the status is 4xx or 5xx; ``response`` is kept.
    """
    if response.status_code < 400:
        return
    reason = ""
    try:
        body = response.json()
    except ValueError:
        body = None
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict):
            reason = str(error.get("message") or error.get("type") or "")
        elif error:
            reason = str(error)
        reason = reason or str(body.get("message") or body.get("detail") or "")
    if not reason:
        reason = (response.text or "").strip()
    reason = " ".join(reason.split())
    if api_key:
        reason = reason.replace(api_key, "[redacted]")
    if len(reason) > 300:
        reason = reason[:297] + "..."
    message = f"{provider} HTTP {response.status_code}"
    if reason:
        message += f": {reason}"
    raise requests.HTTPError(message, response=response)


def _openai_compatible_call(
    provider: str, messages: list[dict], api_key: str, max_tokens: int,
) -> dict:
    """Call AMD, OpenRouter, or Groq using their chat-completions interface."""
    if provider == "amd":
        url = "https://api.tokenlab.amd.com/v1/chat/completions"
        model = _provider_model(provider)
    elif provider == "openrouter":
        url = "https://openrouter.ai/api/v1/chat/completions"
        model = _provider_model(provider)
    else:
        url = "https://api.groq.com/openai/v1/chat/completions"
        model = _groq_get_best_model(api_key, url)

    response = requests.post(
        url,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json={
            "model": model,
            "messages": messages,
            "temperature": 0.3,
            "max_tokens": max_tokens,
        },
        timeout=LLM_HTTP_TIMEOUT_SECONDS,
    )
    _raise_for_provider_status(response, provider, api_key)
    payload = response.json()
    choice = payload["choices"][0]
    message = choice.get("message") or {}
    content = message.get("content")
    if not isinstance(content, str) or not content.strip():
        finish_reason = choice.get("finish_reason")
        detail = f"finish_reason={finish_reason or 'none'}, max_tokens={max_tokens}"
        if message.get("reasoning") and finish_reason == "length":
            detail += "; the model spent the output limit on reasoning"
        raise ValueError(f"{provider} returned an empty assistant message ({detail}).")
    reported_model = payload.get("model")
    return {
        "content": content.strip(),
        "provider_metadata": {
            "provider": provider,
            # AMD model IDs are the requested Token Lab catalog IDs. Preserve
            # that configured value even if the gateway reports a provider alias.
            "model": model if provider == "amd" else reported_model or model,
            "reported_model": reported_model if provider == "amd" and reported_model != model else None,
            "finish_reason": choice.get("finish_reason"),
            "usage": payload.get("usage"),
        },
    }


def _anthropic_effort() -> str | None:
    """
    Read the configured Anthropic effort level.

    Returns:
        str | None: A supported effort value, or None when ANTHROPIC_EFFORT is blank.

    Raises:
        RuntimeError: If ANTHROPIC_EFFORT names an unsupported level.
    """
    value = os.getenv("ANTHROPIC_EFFORT", "high").strip().lower()
    if not value:
        return None
    if value not in _ANTHROPIC_EFFORTS:
        raise RuntimeError(
            f"ANTHROPIC_EFFORT must be one of: {', '.join(sorted(_ANTHROPIC_EFFORTS))}, or blank."
        )
    return value


def _anthropic_call(messages: list[dict], api_key: str, max_tokens: int) -> dict:
    """
    Call the Anthropic Messages API and normalize the reply like other providers.

    System-role messages are joined into the top-level ``system`` field because the
    Messages API does not accept them as the first conversation turn. Sampling
    parameters are not sent: API version 2026-10-21 rejects them.

    Args:
        messages (list[dict]): Ordered system/user/assistant messages with string content.
        api_key (str): The Anthropic API key, sent only in the ``x-api-key`` header.
        max_tokens (int): Completion ceiling, which includes adaptive thinking tokens.

    Returns:
        dict: ``content`` text plus ``provider_metadata`` (provider, model, finish
        reason, usage, and the Anthropic request ID).

    Raises:
        ValueError: If no user/assistant messages remain or the reply has no text.
        RuntimeError: If the model declines the request, so the next provider is tried.
        requests.HTTPError: For non-2xx API responses.
    """
    system_parts = [
        str(message.get("content") or "").strip()
        for message in messages
        if message.get("role") == "system"
    ]
    conversation = [
        {"role": message.get("role"), "content": str(message.get("content") or "")}
        for message in messages
        if message.get("role") in {"user", "assistant"}
    ]
    if not conversation:
        raise ValueError("anthropic requires at least one user message.")

    model = _provider_model("anthropic")
    headers = {
        "x-api-key": api_key,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "content-type": "application/json",
    }
    payload: dict = {"model": model, "max_tokens": max_tokens, "messages": conversation}
    system = "\n\n".join(part for part in system_parts if part)
    if system:
        payload["system"] = system
    effort = _anthropic_effort()
    if effort:
        payload["output_config"] = {"effort": effort}
    fallback_enabled = os.getenv("ANTHROPIC_SERVER_FALLBACK", "true").strip().lower() not in {"0", "false", "no", "off"}
    if fallback_enabled and model in _ANTHROPIC_FALLBACK_MODELS:
        headers["anthropic-beta"] = ANTHROPIC_FALLBACK_BETA
        payload["fallbacks"] = "default"

    response = requests.post(
        ANTHROPIC_MESSAGES_URL, headers=headers, json=payload, timeout=LLM_HTTP_TIMEOUT_SECONDS,
    )
    _raise_for_provider_status(response, "anthropic", api_key)
    body = response.json()
    stop_reason = body.get("stop_reason")
    if stop_reason == "refusal":
        details = body.get("stop_details") or {}
        category = details.get("category") or "unspecified"
        raise RuntimeError(f"anthropic declined the request (category: {category}).")
    content = "".join(
        block.get("text", "")
        for block in body.get("content") or []
        if isinstance(block, dict) and block.get("type") == "text"
    )
    if not content.strip():
        raise ValueError(f"anthropic returned no text content (stop_reason={stop_reason or 'none'}, max_tokens={max_tokens}).")
    return {
        "content": content.strip(),
        "provider_metadata": {
            "provider": "anthropic",
            "model": body.get("model") or model,
            "finish_reason": stop_reason,
            "usage": body.get("usage"),
            "request_id": response.headers.get("request-id"),
        },
    }


def _call_provider(provider: str, messages: list[dict], api_key: str, max_tokens: int) -> dict:
    """Call one configured provider and normalize its response metadata."""
    if provider == "anthropic":
        return _anthropic_call(messages, api_key, max_tokens)
    if provider in {"amd", "openrouter", "groq"}:
        return _openai_compatible_call(provider, messages, api_key, max_tokens)

    prompt = "\n\n".join(
        f"{str(message.get('role', 'user')).capitalize()}: {message.get('content', '')}"
        for message in messages
    )
    if provider == "cohere":
        model = _provider_model(provider)
        response = requests.post(
            "https://api.cohere.ai/v1/generate",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"model": model, "prompt": prompt, "temperature": 0.3, "max_tokens": max_tokens},
            timeout=LLM_HTTP_TIMEOUT_SECONDS,
        )
        _raise_for_provider_status(response, provider, api_key)
        payload = response.json()
        content = payload["generations"][0]["text"] if payload.get("generations") else payload["text"]
    else:
        model = _provider_model(provider)
        response = requests.post(
            f"https://api-inference.huggingface.co/models/{model}",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"inputs": prompt, "parameters": {"max_new_tokens": max_tokens, "temperature": 0.3}},
            timeout=LLM_HTTP_TIMEOUT_SECONDS,
        )
        _raise_for_provider_status(response, provider, api_key)
        payload = response.json()
        content = payload[0]["generated_text"] if isinstance(payload, list) and payload else ""

    if not isinstance(content, str) or not content.strip():
        raise ValueError(f"{provider} returned an empty completion.")
    return {
        "content": content.strip(),
        "provider_metadata": {
            "provider": provider,
            "model": model,
            "finish_reason": None,
            "usage": payload.get("meta") if isinstance(payload, dict) else None,
        },
    }


def _chat_completion(
    messages: list[dict], max_tokens: int | None = None, trace: dict | None = None,
) -> dict:
    """Try configured providers in order and return text plus provider metadata.

    Counts once against the signed-in user's hourly LLM limit (app.quota)
    before any provider is contacted.
    """
    consume_llm_call()
    output_limit = min(max_tokens or _output_token_limit(), _output_token_limit())
    errors = []
    attempts = []
    if trace is not None:
        trace["provider_attempts"] = attempts
    for provider in _configured_provider_order():
        api_key = _provider_api_key(provider)
        if not api_key:
            continue
        try:
            result = _call_provider(provider, messages, api_key, output_limit)
            attempts.append({
                "provider": provider,
                "model": result["provider_metadata"].get("model"),
                "status": "succeeded",
            })
            return result
        except Exception as exc:
            response = getattr(exc, "response", None)
            status_code = getattr(response, "status_code", None)
            raw_response = getattr(response, "text", "") if response is not None else ""
            status = f", HTTP {status_code}" if status_code else ""
            logger.warning(
                "LLM provider %s failed%s (%s: %s); checking configured fallbacks",
                provider, status, type(exc).__name__, str(exc).replace(api_key, "[redacted]")[:400],
            )
            attempts.append({
                "provider": provider,
                "model": _provider_model(provider) or None,
                "status": "failed",
                "http_status": status_code,
                "error": str(exc).replace(api_key, "[redacted]"),
                "raw_response": raw_response,
            })
            errors.append(f"{provider}: " + str(exc).replace(api_key, "[redacted]"))
    if errors:
        raise RuntimeError("All configured LLM providers failed. " + " | ".join(errors))
    raise RuntimeError("No LLM providers are configured. Set at least one provider API key in .env.")


def _call_llm_with_fallback(prompt: str, trace: dict | None = None) -> str:
    """
    Call LLM providers in order with automatic fallback.

    Args:
        prompt (str): The prompt to send.

    Returns:
        str: Generated text from the first provider whose request succeeds.

    Raises:
        RuntimeError: If configuration is invalid or all configured providers fail.
    """
    if trace is not None:
        trace["prompt"] = prompt
    try:
        result = _chat_completion([{"role": "user", "content": prompt}], trace=trace)
    except Exception as exc:
        if trace is not None:
            attempts = trace.get("provider_attempts", [])
            raw_responses = [
                f"[{item.get('provider', 'provider')}] {item.get('raw_response')}"
                for item in attempts
                if isinstance(item, dict) and item.get("raw_response")
            ]
            trace["llm_response"] = "\n\n".join(raw_responses) or str(exc)
        raise
    if trace is not None:
        trace["provider_metadata"] = result["provider_metadata"]
        trace["llm_response"] = result["content"]
    return result["content"]


def _groq_get_best_model(api_key: str, url: str) -> str:
    """
    Fetch available Groq models and return the one with the largest context window.

    Args:
        api_key (str): Groq API key.
        url (str): Groq chat completions endpoint URL.

    Returns:
        str: Model ID with the largest context window, or fallback default.
    """
    headers = {"Authorization": f"Bearer {api_key}"}
    models_url = url.replace("/chat/completions", "/models")
    response = requests.get(models_url, headers=headers, timeout=30)
    response.raise_for_status()
    models = response.json().get("data", [])

    best_model = "llama-3.1-8b-instant"
    best_context = 0

    for model in models:
        context = model.get("context_window", 0)
        if context > best_context and model.get("active", False):
            best_context = context
            best_model = model.get("id", best_model)

    return best_model


def _groq_call(prompt: str, api_key: str, url: str) -> str:
    """
    Call Groq API using the model with the largest context window.

    Args:
        prompt (str): Input prompt.
        api_key (str): Groq API key.
        url (str): Groq chat completions endpoint URL.

    Returns:
        str: Generated completion text.
    """
    model = _groq_get_best_model(api_key, url)
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.3,
        "max_tokens": _output_token_limit(),
    }
    response = requests.post(url, headers=headers, json=payload, timeout=30)
    response.raise_for_status()
    return response.json()["choices"][0]["message"]["content"]


def _openrouter_call(prompt: str, api_key: str, url: str) -> str:
    """
    Call OpenRouter API.

    Args:
        prompt (str): Input prompt.
        api_key (str): OpenRouter API key.
        url (str): OpenRouter chat completions endpoint URL.

    Returns:
        str: Generated completion text.
    """
    model = os.getenv("OPENROUTER_MODEL", "nvidia/nemotron-3-ultra-550b-a55b:free")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    # print("output token limit:", _output_token_limit())
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.3,
        "max_tokens": _output_token_limit(),
    }
    response = requests.post(url, headers=headers, json=payload, timeout=LLM_HTTP_TIMEOUT_SECONDS)
    response.raise_for_status()
    return response.json()["choices"][0]["message"]["content"]


def openrouter_chat(
    messages: list[dict], model: str | None = None, max_tokens: int | None = None,
    return_details: bool = False,
) -> str | dict:
    """Send messages through the shared provider order.

    Args:
        messages: Ordered system/user/assistant messages for this call.
        model: Legacy thread model metadata; provider/model selection comes from environment configuration.
        max_tokens: Optional completion limit, capped by the shared configured ceiling.
        return_details: Return model, finish reason, and usage with the assistant text.

    Returns:
        Assistant message text, or details when ``return_details`` is true.
    """
    result = _chat_completion(messages, max_tokens=max_tokens)
    details = {
        "content": result["content"],
        **result["provider_metadata"],
        "provider_metadata": result["provider_metadata"],
    }
    return details if return_details else result["content"]


def _cohere_call(prompt: str, api_key: str, url: str) -> str:
    """
    Call Cohere API.

    Args:
        prompt (str): Input prompt.
        api_key (str): Cohere API key.
        url (str): Cohere API endpoint.

    Returns:
        str: Generated completion text.
    """
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {"model": "command-r", "prompt": prompt, "temperature": 0.3, "max_tokens": _output_token_limit()}
    response = requests.post(url, headers=headers, json=payload, timeout=30)
    response.raise_for_status()
    return response.json()["text"]


def _huggingface_call(prompt: str, api_key: str, url: str) -> str:
    """
    Call HuggingFace Inference API.

    Args:
        prompt (str): Input prompt.
        api_key (str): HuggingFace API key.
        url (str): HuggingFace model endpoint.

    Returns:
        str: Generated completion text.
    """
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {"inputs": prompt, "parameters": {"max_new_tokens": _output_token_limit(), "temperature": 0.3}}
    response = requests.post(url, headers=headers, json=payload, timeout=30)
    response.raise_for_status()
    return response.json()[0]["generated_text"]


def generate_flow_test_cases(
    endpoints: list,
    business_requirements: str | None = None,
    scenario_count: int | None = None,
    example_test_cases: list[dict] | None = None,
    trace: dict | None = None,
) -> list:
    """
    Generate flow test cases for a sequence of endpoints.

    Each test case represents a step in the flow where data from a previous
    endpoint's response may be used in the next endpoint's request.

    Args:
        endpoints (list): Ordered list of endpoint dicts.
        business_requirements (str | None): Optional business logic text.
        scenario_count (int | None): Deprecated compatibility argument; ignored.
        example_test_cases (list[dict] | None): Existing cases used as generation examples.

    Returns:
        list: Generated flow test case dictionaries.
    """
    prompt = _build_flow_prompt(
        endpoints, business_requirements, example_test_cases=example_test_cases,
    )
    generated_text = _call_llm_with_fallback(prompt, trace)
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": generated_text})
    cases, questions = _parse_generation_output(generated_text, validate=False, trace=trace)
    _attach_flow_endpoints(cases, endpoints)
    if trace is not None:
        trace["clarification_questions"] = questions
    return _validate_generated_cases(cases)


def _attach_flow_endpoints(test_cases: list[dict], endpoints: list[dict]) -> None:
    """Attach canonical request data to compact generated flow steps.

    Args:
        test_cases (list[dict]): Parsed cases containing compact endpoint references.
        endpoints (list[dict]): Ordered endpoint data supplied to the LLM.

    Returns:
        None: Updates each step with its canonical endpoint and stable ID.

    Raises:
        ValueError: If a generated step cannot be matched to an input endpoint.
    """
    by_id = {
        str(endpoint.get("id")): endpoint
        for endpoint in endpoints if endpoint.get("id") is not None
    }
    by_url = {
        (str(endpoint.get("method", "GET")).upper(), str(endpoint.get("url", ""))): endpoint
        for endpoint in endpoints
    }

    for case_index, case in enumerate(test_cases, start=1):
        if not isinstance(case, dict):
            raise ValueError(f"Flow test case {case_index} must be a JSON object.")
        steps = case.get("steps")
        if not isinstance(steps, list):
            raise ValueError(f"Flow test case {case_index} must contain a steps array.")
        for step_index, step in enumerate(steps, start=1):
            if not isinstance(step, dict):
                raise ValueError(f"Flow test case {case_index}, step {step_index} must be a JSON object.")
            reference = step.get("endpoint_id")
            endpoint = by_id.get(str(reference)) if reference is not None else None
            if endpoint is None and isinstance(reference, int) and not isinstance(reference, bool):
                if 1 <= reference <= len(endpoints):
                    endpoint = endpoints[reference - 1]
            if endpoint is None and isinstance(reference, str) and reference.isdigit():
                position = int(reference)
                if 1 <= position <= len(endpoints):
                    endpoint = endpoints[position - 1]
            if endpoint is None and isinstance(step.get("endpoint"), dict):
                llm_endpoint = step["endpoint"]
                endpoint = by_url.get((
                    str(llm_endpoint.get("method", "GET")).upper(),
                    str(llm_endpoint.get("url", "")),
                ))
            if endpoint is None:
                raise ValueError(
                    f"Flow test case {case_index}, step {step_index} references an unknown endpoint."
                )
            step["endpoint_id"] = endpoint.get("id", reference or step_index)
            step["endpoint"] = dict(endpoint)
            step.setdefault("description", "")
            step.setdefault("assertions", {})
            step.setdefault("variable_mappings", [])


def _validate_flow_response(text: str, endpoints: list[dict]) -> list[dict]:
    """Parse and validate flow output, attaching canonical endpoint data."""
    cases = _parse_generated_response(text, validate=False)
    _attach_flow_endpoints(cases, endpoints)
    return _validate_generated_cases(cases)


def _flow_endpoint_summary(endpoint: dict, fallback_id: int, shared_names: set[str] | None = None) -> dict:
    """Create compact, non-secret request context for a flow-generation prompt.

    Args:
        endpoint (dict): Canonical request definition.
        fallback_id (int): Stable positional reference for unsaved requests.
        shared_names (set[str] | None): Variables some request in the prompt
            saves from its response; the summary lists where this request uses them.

    Returns:
        dict: Method, URL, parameter names, a bounded body preview, and
        ``script`` facts when the request has saved scripts (see
        ``app.script_facts.prompt_script_summary``). Script values are not included.
    """
    query_params = endpoint.get("query_params", {}) or {}
    if isinstance(query_params, dict):
        query_names = list(query_params)
    elif isinstance(query_params, list):
        query_names = [
            row.get("key") for row in query_params
            if isinstance(row, dict) and row.get("key") and row.get("enabled", True)
        ]
    else:
        query_names = []
    raw_url = str(endpoint.get("url", ""))
    url_parts = urlsplit(raw_url)
    query_names = list(dict.fromkeys(query_names + [
        key for key, _ in parse_qsl(url_parts.query, keep_blank_values=True)
    ]))
    body = endpoint.get("body")
    if isinstance(body, str):
        try:
            body = json.loads(body)
        except json.JSONDecodeError:
            body = "<raw text omitted>"

    def value_shape(value):
        if isinstance(value, dict):
            return {key: value_shape(item) for key, item in value.items()}
        if isinstance(value, list):
            return [value_shape(value[0])] if value else []
        if isinstance(value, bool):
            return "<boolean>"
        if isinstance(value, (int, float)):
            return "<number>"
        if isinstance(value, str):
            return "<string>"
        return None

    body_preview = json.dumps(value_shape(body), ensure_ascii=False, separators=(",", ":"))[:1200]
    headers = endpoint.get("headers", {}) or {}
    header_names = list(headers) if isinstance(headers, dict) else [
        row.get("key") for row in headers if isinstance(row, dict) and row.get("key")
    ] if isinstance(headers, list) else []
    safe_url = urlunsplit((url_parts.scheme, url_parts.netloc, url_parts.path, "", ""))
    summary = {
        "endpoint_id": endpoint.get("id", fallback_id),
        "method": endpoint.get("method", "GET"),
        "url": safe_url,
        # OpenAPI {param} only; {{variable}} placeholders are not path parameters.
        "path_parameters": re.findall(r"(?<!\{)\{([^{}]+)\}(?!\})", safe_url),
        "query_parameter_names": query_names,
        "header_names": header_names,
        "body_shape": body_preview,
    }
    script = prompt_script_summary(endpoint, shared_names)
    if script:
        summary["script"] = script
    return summary


def extract_endpoints_from_document(document_text: str) -> list[dict]:
    """Extract explicit endpoints from prose in overlapping document sections.

    Args:
        document_text (str): Plain-text or Markdown API documentation.

    Returns:
        list[dict]: Deduplicated endpoint proposals with source evidence.

    Raises:
        ValueError: If model output is invalid or contains no endpoints.
        RuntimeError: If all configured LLM providers fail.
    """
    max_chunk = 24000
    overlap = 500
    chunks = [document_text] if len(document_text) <= max_chunk else [
        document_text[offset:offset + max_chunk]
        for offset in range(0, len(document_text), max_chunk - overlap)
    ]
    endpoints_by_key = {}
    for chunk in chunks:
        prompt = (
            "Extract every API endpoint explicitly described in this documentation section. "
            "Do not invent paths or methods. Return only a JSON array; return [] if this section "
            "contains no endpoint. "
            f"{_STRICT_JSON_INSTRUCTION} "
            "Each item must contain method, base_url, path, name, description, "
            "source_excerpt, confidence (0 to 1), headers, query_params, body_type, body, and "
            "body_fields. base_url is the documented base or server URL the path is called on, or "
            "null when none is documented; path is relative to it (a full URL only when the "
            "documentation shows nothing but full URLs). For query_params return an object of "
            "parameter names to documented example/default values. Preserve path placeholders as "
            "{name}. body_type is how the request body is sent: urlencoded when the documentation "
            "says application/x-www-form-urlencoded or form fields/form-encoded; multipart when it "
            "says multipart/form-data, form-data or a file upload; xml or text for XML or plain-text "
            "bodies; json for JSON bodies or when the format is not stated; null when there is no "
            "body. For urlencoded and multipart, body is null and body_fields lists each field as "
            "{key, value, kind} with kind file for uploaded files and text otherwise; for other "
            "types body_fields is []. For json, body is the documented example as JSON; for xml or "
            "text, body is the example as a string. Use null for body when none is documented. "
            "source_excerpt must be a short verbatim excerpt supporting the endpoint.\n\nDOCUMENTATION SECTION:\n"
            f"{chunk}"
        )
        generated_text = _call_llm_with_fallback(prompt).strip()
        if generated_text.startswith("```"):
            generated_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", generated_text)
        match = re.search(r"\[.*\]", generated_text, re.DOTALL)
        if not match:
            raise ValueError("LLM endpoint extraction must return a JSON array.")
        try:
            result = json.loads(match.group(0))
        except json.JSONDecodeError as exc:
            raise ValueError("LLM endpoint extraction returned malformed JSON.") from exc
        if not isinstance(result, list):
            raise ValueError("LLM endpoint extraction must return a JSON array.")
        for item in result:
            if not isinstance(item, dict):
                continue
            method = str(item.get("method", "")).upper()
            path = str(item.get("path") or item.get("url") or "").strip()
            if method not in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"} or not path:
                continue
            item["method"] = method
            item["path"] = path
            endpoints_by_key.setdefault((method, path), item)
    endpoints = list(endpoints_by_key.values())
    if not endpoints:
        raise ValueError("No explicit HTTP endpoints could be extracted from the documentation.")
    return endpoints


def generate_discovered_flow_test_cases(
    endpoints: list[dict],
    candidates: list[dict],
    business_requirements: str | None = None,
    trace: dict | None = None,
) -> list[dict]:
    """Generate named flow scenarios for selected dependency paths.

    Args:
        endpoints (list[dict]): Persisted endpoint definitions for one imported source.
        candidates (list[dict]): User-selected dependency path records with edge evidence.
        business_requirements (str | None): Optional domain context for scenario meaning.

    Returns:
        list[dict]: LLM-proposed flow case objects awaiting backend validation.

    Raises:
        ValueError: If the model response is not a JSON array.
        RuntimeError: If all configured LLM providers fail.
    """
    endpoint_by_id = {item["id"]: item for item in endpoints}
    shared_names = saved_variable_names(endpoints)
    candidate_data = []
    for candidate in candidates:
        candidate_endpoints = [endpoint_by_id[item_id] for item_id in candidate["endpoint_ids"]]
        candidate_data.append({
            "candidate_id": candidate["id"],
            "steps": [
                _flow_endpoint_summary(endpoint, index, shared_names)
                for index, endpoint in enumerate(candidate_endpoints, start=1)
            ],
            "dependencies": candidate.get("dependencies", []),
        })
    context = f"\nBusiness requirements:\n{business_requirements}" if business_requirements else ""
    prompt = (
        "You are a Senior SQA Engineer specializing in Backend, Web, Mobile & large scale Enterprise application testing."
        "Create executable API flow test scenarios for selected dependency paths. Use a multi-request flow only when the steps have a real data or process dependency; do not chain unrelated requests. Keep distinct input variations and outcomes in separate cases. Establish atomic requirement coverage before supplementary flow/edge coverage. "
        "Use only the endpoint IDs and order supplied in each candidate. Return a JSON object with test_cases, clarification_questions, and coverage_summary; ask only questions needed to resolve important ambiguity. "
        f"{_STRICT_JSON_INSTRUCTION} "
        "Each result must include id, type (positive, negative, edge, or race), technique_tags, requirement_refs, name, description, "
        "is_flow true, candidate_id, and steps. Each step must include step_order (1-based), "
        "endpoint_id copied exactly, description, assertions, and variable_mappings. Include one or "
        "more concise useful scenarios for every candidate. Do not repeat endpoint request data. "
        "A mapping must use `from` as a JSONPath in the "
        "producer response and `to` as `request.path.PARAM`, `request.body.FIELD`, or `variables.NAME`; only create "
        "mappings supported by the dependency evidence. Use the exact matched response JSONPath and "
        "request target. Evidence with via \"script\" comes from a saved post-response script that stores the "
        "value as a variable; `variables.NAME` fills every {{NAME}} placeholder in that request, so do not also map "
        "the same value into a header or body field. A step's `script` lists its saved scripts' expected_statuses, "
        "checked_fields, and test_names; treat them as grounded evidence for status, JSONPath, and body field assertions, written only in matching assertion lists (never as assertion keys of their own). Use status assertions and JSONPath assertions only when grounded in the "
        "supplied schema evidence. Add body_contains_fields only for documented response fields, using a fields array of required dot-separated JSON paths. Add body_contains only for documented literals. Do not invent "
        "response schemas or expected values. Each step must contain only step_order, endpoint_id, "
        "description, assertions, and variable_mappings; do not include an endpoint object, headers, "
        "cookies, URL, or request body. The application attaches canonical endpoint data. Keep names "
        "and descriptions short.\n\nSelected candidates:\n"
        f"{json.dumps(candidate_data, ensure_ascii=False)}{context}\n"
        "coverage_summary.requirements is an array of {ref, statement, status, note}; unsupported_coverage lists unsupported branch/statement claims. Preserve explicit IDs and use stable REQ-001 labels for unnumbered requirements. Report gaps/ambiguities; only claim code branch/statement coverage with supplied logic/source.\n"
        "Expected step shape: {\"step_order\":1,\"endpoint_id\":\"...\",\"description\":\"...\","
        "\"assertions\":{\"status\":[{\"enabled\":true,\"expected_status\":200}]},"
        "\"variable_mappings\":[{\"from\":\"$.cart_id\",\"to\":\"request.path.cart_id\"}]}"
    )
    generated_text = _call_llm_with_fallback(prompt, trace)
    if trace is not None:
        trace.update({"prompt": prompt, "llm_response": generated_text})
    cases, questions = _parse_generation_output(generated_text, validate=False, trace=trace)
    if trace is not None:
        trace["clarification_questions"] = questions
    return cases


def _build_flow_prompt(
    endpoints: list,
    business_requirements: str | None,
    scenario_count: int | None = None,
    example_test_cases: list[dict] | None = None,
) -> str:
    """
    Build the LLM prompt for flow test case generation.

    Args:
        endpoints (list): Ordered list of endpoint dicts.
        business_requirements (str | None): Optional business logic text.
        scenario_count (int | None): Deprecated compatibility argument; ignored.
        example_test_cases (list[dict] | None): Existing cases used as generation examples.

    Returns:
        str: The prompt string.
    """
    shared_names = saved_variable_names(endpoints)
    endpoint_summaries = [
        _flow_endpoint_summary(endpoint, index, shared_names)
        for index, endpoint in enumerate(endpoints, start=1)
    ]
    requirements_text = f"\nBusiness Requirements:\n{business_requirements}\n" if business_requirements else ""
    examples_text = _examples_prompt_text(
        example_test_cases,
        "Existing test cases to use as examples of scenario style, assertions, and mappings. "
        "Generate additional flows for the selected ordered endpoints; do not copy or return these examples:",
    )
    return (
        "You are a Senior SQA Engineer specializing in Backend, Web, Mobile & large scale Enterprise application testing. Propose distinct, independently executable flow "
        "scenarios for the ordered requests. Create a flow only for requests with a meaningful dependency or multi-step user journey; do not "
        "combine independent requirements or boundary variants into one case. Separate below/at/above-boundary values into separate cases. "
        "Establish atomic requirement coverage before supplementary flow and edge coverage. Do not claim branch/statement coverage without supplied logic/source.\n"
        f"{_STRICT_JSON_INSTRUCTION}\n"
        f"\nOrdered endpoint summaries:\n{json.dumps(endpoint_summaries, ensure_ascii=False, separators=(',', ':'))}\n"
        f"{requirements_text}{examples_text}"
        "Return a JSON object with test_cases, clarification_questions, and coverage_summary. Ask concise questions for important ambiguity in requirements or endpoint behavior; otherwise use an empty questions array. coverage_summary.requirements contains {ref, statement, status, note}; unsupported_coverage lists unsubstantiated coverage claims. Preserve explicit requirement IDs and use stable REQ-001 labels for unnumbered requirements. Report gaps and ambiguity. Each item has id, type (positive/negative/edge/race), technique_tags, requirement_refs, "
        "name, description, is_flow:true, and steps. Each step contains step_order, endpoint_id copied "
        "exactly from a summary, concise description, assertions, and variable_mappings. Use only "
        "provided endpoint IDs and preserve the supplied order. A mapping uses from as a response "
        "JSONPath and to as request.query.PARAM, request.path.PARAM, request.body.FIELD, headers.NAME, "
        "or variables.NAME. Only add mappings and assertions grounded in the supplied request context. "
        "An endpoint's optional script summarizes its saved scripts: sets_variables are values its "
        "post-response script saves (from is the response JSONPath), uses_variables are {{NAME}} "
        "placeholders in its request filled by those values. When an earlier step sets NAME and a later "
        "step uses it, give the later step the mapping {\"from\":\"<earlier step_order>:<from>\","
        "\"to\":\"variables.NAME\"}, adding transform when one is listed; variables.NAME fills every "
        "{{NAME}} in that request, so do not also map the value into the header or body field. Use "
        "expected_statuses, checked_fields, and test_names as grounded evidence for status and jsonpath "
        "assertions; assertions only have the keys status, body_contains, body_contains_fields, jsonpath, and response_schema. body_contains_fields uses {enabled, fields:[required dot-separated JSON paths]} and passes only when every listed field exists. Keep descriptions "
        "short. Do not include endpoint objects, URLs, headers, cookies, or request bodies in output; "
        "the application restores canonical request data. Omit unnecessary optional fields.\n"
        "Example step: {\"step_order\":1,\"endpoint_id\":\"saved-id\",\"description\":\"List doctors\","
        "\"assertions\":{\"status\":[{\"enabled\":true,\"expected_status\":200}]},"
        "\"variable_mappings\":[]}\n"
    )

def _parse_generated_response(text: str, validate: bool = True) -> list:
    """Parse generated cases while accepting both envelope and legacy array output."""
    cases, _ = _parse_generation_output(text, validate=validate)
    return cases


def _parse_generated_json(text: str):
    """
    Parse the LLM response into its JSON array or standardized object envelope.

    Handles common non-JSON patterns LLMs produce (e.g. JavaScript .repeat(),
    template literals) by preprocessing before json.loads.

    Args:
        text (str): Raw LLM output (expected JSON array).
    Returns:
        Any: Parsed JSON response.
    """
    
    if not isinstance(text, str) or not text.strip():
        raise ValueError("LLM response was empty or did not contain text.")

    # Remove markdown code fences if present
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\n", "", cleaned)
        cleaned = re.sub(r"\n```$", "", cleaned)

    # Preserve an object envelope; older models may still return a bare array.
    if not cleaned.startswith("{"):
        match = re.search(r"\[.*\]", cleaned, re.DOTALL)
        if match:
            cleaned = match.group(0)

    # Normalize the limited JS string.repeat(N) expression sometimes emitted
    # for boundary examples, optionally followed by a literal string concat.
    string_literal = r'''(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')'''
    repeat_expression = re.compile(
        rf'(?P<base>{string_literal})\.repeat\((?P<count>\d+)\)'
        rf'(?:\s*\+\s*(?P<suffix>{string_literal}))?'
    )

    def _decode_string_literal(literal):
        """Decode one quoted JSON or Python-style string literal safely."""
        return json.loads(literal) if literal.startswith('"') else ast.literal_eval(literal)

    def _replace_repeat(match):
        try:
            base = _decode_string_literal(match.group("base"))
            suffix_literal = match.group("suffix")
            suffix = _decode_string_literal(suffix_literal) if suffix_literal else ""
        except (ValueError, SyntaxError) as exc:
            raise ValueError("LLM response contains an unsupported JavaScript string expression.") from exc
        if not isinstance(base, str) or not isinstance(suffix, str):
            raise ValueError("LLM response contains a non-string .repeat() expression.")
        repeated = base * min(int(match.group("count")), 10000)
        return json.dumps(repeated + suffix, ensure_ascii=False)

    cleaned = repeat_expression.sub(_replace_repeat, cleaned)

    # Try direct JSON parse
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    raise ValueError(
        "LLM response is malformed or truncated; the complete JSON array could not be parsed. "
        "Reduce endpoint or requirement complexity, or use a provider with a larger output limit."
    )
