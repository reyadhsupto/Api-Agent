"""Read saved request scripts as evidence for test generation.

Scripts run only in the browser. This module never executes them: it reads
their text for the facts generation can use.

* Values a post-response script saves, such as
  ``pm.collectionVariables.set("token", response.access_token)``, with the
  response JSONPath they come from.
* ``{{name}}`` placeholders a request uses, and where.
* What the script's tests expect: status codes, checked response fields, and
  test names.

From these, ``script_dependencies`` links a request that saves a variable to
later requests that use it, and ``apply_script_mappings`` adds the matching
``variables.NAME`` mappings to generated flow steps. A ``variables.NAME``
mapping fills every ``{{NAME}}`` in that step's request when the flow runs.

Only request-level scripts are read; collection scripts run for every request
in the collection, so they do not say which request produced a value.
"""

from __future__ import annotations

import re
from typing import Any

SCOPES = {
    "collectionVariables": "collection",
    "environment": "environment",
    "variables": "local",
    "globals": "global",
}
_IDENT = r"[A-Za-z_$][\w$]*"
_OBJ = r"(?:pm|ai|postman)"
_SCOPE_CALL = re.compile(
    _OBJ + r"\s*\.\s*(collectionVariables|environment|variables|globals)\s*\.\s*(set|unset|get)\s*\(\s*"
    r"(['\"`])((?:\\.|(?!\3).)+)\3\s*([,)])"
)
_RESPONSE_JSON = re.compile(
    r"^(?:await\s+)?(?:" + _OBJ + r"\s*\.\s*response\s*\.\s*json\s*\(\s*\)"
    r"|JSON\s*\.\s*parse\s*\(\s*(?:responseBody|" + _OBJ + r"\s*\.\s*response\s*\.\s*text\s*\(\s*\))\s*\))"
)
_ACCESSOR = re.compile(r"\s*(?:\.\s*(" + _IDENT + r")|\[\s*(\d+|'[^']*'|\"[^\"]*\")\s*\])")
_DECLARATION = re.compile(r"\b(?:const|let|var)\s+(" + _IDENT + r")\s*=\s*")
_DESTRUCTURE = re.compile(r"\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*")
_WRAPPER = re.compile(r"^(?:String|Number|parseInt|parseFloat|encodeURIComponent)\s*\(")
_SUFFIX = re.compile(r"\.\s*(?:toString|trim)\s*\(\s*\)$")
_HEADER_SOURCE = re.compile(_OBJ + r"\s*\.\s*response\s*\.\s*headers\s*\.\s*get\s*\(\s*(['\"])([^'\"]+)\1\s*\)")
_TEST_NAME = re.compile(_OBJ + r"\s*\.\s*test(?:\s*\.\s*skip)?\s*\(\s*(['\"`])((?:\\.|(?!\1).)*)\1")
_HAVE_STATUS = re.compile(r"\.to\s*\.\s*have\s*\.\s*status\s*\(\s*(\d{3})\s*\)")
_STATUS_EXPECT = re.compile(
    r"expect\s*\(\s*" + _OBJ + r"\s*\.\s*response\s*\.\s*(?:code|status)\s*\)"
    r"((?:\s*\.\s*\w+)*)\s*\.\s*(?:eql|equal|equals|eq)\s*\(\s*(\d{3})\s*\)"
)
_STATUS_ONE_OF = re.compile(
    r"expect\s*\(\s*" + _OBJ + r"\s*\.\s*response\s*\.\s*(?:code|status)\s*\)"
    r"(?:\s*\.\s*\w+)*\s*\.\s*oneOf\s*\(\s*\[([\d\s,]+)\]"
)
_JSON_BODY = re.compile(r"\.to\s*\.\s*have\s*\.\s*jsonBody\s*\(\s*(['\"])([\w.\[\]]+)\1")
_EXPECT = re.compile(r"\bexpect\s*\(")
_PROPERTY = re.compile(r"^\s*\.\s*to\s*\.\s*(?:have|not\s*\.\s*have)\s*\.\s*(?:own\s*\.\s*)?property\s*\(\s*(['\"])(" + _IDENT + r")\1")
_PLACEHOLDER = re.compile(r"\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}")
VARIABLE_TARGET = re.compile(r"^variables\.([a-zA-Z0-9_.-]+)$")
_MAX_LIST = 12


