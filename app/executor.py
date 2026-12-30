"""
Executes a single API test case using python requests.

Accepts:
    test_case (dict): Test case definition.
    base_url (str): Optional base URL prefix.

Returns:
    dict: Execution result with request, response, latency, assertion.
"""

import re
import time
import json
from io import BytesIO
import requests
from typing import Any
from urllib.parse import quote
from jsonschema import Draft202012Validator

from app.outbound import OutboundBlocked, guarded_request, read_body


_VAR_PATTERN = re.compile(r"\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}")


def interpolate_value(value: Any, variables: dict[str, Any]) -> Any:
    """Recursively replace placeholders, preserving native values for exact JSON tokens."""
    if not variables:
        return value
    if isinstance(value, str):
        exact = _VAR_PATTERN.fullmatch(value.strip())
        if exact and exact.group(1) in variables:
            return variables[exact.group(1)]
        return _VAR_PATTERN.sub(
            lambda m: str(variables[m.group(1)]) if m.group(1) in variables else m.group(0),
            value,
        )
    if isinstance(value, list):
        return [interpolate_value(item, variables) for item in value]
    if isinstance(value, dict):
        return {k: interpolate_value(v, variables) for k, v in value.items()}
    return value


def interpolate_request(request: dict, variables: dict[str, Any]) -> dict:
    """Apply collection/environment variable substitution to a request dict copy."""
    if not variables or not isinstance(request, dict):
        return request

    def as_text(value: Any, key: Any = None) -> Any:
        """Stringify resolved values, keeping row ``enabled`` flags boolean."""
        if isinstance(value, list):
            return [as_text(item) for item in value]
        if isinstance(value, dict):
            return {name: as_text(item, name) for name, item in value.items()}
        if key == "enabled" and isinstance(value, bool):
            return value
        return "" if value is None else str(value)

    return {
        **request,
        "url": as_text(interpolate_value(request.get("url", ""), variables)),
        "headers": as_text(interpolate_value(request.get("headers", {}), variables)),
        "query_params": as_text(interpolate_value(request.get("query_params", {}), variables)),
        "body": interpolate_value(request.get("body"), variables),
        "body_fields": interpolate_value(request.get("body_fields", []), variables),
    }


def _enabled_request_values(values) -> dict:
    """Normalize request headers or query rows to enabled key/value pairs."""
    if isinstance(values, dict):
        return dict(values)
    if isinstance(values, list):
        return {
            str(row.get("key")): row.get("value", "")
            for row in values
            if isinstance(row, dict) and row.get("key") and row.get("enabled", True)
        }
    return {}


def http_body_kwargs(request: dict, files: dict | None = None) -> dict:
    """Build requests.py body arguments for legacy, URL-encoded, or multipart data."""
    body_type = request.get("body_type")
    fields = [field for field in request.get("body_fields", []) if isinstance(field, dict) and field.get("enabled", True) and str(field.get("key", "")).strip()]
    if body_type == "urlencoded":
        return {"data": [(str(field["key"]), str(field.get("value", ""))) for field in fields]}
    if body_type == "multipart":
        supplied = files or {}
        parts = []
        for field in fields:
            name = str(field["key"])
            if field.get("kind") == "file":
                selected = supplied.get(str(field.get("id", "")))
                if not selected:
                    raise ValueError(f'Choose a file for multipart field "{name}".')
                filename, content, content_type = selected
                parts.append((name, (filename, BytesIO(content), content_type or "application/octet-stream")))
            else:
                parts.append((name, (None, str(field.get("value", "")))))
        return {"files": parts}
    body = request.get("body")
    return {
        "json": body if isinstance(body, (dict, list)) else None,
        "data": body if isinstance(body, str) else None,
    }


