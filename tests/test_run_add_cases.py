"""Tests for adding cases to a test run after it has started."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import main
from app.schemas import RunAddCasesRequest, RunLifecycleRequest
from tests.test_run_delete import DeletingDatabase
from tests.test_run_results import API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE, _request, _run

NEW_API = {"id": "api-2", "name": "Refund payment", "request": {"method": "POST", "url": "https://x/refund"}}
NEW_MANUAL = {"id": "man-2", "name": "Refund email", "case_kind": "general", "manual_steps": ["Open inbox"]}
NEW_UPLOAD = {**UPLOAD_CASE, "id": "up-2", "name": "Upload receipt"}


@pytest.fixture
def db(monkeypatch):
    """One server run whose automation has finished, plus cases that can be added."""
    run = _run(automation_token="t-1", status="in_progress", next_index=4, automation_finished_at="t",
               outcomes=[{"test_case_id": "api-1", "status": "passed"}])
    fake = DeletingDatabase({"test-execution-runs": [run]},
                            [API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE, NEW_API, NEW_MANUAL, NEW_UPLOAD])
    monkeypatch.setattr(main, "database", fake)
    main._EXECUTION_RUN_FILES.pop("run-1", None)
    yield fake
    main._EXECUTION_RUN_FILES.pop("run-1", None)


def _tasks():
    """Return a stand-in for BackgroundTasks that records the tasks added."""
    tasks = SimpleNamespace(calls=[])
    tasks.add_task = lambda *args: tasks.calls.append(args)
    return tasks


def _add(case_ids, run_id="run-1", source="Suite: Refunds", tasks=None):
    """Call the add-cases route as qa.lead."""
    return main.add_cases_to_run("p-1", run_id, RunAddCasesRequest(case_ids=case_ids, source=source),
                                 tasks or _tasks(), _request())


def test_manual_cases_are_added_with_a_snapshot_and_an_activity_entry(db):
    """A manual case joins the run, waits for a tester, and the change is kept in the activity."""
    tasks = _tasks()
    view = _add(["man-2"], tasks=tasks)
    assert view["added"] == 1 and view["skipped"] == 0
    assert view["case_ids"][-1] == "man-2" and view["total"] == 5
    assert db.run()["case_snapshots"]["man-2"]["name"] == "Refund email"
    assert view["rows"][-1]["status"] == "not_executed"
    change = view["case_changes"][-1]
    assert change["action"] == "add" and change["count"] == 1 and change["by"] == "qa.lead"
    assert change["source"] == "Suite: Refunds" and change["names"] == ["Refund email"]
    assert view["status"] == "in_progress" and not tasks.calls
    assert view["outcomes"] == [{"test_case_id": "api-1", "status": "passed"}]


def test_automated_cases_restart_automation_from_the_first_added_case(db, monkeypatch):
    """Adding an API case to a finished run queues automation for that case only."""
    tasks = _tasks()
    view = _add(["api-2", "man-2"], tasks=tasks)
    stored = db.run()
    assert view["status"] == "queued" and stored["next_index"] == 4 and stored["automation_token"] != "t-1"
    assert stored["automation_finished_at"] is None
    assert tasks.calls and tasks.calls[0][0] is main._continue_execution_job
    executed = []
    monkeypatch.setattr(main, "_execute_run_case", lambda project_id, case_id, case, files: executed.append(case_id)
                        or {"test_case_id": case_id, "status": "passed"})
    main._continue_execution_job("p-1", "run-1")
    assert executed == ["api-2"]
    assert db.run()["automation_finished_at"] and db.run()["next_index"] == 6


def test_cases_added_while_automation_runs_are_picked_up(db, monkeypatch):
    """Automation that is working on the run executes cases added during it, before finishing."""
    db.run().update({"status": "queued", "next_index": 0, "automation_finished_at": None, "outcomes": []})
    executed = []

    def execute(project_id, case_id, case, files):
        """Record the case; add a case to the run while the first one executes."""
        executed.append(case_id)
        if case_id == "api-1":
            assert _add(["api-2"])["added"] == 1
        return {"test_case_id": case_id, "status": "passed"}

    monkeypatch.setattr(main, "_execute_run_case", execute)
    main._continue_execution_job("p-1", "run-1")
    assert executed == ["api-1", "flow-1", "up-1", "api-2"]
    assert db.run()["automation_finished_at"] and db.run()["next_index"] == 5


def test_a_finishing_save_does_not_finish_when_cases_were_just_added(db):
    """Cases added after the loop's last check keep automation going instead of finishing the run."""
    db.run().update({"status": "running", "automation_finished_at": None, "case_ids": [*db.run()["case_ids"], "api-2"]})
    latest = {}
    assert main._save_automation_progress("p-1", "run-1", {"next_index": 4, "automation_finished_at": "now"},
                                          finish=True, token="t-1", latest_cases=latest)
    assert latest["more"] and latest["case_ids"][-1] == "api-2"
    assert db.run()["status"] == "running" and not db.run().get("automation_finished_at")