def _strip_comments(code: str) -> str:
    """Remove ``//`` and ``/* */`` comments while keeping string contents.

    Args:
        code (str): Script source.

    Returns:
        str: The source without comments; newlines are kept.
    """
    out, index, quote = [], 0, ""
    while index < len(code):
        char = code[index]
        if quote:
            out.append(char)
            if char == "\\" and index + 1 < len(code):
                out.append(code[index + 1])
                index += 2
                continue
            if char == quote:
                quote = ""
            index += 1
            continue
        if char in "'\"`":
            quote = char
            out.append(char)
            index += 1
            continue
        if code.startswith("//", index):
            end = code.find("\n", index)
            index = len(code) if end < 0 else end
            continue
        if code.startswith("/*", index):
            end = code.find("*/", index + 2)
            index = len(code) if end < 0 else end + 2
            continue
        out.append(char)
        index += 1
    return "".join(out)


def _read_expression(code: str, start: int, stops: str) -> tuple[str, int]:
    """Read text up to a stop character at bracket depth zero, outside strings.

    Args:
        code (str): Script source without comments.
        start (int): Index to start reading.
        stops (str): Characters that end the expression at depth zero.

    Returns:
        tuple[str, int]: The stripped expression and the index of the stop character.
    """
    depth, quote, index = 0, "", start
    while index < len(code):
        char = code[index]
        if quote:
            if char == "\\":
                index += 2
                continue
            if char == quote:
                quote = ""
        elif char in "'\"`":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            if depth == 0:
                if char in stops:
                    break
                return code[start:index].strip(), index
            depth -= 1
        elif depth == 0 and char in stops:
            break
        index += 1
    return code[start:index].strip(), index


def _split_top_level(expression: str, separator: str) -> list[str]:
    """Split an expression on a separator that is outside brackets and strings.

    Args:
        expression (str): JavaScript expression text.
        separator (str): One character, such as ``+`` or ``,``.

    Returns:
        list[str]: The stripped parts.
    """
    parts, depth, quote, current = [], 0, "", []
    index = 0
    while index < len(expression):
        char = expression[index]
        if quote:
            current.append(char)
            if char == "\\" and index + 1 < len(expression):
                current.append(expression[index + 1])
                index += 2
                continue
            if char == quote:
                quote = ""
        elif char in "'\"`":
            quote = char
            current.append(char)
        elif char in "([{":
            depth += 1
            current.append(char)
        elif char in ")]}":
            depth -= 1
            current.append(char)
        elif char == separator and depth == 0:
            parts.append("".join(current).strip())
            current = []
        else:
            current.append(char)
        index += 1
    parts.append("".join(current).strip())
    return parts


def _string_literal(text: str) -> str | None:
    """Return the value of a quoted string literal without interpolation.

    Args:
        text (str): Expression text.

    Returns:
        str | None: The literal's text, or None when it is not a plain literal.
    """
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "'\"`":
        body = text[1:-1]
        if text[0] == "`" and "${" in body:
            return None
        return re.sub(r"\\(.)", r"\1", body)
    return None


