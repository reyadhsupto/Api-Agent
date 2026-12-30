"""Tests for reading saved scripts as generation evidence.

Covers the static script reader, placeholder locations, script dependencies,
flow mapping post-processing, ``variables.NAME`` execution, dependency graph
integration, prompts, validation, and the two flow generation routes.
"""

from types import SimpleNamespace
import json
import sys

import pytest
from fastapi import HTTPException

from app import executor, storage
from app.contracts import build_dependency_graph
from app.generator import _build_flow_prompt, _build_prompt
from app.schemas import FlowGenerateRequest
from app.script_facts import (
    apply_script_mappings, endpoint_script_facts, placeholder_locations, prompt_script_summary,
    read_script, script_dependencies,
)

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


LOGIN_SCRIPT = """
// Save the token for later requests.
const response = pm.response.json();
pm.collectionVariables.set("token", response.access_token);
pm.environment.set("userId", String(response.user.id));
pm.test("Status code is 200", () => pm.response.to.have.status(200));
pm.test("Has token", () => pm.expect(response).to.have.property("access_token"));
"""


def _endpoints():
    """Return a login request and two requests that use its saved values.

    Returns:
        list[dict]: Saved requests in two collections, linked by script variables.
    """
    return [
        {
            "id": "login", "name": "Login", "method": "POST", "url": "{{baseUrl}}/login",
            "headers": {}, "query_params": [], "body": {"user": "ann"}, "collection_id": "auth",
            "contract": {"source_id": "postman-1", "source_format": "postman21"},
            "scripts": {"pre_request": "", "post_response": LOGIN_SCRIPT},
        },
        {
            "id": "orders", "name": "List orders", "method": "GET", "url": "{{baseUrl}}/users/{{userId}}/orders",
            "headers": [{"key": "Authorization", "value": "Bearer {{token}}", "enabled": True}],
            "query_params": [], "body": None, "collection_id": "auth",
            "contract": {"source_id": "postman-1", "source_format": "postman21"},
            "scripts": {"pre_request": "", "post_response": 'pm.test("ok", () => pm.response.to.have.status(200));'},
        },
        {
            "id": "other", "name": "Other collection", "method": "GET", "url": "{{baseUrl}}/me",
            "headers": {"Authorization": "Bearer {{token}}"}, "query_params": [], "body": None,
            "collection_id": "billing", "contract": {"source_id": "postman-1", "source_format": "postman21"},
        },
    ]


def test_read_script_finds_values_tests_and_paths():
    """The reader resolves response aliases, wrappers, templates, and checks."""
    facts = read_script("""
        /* pm.collectionVariables.set("ignored", response.x); */
        const body = pm.response.json();
        const { data: payload } = pm.response.json();
        const first = body.items[0];
        pm.collectionVariables.set("token", body.access_token);
        ai.collectionVariables.set("auth", `Bearer ${body.access_token}`);
        pm.collectionVariables.set("key", "Token " + body?.data?.["key"]);
        pm.environment.set("userId", String(payload.user.id));
        pm.collectionVariables.set("firstId", first.id);
        pm.collectionVariables.set("etag", pm.response.headers.get("ETag"));
        pm.collectionVariables.set("stamp", Date.now());
        pm.collectionVariables.unset("old");
        pm.test("Created", () => pm.response.to.have.status(201));
        pm.expect(pm.response.code).to.be.oneOf([200, 202]);
        pm.expect(payload.user.email).to.be.a("string");
    """, "post_response")
    sets = {item["name"]: item for item in facts["sets"]}
    assert "ignored" not in sets
    assert sets["token"]["json_path"] == "$.access_token"
    assert sets["auth"] == {"name": "auth", "scope": "collection", "phase": "post_response",
                            "json_path": "$.access_token", "transform": "Bearer {value}"}
    assert sets["key"]["json_path"] == "$.data.key" and sets["key"]["transform"] == "Token {value}"
    assert sets["userId"]["scope"] == "environment" and sets["userId"]["json_path"] == "$.data.user.id"
    assert sets["firstId"]["json_path"] == "$.items[0].id"
    assert sets["etag"] == {"name": "etag", "scope": "collection", "phase": "post_response", "source": "response header ETag"}
    assert sets["stamp"]["expression"] == "Date.now()" and "json_path" not in sets["stamp"]
    assert facts["unsets"] == [{"name": "old", "scope": "collection", "phase": "post_response"}]
    assert facts["expected_statuses"] == [201, 200, 202]
    assert facts["checked_fields"] == ["$.data.user.email"]
    assert facts["test_names"] == ["Created"]