def execute_test_case(
    test_case: dict,
    base_url: str = "",
    assertions: dict | None = None,
    variables: dict[str, str] | None = None,
    files: dict | None = None,
) -> dict:
    """
    Execute an API test case and capture full metadata.

    Args:
        test_case (dict): Test case with request, expected_status, expected_body_contains.
        base_url (str): Optional base URL to prepend to relative paths.
        assertions (dict | None): Assertion config from the frontend UI.
            Keys: status, body_contains, jsonpath. Each has enabled + value/path/expected_value.
        variables (dict[str, str] | None): Optional collection/environment variable map.

    Returns:
        dict: Execution result including pass/fail status and detail.
    """
    request = interpolate_request(test_case.get("request") or {}, variables or {})
    method = request.get("method", "GET").upper()
    url = request.get("url", "")
    if base_url and url.startswith("/"):
        url = base_url.rstrip("/") + url

    headers = _enabled_request_values(request.get("headers", {}))
    if request.get("body_type") in {"multipart", "urlencoded"}:
        headers = {key: value for key, value in headers.items() if str(key).lower() != "content-type"}
    if request.get("body_type") == "urlencoded":
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    query_params = _enabled_request_values(request.get("query_params", {}))
    body = request.get("body")

    test_case_id = test_case.get("id", "unknown")

    # Resolve assertion config: frontend overrides take precedence
    # Supports multiple assertion instances for every assertion type.
    assertions = assertions or {}

    status_cfg_list = _assertion_list(assertions.get("status"))
    body_contains_cfg_list = _assertion_list(assertions.get("body_contains"))
    jsonpath_cfg_list = _assertion_list(assertions.get("jsonpath"))
    response_schema_cfg_list = _assertion_list(assertions.get("response_schema"))
    body_fields_cfg_list = _assertion_list(assertions.get("body_contains_fields"))

    start_time = time.perf_counter()
    try:
        response = guarded_request(
            method=method,
            url=url,
            headers=headers,
            params=query_params,
            **http_body_kwargs(request, files),
            timeout=30,
        )
        response_text, body_truncated = read_body(response)
        latency_ms = round((time.perf_counter() - start_time) * 1000, 2)

        assertion_results, all_passed = _evaluate_assertions(
            response.status_code,
            response_text,
            status_cfg_list,
            body_contains_cfg_list,
            jsonpath_cfg_list,
            test_case,
            response_schema_cfg_list,
            body_fields_cfg_list,
        )

        passed = all_passed and len(assertion_results) > 0

        return {
            "test_case_id": test_case_id,
            "status": "passed" if passed else "failed",
            "request_url": url,
            "request_method": method,
            "request_headers": headers,
            "request_query_params": query_params,
            "request_body": body,
            "response_status": response.status_code,
            "response_headers": dict(response.headers),
            "response_body": response_text,
            "response_body_truncated": body_truncated,
            "latency_ms": latency_ms,
            "assertion_detail": "; ".join(assertion_results) if assertion_results else "No assertions enabled",
        }
    except (requests.RequestException, OutboundBlocked) as exc:
        latency_ms = round((time.perf_counter() - start_time) * 1000, 2)
        return {
            "test_case_id": test_case_id,
            "status": "error",
            "request_url": url,
            "request_method": method,
            "request_headers": headers,
            "request_query_params": query_params,
            "request_body": body,
            "response_status": None,
            "response_headers": {},
            "response_body": str(exc),
            "latency_ms": latency_ms,
            "assertion_detail": f"Request failed: {exc!s}",
        }


def _check_jsonpath(response_text: str, jsonpath: str, expected_value: str) -> tuple:
    """
    Check a JSONPath field in the response body against an expected value.

    Supports simple JSONPath like $.token, $.user.id, $.data[0].name.

    Args:
        response_text (str): Raw response body text.
        jsonpath (str): JSONPath expression.
        expected_value (str): Expected value to compare against.

    Returns:
        tuple: (bool ok, str actual_value) - whether the field matches and the actual value found.
    """
    try:
        data = json.loads(response_text)
    except (json.JSONDecodeError, TypeError):
        return False, "invalid JSON"

    if not jsonpath.startswith("$"):
        return False, "invalid JSONPath (must start with $)"

    parts = jsonpath[2:].split(".")  # strip "$."
    current = data

    for part in parts:
        if part.endswith("]"):
            key_part = part[: part.index("[")]
            index_part = int(part[part.index("[") + 1 : part.index("]")])
            if key_part:
                if not isinstance(current, dict) or key_part not in current:
                    return False, f"key '{key_part}' not found"
                current = current[key_part]
            if not isinstance(current, list) or index_part >= len(current):
                return False, f"index {index_part} out of range"
            current = current[index_part]
        else:
            if not isinstance(current, dict) or part not in current:
                return False, f"key '{part}' not found"
            current = current[part]

    actual_value = (
        json.dumps(current, ensure_ascii=False, separators=(",", ":"))
        if isinstance(current, (dict, list))
        else str(current)
    )
    ok = actual_value == str(expected_value)
    return ok, actual_value


