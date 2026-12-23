"""Tests for the optional Activity Logs filters on the two activity list routes.

The SQL builders are pure functions, so their clauses and parameters are checked
here without a database. The routes are exercised with doubles that record the
filters they receive.
"""

import pytest
from fastapi import HTTPException

from app import main
from app.storage import (
    KNOWLEDGE_ACTIVITY_GROUPS, KNOWLEDGE_ACTIVITY_TYPES, Database, _like_pattern,
    generation_activity_filter_sql, knowledge_activity_filter_sql,
)


def test_like_pattern_escapes_wildcards():
    """Percent, underscore and backslash match literally, wrapped in a contains pattern."""
    assert _like_pattern("50%_a\\b") == "%50\\%\\_a\\\\b%"


def test_generation_filter_is_empty_without_filters():
    """No filters means no extra SQL, so existing queries are unchanged."""
    assert generation_activity_filter_sql(None) == ("", [])
    assert generation_activity_filter_sql({"status": "", "mode": " ", "q": ""}) == ("", [])


def test_generation_filter_builds_parameterised_clauses_in_order():
    """Status, mode and search become clauses whose parameters follow the same order."""
    sql, params = generation_activity_filter_sql({"status": "failed", "mode": "flow", "q": "refund_x"})
    assert sql.startswith(" AND ")
    assert sql.count("?") == len(params) == 3
    assert params == ["failed", "flow", "%refund\\_x%"]
    assert "ILIKE ? ESCAPE" in sql
    assert "refund" not in sql and "flow" not in sql


def test_generation_status_superseded_and_succeeded_are_exclusive():
    """Superseded checks the link; succeeded excludes superseded records."""
    superseded, params = generation_activity_filter_sql({"status": "superseded"})
    assert "superseded_by_activity_id" in superseded and params == []
    succeeded, params = generation_activity_filter_sql({"status": "succeeded"})
    assert "NOT (COALESCE" in succeeded and params == ["succeeded"]


def test_generation_search_is_capped():
    """Search text longer than 200 characters is cut before it reaches SQL."""
    _, params = generation_activity_filter_sql({"q": "x" * 500})
    assert params == ["%" + "x" * 200 + "%"]


def test_knowledge_filter_defaults_to_the_allowlist():
    """Without filters the clause keeps the event-type allowlist and nothing else."""
    sql, params = knowledge_activity_filter_sql(None)
    assert sql.count("?") == len(params) == len(KNOWLEDGE_ACTIVITY_TYPES)
    assert tuple(params) == KNOWLEDGE_ACTIVITY_TYPES


def test_knowledge_filter_group_status_and_search():
    """A group narrows the types; failed and search add parameterised clauses."""
    sql, params = knowledge_activity_filter_sql({"group": "drafts", "status": "failed", "q": "Payments"})
    drafts = KNOWLEDGE_ACTIVITY_GROUPS["drafts"]
    assert tuple(params[:len(drafts)]) == drafts
    assert params[len(drafts):] == ["%\\_failed", "%Payments%"]
    assert sql.count("?") == len(params)
    assert "Payments" not in sql


def test_knowledge_groups_are_subsets_of_the_allowlist():
    """Every group only names event types the list already allows."""
    for types in KNOWLEDGE_ACTIVITY_GROUPS.values():
        assert set(types) <= set(KNOWLEDGE_ACTIVITY_TYPES)


def test_summary_sql_has_a_filter_slot_and_provider_fields():
    """The summary query takes the filter clause and lists provider and model."""
    assert Database._ACTIVITY_SUMMARY_SQL.count("{conditions}") == 1
    assert "'provider'" in Database._ACTIVITY_SUMMARY_SQL and "'model'" in Database._ACTIVITY_SUMMARY_SQL


class FilterRecordingDatabase:
    """Records the filters each activity method receives."""

    def __init__(self):
        """Start with no recorded calls."""
        self.calls = []

    def list_generation_activity_summaries(self, project_id, limit, offset, filters=None):
        """Return one summary and record the filters."""
        self.calls.append(("summaries", filters))
        return [{"id": "a1"}]

    def list_generation_activity(self, project_id, limit, offset, filters=None):
        """Return one full record and record the filters."""
        self.calls.append(("full", filters))
        return [{"id": "a1", "prompt": "p"}]

    def count_generation_activity(self, project_id, filters=None):
        """Return a count and record the filters."""
        self.calls.append(("count", filters))
        return 1

    def list_generation_activity_modes(self, project_id):
        """Return the recorded modes."""
        return ["flow", "single"]

    def list_knowledge_activity(self, project_id, limit, offset, filters=None):
        """Return an empty page and record the filters."""
        self.calls.append(("knowledge", filters))
        return {"events": [], "total": 0, "limit": limit, "offset": offset}


def test_generation_route_passes_filters_to_list_and_count(monkeypatch):
    """The same filters reach the list and the count, and modes are returned."""
    double = FilterRecordingDatabase()
    monkeypatch.setattr(main, "database", double)
    result = main.get_generation_activity("p1", 25, 0, "summary", status="failed", mode=" flow ", q=" refund ")
    expected = {"status": "failed", "mode": "flow", "q": "refund"}
    assert double.calls == [("summaries", expected), ("count", expected)]
    assert result["modes"] == ["flow", "single"] and result["total"] == 1


def test_generation_route_without_filters_calls_with_the_old_arguments(monkeypatch):
    """No filters means no filters argument, so older doubles keep working."""
    double = FilterRecordingDatabase()
    monkeypatch.setattr(main, "database", double)
    main.get_generation_activity("p1", 25, 0, "full")
    assert double.calls == [("full", None), ("count", None)]


def test_generation_route_rejects_unknown_status(monkeypatch):
    """An unknown status is a 422, not an empty list."""
    monkeypatch.setattr(main, "database", FilterRecordingDatabase())
    with pytest.raises(HTTPException) as error:
        main.get_generation_activity("p1", 25, 0, "summary", status="maybe")
    assert error.value.status_code == 422


def test_knowledge_route_validates_and_passes_filters(monkeypatch):
    """Group and status are checked; valid filters reach storage."""
    double = FilterRecordingDatabase()
    monkeypatch.setattr(main, "database", double)
    main.list_project_knowledge_activity("p1", 25, 0, group="saves", status="completed", q="pay")
    assert double.calls == [("knowledge", {"group": "saves", "status": "completed", "q": "pay"})]
    for bad in ({"group": "other", "status": None, "q": None}, {"group": None, "status": "done", "q": None}):
        with pytest.raises(HTTPException) as error:
            main.list_project_knowledge_activity("p1", 25, 0, **bad)
        assert error.value.status_code == 422