def test_pre_request_values_are_not_response_paths():
    """A pre-request script has no response, so its values never become JSONPaths."""
    facts = read_script('const r = pm.response.json(); pm.collectionVariables.set("t", r.x); pm.variables.get("a");', "pre_request")
    assert "json_path" not in facts["sets"][0]
    assert facts["reads"] == [{"name": "a", "scope": "local", "phase": "pre_request"}]
    assert facts["expected_statuses"] == [] and facts["checked_fields"] == []


def test_endpoint_without_useful_scripts_has_no_facts():
    """Empty or missing scripts give None."""
    assert endpoint_script_facts({"scripts": {"pre_request": "", "post_response": "  "}}) is None
    assert endpoint_script_facts({}) is None
    assert endpoint_script_facts({"scripts": {"post_response": "console.log(1)"}}) is None


def test_placeholder_locations_cover_every_request_part():
    """Placeholders are found by location; disabled rows and excluded bodies are skipped."""
    locations = placeholder_locations({
        "url": "{{baseUrl}}/orders/{{orderId}}",
        "headers": [
            {"key": "Authorization", "value": "Bearer {{token}}", "enabled": True},
            {"key": "X-Off", "value": "{{off}}", "enabled": False},
        ],
        "query_params": {"page": "{{page}}"},
        "body": {"order": {"id": "{{orderId}}"}, "items": [{"sku": "{{sku}}"}]},
        "body_fields": [{"key": "file", "value": "{{fileName}}", "enabled": True}],
        "auth": {"mode": "bearer", "token": "{{token}}"},
    })
    assert locations["orderId"] == ["url", "request.body.order.id"]
    assert locations["token"] == ["headers.Authorization", "auth"]
    assert locations["page"] == ["request.query.page"]
    assert locations["sku"] == ["request.body.items.sku"]
    assert locations["fileName"] == ["body_fields.file"]
    assert "off" not in locations
    assert "sku" not in placeholder_locations({"body": {"sku": "{{sku}}"}, "include_body": False})


def test_script_dependencies_follow_scope_rules():
    """Collection values link within a collection; environment values link anywhere; auth alone does not."""
    endpoints = _endpoints()
    endpoints.append({
        "id": "auth-only", "name": "Auth only", "url": "{{baseUrl}}/x", "collection_id": "auth",
        "auth": {"mode": "bearer", "token": "{{token}}"},
    })
    edges = {(edge["from"], edge["to"]): edge for edge in script_dependencies(endpoints)}
    assert set(edges) == {("login", "orders")}
    evidence = {item["field_name"]: item for item in edges[("login", "orders")]["evidence"]}
    assert evidence["token"] == {
        "response_field": "$.access_token", "request_field": "variables.token", "field_name": "token",
        "via": "script", "scope": "collection", "locations": ["headers.Authorization"],
    }
    assert evidence["userId"]["scope"] == "environment" and evidence["userId"]["locations"] == ["url"]

    # The other collection reads its own {{token}}, but an environment value reaches it.
    endpoints[2]["url"] = "{{baseUrl}}/users/{{userId}}"
    edges = {(edge["from"], edge["to"]): edge for edge in script_dependencies(endpoints)}
    assert [item["field_name"] for item in edges[("login", "other")]["evidence"]] == ["userId"]


def test_apply_script_mappings_adds_corrects_and_replaces():
    """Script mappings use the latest earlier producer step and replace conflicting model mappings."""
    endpoints = _endpoints()
    edges = script_dependencies(endpoints)
    cases = [{
        "is_flow": True,
        "steps": [
            {"step_order": 1, "endpoint_id": "login", "variable_mappings": []},
            {"step_order": 2, "endpoint_id": "orders", "variable_mappings": [
                {"from": "1:$.access_token", "to": "headers.Authorization"},
                {"from": "5:$.user.id", "to": "variables.userId"},
                {"from": "1:$.other", "to": "request.query.keep"},
            ]},
        ],
    }, {
        "is_flow": True,
        "steps": [
            {"step_order": 1, "endpoint_id": "orders", "variable_mappings": []},
            {"step_order": 2, "endpoint_id": "login", "variable_mappings": []},
        ],
    }]
    added = apply_script_mappings(cases, edges, {"login": "Login"})
    assert added == 2
    mappings = cases[0]["steps"][1]["variable_mappings"]
    assert {"from": "1:$.other", "to": "request.query.keep"} in mappings
    assert not any(item["to"] == "headers.Authorization" for item in mappings)
    by_target = {item["to"]: item for item in mappings}
    assert by_target["variables.token"]["from"] == "1:$.access_token"
    assert by_target["variables.userId"]["from"] == "1:$.user.id"
    assert "Login's post-response script" in by_target["variables.token"]["description"]
    assert cases[1]["steps"][1]["variable_mappings"] == []
    assert apply_script_mappings(cases, edges) == 0