def _assertion_list(config: dict | list | None) -> list[dict]:
    """Normalize one assertion config or a list of configs to a clean list."""
    if isinstance(config, dict):
        return [config]
    if isinstance(config, list):
        return [item for item in config if isinstance(item, dict)]
    return []


def _evaluate_response_schema(response_text: str, schema_value) -> tuple[bool, str]:
    """Validate a JSON response body against a JSON Schema document.

    Args:
        response_text (str): Raw HTTP response body.
        schema_value (Any): JSON Schema object or serialized JSON text.

    Returns:
        tuple[bool, str]: Validation result and a concise explanation.
    """
    try:
        response_json = json.loads(response_text)
    except (json.JSONDecodeError, TypeError):
        return False, "Response body is not valid JSON."
    try:
        schema = json.loads(schema_value) if isinstance(schema_value, str) else schema_value
        Draft202012Validator.check_schema(schema)
        errors = list(Draft202012Validator(schema).iter_errors(response_json))
    except Exception as exc:
        return False, f"Invalid JSON Schema: {exc}."
    if errors:
        return False, errors[0].message
    return True, "Response matches the JSON Schema."


def _json_field_exists(response_text: str, path: str) -> tuple[bool, str]:
    """Check a dot-separated JSON object/array path; present null values count."""
    try:
        current = json.loads(response_text)
    except (json.JSONDecodeError, TypeError):
        return False, "Response body is not valid JSON."
    normalized = path.strip()
    if normalized.startswith("$."):
        normalized = normalized[2:]
    elif normalized.startswith("$"):
        normalized = normalized[1:].lstrip(".")
    if not normalized:
        return False, "Field path is empty."
    for segment in normalized.split("."):
        if not segment:
            return False, "Field path contains an empty segment."
        if isinstance(current, dict) and segment in current:
            current = current[segment]
        elif isinstance(current, list) and segment.isdigit() and int(segment) < len(current):
            current = current[int(segment)]
        else:
            return False, "Field is missing."
    return True, ""