def _json_path(expression: str, aliases: dict[str, str]) -> str | None:
    """Turn a response-reading expression into a JSONPath.

    ``response.data.token``, ``pm.response.json().items[0].id`` and
    ``String(body.id)`` all resolve when their base is the parsed response
    or a variable holding part of it.

    Args:
        expression (str): JavaScript expression text.
        aliases (dict[str, str]): Variable names known to hold response JSON, with their JSONPath.

    Returns:
        str | None: A JSONPath the flow executor can read, or None.
    """
    text = expression.strip().rstrip(";").strip()
    for _ in range(4):
        text = _SUFFIX.sub("", text).strip()
        if text.startswith("(") and text.endswith(")"):
            inner, end = _read_expression(text, 1, ")")
            if end == len(text) - 1:
                text = inner
                continue
        wrapper = _WRAPPER.match(text)
        if wrapper and text.endswith(")"):
            inner, end = _read_expression(text, wrapper.end(), ")")
            if end == len(text) - 1:
                text = _split_top_level(inner, ",")[0]
                continue
        break
    base_match = _RESPONSE_JSON.match(text)
    if base_match:
        path, rest = "$", text[base_match.end():]
    else:
        name = re.match(r"^(" + _IDENT + r")", text)
        if not name or name.group(1) not in aliases:
            return None
        path, rest = aliases[name.group(1)], text[name.end():]
    while rest.strip():
        accessor = _ACCESSOR.match(rest)
        if not accessor:
            return None
        if accessor.group(1):
            path += "." + accessor.group(1)
        else:
            token = accessor.group(2)
            if token.isdigit():
                path += "[" + token + "]"
            else:
                key = token[1:-1]
                if not re.fullmatch(r"[A-Za-z_][\w-]*", key):
                    return None
                path += "." + key
        rest = rest[accessor.end():]
    return path


def _response_aliases(code: str) -> dict[str, str]:
    """Find variables that hold the parsed response or part of it.

    Args:
        code (str): Script source without comments.

    Returns:
        dict[str, str]: Variable name to JSONPath, such as ``{"body": "$", "user": "$.data.user"}``.
    """
    aliases: dict[str, str] = {}
    for _ in range(3):
        before = dict(aliases)
        for match in _DECLARATION.finditer(code):
            expression, _ = _read_expression(code, match.end(), ";\n,")
            path = _json_path(expression, aliases)
            if path:
                aliases[match.group(1)] = path
        for match in _DESTRUCTURE.finditer(code):
            expression, _ = _read_expression(code, match.end(), ";\n")
            base = _json_path(expression, aliases)
            if not base:
                continue
            for entry in match.group(1).split(","):
                entry = entry.split("=", 1)[0].strip()
                if not entry or entry.startswith("..."):
                    continue
                key, _, local = entry.partition(":")
                key, local = key.strip(), (local.strip() or key.strip())
                if re.fullmatch(_IDENT, key) and re.fullmatch(_IDENT, local):
                    aliases[local] = base + "." + key
        if aliases == before:
            break
    return aliases


def _value_source(expression: str, aliases: dict[str, str]) -> dict:
    """Describe where a saved variable's value comes from.

    Args:
        expression (str): The second argument of a ``set`` call.
        aliases (dict[str, str]): Response JSON aliases in the script.

    Returns:
        dict: ``json_path`` and optional ``transform`` (a ``{value}`` template)
        when the value is read from the response body; ``source`` for a
        response header; otherwise ``expression`` with the text, cut to 120 characters.
    """
    path = _json_path(expression, aliases)
    if path:
        return {"json_path": path}
    template = expression.strip()
    pieces: list[tuple[str, str]] = []
    if len(template) >= 2 and template[0] == template[-1] == "`":
        body = template[1:-1]
        position = 0
        while True:
            start = body.find("${", position)
            if start < 0:
                pieces.append(("text", body[position:]))
                break
            pieces.append(("text", body[position:start]))
            inner, end = _read_expression(body, start + 2, "}")
            pieces.append(("expr", inner))
            position = end + 1
    else:
        for part in _split_top_level(template, "+"):
            literal = _string_literal(part)
            pieces.append(("text", literal) if literal is not None else ("expr", part))
    expressions = [text for kind, text in pieces if kind == "expr"]
    if len(expressions) == 1 and len(pieces) > 1:
        path = _json_path(expressions[0], aliases)
        if path:
            transform = "".join("{value}" if kind == "expr" else text for kind, text in pieces)
            return {"json_path": path, "transform": transform} if transform != "{value}" else {"json_path": path}
    header = _HEADER_SOURCE.search(expression)
    if header:
        return {"source": "response header " + header.group(2)}
    return {"expression": re.sub(r"\s+", " ", expression.strip())[:120]}


