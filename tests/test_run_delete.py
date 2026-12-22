"""Tests for deleting execution runs: cleanup, linked bugs, and the automation task."""

import pytest
from fastapi import HTTPException

from app import main
from tests.test_run_results import API_CASE, FakeDatabase, _run


class DeletingDatabase(FakeDatabase):
    """Adds deletes and the project check the delete route makes."""

    def project_exists(self, project_id):
        """Only p-1 exists."""
        return project_id == "p-1"

    def delete_workspace_record(self, project_id, record_type, record_id):
        """Remove one record and report whether it existed."""
        rows = self.records.get(record_type, [])
        kept = [row for row in rows if row.get("id") != record_id]
        self.records[record_type] = kept
        return len(kept) != len(rows)


@pytest.fixture
def db(monkeypatch):
    """One run with two linked bugs, plus a bug from another run."""
    fake = DeletingDatabase({
        "test-execution-runs": [_run(), _run(id="run-2", name="Run 2")],
        "bug-reports": [
            {"id": "b1", "title": "Pay fails", "run_id": "run-1", "run_name": "Run 1"},
            {"id": "b2", "title": "Refund fails", "run_id": "run-1", "run_name": "Run 1"},
            {"id": "b3", "title": "Other", "run_id": "run-2", "run_name": "Run 2"},
        ],
    }, [API_CASE])
    monkeypatch.setattr(main, "database", fake)
    return fake


def test_delete_removes_the_run_and_its_process_state(db):
    """The record, its upload files and its lock are gone; other runs stay."""
    main._EXECUTION_RUN_FILES["run-1"] = {"f1": b"bytes"}
    main._run_lock("run-1")
    result = main.delete_project_execution_run("p-1", "run-1")
    assert result == {"deleted": True, "id": "run-1", "bugs_updated": 2}
    assert [run["id"] for run in db.records["test-execution-runs"]] == ["run-2"]
    assert "run-1" not in main._EXECUTION_RUN_FILES
    assert "run-1" not in main._RUN_LOCKS


def test_linked_bugs_are_kept_and_marked(db):
    """Bugs from the deleted run keep their link fields and gain run_deleted_at."""
    main.delete_project_execution_run("p-1", "run-1")
    bugs = {bug["id"]: bug for bug in db.records["bug-reports"]}
    assert set(bugs) == {"b1", "b2", "b3"}
    for bug_id in ("b1", "b2"):
        assert bugs[bug_id]["run_deleted_at"] and bugs[bug_id]["run_id"] == "run-1"
        assert bugs[bug_id]["run_name"] == "Run 1"
    assert "run_deleted_at" not in bugs["b3"]


@pytest.mark.parametrize(("project_id", "run_id", "detail"), [
    ("p-9", "run-1", "Project not found"),
    ("p-1", "run-9", "Test run not found"),
])
def test_unknown_project_or_run_is_404(db, project_id, run_id, detail):
    """Nothing is deleted or marked when the target does not exist."""
    with pytest.raises(HTTPException) as caught:
        main.delete_project_execution_run(project_id, run_id)
    assert caught.value.status_code == 404 and caught.value.detail == detail
    assert len(db.records["test-execution-runs"]) == 2
    assert all("run_deleted_at" not in bug for bug in db.records["bug-reports"])


def test_generic_workspace_delete_uses_the_run_path(db):
    """Deleting a run through workspace-records also marks its bugs."""
    result = main.delete_workspace_record("p-1", "test-execution-runs", "run-1")
    assert result["bugs_updated"] == 2
    assert all(bug.get("run_deleted_at") for bug in db.records["bug-reports"] if bug["run_id"] == "run-1")


def test_generic_delete_of_other_types_is_unchanged(db):
    """Bug reports still delete through the plain record path."""
    assert main.delete_workspace_record("p-1", "bug-reports", "b3") == {"deleted": True, "id": "b3"}
    assert {bug["id"] for bug in db.records["bug-reports"]} == {"b1", "b2"}


def test_automation_stops_quietly_when_the_run_is_deleted(db, monkeypatch):
    """A run deleted between cases ends the task without re-creating the record."""
    main._EXECUTION_RUN_FILES["run-1"] = {"f1": b"bytes"}

    def execute_then_delete(project_id, case_id, test_case, run_files):
        """Delete the run while its first case is executing."""
        main.delete_project_execution_run(project_id, "run-1")
        return {"test_case_id": case_id, "status": "passed"}

    monkeypatch.setattr(main, "_execute_run_case", execute_then_delete)
    main._continue_execution_job("p-1", "run-1")
    assert [run["id"] for run in db.records["test-execution-runs"]] == ["run-2"]
    assert "run-1" not in main._EXECUTION_RUN_FILES