def test_flow_executor_fills_placeholders_from_variable_mappings(monkeypatch):
    """variables.NAME fills {{NAME}} anywhere and overrides the saved value."""
    responses = iter([
        type("Response", (), {"status_code": 200, "text": '{"access_token":"new","user":{"id":7}}', "headers": {}})(),
        type("Response", (), {"status_code": 200, "text": '{"ok":true}', "headers": {}})(),
    ])
    sent = []

    def fake_request(**kwargs):
        """Record the request and return the next canned response."""
        sent.append(kwargs)
        return next(responses)

    monkeypatch.setattr(executor.requests, "request", fake_request)
    result = executor.execute_flow_test_case({
        "id": "flow-script-vars",
        "steps": [
            {"step_order": 1, "endpoint": {"method": "POST", "url": "{{baseUrl}}/login"}},
            {
                "step_order": 2,
                "endpoint": {
                    "method": "POST", "url": "{{baseUrl}}/users/{{userId}}/orders",
                    "headers": {"Authorization": "Bearer {{token}}"},
                    "body": {"owner": "{{userId}}"},
                },
                "variable_mappings": [
                    {"from": "1:$.access_token", "to": "variables.token"},
                    {"from": "1:$.user.id", "to": "variables.userId"},
                    {"from": "1:$.missing", "to": "variables.region"},
                ],
            },
        ],
    }, step_variables=[{"baseUrl": "https://api.test"}, {"baseUrl": "https://api.test", "token": "stale"}])

    assert result["steps_executed"] == 2
    assert sent[1]["url"] == "https://api.test/users/7/orders"
    assert sent[1]["headers"]["Authorization"] == "Bearer new"
    assert sent[1]["json"] == {"owner": "7"}


def test_dependency_graph_finds_postman_flows_from_scripts():
    """A Postman import with no contract fields gets candidates from script evidence."""
    graph = build_dependency_graph(_endpoints())
    assert [(edge["from"], edge["to"]) for edge in graph["dependencies"]] == [("login", "orders")]
    assert graph["candidate_flows"][0]["endpoint_ids"] == ["login", "orders"]
    assert all(item["via"] == "script" for item in graph["dependencies"][0]["evidence"])


def test_prompts_include_script_facts_without_values():
    """Flow and single prompts carry script facts, never variable values."""
    endpoints = _endpoints()
    summary = prompt_script_summary(endpoints[1], {"token", "userId"})
    assert summary["uses_variables"] == [
        {"name": "userId", "in": ["url"]}, {"name": "token", "in": ["headers.Authorization"]},
    ]
    assert "baseUrl" not in json.dumps(summary)
    flow_prompt = _build_flow_prompt(endpoints[:2], None)
    assert '"sets_variables":[{"name":"token","scope":"collection","from":"$.access_token"}' in flow_prompt
    assert "variables.NAME" in flow_prompt
    assert '"path_parameters":[]' in flow_prompt
    single_prompt = _build_prompt(endpoints[0], None)
    assert '"script_checks":{"expected_statuses":[200],"checked_fields":["$.access_token"],"test_names":["Status code is 200","Has token"]}' in single_prompt


def test_validation_accepts_variable_targets_and_rejects_bad_ones():
    """Saved flows and revision cleanup accept variables.NAME."""
    case = {"id": "c1", "is_flow": True, "steps": [
        {"endpoint": {"method": "POST", "url": "https://api.test/login"}},
        {"endpoint": {"method": "GET", "url": "https://api.test/me"},
         "variable_mappings": [{"from": "1:$.token", "to": "variables.token"}]},
    ]}
    main._validate_editable_test_case(case)
    assert case["steps"][1]["variable_mappings"][0]["to"] == "variables.token"
    assert main._drop_unsupported_revision_mappings(case) == []
    case["steps"][1]["variable_mappings"] = [{"from": "1:$.token", "to": "variables.{bad}"}]
    with pytest.raises(HTTPException):
        main._validate_editable_test_case(case)