def _evaluate_assertions(
    response_status: int,
    response_text: str,
    status_configs: list[dict],
    body_configs: list[dict],
    jsonpath_configs: list[dict],
    test_case: dict | None = None,
    response_schema_configs: list[dict] | None = None,
    body_fields_configs: list[dict] | None = None,
) -> tuple[list[str], bool]:
    """Evaluate all enabled assertion instances and return details plus overall status."""
    test_case = test_case or {}
    details = []
    all_passed = True

    for config in status_configs:
        if not config.get("enabled", True):
            continue
        expected = config.get("expected_status", test_case.get("expected_status"))
        passed = expected is None or response_status == expected
        details.append(f"Status: expected {expected}, got {response_status} -> {'PASS' if passed else 'FAIL'}")
        all_passed = all_passed and passed

    for config in body_configs:
        if not config.get("enabled", False):
            continue
        expected = config.get("value", test_case.get("expected_body_contains"))
        passed = expected in response_text if expected else True
        details.append(f"Body contains '{expected}': {'PASS' if passed else 'FAIL'}")
        all_passed = all_passed and passed

    for config in body_fields_configs or []:
        if not config.get("enabled", False):
            continue
        raw_fields = config.get("fields", [])
        fields = [str(item).strip() for item in raw_fields if str(item).strip()] if isinstance(raw_fields, list) else []
        if not fields:
            details.append("Body contains fields: no field paths configured -> FAIL")
            all_passed = False
            continue
        for path in fields:
            exists, reason = _json_field_exists(response_text, path)
            details.append(f"Body field '{path}' exists -> {'PASS' if exists else 'FAIL'}" + (f": {reason}" if reason else ""))
            all_passed = all_passed and exists

    for config in jsonpath_configs:
        if not config.get("enabled", False):
            continue
        path = config.get("path", test_case.get("jsonpath"))
        expected = config.get("expected_value", test_case.get("expected_field_value"))
        if not path:
            continue
        passed, actual = _check_jsonpath(response_text, path, expected)
        details.append(f"JSONPath '{path}': expected {expected}, got {actual} -> {'PASS' if passed else 'FAIL'}")
        all_passed = all_passed and passed

    for config in response_schema_configs or []:
        if not config.get("enabled", False):
            continue
        passed, detail = _evaluate_response_schema(response_text, config.get("schema", ""))
        details.append(f"Response schema -> {'PASS' if passed else 'FAIL'}: {detail}")
        all_passed = all_passed and passed

    return details, all_passed


def evaluate_request_assertions(response_status: int, response_text: str, assertions: list[dict]) -> dict:
    """Evaluate request-playground assertions against one already received response.

    Args:
        response_status (int): HTTP status code returned by the request.
        response_text (str): Raw response body text.
        assertions (list[dict]): Assertion instances selected for this execution.

    Returns:
        dict: Per-assertion results and the aggregate pass/fail status.
    """
    results = []
    for assertion in assertions:
        assertion_type = assertion.get("type")
        assertion_id = assertion.get("id")
        passed = False
        if assertion_type == "status":
            expected = assertion.get("expected_status")
            passed = expected is not None and response_status == expected
            detail = f"Expected status {expected}, received {response_status}."
        elif assertion_type == "body_contains":
            expected = assertion.get("value", "")
            passed = bool(expected) and expected in response_text
            detail = f"Response body {'contains' if passed else 'does not contain'} {expected!r}."
        elif assertion_type == "body_contains_fields":
            raw_fields = assertion.get("fields", [])
            fields = [str(item).strip() for item in raw_fields if str(item).strip()] if isinstance(raw_fields, list) else []
            checks = [(path, *_json_field_exists(response_text, path)) for path in fields]
            passed = bool(checks) and all(exists for _, exists, _ in checks)
            detail = "; ".join(
                f"Body field '{path}' {'exists' if exists else 'is missing'}" + (f" ({reason})" if reason else "")
                for path, exists, reason in checks
            ) if checks else "No JSON body field paths were configured."
        elif assertion_type == "jsonpath":
            path = assertion.get("path", "")
            expected = assertion.get("expected_value", "")
            try:
                passed, actual = _check_jsonpath(response_text, path, expected)
                detail = f"{path}: expected {expected!r}, received {actual!r}."
            except (ValueError, IndexError) as exc:
                detail = f"Invalid JSONPath: {exc}."
        elif assertion_type == "response_schema":
            passed, detail = _evaluate_response_schema(response_text, assertion.get("schema", ""))
        else:
            detail = f"Unsupported assertion type: {assertion_type!r}."

        results.append({
            "id": assertion_id,
            "type": assertion_type,
            "passed": bool(passed),
            "detail": detail,
        })

    all_passed = bool(results) and all(result["passed"] for result in results)
    return {"results": results, "passed": all_passed}


