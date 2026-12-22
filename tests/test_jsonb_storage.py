"""Tests for jsonb-aware storage helpers and the lighter queries built on them.

None of these need a database. The migration itself is covered by
``tests/test_jsonb_migration.py``, which runs only against a local test server.
"""

import json

import pytest
from fastapi import HTTPException

from app import main, storage
from app.storage import Database, JSONB_COLUMNS, _json_value


@pytest.mark.parametrize(("value", "default", "expected"), [
    ({"a": 1}, {}, {"a": 1}),
    ([1, 2], [], [1, 2]),
    ('{"a": 1}', {}, {"a": 1}),
    (b'[1]', [], [1]),
    (None, [], []),
    ("", {}, {}),
    ("   ", [], []),
    ("not json", {"mode": "none"}, {"mode": "none"}),
])
def test_json_value_reads_jsonb_and_legacy_text(value, default, expected):
    """Decoded jsonb passes through; text is parsed; nothing usable gives the default."""
    assert _json_value(value, default) == expected


def test_decode_accepts_both_storage_forms():
    """_decode keeps its strict behaviour for text and passes jsonb values through."""
    assert Database._decode('{"x":1}') == {"x": 1}
    assert Database._decode({"x": 1}) == {"x": 1}
    with pytest.raises(json.JSONDecodeError):
        Database._decode("not json")


def test_encode_is_compact_and_replaces_nul():
    """jsonb rejects NUL, so it is replaced; everything else is kept as written."""
    assert Database._encode({"a": [1, "é"]}) == '{"a":[1,"é"]}'
    encoded = Database._encode({"body": "x\x00y", "nested": [{"k\x00": "v"}]})
    assert "\\u0000" not in encoded
    assert json.loads(encoded) == {"body": "x\ufffdy", "nested": [{"k\ufffd": "v"}]}
    assert Database._encode({"text": "a literal \\u0000"}) == '{"text":"a literal \\\\u0000"}'


def test_registry_lists_every_json_column_once():
    """The migration and the check script read the same complete list."""
    names = [(table, column) for table, column, _default in JSONB_COLUMNS]
    assert len(names) == len(set(names)) == 22
    assert all(column.endswith("_json") for _table, column in names)
    for _table, _column, default in JSONB_COLUMNS:
        if default is not None:
            json.loads(default)
            assert "'" not in default and "?" not in default and "%" not in default


def test_new_sql_avoids_question_mark_and_percent_operators():
    """_execute rewrites ? to %s, so these queries must not use jsonb ? operators or %."""
    # The activity summary's only ? are its three placeholders (project, limit, offset).
    assert Database._ACTIVITY_SUMMARY_SQL.count("?") == 3
    assert "?" not in Database._KNOWLEDGE_ACTIVITY_SUMMARY_SQL
    for sql in (Database._ACTIVITY_SUMMARY_SQL, Database._KNOWLEDGE_ACTIVITY_SUMMARY_SQL):
        assert "%" not in sql
    assert "'pages'" in Database._KNOWLEDGE_ACTIVITY_SUMMARY_SQL
    assert "'content'" not in Database._KNOWLEDGE_ACTIVITY_SUMMARY_SQL


def test_activity_summary_carries_the_list_columns():
    """Activity Logs rows label and badge from these fields."""
    for field in ("mode", "activity_type", "status", "superseded_by_activity_id", "created_at", "project_name"):
        assert f"'{field}'" in Database._ACTIVITY_SUMMARY_SQL


@pytest.mark.parametrize(("raw", "expected"), [
    (None, 7), ("", 7), ("30", 30), ("1_000", 1000), ("0", 1), ("99999", 3650), ("soon", 7),
])
def test_job_result_retention_days(monkeypatch, raw, expected):
    """Unset or invalid values give the default; out-of-range values are clamped."""
    storage._WARNED_ENV.clear()
    if raw is None:
        monkeypatch.delenv("GENERATION_JOB_RESULT_RETENTION_DAYS", raising=False)
    else:
        monkeypatch.setenv("GENERATION_JOB_RESULT_RETENTION_DAYS", raw)
    assert storage.generation_job_result_retention_days() == expected


class RequirementsDatabase:
    """Stores requirement snapshots and counts how often each was written."""

    def __init__(self):
        """Start empty."""
        self.snapshots: dict[tuple, str] = {}

    def upsert_business_requirement(self, project_id, content="", run_requirements="", effective_context=""):
        """Return one ID per distinct snapshot, as the real table's hash does."""
        key = (project_id, content, run_requirements, effective_context)
        return self.snapshots.setdefault(key, f"br-{len(self.snapshots) + 1}")