def test_flow_generation_route_adds_script_mappings(monkeypatch):
    """Flow generation adds script mappings the model left out."""
    endpoints = _endpoints()
    project = {"id": "project-1", "endpoints": endpoints, "test_cases": [], "collections": []}
    seen = []

    class FakeDatabase:
        """Project store with one project."""

        def get_project(self, project_id):
            """Return the project."""
            return project if project_id == "project-1" else None

        def save_test_cases(self, project_id, cases):
            """Accept the cases."""
            return True

    def generate(**kwargs):
        """Return a flow without mappings and record the endpoints passed in."""
        seen.append(kwargs["endpoints"])
        return [{"name": "Orders after login", "steps": [
            {"step_order": 1, "endpoint_id": "login", "endpoint": dict(endpoints[0]), "variable_mappings": []},
            {"step_order": 2, "endpoint_id": "orders", "endpoint": dict(endpoints[1]), "variable_mappings": []},
        ]}]

    monkeypatch.setattr(main, "database", FakeDatabase())
    monkeypatch.setattr(main, "generate_flow_test_cases", generate)
    monkeypatch.setattr(main, "_assign_test_case_ids", lambda project_id, cases: None)
    monkeypatch.setattr(main, "_ensure_response_schema_defaults", lambda cases: None)
    result = main.generate_flow_test_cases_project("project-1", FlowGenerateRequest(endpoint_ids=["login", "orders"]))

    assert seen[0][0]["scripts"]["post_response"] == LOGIN_SCRIPT
    targets = {item["to"]: item["from"] for item in result["test_cases"][0]["steps"][1]["variable_mappings"]}
    assert targets == {"variables.token": "1:$.access_token", "variables.userId": "1:$.user.id"}


def test_discovered_flow_route_uses_exact_script_mappings(monkeypatch):
    """Discovered flows from script evidence get canonical mappings even when the model omits them."""
    endpoints = _endpoints()
    project = {"id": "project-1", "endpoints": endpoints, "collections": []}

    class FakeDatabase:
        """Project store with one project."""

        def get_project(self, project_id):
            """Return the project."""
            return project if project_id == "project-1" else None

        def save_test_cases(self, project_id, cases):
            """Accept the cases."""
            return True

    def fake_generate(endpoints, candidates, business_requirements, trace=None):
        """Return the candidate path with a wrong mapping on step two."""
        return [{"id": "f", "candidate_id": candidates[0]["id"], "name": "Login then orders", "type": "positive",
                 "is_flow": True, "steps": [
                     {"step_order": 1, "endpoint_id": "login", "assertions": {}, "variable_mappings": []},
                     {"step_order": 2, "endpoint_id": "orders", "assertions": {}, "variable_mappings": [
                         {"from": "$.wrong", "to": "variables.token"},
                     ]},
                 ]}]

    monkeypatch.setattr(main, "database", FakeDatabase())
    monkeypatch.setattr(main, "_assign_test_case_ids", lambda project_id, cases: None)
    monkeypatch.setattr(main, "_ensure_response_schema_defaults", lambda cases: None)
    monkeypatch.setattr(main, "generate_discovered_flow_test_cases", fake_generate)
    graph = main.discover_contract_flows("project-1", SimpleNamespace(source_id="postman-1"))
    result = main.generate_contract_flows("project-1", SimpleNamespace(
        source_id="postman-1", candidate_ids=[graph["candidate_flows"][0]["id"]], business_requirements="",
    ))
    mappings = result["test_cases"][0]["steps"][1]["variable_mappings"]
    assert [(item["from"], item["to"]) for item in mappings] == [
        ("$.access_token", "variables.token"), ("$.user.id", "variables.userId"),
    ]


def test_unknown_assertion_keys_are_dropped_before_saving():
    """Script hints the model copied into assertions are removed from cases and steps."""
    cases = [{
        "assertions": {"status": {"enabled": True, "expected_status": 200}, "test_names": ["ok"]},
        "steps": [{"assertions": {"status": [{"enabled": True, "expected_status": 200}],
                                  "checked_fields": ["token"], "response_schema": {"enabled": False}}},
                  "not a step"],
    }, {"name": "no assertions"}]
    main._drop_unknown_assertion_keys(cases)
    assert set(cases[0]["assertions"]) == {"status"}
    assert set(cases[0]["steps"][0]["assertions"]) == {"status", "response_schema"}
    assert cases[1] == {"name": "no assertions"}
