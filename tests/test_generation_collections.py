"""Tests for saving generated Single and Flow cases into a test case collection.

Covers collection lookup, the Single, Flow, and Discovered flow routes, the
job route's early check, and how refinements and release revisions keep a
case in its collection.
"""

from types import SimpleNamespace
import json
import sys

import pytest
from fastapi import HTTPException

from app import schemas, storage
from app.schemas import FlowGenerateRequest

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


COLLECTION = {"id": "col-1", "name": "Checkout"}


def _endpoints():
    """Return two saved requests that a flow can chain.

    Returns:
        list[dict]: A login request and an orders request in one contract source.
    """
    return [
        {"id": "login", "name": "Login", "method": "POST", "url": "https://api.test/login",
         "headers": {}, "query_params": {}, "body": {"user": "ann"}, "collection_id": "auth",
         "contract": {"source_id": "src-1", "source_format": "openapi",
                      "response_fields": [{"name": "order_token", "json_path": "$.order_token"}], "request_fields": []}},
        {"id": "orders", "name": "Orders", "method": "GET", "url": "https://api.test/orders",
         "headers": {}, "query_params": {"order_token": ""}, "body": None, "collection_id": "auth",
         "contract": {"source_id": "src-1", "source_format": "openapi",
                      "response_fields": [],
                      "request_fields": [{"name": "order_token", "target": "request.query.order_token"}]}},
    ]


class FakeDatabase:
    """Project store with one project and its test case collections."""

    def __init__(self, collections=None):
        """Keep the project, its collections, and every saved batch."""
        self.project = {"id": "project-1", "endpoints": _endpoints(), "test_cases": [], "collections": []}
        self.collections = list(collections if collections is not None else [COLLECTION])
        self.saved = []
        self.jobs = []

    def get_project(self, project_id):
        """Return the project."""
        return self.project if project_id == "project-1" else None

    def project_exists(self, project_id):
        """Report whether the project exists."""
        return project_id == "project-1"

    def get_workspace_record(self, project_id, record_type, record_id):
        """Return one test case collection by ID."""
        if project_id != "project-1" or record_type != "test-case-collections":
            return None
        return next((dict(item) for item in self.collections if item["id"] == record_id), None)

    def save_test_cases(self, project_id, cases):
        """Record the saved cases."""
        self.saved.append(cases)
        return True

    def create_test_case_generation_job(self, project_id, mode, payload):
        """Record a queued job."""
        self.jobs.append(payload)
        return {"id": "job-1", "status": "queued"}


@pytest.fixture
def fake(monkeypatch):
    """Install the fake store and skip ID and schema post-processing."""
    database = FakeDatabase()
    monkeypatch.setattr(main, "database", database)
    monkeypatch.setattr(main, "_assign_test_case_ids", lambda project_id, cases: None)
    monkeypatch.setattr(main, "_ensure_response_schema_defaults", lambda cases: None)
    return database


def test_resolve_test_collection_returns_name_or_refuses(fake):
    """A known ID gives its name; an unknown one, or one without a project, is refused."""
    assert main._resolve_test_collection("project-1", "col-1") == COLLECTION
    assert main._resolve_test_collection("project-1", "  ") is None
    with pytest.raises(HTTPException) as missing:
        main._resolve_test_collection("project-1", "gone")
    assert missing.value.status_code == 422
    assert "no longer exists" in missing.value.detail
    with pytest.raises(HTTPException) as no_project:
        main._resolve_test_collection(None, "col-1")
    assert no_project.value.status_code == 422


def test_flow_generation_saves_flows_in_the_collection(fake, monkeypatch):
    """Every generated flow carries the chosen collection's ID and name."""
    endpoints = fake.project["endpoints"]
    monkeypatch.setattr(main, "generate_flow_test_cases", lambda **kwargs: [
        {"name": "Login then orders", "steps": [
            {"step_order": 1, "endpoint_id": "login", "endpoint": dict(endpoints[0]), "variable_mappings": []},
            {"step_order": 2, "endpoint_id": "orders", "endpoint": dict(endpoints[1]), "variable_mappings": []},
        ]},
        {"name": "Second flow", "steps": [
            {"step_order": 1, "endpoint_id": "login", "endpoint": dict(endpoints[0]), "variable_mappings": []},
        ]},
    ])
    result = main.generate_flow_test_cases_project("project-1", FlowGenerateRequest(
        endpoint_ids=["login", "orders"], test_collection_id="col-1",
    ))
    assert [(case["test_collection_id"], case["test_collection_name"]) for case in result["test_cases"]] == [
        ("col-1", "Checkout"), ("col-1", "Checkout"),
    ]
    assert fake.saved[0][0]["test_collection_id"] == "col-1"