def test_link_case_requirements_stores_one_snapshot(monkeypatch):
    """Cases keep an ID, not the text; identical text is stored once."""
    fake = RequirementsDatabase()
    monkeypatch.setattr(main, "database", fake)
    cases = [{"id": "a", "generation_requirements": "old", "business_requirements": "old"}, {"id": "b"}]
    main._link_case_requirements(cases, "p1", business_requirements="Reqs",
                                 run_requirements="Notes", effective_context="Reqs\n\nBrief")
    assert [case["business_requirement_id"] for case in cases] == ["br-1", "br-1"]
    for case in cases:
        assert not {"generation_requirements", "business_requirements", "run_business_requirements"} & set(case)
    assert fake.snapshots == {("p1", "Reqs", "Notes", "Reqs\n\nBrief"): "br-1"}


def test_link_case_requirements_keeps_text_without_a_store(monkeypatch):
    """A database with no requirements table keeps the old inline fields."""
    monkeypatch.setattr(main, "database", object())
    cases = [{"id": "a"}]
    main._link_case_requirements(cases, "p1", business_requirements="Reqs",
                                 run_requirements="Notes", effective_context="Full")
    assert cases == [{"id": "a", "business_requirements": "Reqs",
                      "run_business_requirements": "Notes", "generation_requirements": "Full"}]


class ActivityDatabase:
    """One project with one generation record."""

    def project_exists(self, project_id):
        """Only p1 exists."""
        return project_id == "p1"

    def get_project(self, project_id):
        """Fail loudly: the detail route must not load the whole project."""
        raise AssertionError("get_project should not be called")

    def get_generation_activity(self, project_id, activity_id):
        """Return the full record for a1 in p1."""
        if project_id == "p1" and activity_id == "a1":
            return {"id": "a1", "prompt": "full prompt"}
        return None


def test_generation_activity_detail_route(monkeypatch):
    """The detail route returns the full record and tells the two 404s apart."""
    monkeypatch.setattr(main, "database", ActivityDatabase())
    assert main.get_generation_activity_record("p1", "a1")["prompt"] == "full prompt"
    with pytest.raises(HTTPException) as missing_record:
        main.get_generation_activity_record("p1", "zz")
    assert missing_record.value.detail == "Generation activity not found in this project"
    with pytest.raises(HTTPException) as missing_project:
        main.get_generation_activity_record("p9", "a1")
    assert missing_project.value.detail == "Project not found"


def test_generation_activity_detail_is_registered_as_get():
    """The route exists as GET, so the ACL middleware requires viewer access."""
    routes = {(route.path, tuple(sorted(route.methods))) for route in main.app.routes if hasattr(route, "methods")}
    assert ("/api/v1/projects/{project_id}/generation-activity/{activity_id}", ("GET",)) in routes


def test_project_exists_falls_back_for_doubles_without_it(monkeypatch):
    """Doubles that only implement get_project still work."""

    class OnlyGetProject:
        """Implements get_project alone."""

        def get_project(self, project_id):
            """Return p1 only."""
            return {"id": "p1"} if project_id == "p1" else None

    monkeypatch.setattr(main, "database", OnlyGetProject())
    assert main._project_exists("p1") and not main._project_exists("p2")
    monkeypatch.setattr(main, "database", ActivityDatabase())
    assert main._project_exists("p1") and not main._project_exists("p2")


def test_run_bugs_uses_the_database_filter(monkeypatch):
    """When the repository can filter, run bugs come from that query alone."""

    class FilteringDatabase:
        """Records the filter it was asked for."""

        def __init__(self):
            """Start with no calls."""
            self.calls = []

        def list_workspace_records_matching(self, project_id, record_type, field, value):
            """Return the bug linked to the run."""
            self.calls.append((project_id, record_type, field, value))
            return [{"id": "b1", "run_id": value}]

        def list_workspace_records(self, project_id, record_type):
            """Fail loudly: the full list must not be read."""
            raise AssertionError("full list read")

    fake = FilteringDatabase()
    monkeypatch.setattr(main, "database", fake)
    assert main._run_bugs("p1", "r1") == [{"id": "b1", "run_id": "r1"}]
    assert fake.calls == [("p1", "bug-reports", "run_id", "r1")]