def _checked_fields(code: str, aliases: dict[str, str]) -> list[str]:
    """Return response JSONPaths the script's assertions look at.

    Args:
        code (str): Script source without comments.
        aliases (dict[str, str]): Response JSON aliases in the script.

    Returns:
        list[str]: Distinct JSONPaths, in the order they appear.
    """
    fields: list[str] = []
    for match in _EXPECT.finditer(code):
        argument, end = _read_expression(code, match.end(), ")")
        path = _json_path(argument, aliases)
        if not path:
            continue
        prop = _PROPERTY.match(code[end + 1:])
        if prop:
            path = path + "." + prop.group(2)
        if path != "$" and path not in fields:
            fields.append(path)
    for match in _JSON_BODY.finditer(code):
        path = "$." + match.group(2).lstrip("$.")
        if path not in fields:
            fields.append(path)
    return fields[:_MAX_LIST]


def _expected_statuses(code: str) -> list[int]:
    """Return HTTP status codes the script's assertions expect.

    Args:
        code (str): Script source without comments.

    Returns:
        list[int]: Distinct status codes in order of appearance.
    """
    statuses: list[int] = []
    found = [int(match.group(1)) for match in _HAVE_STATUS.finditer(code)]
    found += [int(match.group(2)) for match in _STATUS_EXPECT.finditer(code) if ".not" not in match.group(1)]
    for match in _STATUS_ONE_OF.finditer(code):
        found += [int(item) for item in re.findall(r"\d{3}", match.group(1))]
    for status in found:
        if 100 <= status <= 599 and status not in statuses:
            statuses.append(status)
    return statuses


def read_script(code: str, phase: str) -> dict:
    """Read one script's variable writes, reads, and test expectations.

    Args:
        code (str): Script source.
        phase (str): ``pre_request`` or ``post_response``.

    Returns:
        dict: ``sets``, ``unsets``, ``reads``, ``expected_statuses``,
        ``checked_fields``, and ``test_names``; empty lists when nothing is found.
    """
    source = _strip_comments(code or "")
    source = re.sub(r"\?\.(?=\[)", "", source).replace("?.", ".")
    aliases = _response_aliases(source) if phase == "post_response" else {}
    sets, unsets, reads = [], [], []
    for match in _SCOPE_CALL.finditer(source):
        scope = SCOPES[match.group(1)]
        action, name = match.group(2), match.group(4)
        if action == "set" and match.group(5) == ",":
            expression, _ = _read_expression(source, match.end(), ")")
            entry = {"name": name, "scope": scope, "phase": phase}
            entry.update(_value_source(expression, aliases) if phase == "post_response" else {
                "expression": re.sub(r"\s+", " ", expression)[:120],
            })
            sets.append(entry)
        elif action == "unset":
            unsets.append({"name": name, "scope": scope, "phase": phase})
        elif action == "get":
            reads.append({"name": name, "scope": scope, "phase": phase})
    tests = [re.sub(r"\\(.)", r"\1", match.group(2)) for match in _TEST_NAME.finditer(source)]
    post = phase == "post_response"
    return {
        "sets": sets,
        "unsets": unsets,
        "reads": reads,
        "expected_statuses": _expected_statuses(source) if post else [],
        "checked_fields": _checked_fields(source, aliases) if post else [],
        "test_names": tests[:_MAX_LIST],
    }


def endpoint_script_facts(endpoint: dict) -> dict | None:
    """Read both scripts of a saved request.

    Args:
        endpoint (dict): Saved request with an optional ``scripts`` dict.

    Returns:
        dict | None: Combined facts (see ``read_script``), or None when the
        request has no scripts or they say nothing useful.
    """
    scripts = endpoint.get("scripts") if isinstance(endpoint, dict) else None
    if not isinstance(scripts, dict):
        return None
    combined = {"sets": [], "unsets": [], "reads": [], "expected_statuses": [], "checked_fields": [], "test_names": []}
    for phase in ("pre_request", "post_response"):
        code = scripts.get(phase)
        if not isinstance(code, str) or not code.strip():
            continue
        facts = read_script(code, phase)
        for key, values in facts.items():
            for value in values:
                if value not in combined[key]:
                    combined[key].append(value)
    return combined if any(combined.values()) else None