def test_cases_already_in_the_run_are_skipped(db):
    """Duplicates are skipped; a request with nothing new is refused."""
    view = _add(["api-1", "man-2", "man-2"])
    assert view["added"] == 1 and view["skipped"] == 1
    with pytest.raises(HTTPException) as caught:
        _add(["api-1", "man-2"])
    assert caught.value.status_code == 422 and "already in this run" in caught.value.detail


def test_unknown_cases_change_nothing(db):
    """A case that no longer exists returns 404 and the run is unchanged."""
    with pytest.raises(HTTPException) as caught:
        _add(["man-2", "gone"])
    assert caught.value.status_code == 404
    assert db.run()["case_ids"] == ["api-1", "flow-1", "man-1", "up-1"] and "case_changes" not in db.run()


def test_paused_and_completed_runs_refuse_new_cases(db):
    """A run on hold must be resumed or reopened before cases are added."""
    main.change_run_lifecycle("p-1", "run-1", RunLifecycleRequest(action="pause", reason="Hold"), _tasks(), _request())
    with pytest.raises(HTTPException) as caught:
        _add(["man-2"])
    assert caught.value.status_code == 409 and "Resume" in caught.value.detail
    main.change_run_lifecycle("p-1", "run-1", RunLifecycleRequest(action="complete", reason="Done"), _tasks(), _request())
    with pytest.raises(HTTPException) as caught:
        _add(["man-2"])
    assert "Reopen" in caught.value.detail


def test_upload_cases_need_the_run_to_hold_files(db):
    """A case that uploads files is refused unless the run still holds its upload files."""
    with pytest.raises(HTTPException) as caught:
        _add(["up-2"])
    assert caught.value.status_code == 422 and "Upload receipt" in caught.value.detail
    main._EXECUTION_RUN_FILES["run-1"] = {"f1": object()}
    assert _add(["up-2"])["added"] == 1


def test_browser_driven_runs_take_cases_only_when_not_executing(db):
    """A Test Cases run still executing in the browser refuses; once finished it becomes a server run."""
    client_run = {"id": "run-c", "name": "Run C", "status": "running", "case_ids": ["api-1"],
                  "outcomes": [{"test_case_id": "api-1", "status": "passed"}]}
    main.save_workspace_record("p-1", "test-execution-runs", client_run)
    with pytest.raises(HTTPException) as caught:
        _add(["api-2"], run_id="run-c")
    assert caught.value.status_code == 409 and "Test Cases page" in caught.value.detail
    main.save_workspace_record("p-1", "test-execution-runs", {**client_run, "status": "passed"})
    tasks = _tasks()
    view = _add(["api-2"], run_id="run-c", tasks=tasks)
    assert view["status"] == "queued" and db.run("run-c")["next_index"] == 1 and tasks.calls
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p-1", "test-execution-runs", {**client_run, "status": "passed"})
    assert caught.value.status_code == 409
