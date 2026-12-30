"""Tests for keyset paging of the endpoint and test-case lists, and the save merge."""

from types import SimpleNamespace
import json
import sys

import pytest
from fastapi import HTTPException

from app import storage

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


def test_cursor_round_trips_ids_with_colons():
    """A cursor decodes to the ordinal and id it was made from."""
    cursor = storage.encode_list_cursor(42, "case:with:colons")
    assert "=" not in cursor
    assert storage.decode_list_cursor(cursor) == (42, "case:with:colons")


@pytest.mark.parametrize("bad", ["", "   ", "!!!", "YWJj", "OmFiYw", "eDph", "a" * 600])
def test_malformed_cursor_is_rejected(bad):
    """Cursors the server did not issue raise InvalidCursorError."""
    with pytest.raises(storage.InvalidCursorError):
        storage.decode_list_cursor(bad)


def test_case_list_projection_has_no_placeholder_characters():
    """The projection SQL survives _execute, which rewrites ? and %."""
    sql = storage._CASE_LIST_PROJECTION
    assert "?" not in sql and "%" not in sql
    for key in (*storage.CASE_LIST_OMITTED_KEYS, *storage.ENDPOINT_COPY_OMITTED_KEYS):
        assert f"'{key}'" in sql


def test_routes_pass_cursor_and_view(monkeypatch):
    """Both list routes hand cursor (and view) to the repository."""
    calls = {}

    class FakeDatabase:
        def list_project_endpoints(self, project_id, **kwargs):
            calls["endpoints"] = kwargs
            return {"endpoints": [], "total": 0, "limit": 10, "offset": 0, "next_cursor": None}

        def list_project_test_cases_json(self, project_id, **kwargs):
            calls["cases"] = kwargs
            return json.dumps({"test_cases": [], "limit": 10, "offset": 0, "next_cursor": None})

    monkeypatch.setattr(main, "database", FakeDatabase())
    main.list_project_endpoints("p1", limit=10, cursor="abc")
    response = main.get_test_cases("p1", limit=10, include_total=False, cursor="def", view="list")

    assert calls["endpoints"]["cursor"] == "abc"
    assert calls["cases"]["cursor"] == "def"
    assert calls["cases"]["view"] == "list"
    assert json.loads(response.body)["next_cursor"] is None


def test_routes_answer_422_for_a_bad_cursor(monkeypatch):
    """A malformed cursor is a client error, not a server error."""

    class FakeDatabase:
        def list_project_endpoints(self, project_id, **kwargs):
            storage.decode_list_cursor(kwargs["cursor"])

        def list_project_test_cases_json(self, project_id, **kwargs):
            storage.decode_list_cursor(kwargs["cursor"])

    monkeypatch.setattr(main, "database", FakeDatabase())
    for call in (
        lambda: main.list_project_endpoints("p1", cursor="!!!"),
        lambda: main.get_test_cases("p1", cursor="!!!"),
    ):
        with pytest.raises(HTTPException) as error:
            call()
        assert error.value.status_code == 422


def _stored_flow_case():
    """Return a stored flow case with provenance and contract copies."""
    return {
        "id": "c1", "name": "Flow", "is_flow": True,
        "knowledge_fact_snapshot": [{"id": "f1"}],
        "knowledge_hub_versions": [{"id": "v1"}],
        "project_brief_versions": [{"id": "v1"}],
        "request": {"method": "GET", "url": "/a", "contract": {"source_id": "s"}, "source_excerpt": "GET /a"},
        "steps": [
            {"step_id": "s1", "endpoint": {"url": "/a", "contract": {"source_id": "s"}, "source_excerpt": "GET /a"}},
            {"step_id": "s2", "endpoint": {"url": "/b", "contract": {"source_id": "s"}}},
        ],
    }


def _list_row(case):
    """Return the case as view=list sends it."""
    row = {key: value for key, value in case.items() if key not in storage.CASE_LIST_OMITTED_KEYS}
    trim = lambda item: {k: v for k, v in item.items() if k not in storage.ENDPOINT_COPY_OMITTED_KEYS}
    row["request"] = trim(case["request"])
    row["steps"] = [{**step, "endpoint": trim(step["endpoint"])} for step in case["steps"]]
    return json.loads(json.dumps(row))


def test_restore_puts_back_what_the_list_left_out():
    """A saved list row gets its provenance and contract copies back."""
    stored = _stored_flow_case()
    restored = main._restore_omitted_fields(_list_row(stored), stored)
    assert restored == stored


def test_restore_keeps_client_values_and_skips_new_steps():
    """Client edits win, and steps with an unknown step_id stay as sent."""
    stored = _stored_flow_case()
    row = _list_row(stored)
    row["knowledge_fact_snapshot"] = []
    row["request"]["contract"] = {"source_id": "edited"}
    row["steps"].insert(0, {"step_id": "new", "endpoint": {"url": "/n"}})
    row["steps"].append({"endpoint": {"url": "/no-id"}})

    restored = main._restore_omitted_fields(row, stored)

    assert restored["knowledge_fact_snapshot"] == []
    assert restored["request"]["contract"] == {"source_id": "edited"}
    assert restored["steps"][0] == {"step_id": "new", "endpoint": {"url": "/n"}}
    assert restored["steps"][1]["endpoint"]["source_excerpt"] == "GET /a"
    assert "source_excerpt" not in restored["steps"][2]["endpoint"]
    assert restored["steps"][2]["endpoint"]["contract"] == {"source_id": "s"}
    assert restored["steps"][-1] == {"endpoint": {"url": "/no-id"}}


def test_save_route_merges_stored_fields_and_ignores_new_cases(monkeypatch):
    """The save route restores trimmed fields only for cases already stored."""
    stored = _stored_flow_case()
    saved = {}

    class FakeDatabase:
        def save_test_cases(self, project_id, cases):
            saved["cases"] = cases
            return True

    monkeypatch.setattr(main, "database", FakeDatabase())
    monkeypatch.setattr(main, "_load_project", lambda *args: {"id": "p1", "test_cases": [stored], "test_case_revisions": []})
    monkeypatch.setattr(main, "_is_historical_revision_case", lambda project, case: False)
    new_case = {"id": "c2", "name": "New", "request": {"url": "/x"}}

    result = main.save_test_cases("p1", {"test_cases": [_list_row(stored), dict(new_case)]})

    assert saved["cases"][0] == stored
    assert saved["cases"][1] == new_case
    assert result["count"] == 2