def _row_values(values: Any) -> list[tuple[str, Any]]:
    """Return enabled key/value pairs from a header or query field.

    Args:
        values (Any): A dict, or a list of ``{key, value, enabled}`` rows.

    Returns:
        list[tuple[str, Any]]: Pairs whose row is not disabled.
    """
    if isinstance(values, dict):
        return [(str(key), value) for key, value in values.items()]
    if isinstance(values, list):
        return [
            (str(row.get("key")), row.get("value"))
            for row in values
            if isinstance(row, dict) and row.get("key") and row.get("enabled", True) is not False
        ]
    return []


def placeholder_locations(endpoint: dict) -> dict[str, list[str]]:
    """Find ``{{name}}`` placeholders in a request and where they are.

    Locations use mapping-target spelling where one exists: ``url``,
    ``headers.NAME``, ``request.query.NAME``, ``request.body`` or
    ``request.body.FIELD``, ``body_fields.NAME``, and ``auth``. Backend test
    runs do not send request or collection auth, so ``auth`` is reported but
    does not make a dependency.

    Args:
        endpoint (dict): Saved request.

    Returns:
        dict[str, list[str]]: Placeholder name to its locations.
    """
    found: dict[str, list[str]] = {}

    def note(text: Any, location: str) -> None:
        """Record each placeholder in one text value.

        Args:
            text (Any): Value to search; non-text values are ignored.
            location (str): Where the value sits in the request.

        Returns:
            None: Updates ``found``.
        """
        if not isinstance(text, str):
            return
        for name in _PLACEHOLDER.findall(text):
            places = found.setdefault(name, [])
            if location not in places:
                places.append(location)

    def walk(value: Any, path: str) -> None:
        """Record placeholders in a JSON body, by field path.

        Args:
            value (Any): Body value.
            path (str): Mapping target for this value.

        Returns:
            None: Updates ``found``.
        """
        if isinstance(value, dict):
            for key, item in value.items():
                walk(item, path + "." + str(key))
        elif isinstance(value, list):
            for item in value:
                walk(item, path)
        else:
            note(value, path)

    note(endpoint.get("url"), "url")
    for key, value in _row_values(endpoint.get("headers")):
        note(value, "headers." + key)
    for key, value in _row_values(endpoint.get("query_params")):
        note(value, "request.query." + key)
    if endpoint.get("include_body") is not False:
        body = endpoint.get("body")
        if isinstance(body, (dict, list)):
            walk(body, "request.body")
        else:
            note(body, "request.body")
        for field in endpoint.get("body_fields") or []:
            if isinstance(field, dict) and field.get("enabled", True) is not False:
                note(field.get("value"), "body_fields." + str(field.get("key") or ""))
    auth = endpoint.get("auth")
    if isinstance(auth, dict):
        for value in auth.values():
            note(value, "auth")
    return found


def _visible(scope: str, producer_collection: Any, consumer_collection: Any) -> bool:
    """Whether a value saved in one scope is read by another request's placeholders.

    Args:
        scope (str): ``collection``, ``environment``, ``local``, or ``global``.
        producer_collection (Any): Collection ID of the request that saves the value.
        consumer_collection (Any): Collection ID of the request that uses it.

    Returns:
        bool: True for environment values, and for collection values within the same collection.
    """
    if scope == "environment":
        return True
    if scope == "collection":
        return bool(producer_collection) and producer_collection == consumer_collection
    return False