def test_flow_generation_without_collection_leaves_cases_ungrouped(fake, monkeypatch):
    """No collection chosen means no collection fields."""
    endpoints = fake.project["endpoints"]
    monkeypatch.setattr(main, "generate_flow_test_cases", lambda **kwargs: [
        {"name": "Login", "steps": [
            {"step_order": 1, "endpoint_id": "login", "endpoint": dict(endpoints[0]), "variable_mappings": []},
        ]},
    ])
    result = main.generate_flow_test_cases_project("project-1", FlowGenerateRequest(endpoint_ids=["login"]))
    assert "test_collection_id" not in result["test_cases"][0]


def test_missing_collection_fails_before_the_model_call(fake, monkeypatch):
    """A deleted collection is refused before any provider is called."""
    calls = []
    monkeypatch.setattr(main, "generate_flow_test_cases", lambda **kwargs: calls.append(kwargs) or [])
    monkeypatch.setattr(main, "generate_test_cases", lambda **kwargs: calls.append(kwargs) or [])
    with pytest.raises(HTTPException) as flow:
        main.generate_flow_test_cases_project("project-1", FlowGenerateRequest(
            endpoint_ids=["login"], test_collection_id="gone",
        ))
    with pytest.raises(HTTPException) as single:
        main.generate_test_cases_endpoint(schemas.TestCaseGenerateRequest(
            project_id="project-1", endpoint_ids=["login"], test_collection_id="gone",
        ))
    assert flow.value.status_code == single.value.status_code == 422
    assert calls == []
    assert fake.saved == []


def test_single_generation_saves_cases_in_the_collection(fake, monkeypatch):
    """Single cases for every selected request go into the chosen collection."""
    monkeypatch.setattr(main, "generate_test_cases", lambda **kwargs: [
        {"name": "Login works", "type": "positive", "description": "", "source_endpoint_id": "login",
         "request": {"method": "POST", "url": "https://api.test/login"}},
        {"name": "Orders work", "type": "positive", "description": "", "source_endpoint_id": "orders",
         "request": {"method": "GET", "url": "https://api.test/orders"}},
    ])
    result = main.generate_test_cases_endpoint(schemas.TestCaseGenerateRequest(
        project_id="project-1", endpoint_ids=["login", "orders"], test_collection_id="col-1",
    ))
    assert {case["test_collection_name"] for case in result["test_cases"]} == {"Checkout"}
    assert {case["test_collection_id"] for case in fake.saved[0]} == {"col-1"}


def test_general_generation_ignores_test_collection(fake, monkeypatch):
    """General cases keep using their own collection, even if a test collection is sent."""
    monkeypatch.setattr(main, "generate_general_test_cases", lambda **kwargs: [
        {"name": "Manual check", "type": "manual", "description": "", "manual_steps": ["Open the page"]},
    ])
    monkeypatch.setattr(main.database, "get_or_create_general_case_collection",
                        lambda project_id, name: {"id": "g-1", "name": name}, raising=False)
    result = main.generate_test_cases_endpoint(schemas.TestCaseGenerateRequest(
        project_id="project-1", mode="General", business_requirements="Users can check out.",
        case_collection_name="Manual", test_collection_id="gone",
    ))
    case = result["test_cases"][0]
    assert case["case_collection_id"] == "g-1"
    assert "test_collection_id" not in case


def test_discovered_flows_are_saved_in_the_collection(fake, monkeypatch):
    """Flows generated from discovered dependency paths join the chosen collection."""
    graph = main.discover_contract_flows("project-1", SimpleNamespace(source_id="src-1"))
    candidate = graph["candidate_flows"][0]

    def fake_generate(endpoints, candidates, business_requirements, trace=None):
        """Return one flow that follows the candidate path."""
        return [{"id": "f", "candidate_id": candidates[0]["id"], "name": "Path", "type": "positive",
                 "steps": [{"step_order": index + 1, "endpoint_id": endpoint_id, "assertions": {}, "variable_mappings": []}
                           for index, endpoint_id in enumerate(candidates[0]["endpoint_ids"])]}]

    monkeypatch.setattr(main, "generate_discovered_flow_test_cases", fake_generate)
    result = main.generate_contract_flows("project-1", SimpleNamespace(
        source_id="src-1", candidate_ids=[candidate["id"]], business_requirements="", test_collection_id="col-1",
    ))
    assert result["test_cases"][0]["test_collection_name"] == "Checkout"