def execute_flow_test_case(
    test_case: dict,
    base_url: str = "",
    assertions: dict | None = None,
    files: dict | None = None,
    step_variables: list[dict] | None = None,
) -> dict:
    """
    Execute a flow test case by running all steps sequentially with variable substitution.

    Args:
        test_case (dict): Flow test case with steps, each containing endpoint, assertions, variable_mappings.
        base_url (str): Optional base URL to prepend to relative URLs.
        assertions (dict | None): Not used for flow execution (assertions are per-step).
        files (dict | None): Transient multipart uploads keyed by body field ID.
        step_variables (list[dict] | None): Collection/environment variables for
            each step, by position. They fill ``{{name}}`` placeholders before
            values captured from earlier responses are mapped in.

    Returns:
        dict: Execution result with per-step details and overall pass/fail status.
    """
    test_case_id = test_case.get("id", "unknown")
    steps = test_case.get("steps", [])

    if not steps:
        return {
            "test_case_id": test_case_id,
            "status": "error",
            "assertion_detail": "No steps in flow test case",
            "steps_executed": [],
        }

    step_results = []
    response_texts = []
    all_passed = True

    for index, step in enumerate(steps):
        step_order = step.get("step_order", len(step_results) + 1)
        endpoint = step.get("endpoint", {})

        variables = step_variables[index] if step_variables and index < len(step_variables) else {}
        # Values captured by variables.NAME mappings override saved values,
        # like a value a post-response script saved earlier in the flow.
        variables = {**(variables or {}), **_captured_variables(response_texts, step)}
        if variables and isinstance(endpoint, dict):
            step = {**step, "endpoint": interpolate_request(endpoint, variables)}

        # Apply variable mappings from previous responses
        step = _apply_variable_mappings(response_texts, step)
        endpoint = step.get("endpoint", {})

        method = endpoint.get("method", "GET").upper()
        url = endpoint.get("url", "")
        if base_url and url.startswith("/"):
            url = base_url.rstrip("/") + url

        headers = _enabled_request_values(endpoint.get("headers", {}))
        if endpoint.get("body_type") in {"multipart", "urlencoded"}:
            headers = {key: value for key, value in headers.items() if str(key).lower() != "content-type"}
        if endpoint.get("body_type") == "urlencoded":
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        query_params = _enabled_request_values(endpoint.get("query_params", {}))
        body = endpoint.get("body")

        step_start = time.perf_counter()
        try:
            response = guarded_request(
                method=method,
                url=url,
                headers=headers,
                params=query_params,
                **http_body_kwargs(endpoint, files),
                timeout=30,
            )
            response_text, body_truncated = read_body(response)
            latency_ms = round((time.perf_counter() - step_start) * 1000, 2)
            response_texts.append(response_text)

            # Evaluate every enabled assertion instance. Legacy dict configs remain valid.
            step_assertions = interpolate_value(step.get("assertions", {}) or {}, variables)
            status_configs = _assertion_list(
                step_assertions.get("status", {"enabled": True, "expected_status": 200})
            )
            assertion_details, step_passed = _evaluate_assertions(
                response.status_code,
                response_text,
                status_configs,
                _assertion_list(step_assertions.get("body_contains")),
                _assertion_list(step_assertions.get("jsonpath")),
                response_schema_configs=_assertion_list(step_assertions.get("response_schema")),
                body_fields_configs=_assertion_list(step_assertions.get("body_contains_fields")),
            )

            step_results.append({
                "step_id": step.get("step_id"),
                "step_order": step_order,
                "endpoint": endpoint.get("name", endpoint.get("url", "")),
                "method": method,
                "url": url,
                "request_headers": headers,
                "request_query_params": query_params,
                "request_body": body,
                "response_status": response.status_code,
                "response_headers": dict(response.headers),
                "response_body": response_text,
                "response_body_truncated": body_truncated,
                "latency_ms": latency_ms,
                "status": "passed" if step_passed else "failed",
                "assertion_detail": "; ".join(assertion_details) if assertion_details else "No assertions enabled",
            })

            if not step_passed:
                all_passed = False
                # Stop on first failed step for flow execution
                break

        except (requests.RequestException, OutboundBlocked) as exc:
            latency_ms = round((time.perf_counter() - step_start) * 1000, 2)
            step_results.append({
                "step_id": step.get("step_id"),
                "step_order": step_order,
                "endpoint": endpoint.get("name", endpoint.get("url", "")),
                "method": method,
                "url": url,
                "request_headers": headers,
                "request_query_params": query_params,
                "request_body": body,
                "response_status": None,
                "response_headers": {},
                "response_body": str(exc),
                "latency_ms": latency_ms,
                "status": "error",
                "assertion_detail": f"Request failed: {exc!s}",
            })
            all_passed = False
            break

    overall_status = "passed" if all_passed and len(step_results) == len(steps) else "failed"

    return {
        "test_case_id": test_case_id,
        "status": overall_status,
        "steps_executed": len(step_results),
        "total_steps": len(steps),
        "assertion_detail": f"Flow executed {len(step_results)}/{len(steps)} steps. Overall: {'PASSED' if all_passed else 'FAILED'}",
        "step_results": step_results,
    }


