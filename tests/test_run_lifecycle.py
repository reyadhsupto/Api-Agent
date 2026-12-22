"""Tests for pausing, resuming, completing, and reopening execution runs."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import main
from app.schemas import RunLifecycleRequest, RunResultRequest
from tests.test_run_delete import DeletingDatabase
from tests.test_run_results import API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE, _request, _run


@pytest.fixture
def db(monkeypatch):
    """One queued run over four cases, with an automation token like new runs get."""
    fake = DeletingDatabase({"test-execution-runs": [_run(automation_token="t-1")]},
                            [API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE])
    monkeypatch.setattr(main, "database", fake)
    return fake


def _tasks():
    """Return a stand-in for BackgroundTasks that records the tasks added."""
    tasks = SimpleNamespace(calls=[])
    tasks.add_task = lambda *args: tasks.calls.append(args)
    return tasks


def _act(action, reason="", category="", tasks=None):
    """Call the lifecycle route as qa.lead and return the run view."""
    return main.change_run_lifecycle("p-1", "run-1", RunLifecycleRequest(action=action, reason=reason, category=category),
                                     tasks or _tasks(), _request())


def test_pause_needs_a_reason_and_records_who_and_why(db):
    """Pausing without a reason is refused; with one, the hold and the activity entry are saved."""
    with pytest.raises(HTTPException) as caught:
        _act("pause")
    assert caught.value.status_code == 422
    view = _act("pause", "Release moved to January", "Higher-priority work")
    assert view["status"] == "paused"
    assert view["hold"]["state"] == "paused" and view["hold"]["by"] == "qa.lead"
    assert view["hold"]["category"] == "Higher-priority work" and view["hold"]["reason"] == "Release moved to January"
    assert view["lifecycle"][-1]["action"] == "pause" and view["lifecycle"][-1]["not_executed"] == 4


def test_paused_and_completed_runs_refuse_result_changes(db):
    """Verdicts, clearing, and re-runs return 409 until the run is resumed or reopened."""
    db.run()["status"] = "in_progress"
    _act("pause", "UAT environment rebuilt")
    for call in (
        lambda: main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="passed"), _request()),
        lambda: main.clear_run_result("p-1", "run-1", "man-1"),
        lambda: main.rerun_run_case("p-1", "run-1", "api-1"),
    ):
        with pytest.raises(HTTPException) as caught:
            call()
        assert caught.value.status_code == 409 and "Resume" in caught.value.detail
    _act("complete", "Release called off")
    with pytest.raises(HTTPException) as caught:
        main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="passed"), _request())
    assert "Reopen" in caught.value.detail


def test_complete_early_needs_a_reason_and_keeps_cases_not_executed(db):
    """Completing with cases left needs a reason; the run is closed as incomplete."""
    db.run().update({"status": "in_progress", "next_index": 4, "automation_finished_at": "t",
                     "outcomes": [{"test_case_id": "api-1", "status": "passed"}]})
    with pytest.raises(HTTPException) as caught:
        _act("complete")
    assert caught.value.status_code == 422 and "3 cases have no result yet" in caught.value.detail
    view = _act("complete", "Release called off by product", "Release called off")
    assert view["status"] == "completed" and view["finished_at"]
    assert view["hold"]["result"] == "incomplete"
    assert view["summary"]["not_executed"] == 3


def test_complete_without_reason_when_every_case_has_a_result(db):
    """A fully executed run can be closed without a reason, and keeps its pass or fail result."""
    db.run().update({"status": "failed", "next_index": 4, "automation_finished_at": "t", "outcomes": [
        {"test_case_id": case_id, "status": "failed" if case_id == "flow-1" else "passed"}
        for case_id in ("api-1", "flow-1", "up-1")
    ], "results": {"man-1": {"status": "passed"}}})
    view = _act("complete")
    assert view["status"] == "completed" and view["hold"]["result"] == "failed"


def test_reopen_restores_the_derived_status(db):
    """Reopening clears the hold and recomputes the status from the results."""
    db.run().update({"status": "in_progress", "next_index": 4, "automation_finished_at": "t"})
    _act("complete", "Release called off")
    view = _act("reopen", "Release back on")
    assert view["hold"] is None and view["status"] == "in_progress" and view["finished_at"] is None
    assert [entry["action"] for entry in view["lifecycle"]] == ["complete", "reopen"]


@pytest.mark.parametrize("setup,action,status", [
    ([], "resume", 409),
    ([], "reopen", 409),
    ([("pause", "x")], "pause", 409),
    ([("complete", "x")], "complete", 409),
    ([("complete", "x")], "pause", 409),
])
def test_actions_that_do_not_fit_the_state_are_refused(db, setup, action, status):
    """Resume needs a pause, reopen needs a completed run, and holds do not stack."""
    db.run()["status"] = "in_progress"
    for step, reason in setup:
        _act(step, reason)
    with pytest.raises(HTTPException) as caught:
        _act(action, "again")
    assert caught.value.status_code == status


def test_unknown_project_or_run_is_404(db):
    """The route checks the project, then the run."""
    with pytest.raises(HTTPException) as caught:
        main.change_run_lifecycle("p-x", "run-1", RunLifecycleRequest(action="pause", reason="x"), _tasks(), _request())
    assert caught.value.status_code == 404
    with pytest.raises(HTTPException) as caught:
        main.change_run_lifecycle("p-1", "nope", RunLifecycleRequest(action="pause", reason="x"), _tasks(), _request())
    assert caught.value.status_code == 404


def test_pause_stops_automation_after_the_current_case_and_resume_continues(db, monkeypatch):
    """Automation saves the case in flight, stops, keeps upload files, and resumes from the next case."""
    executed = []
    main._EXECUTION_RUN_FILES["run-1"] = {"file": b"x"}

    def fake_execute(request, files):
        """Pause the run while the first case is executing."""
        executed.append(request["test_case_id"])
        if request["test_case_id"] == "api-1":
            _act("pause", "Higher-priority work")
        return {"status": "passed"}

    monkeypatch.setattr(main, "_execute_test_case_data", fake_execute)
    try:
        main._continue_execution_job("p-1", "run-1")
        run = db.run()
        assert executed == ["api-1"]
        assert run["status"] == "paused" and run["next_index"] == 1
        assert [item["test_case_id"] for item in run["outcomes"]] == ["api-1"]
        assert "run-1" in main._EXECUTION_RUN_FILES

        tasks = _tasks()
        view = _act("resume", tasks=tasks)
        assert view["status"] == "queued" and view["hold"] is None
        assert tasks.calls and tasks.calls[0][0] is main._continue_execution_job
        assert db.run()["automation_token"] != "t-1"
        monkeypatch.setattr(main, "_execute_test_case_data", lambda request, files: executed.append(request["test_case_id"]) or {"status": "passed"})
        tasks.calls[0][0](*tasks.calls[0][1:])
        assert executed == ["api-1", "flow-1", "up-1"]
        assert db.run()["automation_finished_at"] and db.run()["status"] == "in_progress"
    finally:
        main._EXECUTION_RUN_FILES.pop("run-1", None)


def test_an_older_task_cannot_write_after_a_resume(db, monkeypatch):
    """When a run is paused and resumed during a case, the old task drops its result and stops."""
    executed = []

    def fake_execute(request, files):
        """Pause and resume while the first case is in flight."""
        executed.append(request["test_case_id"])
        if len(executed) == 1:
            _act("pause", "Short hold")
            _act("resume")
        return {"status": "passed"}

    monkeypatch.setattr(main, "_execute_test_case_data", fake_execute)
    main._continue_execution_job("p-1", "run-1")
    run = db.run()
    assert executed == ["api-1"]
    assert run["status"] == "queued" and run.get("outcomes") == [] and run["next_index"] == 0


def test_resume_does_not_start_automation_that_was_not_running(db):
    """Runs paused after automation finished, or saved by older clients, only get their status back."""
    db.run().update({"status": "in_progress", "next_index": 0})
    _act("pause", "Waiting for a fix")
    tasks = _tasks()
    view = _act("resume", tasks=tasks)
    assert not tasks.calls and view["status"] == "in_progress"


def test_reopen_restarts_automation_stopped_by_an_earlier_pause(db):
    """Pause during automation, then complete, then reopen: automation continues."""
    _act("pause", "Hold")
    _act("complete", "Called off")
    tasks = _tasks()
    view = _act("reopen", tasks=tasks)
    assert view["status"] == "queued" and tasks.calls


def test_completing_drops_held_upload_files(db):
    """Upload files held for automation are released when the run is completed."""
    main._EXECUTION_RUN_FILES["run-1"] = {"file": b"x"}
    _act("complete", "Release called off")
    assert "run-1" not in main._EXECUTION_RUN_FILES


def test_whole_record_saves_cannot_overwrite_server_or_held_runs(db):
    """A server-started run refuses whole-record saves; a browser-driven run refuses them while on hold."""
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p-1", "test-execution-runs", {
            "id": "run-1", "name": "Run 1", "status": "passed", "case_ids": ["api-1"], "outcomes": []})
    assert caught.value.status_code == 409 and "run page" in caught.value.detail
    assert db.run()["case_ids"] == ["api-1", "flow-1", "man-1", "up-1"]
    client_run = {"id": "run-c", "name": "Run C", "status": "in_progress", "case_ids": ["man-1"], "outcomes": []}
    main.save_workspace_record("p-1", "test-execution-runs", client_run)
    main.change_run_lifecycle("p-1", "run-c", RunLifecycleRequest(action="pause", reason="Hold"), _tasks(), _request())
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p-1", "test-execution-runs", {**client_run, "status": "passed"})
    assert caught.value.status_code == 409 and "Resume" in caught.value.detail
    assert db.run("run-c")["hold"]["reason"] == "Hold"
