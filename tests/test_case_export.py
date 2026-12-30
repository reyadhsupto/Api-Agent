"""Readable CSV export: column selection, derived cells and results sources."""

import csv
import io
from types import SimpleNamespace
import sys

import pytest
from fastapi import HTTPException

from app import case_export, storage
from app.schemas import CaseExportRequest

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


SINGLE = {
    "id": "c-api", "name": "Refund a payment", "description": "Full refund", "type": "positive",
    "source_endpoint_id": "ep-1",
    "request": {"method": "POST", "url": "https://api.test/refunds",
                "query_params": [{"key": "dry", "value": "1", "enabled": True}, {"key": "off", "value": "x", "enabled": False}],
                "body": {"amount": 10}},
    "assertions": {"status": [{"enabled": True, "expected_status": 201}],
                   "body_contains": [{"enabled": True, "value": "id"}],
                   "jsonpath": [{"enabled": True, "path": "$.state", "expected_value": "done"}, {"enabled": False, "path": "$.x"}],
                   "response_schema": [{"enabled": True, "schema": "{}"}]},
}
FLOW = {
    "id": "c-flow", "name": "Cart to order", "is_flow": True,
    "knowledge_hub_versions": [{"scope_type": "feature", "scope_name": "Checkout"},
                               {"scope_type": "microservice", "scope_name": "Orders"},
                               {"scope_type": "feature", "scope_name": "Checkout"}],
    "steps": [
        {"step_order": 2, "endpoint_id": "ep-2", "description": "Pay",
         "endpoint": {"method": "POST", "url": "/pay", "body_type": "multipart",
                      "body_fields": [{"key": "receipt", "kind": "file"}, {"key": "note", "value": "hi"}]},
         "assertions": {"status": [{"enabled": True, "expected_status": 200}]}},
        {"step_order": 1, "endpoint_id": "ep-1",
         "endpoint": {"name": "Create cart", "method": "POST", "url": "/carts"},
         "assertions": {"status": [{"enabled": True, "expected_status": 201}]}},
    ],
}
MANUAL = {
    "id": "c-man", "name": "Refund email", "case_kind": "general", "case_collection_name": "Notifications",
    "description": "Customer gets an email", "manual_steps": ["Refund an order", " Open the inbox "],
    "expected_result": "One refund email arrives", "test_data": "=HYPERLINK(\"x\")",
}


def _rows(data: bytes) -> list[list[str]]:
    """Parse CSV bytes written with a byte order mark."""
    assert data.startswith(b"\xef\xbb\xbf")
    return list(csv.reader(io.StringIO(data[3:].decode("utf-8"))))


def _ctx(**kwargs):
    """Context with the request collection names used by these cases."""
    return case_export.ExportContext(
        project_name="Payments", collection_names={"col-a": "Payments v1"},
        endpoint_collections={"ep-1": "col-a"}, **kwargs,
    )


def test_report_cells_read_well_for_api_flow_and_manual_cases():
    """Steps, test data, expected outcome and feature are derived per case kind."""
    rows = _rows(case_export.build_csv([SINGLE, FLOW, MANUAL], case_export.DEFAULT_COLUMNS, _ctx()))
    header, api, flow, manual = rows

    assert header == ["Case ID", "Project", "Feature", "Case title", "Case steps", "Case overview", "Test data",
                      "Expected outcome", "Actual outcome", "Execution status", "Remarks"]
    cell = dict(zip(header, api))
    assert cell["Feature"] == "Payments v1"
    assert cell["Case steps"] == "1. Send POST https://api.test/refunds"
    assert cell["Test data"] == 'dry=1\n{"amount":10}'
    assert cell["Expected outcome"] == 'HTTP 201; body contains "id"; $.state = done; response matches schema'

    cell = dict(zip(header, flow))
    assert cell["Feature"] == "Checkout"
    assert cell["Case steps"] == "1. Create cart: POST /carts\n2. Pay: POST /pay"
    assert cell["Test data"] == "Step 2: receipt: (file upload)\n  note: hi"
    assert cell["Expected outcome"] == "Step 1: HTTP 201\nStep 2: HTTP 200"

    cell = dict(zip(header, manual))
    assert cell["Feature"] == "Notifications"
    assert cell["Case steps"] == "1. Refund an order\n2. Open the inbox"
    assert cell["Expected outcome"] == "One refund email arrives"
    assert cell["Test data"] == "'=HYPERLINK(\"x\")"