def script_dependencies(endpoints: list[dict]) -> list[dict]:
    """Link requests whose post-response script saves a value later requests use.

    An edge needs a value read from the response body (a JSONPath), a scope the
    consumer can see (environment, or the same collection), and a ``{{name}}``
    the consumer sends: in its URL, headers, query, or body. Auth alone does
    not count, because backend test runs do not send auth.

    Args:
        endpoints (list[dict]): Saved requests with ``id``, ``collection_id``, and ``scripts``.

    Returns:
        list[dict]: Edges ``{from, to, evidence}``. Each evidence item has
        ``response_field`` (JSONPath), ``request_field`` (``variables.NAME``),
        ``field_name``, ``via`` (``script``), ``scope``, ``locations``, and an
        optional ``transform``.
    """
    producers = []
    for endpoint in endpoints:
        facts = endpoint_script_facts(endpoint)
        if not facts or endpoint.get("id") is None:
            continue
        sets = [item for item in facts["sets"] if item.get("json_path") and item["phase"] == "post_response"]
        if sets:
            producers.append((endpoint, sets))
    if not producers:
        return []
    uses = {
        str(endpoint.get("id")): placeholder_locations(endpoint)
        for endpoint in endpoints if endpoint.get("id") is not None
    }
    edges = []
    for producer, sets in producers:
        for consumer in endpoints:
            consumer_id = consumer.get("id")
            if consumer_id is None or consumer_id == producer.get("id"):
                continue
            evidence = []
            for item in sets:
                locations = [place for place in uses.get(str(consumer_id), {}).get(item["name"], []) if place != "auth"]
                if not locations or not _visible(item["scope"], producer.get("collection_id"), consumer.get("collection_id")):
                    continue
                entry = {
                    "response_field": item["json_path"],
                    "request_field": "variables." + item["name"],
                    "field_name": item["name"],
                    "via": "script",
                    "scope": item["scope"],
                    "locations": locations,
                }
                if item.get("transform"):
                    entry["transform"] = item["transform"]
                if entry not in evidence:
                    evidence.append(entry)
            if evidence:
                edges.append({"from": producer["id"], "to": consumer_id, "evidence": evidence})
    return edges


def prompt_script_summary(endpoint: dict, shared_names: set[str] | None = None) -> dict | None:
    """Summarize a request's scripts for a generation prompt.

    Args:
        endpoint (dict): Saved request.
        shared_names (set[str] | None): Variable names some request in the
            prompt saves; ``uses_variables`` lists only those. None lists none.

    Returns:
        dict | None: ``sets_variables``, ``uses_variables``, ``expected_statuses``,
        ``checked_fields``, and ``test_names``, without empty keys; None when empty.
    """
    facts = endpoint_script_facts(endpoint) or {}
    summary: dict[str, Any] = {}
    sets = []
    for item in facts.get("sets", []):
        if item["phase"] != "post_response":
            continue
        entry = {"name": item["name"], "scope": item["scope"]}
        if item.get("json_path"):
            entry["from"] = item["json_path"]
            if item.get("transform"):
                entry["transform"] = item["transform"]
        elif item.get("source"):
            entry["from"] = item["source"]
        sets.append(entry)
    if sets:
        summary["sets_variables"] = sets[:_MAX_LIST]
    if shared_names:
        used = [
            {"name": name, "in": places}
            for name, places in placeholder_locations(endpoint).items() if name in shared_names
        ]
        if used:
            summary["uses_variables"] = used[:_MAX_LIST]
    for key in ("expected_statuses", "checked_fields", "test_names"):
        if facts.get(key):
            summary[key] = facts[key]
    return summary or None


def saved_variable_names(endpoints: list[dict]) -> set[str]:
    """Return names that some request's post-response script saves from its response.

    Args:
        endpoints (list[dict]): Saved requests.

    Returns:
        set[str]: Variable names.
    """
    names: set[str] = set()
    for endpoint in endpoints:
        for item in (endpoint_script_facts(endpoint) or {}).get("sets", []):
            if item["phase"] == "post_response" and (item.get("json_path") or item.get("source")):
                names.add(item["name"])
    return names


def _step_endpoint_id(step: dict) -> str | None:
    """Return the saved request ID a flow step runs.

    Args:
        step (dict): Flow step.

    Returns:
        str | None: The step's ``endpoint_id``, or its endpoint's ``id``.
    """
    value = step.get("endpoint_id")
    if value is None and isinstance(step.get("endpoint"), dict):
        value = step["endpoint"].get("id")
    return None if value is None else str(value)


def _source_path(source: Any) -> str:
    """Return a mapping source's JSONPath without its ``N:`` step prefix.

    Args:
        source (Any): Mapping ``from`` value.

    Returns:
        str: The JSONPath part, or an empty string.
    """
    text = str(source or "")
    head, _, tail = text.partition(":")
    return tail if tail and head.isdigit() else text