def test_job_route_refuses_a_missing_collection_at_once(fake):
    """Single and Flow jobs with a deleted collection are refused before they are queued."""
    tasks = SimpleNamespace(add_task=lambda *args, **kwargs: None)
    for mode in ("Single", "Flow"):
        with pytest.raises(HTTPException) as caught:
            main.start_test_case_generation_job("project-1", schemas.TestCaseGenerationJobRequest(
                mode=mode, payload={"endpoint_ids": ["login"], "test_collection_id": "gone"},
            ), tasks)
        assert caught.value.status_code == 422
    assert fake.jobs == []
    job = main.start_test_case_generation_job("project-1", schemas.TestCaseGenerationJobRequest(
        mode="Flow", payload={"endpoint_ids": ["login"], "test_collection_id": "col-1"},
    ), tasks)
    assert job["id"] == "job-1"
    assert fake.jobs[0]["payload"]["test_collection_id"] == "col-1"


def test_rewritten_cases_keep_their_collection():
    """Refined and revised cases keep their source's collection; new API cases take the shared one."""
    in_collection = {"id": "a", "test_collection_id": "col-1", "test_collection_name": "Checkout"}
    ungrouped = {"id": "b"}
    general = {"id": "g", "case_kind": "general"}

    shared = main._shared_test_collection([in_collection, dict(in_collection, id="c"), general])
    assert shared == COLLECTION
    assert main._shared_test_collection([in_collection, ungrouped]) is None
    assert main._shared_test_collection([]) is None

    revised = {"name": "Revised", "test_collection_id": "made-up"}
    main._carry_test_collection(revised, in_collection, None)
    assert (revised["test_collection_id"], revised["test_collection_name"]) == ("col-1", "Checkout")

    from_ungrouped = {"name": "Revised", "test_collection_id": "made-up", "test_collection_name": "Made up"}
    main._carry_test_collection(from_ungrouped, ungrouped, shared)
    assert "test_collection_id" not in from_ungrouped and "test_collection_name" not in from_ungrouped

    new_api = {"name": "New"}
    main._carry_test_collection(new_api, None, shared)
    assert new_api["test_collection_id"] == "col-1"

    new_general = {"name": "New manual", "case_kind": "general"}
    main._carry_test_collection(new_general, None, shared)
    assert "test_collection_id" not in new_general


def _example(index):
    """Return a saved single case of a predictable size, for the examples budget."""
    return {"id": f"ex-{index}", "name": f"Example {index}", "type": "positive", "description": "x" * 400,
            "request": {"method": "GET", "url": f"https://api.test/items/{index}"}}


def test_examples_fit_the_prompt_budget(monkeypatch):
    """Chosen examples are kept in order until the budget is reached, and the prompt says so."""
    from app import generator

    monkeypatch.setenv("GENERATION_EXAMPLES_CHAR_BUDGET", "2000")
    text = generator._examples_prompt_text([_example(index) for index in range(10)], "Examples:")
    block = text.split("\n", 3)[3].strip()
    assert "The first 3 of 10 chosen examples are shown" in text
    assert len(block) <= 2000
    assert [item["name"] for item in json.loads(block)] == ["Example 0", "Example 1", "Example 2"]

    monkeypatch.setenv("GENERATION_EXAMPLES_CHAR_BUDGET", "200000")
    everything = generator._examples_prompt_text([_example(index) for index in range(10)], "Examples:")
    assert "chosen examples are shown" not in everything
    assert len(json.loads(everything.split("\n", 2)[2].strip())) == 10
    assert generator._examples_prompt_text([], "Examples:") == ""


def test_examples_budget_reads_and_clamps_the_setting(monkeypatch):
    """Unset or invalid values use the default; values out of range are clamped."""
    from app import generator

    monkeypatch.delenv("GENERATION_EXAMPLES_CHAR_BUDGET", raising=False)
    assert generator.examples_char_budget() == 24000
    monkeypatch.setenv("GENERATION_EXAMPLES_CHAR_BUDGET", "lots")
    assert generator.examples_char_budget() == 24000
    monkeypatch.setenv("GENERATION_EXAMPLES_CHAR_BUDGET", "10")
    assert generator.examples_char_budget() == 2000
    monkeypatch.setenv("GENERATION_EXAMPLES_CHAR_BUDGET", "50_000")
    assert generator.examples_char_budget() == 50000