def _extract_jsonpath(response_text: str, jsonpath: str) -> Any:
    """
    Extract a value from the response body using a JSONPath expression.

    Args:
        response_text (str): Raw response body text.
        jsonpath (str): JSONPath expression, including array wildcards such as $.items[*].id.

    Returns:
        Any: Extracted scalar text or wildcard result list; empty string if not found.
    """
    try:
        data = json.loads(response_text)
    except (json.JSONDecodeError, TypeError):
        return ""

    if not isinstance(jsonpath, str) or not jsonpath.startswith("$"):
        return ""

    if jsonpath == "$":
        return str(data)

    parts = jsonpath[2:].strip(".").split(".")
    current = data
    wildcard_used = False

    for part in parts:
        key_part, has_index, index_part = part.partition("[")
        if key_part:
            if isinstance(current, list):
                current = [item[key_part] for item in current if isinstance(item, dict) and key_part in item]
                if not current:
                    return ""
            elif isinstance(current, dict) and key_part in current:
                current = current[key_part]
            else:
                return ""

        if has_index:
            if not part.endswith("]"):
                return ""
            index_token = index_part[:-1]
            if index_token == "*":
                if not isinstance(current, list):
                    return ""
                wildcard_used = True
            else:
                try:
                    index = int(index_token)
                except ValueError:
                    return ""
                if not isinstance(current, list) or not -len(current) <= index < len(current):
                    return ""
                current = current[index]

    if current is None:
        return ""
    return current if wildcard_used and isinstance(current, list) else str(current)


def _mapped_value(response_texts: list, mapping: dict) -> Any:
    """Read one mapping's value from earlier responses and apply its transform.

    Args:
        response_texts (list): Response bodies of earlier steps, in order.
        mapping (dict): ``from`` is a JSONPath, optionally prefixed with a
            1-based step number (``"1:$.token"``); without one the most recent
            response is read. ``transform`` is an optional ``{value}`` template.

    Returns:
        Any: The value, or None when it is missing or empty.
    """
    from_path = mapping.get("from", "")
    transform = mapping.get("transform", "")
    if not isinstance(from_path, str):
        return None
    extracted_value = ""
    if ":" in from_path and from_path.split(":", 1)[0].isdigit():
        step_idx_str, jsonpath = from_path.split(":", 1)
        step_idx = int(step_idx_str) - 1
        if 0 <= step_idx < len(response_texts):
            extracted_value = _extract_jsonpath(response_texts[step_idx], jsonpath)
    elif response_texts:
        extracted_value = _extract_jsonpath(response_texts[-1], from_path)
    if not extracted_value:
        return None
    if transform and isinstance(transform, str):
        value_text = (
            extracted_value if isinstance(extracted_value, str)
            else json.dumps(extracted_value, ensure_ascii=False, separators=(",", ":"))
        )
        return transform.replace("{value}", value_text)
    return extracted_value


