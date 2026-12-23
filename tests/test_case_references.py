"""Tests that suites, Test Plans and requirements keep pointing at real cases.

Refining a generation replaces its cases, and deleting cases removes them. In
both cases the records that list case IDs must follow, or runs started from a
suite or plan fail and coverage counts go wrong. The mapping helpers are pure
functions; the routes are exercised with a recording double.
"""

import pytest
from fastapi import HTTPException

from app import main
from app.schemas import TestCaseBulkDeleteRequest as BulkDeleteRequest
from app.storage import case_repair_mapping, refinement_case_mapping, remap_case_ids


def test_remap_keeps_order_and_puts_replacements_in_place():
    """A replaced case's new versions sit where it was; a dropped case disappears."""
    mapping = {"b": ["b2", "b3"], "c": []}
    assert remap_case_ids(["a", "b", "c", "d"], mapping) == ["a", "b2", "b3", "d"]


def test_remap_never_lists_a_case_twice():
    """A replacement already in the list is not added again."""
    assert remap_case_ids(["a", "b2", "b"], {"b": ["b2"]}) == ["a", "b2"]


def test_remap_without_mapping_is_unchanged():
    """Lists with no affected IDs come back equal, so nothing is rewritten."""
    assert remap_case_ids(["a", "b"], {"x": []}) == ["a", "b"]


def test_refinement_mapping_follows_source_case_ids():
    """Split cases map to every new version; dropped ones map to nothing; new ones are not placed."""
    refined = [
        {"id": "n1", "source_case_id": "old-1"},
        {"id": "n2", "source_case_id": "old-1"},
        {"id": "n3"},
    ]
    assert refinement_case_mapping(["old-1", "old-2"], refined) == {"old-1": ["n1", "n2"], "old-2": []}


def test_repair_mapping_handles_deleted_refined_and_chained_cases():
    """Deleted IDs drop, refined IDs follow every refinement, live IDs are left alone."""
    cases = {
        "live": {"superseded_by": "", "source_case_id": ""},
        "v1": {"superseded_by": "act-2", "source_case_id": ""},
        "v2": {"superseded_by": "act-3", "source_case_id": "v1"},
        "v3": {"superseded_by": "", "source_case_id": "v2"},
        "other": {"superseded_by": "", "source_case_id": "v1"},
    }
    outputs = {"act-2": ["v2"], "act-3": ["v3"]}
    mapping = case_repair_mapping({"live", "v1", "gone"}, cases, outputs)
    assert mapping == {"v1": ["v3"], "gone": []}


def test_repair_mapping_ignores_copies_from_other_actions():
    """A revision copy that also names the case as its source is not treated as its refinement."""
    cases = {
        "v1": {"superseded_by": "act-2", "source_case_id": ""},
        "copy": {"superseded_by": "", "source_case_id": "v1"},
    }
    assert case_repair_mapping({"v1"}, cases, {"act-2": []}) == {"v1": []}


def test_repair_mapping_survives_a_cycle():
    """Corrupt data that loops back on itself ends instead of recursing forever."""
    cases = {
        "a": {"superseded_by": "x", "source_case_id": "b"},
        "b": {"superseded_by": "y", "source_case_id": "a"},
    }
    assert case_repair_mapping({"a"}, cases, {"x": ["b"], "y": ["a"]}) == {"a": []}


class CascadeDatabase:
    """Record cascade deletes and answer case-existence checks."""

    def __init__(self, cases):
        """Keep the project's cases and an empty call log."""
        self.cases = cases
        self.calls = []
        self.saved = []

    def get_project(self, project_id):
        """Return the project with its cases and no revisions."""
        return {"id": project_id, "test_cases": list(self.cases), "test_case_revisions": []}

    def cascade_delete_cases(self, project_id, case_ids, **options):
        """Record the delete and report how many cases it removed."""
        self.calls.append({"case_ids": list(case_ids), **options})
        return {"cases": len(case_ids)}

    def existing_test_case_ids(self, project_id, case_ids):
        """Return the IDs that match a saved case."""
        known = {item["id"] for item in self.cases}
        return {value for value in case_ids if value in known}

    def save_workspace_record(self, project_id, record_type, record):
        """Store the record and echo it back."""
        self.saved.append((record_type, record))
        return record


@pytest.fixture
def cascade_db(monkeypatch):
    """Install a double with two saved cases."""
    database = CascadeDatabase([{"id": "c1", "name": "Refund"}, {"id": "c2", "name": "Capture"}])
    monkeypatch.setattr(main, "database", database)
    return database


def test_single_delete_trims_references_and_keeps_revisions(cascade_db):
    """Deleting one case uses the cascade, passes its name for bugs, and keeps revision records."""
    main.delete_test_case("p1", "c1")
    assert cascade_db.calls == [{"case_ids": ["c1"], "case_names": {"c1": "Refund"}, "drop_empty_revisions": False}]


def test_bulk_delete_reports_the_cascade_count(cascade_db):
    """Bulk delete goes through the cascade and returns how many cases it removed."""
    result = main.delete_selected_test_cases("p1", BulkDeleteRequest(test_case_ids=["c1", "c2"]))
    assert result["deleted_count"] == 2
    assert cascade_db.calls[0]["case_ids"] == ["c1", "c2"]
    assert cascade_db.calls[0]["drop_empty_revisions"] is False


def test_delete_all_trims_every_case(cascade_db):
    """Delete all removes every case through the cascade."""
    main.clear_test_cases("p1")
    assert cascade_db.calls[0]["case_ids"] == ["c1", "c2"]


def test_delete_falls_back_without_a_cascade(monkeypatch):
    """Storage without the cascade still deletes the case the old way."""
    deleted = []

    class PlainDatabase:
        """A double with only the original single delete."""

        def get_project(self, project_id):
            """Return one saved case."""
            return {"id": project_id, "test_cases": [{"id": "c1"}], "test_case_revisions": []}

        def delete_test_case(self, project_id, case_id):
            """Record the plain delete."""
            deleted.append(case_id)
            return True

    monkeypatch.setattr(main, "database", PlainDatabase())
    main.delete_test_case("p1", "c1")
    assert deleted == ["c1"]


@pytest.mark.parametrize("record_type, name_field", [("test-plans", "name"), ("requirements", "title")])
def test_plan_and_requirement_saves_reject_deleted_cases(cascade_db, record_type, name_field):
    """A page left open after a delete cannot save the deleted case back."""
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p1", record_type, {name_field: "Release", "case_ids": ["c1", "gone"]})
    assert caught.value.status_code == 422
    assert "no longer exist" in caught.value.detail
    assert cascade_db.saved == []


@pytest.mark.parametrize("record_type, name_field", [("test-plans", "name"), ("requirements", "title")])
def test_plan_and_requirement_saves_accept_saved_cases(cascade_db, record_type, name_field):
    """Records that list only saved cases save as before."""
    main.save_workspace_record("p1", record_type, {name_field: "Release", "case_ids": ["c1", "c2"]})
    assert cascade_db.saved[0][1]["case_ids"] == ["c1", "c2"]


def test_plan_save_rejects_a_malformed_case_list(cascade_db):
    """case_ids must be a list of strings."""
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p1", "test-plans", {"name": "Release", "case_ids": "c1"})
    assert caught.value.status_code == 422