def test_columns_follow_registry_order_whatever_the_request_order():
    """Selected columns are written in registry order."""
    rows = _rows(case_export.build_csv([SINGLE], ["title", "case_type", "case_id"], _ctx()))
    assert rows == [["Case ID", "Case title", "Case type"], ["c-api", "Refund a payment", "API"]]


def test_latest_result_is_the_newer_of_execution_and_verdict():
    """A newer run verdict beats an older execution and carries its remarks."""
    executions = {
        "a": {"status": "failed", "response_status": 500, "assertion_detail": "Expected 200, got 500",
              "failure_reason": "", "created_at": "2026-12-01T10:00:00.123456Z"},
        "b": {"status": "passed", "response_status": 200, "assertion_detail": "", "failure_reason": "",
              "created_at": "2026-12-02T10:00:00Z"},
    }
    runs = [{"name": "R1", "results": {
        "a": {"status": "blocked", "failure_reason": "Env down", "remarks": "Retry Monday", "by": "qa", "at": "2026-12-01T11:00:00Z"},
        "b": {"status": "failed", "failure_reason": "old", "at": "2026-12-01T09:00:00Z"},
        "z": {"status": None},
    }}]
    results = case_export.latest_results(["a", "b", "c"], executions, runs)

    assert results["a"]["status"] == "Blocked" and results["a"]["remarks"] == "Retry Monday" and results["a"]["by"] == "qa"
    assert results["b"]["status"] == "Passed" and results["b"]["actual"] == "HTTP 200"
    assert results["c"]["status"] == "Not executed"


def test_run_results_prefer_verdicts_and_mark_missing_cases():
    """Verdicts beat automated outcomes; non-members and unrun members are labelled."""
    run = {"case_ids": ["a", "b", "c"], "started_by": "lead", "results": {
        "a": {"status": "failed", "failure_reason": "", "remarks": "Seen on staging", "by": "qa", "at": "t1"},
    }, "outcomes": [
        {"test_case_id": "a", "status": "failed", "http_status": 404, "assertion_detail": "Expected 200, got 404", "at": "t0"},
        {"test_case_id": "b", "status": "error", "error": "Timed out", "at": "t2"},
    ]}
    results = case_export.run_results(["a", "b", "c", "d"], run)

    assert results["a"] == {"status": "Failed", "actual": "HTTP 404\nExpected 200, got 404",
                            "remarks": "Seen on staging", "by": "qa", "at": "t1"}
    assert results["b"]["status"] == "Error" and results["b"]["actual"] == "Timed out" and results["b"]["by"] == "lead"
    assert results["c"]["status"] == "Not executed"
    assert results["d"]["status"] == "Not in run"


class _ExportDatabase:
    """Export double: one project, its cases, collections and results."""

    def __init__(self):
        """Hold the cases and a run."""
        self.project = {"id": "p1", "name": "Payments API", "test_cases": [SINGLE, FLOW, MANUAL],
                        "collections": [{"id": "col-a", "name": "Payments v1"}]}
        self.run = {"id": "r1", "case_ids": ["c-api"], "results": {}, "outcomes": [
            {"test_case_id": "c-api", "status": "passed", "http_status": 201, "at": "t"}]}

    def get_project(self, project_id):
        """Return the project."""
        return self.project if project_id == "p1" else None

    def endpoint_collection_ids(self, project_id, endpoint_ids):
        """Map the single case's request to its collection."""
        return {"ep-1": "col-a"} if "ep-1" in endpoint_ids else {}

    def latest_case_results(self, project_id, case_ids):
        """One manual pass for the manual case."""
        return {"c-man": {"status": "passed", "assertion_detail": "Marked passed manually.", "created_at": "2026-12-01T00:00:00Z"}}

    def list_execution_run_summaries(self, project_id):
        """No runs."""
        return []

    def get_workspace_record(self, project_id, record_type, record_id):
        """Return the run for its ID."""
        return self.run if record_id == "r1" else None

    def project_exists(self, project_id):
        """Only p1 exists."""
        return project_id == "p1"