def _captured_variables(response_texts: list, step: dict) -> dict:
    """Return placeholder values set by a step's ``variables.NAME`` mappings.

    Args:
        response_texts (list): Response bodies of earlier steps, in order.
        step (dict): The flow step about to run.

    Returns:
        dict: Variable name to value; names whose value is missing are left out,
        so the saved value, if any, is used.
    """
    captured = {}
    mappings = step.get("variable_mappings", []) if isinstance(step, dict) else []
    if not response_texts or not isinstance(mappings, list):
        return captured
    for mapping in mappings:
        if not isinstance(mapping, dict):
            continue
        target = mapping.get("to")
        if not isinstance(target, str) or not target.startswith("variables.") or len(target) <= len("variables."):
            continue
        value = _mapped_value(response_texts, mapping)
        if value is not None:
            captured[target[len("variables."):]] = (
                value if isinstance(value, str)
                else json.dumps(value, ensure_ascii=False, separators=(",", ":"))
            )
    return captured


def _apply_variable_mappings(response_texts: list, step: dict) -> dict:
    """
    Apply variable mappings from previous step responses to the current step's request.

    For each variable_mapping in the step, extracts a value from a previous response
    using JSONPath and injects it into the current request (headers or body).

    Args:
        response_texts (list): List of response body strings from previous steps.
        step (dict): The current flow step with variable_mappings.

    Returns:
        dict: Modified step with updated request headers/body.
    """
    import copy

    step = copy.deepcopy(step)
    endpoint = step.get("endpoint", {})
    mappings = step.get("variable_mappings", [])

    if not mappings or not response_texts:
        return step

    headers = endpoint.get("headers", {}) or {}
    headers = _enabled_request_values(headers)
    query_params = _enabled_request_values(endpoint.get("query_params", {}))
    body = endpoint.get("body")
    url = str(endpoint.get("url", ""))

    for mapping in mappings:
        if not isinstance(mapping, dict):
            continue
        to_path = mapping.get("to", "")
        if not isinstance(mapping.get("from", ""), str) or not isinstance(to_path, str):
            continue
        if to_path.startswith("variables."):
            # Applied as placeholder values before this function runs.
            continue
        mapped_value = _mapped_value(response_texts, mapping)
        if mapped_value is None:
            continue

        # Inject into request
        if to_path.startswith("headers."):
            header_name = to_path[len("headers."):]
            headers[header_name] = (
                mapped_value if isinstance(mapped_value, str)
                else json.dumps(mapped_value, ensure_ascii=False, separators=(",", ":"))
            )
        elif to_path.startswith("request.query."):
            parameter_name = to_path[len("request.query."):]
            if parameter_name:
                query_params[parameter_name] = (
                    mapped_value if isinstance(mapped_value, str)
                    else json.dumps(mapped_value, ensure_ascii=False, separators=(",", ":"))
                )
        elif to_path.startswith("request.body"):
            if body is None:
                body = {}
            if isinstance(body, dict):
                # Support nested like request.body.userId
                field_path = to_path[len("request.body"):].strip(".")
                if not field_path:
                    body = mapped_value
                else:
                    parts = field_path.split(".")
                    target = body
                    for part in parts[:-1]:
                        if not isinstance(target.get(part), dict):
                            target[part] = {}
                        target = target[part]
                    target[parts[-1]] = mapped_value
            elif isinstance(body, str):
                # If body is a string, try to inject as JSON
                try:
                    import json as _json
                    field_path = to_path[len("request.body"):].strip(".")
                    if not field_path:
                        body = mapped_value
                        continue
                    body_dict = _json.loads(body)
                    parts = field_path.split(".")
                    target = body_dict
                    for p in parts[:-1]:
                        if p not in target:
                            target[p] = {}
                        target = target[p]
                    target[parts[-1]] = mapped_value
                    body = _json.dumps(body_dict)
                except _json.JSONDecodeError:
                    body = mapped_value
        elif to_path.startswith("request.path."):
            parameter_name = to_path[len("request.path."):]
            value_text = mapped_value if isinstance(mapped_value, str) else json.dumps(
                mapped_value, ensure_ascii=False, separators=(",", ":")
            )
            url = url.replace("{" + parameter_name + "}", quote(value_text, safe=""))

    step["endpoint"] = {
        **endpoint,
        "url": url,
        "headers": headers,
        "query_params": query_params,
        "body": body,
    }
    return step