def _covers(target: str, location: str) -> bool:
    """Whether a mapping target writes to a placeholder's location.

    Args:
        target (str): Mapping ``to`` value.
        location (str): Location from ``placeholder_locations``.

    Returns:
        bool: True when a script-derived variable mapping replaces this mapping.
    """
    if location == "url":
        return target.startswith("request.path.")
    return target == location or target.startswith(location + ".")


def script_mapping(evidence: dict, producer_step: int | None, producer_name: str = "") -> dict:
    """Build the flow mapping for one script dependency.

    Args:
        evidence (dict): Script evidence from ``script_dependencies``.
        producer_step (int | None): 1-based step whose response holds the value;
            None reads the previous step's response.
        producer_name (str): Name of the producing request, for the description.

    Returns:
        dict: ``from``, ``to``, optional ``transform``, and ``description``.
    """
    source = evidence["response_field"] if producer_step is None else f"{producer_step}:{evidence['response_field']}"
    mapping = {
        "from": source,
        "to": evidence["request_field"],
        "description": (
            f"Saved as {{{{{evidence['field_name']}}}}} by "
            + (f"{producer_name}'s" if producer_name else "an earlier request's")
            + " post-response script."
        ),
    }
    if evidence.get("transform"):
        mapping["transform"] = evidence["transform"]
    return mapping


def apply_script_mappings(test_cases: list[dict], edges: list[dict], names: dict[str, str] | None = None) -> int:
    """Add script-derived ``variables.NAME`` mappings to generated flow steps.

    For each step, every script dependency whose producer ran at an earlier
    step gets a mapping from the latest such step. A ``variables.NAME``
    mapping the model wrote for the same name is replaced, so the step number
    and transform always match the script. Mappings that would write the same response value
    straight into a location holding ``{{NAME}}`` (for example a raw token into
    an ``Authorization`` header that reads ``Bearer {{token}}``) are removed,
    because the variable mapping fills that placeholder correctly.

    Args:
        test_cases (list[dict]): Generated cases; only flows are changed.
        edges (list[dict]): Edges from ``script_dependencies``.
        names (dict[str, str] | None): Request ID to name, for descriptions.

    Returns:
        int: Number of mappings added or corrected.
    """
    by_consumer: dict[str, list[tuple[str, dict]]] = {}
    for edge in edges:
        for evidence in edge.get("evidence", []):
            if evidence.get("via") == "script":
                by_consumer.setdefault(str(edge["to"]), []).append((str(edge["from"]), evidence))
    added = 0
    for case in test_cases:
        steps = case.get("steps") if isinstance(case, dict) else None
        if not isinstance(steps, list):
            continue
        ids = [_step_endpoint_id(step) if isinstance(step, dict) else None for step in steps]
        for index, step in enumerate(steps):
            if not isinstance(step, dict) or index == 0:
                continue
            mappings = step.get("variable_mappings")
            mappings = list(mappings) if isinstance(mappings, list) else []
            for producer_id, evidence in by_consumer.get(ids[index] or "", []):
                earlier = [position for position in range(index) if ids[position] == producer_id]
                if not earlier:
                    continue
                target = evidence["request_field"]
                canonical = script_mapping(evidence, earlier[-1] + 1, (names or {}).get(producer_id, ""))
                same = [item for item in mappings if isinstance(item, dict) and item.get("to") == target]
                if any(
                    item.get("from") == canonical["from"] and item.get("transform") == canonical.get("transform")
                    for item in same
                ):
                    continue
                mappings = [item for item in mappings if not (isinstance(item, dict) and item.get("to") == target)]
                mappings = [
                    item for item in mappings
                    if not (
                        isinstance(item, dict)
                        and _source_path(item.get("from")) == evidence["response_field"]
                        and any(_covers(str(item.get("to") or ""), place) for place in evidence.get("locations", []))
                    )
                ]
                mappings.append(canonical)
                added += 1
            step["variable_mappings"] = mappings
    return added


def is_variable_target(target: Any) -> bool:
    """Whether a mapping target is ``variables.NAME``.

    Args:
        target (Any): Mapping ``to`` value.

    Returns:
        bool: True for a valid ``variables.NAME`` target.
    """
    return isinstance(target, str) and bool(VARIABLE_TARGET.match(target))
