"""Flows edited in the Test Cases panel save and run as written.

The step editor stores headers and query parameters as rows (keeping disabled
ones), checks as lists, and mapping sources with explicit step numbers. These
tests check that the save validation accepts that shape and that the flow
executor sends what the editor shows.
"""

from types import SimpleNamespace
import copy
import sys

from app import executor, storage

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


def _edited_flow() -> dict:
    """Return a three-step flow in the shape the step editor saves.

    Returns:
        dict: Flow case with row headers, list checks and numbered mappings.
    """
    return {
        "id": "flow-edited",
        "is_flow": True,
        "name": "Sign in, create and read an item",
        "steps": [
            {
                "step_id": "s-login",
                "step_order": 3,
                "endpoint": {
                    "id": "login", "name": "Login", "method": "POST", "url": "https://api.test/login",
                    "headers": [
                        {"key": "X-Client", "value": "panel", "enabled": True},
                        {"key": "X-Debug", "value": "1", "enabled": False},
                    ],
                    "query_params": [],
                    "body": {"user": "ann"},
                    "body_type": "json",
                },
                "assertions": {"status": [{"id": "a1", "enabled": True, "expected_status": 200}], "body_contains": [], "jsonpath": [], "response_schema": []},
                # A first step has no earlier response; the backend drops this.
                "variable_mappings": [{"from": "$.x", "to": "headers.X"}],
            },
            {
                "step_id": "s-create",
                "step_order": 1,
                "endpoint": {
                    "id": "create", "name": "Create", "method": "POST", "url": "https://api.test/items",
                    "headers": [], "query_params": [{"key": "dry", "value": "no", "enabled": False}],
                    "body": {"title": "A"},
                },
                "assertions": {
                    "status": [{"id": "a2", "enabled": True, "expected_status": 201}],
                    "body_contains": [], "response_schema": [],
                    "jsonpath": [{"id": "a3", "enabled": True, "path": "$.id", "expected_value": "99"}],
                },
                "variable_mappings": [
                    {"from": "", "to": ""},
                    {"from": "1:$.token", "to": "headers.Authorization", "transform": "Bearer {value}"},
                ],
            },
            {
                "step_id": "s-read",
                "step_order": 2,
                "endpoint": {"id": "read", "name": "Read", "method": "GET", "url": "https://api.test/items/{id}", "headers": [], "query_params": []},
                "assertions": {"status": [], "body_contains": [], "jsonpath": [], "response_schema": []},
                "variable_mappings": [{"from": "2:$.id", "to": "request.path.id"}],
            },
        ],
    }


def test_edited_flow_shape_passes_save_validation():
    """Steps keep list order and ids; blank rows and step 1 mappings are dropped."""
    case = _edited_flow()
    main._validate_editable_test_case(case)
    steps = case["steps"]
    assert [step["step_id"] for step in steps] == ["s-login", "s-create", "s-read"]
    assert [step["step_order"] for step in steps] == [1, 2, 3]
    assert steps[0]["variable_mappings"] == []
    assert steps[1]["variable_mappings"] == [{"from": "1:$.token", "to": "headers.Authorization", "transform": "Bearer {value}"}]
    # Rows are stored as they are, so disabled ones survive the save.
    assert steps[0]["endpoint"]["headers"][1] == {"key": "X-Debug", "value": "1", "enabled": False}


def test_edited_flow_runs_as_the_editor_shows(monkeypatch):
    """Enabled rows are sent, values pass forward, and step checks decide the outcome."""
    responses = iter([
        SimpleNamespace(status_code=200, text='{"token":"t-1"}', headers={}),
        SimpleNamespace(status_code=201, text='{"id":"42"}', headers={}),
        SimpleNamespace(status_code=200, text='{"id":"42"}', headers={}),
    ])
    sent = []

    def fake_request(**kwargs):
        """Record the request and return the next canned response."""
        sent.append(kwargs)
        return next(responses)

    monkeypatch.setattr(executor.requests, "request", fake_request)
    case = _edited_flow()
    main._validate_editable_test_case(case)

    result = executor.execute_flow_test_case(copy.deepcopy(case))
    # Step 2 expects $.id to be 99 and gets 42, so the flow stops there.
    assert result["status"] == "failed"
    assert result["steps_executed"] == 2
    assert sent[0]["headers"] == {"X-Client": "panel"}
    assert sent[0]["json"] == {"user": "ann"}
    assert sent[1]["headers"]["Authorization"] == "Bearer t-1"
    assert sent[1]["params"] == {}
    second = result["step_results"][1]
    assert second["step_id"] == "s-create"
    assert second["status"] == "failed"
    assert "Status: expected 201, got 201 -> PASS" in second["assertion_detail"]
    assert "JSONPath '$.id': expected 99, got 42 -> FAIL" in second["assertion_detail"]

    # With the check fixed, the third step reads the id from step 2 into its path.
    case["steps"][1]["assertions"]["jsonpath"][0]["expected_value"] = "42"
    responses = iter([
        SimpleNamespace(status_code=200, text='{"token":"t-1"}', headers={}),
        SimpleNamespace(status_code=201, text='{"id":"42"}', headers={}),
        SimpleNamespace(status_code=500, text='{}', headers={}),
    ])
    sent.clear()
    result = executor.execute_flow_test_case(copy.deepcopy(case))
    assert result["steps_executed"] == 3
    assert sent[2]["url"] == "https://api.test/items/42"
    # An empty status list means no status check, so a 500 still passes step 3.
    assert result["step_results"][2]["status"] == "passed"
    assert result["status"] == "passed"