def _export(monkeypatch, **body):
    """Call the export route with the double and return its rows and filename."""
    monkeypatch.setattr(main, "database", _ExportDatabase())
    response = main.export_test_cases_report("p1", CaseExportRequest(**body))
    import asyncio

    async def read():
        """Collect the streamed body."""
        return b"".join([chunk async for chunk in response.body_iterator])

    return _rows(asyncio.run(read())), response.headers["content-disposition"]


def test_route_exports_selected_cases_in_order_without_results(monkeypatch):
    """Result columns are dropped without results; the filename names the project."""
    rows, disposition = _export(monkeypatch, case_ids=["c-man", "c-api", "gone"],
                                columns=["case_id", "project", "status", "remarks"])
    assert rows == [["Case ID", "Project"], ["c-man", "Payments API"], ["c-api", "Payments API"]]
    assert 'filename="payments-api-test-cases-' in disposition


def test_route_latest_and_run_results(monkeypatch):
    """Latest mode reads executions; run mode reads the chosen run."""
    rows, _ = _export(monkeypatch, columns=["case_id", "status", "actual"], results="latest")
    assert rows[0] == ["Case ID", "Actual outcome", "Execution status"]
    assert rows[1:] == [["c-api", "", "Not executed"], ["c-flow", "", "Not executed"],
                        ["c-man", "Marked passed manually.", "Passed"]]
    rows, _ = _export(monkeypatch, columns=["case_id", "status", "actual"], results="run", run_id="r1")
    assert rows[1:] == [["c-api", "HTTP 201", "Passed"], ["c-flow", "", "Not in run"], ["c-man", "", "Not in run"]]


@pytest.mark.parametrize("body, status", [
    ({"columns": []}, 422),
    ({"columns": ["case_id", "nope"]}, 422),
    ({"columns": ["status"]}, 422),
    ({"columns": ["case_id"], "results": "run"}, 422),
    ({"columns": ["case_id"], "results": "run", "run_id": "missing"}, 404),
])
def test_route_rejects_bad_requests(monkeypatch, body, status):
    """Empty or unknown columns, and runs that are missing or not named, are refused."""
    with pytest.raises(HTTPException) as caught:
        _export(monkeypatch, **body)
    assert caught.value.status_code == status


def test_general_cases_keep_and_validate_manual_fields():
    """Generated manual fields are normalized; saved ones must be short text."""
    from app.generator import _normalize_manual_fields

    case = {"expected_result": ["Email arrives", " once "], "test_data": {"order": 7}}
    _normalize_manual_fields(case)
    assert case == {"expected_result": "Email arrives\nonce", "test_data": '{"order": 7}'}

    with pytest.raises(HTTPException):
        main._validate_editable_test_case({"case_kind": "general", "manual_steps": ["a"], "test_data": 5})
    with pytest.raises(HTTPException):
        main._validate_editable_test_case({"case_kind": "general", "manual_steps": ["a"], "expected_result": "x" * 4001})
    main._validate_editable_test_case({"case_kind": "general", "manual_steps": ["a"], "expected_result": "ok"})


def test_frontend_column_list_matches_the_registry():
    """The export dialog lists the same keys, in the same order and groups, as the backend."""
    import re
    from pathlib import Path

    source = (Path(__file__).resolve().parents[1] / "web/src/components/test-cases/exportColumns.ts").read_text()
    listed = re.findall(r"\{ key: '([a-z_]+)', label: '[^']*', group: '([a-z]+)', report: (true|false) \}", source)
    assert [(key, group, flag == "true") for key, group, flag in listed] == [
        (column.key, column.group, column.default) for column in case_export.COLUMNS
    ]
