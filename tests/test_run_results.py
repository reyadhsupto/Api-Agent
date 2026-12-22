"""Tests for execution-run case rows, metrics, tester verdicts, and the automation job."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import main
from app.schemas import ManualTestResultRequest, RunResultRequest


API_CASE = {"id": "api-1", "name": "Create payment", "request": {"method": "POST", "url": "https://x/pay"}}
FLOW_CASE = {"id": "flow-1", "name": "Refund flow", "is_flow": True, "steps": []}
MANUAL_CASE = {"id": "man-1", "name": "Receipt layout", "case_kind": "general", "manual_steps": ["Open receipt"]}
UPLOAD_CASE = {"id": "up-1", "name": "Upload statement", "request": {
    "method": "POST", "url": "https://x/upload", "body_type": "multipart",
    "body_fields": [{"id": "f1", "key": "file", "kind": "file", "enabled": True}],
}}


class FakeDatabase:
    """In-memory storage for runs, bugs, and the case lookups the run endpoints make."""

    def __init__(self, records: dict | None = None, cases: list[dict] | None = None):
        """Keep workspace records by type and live cases by id."""
        self.records = {key: [dict(item) for item in value] for key, value in (records or {}).items()}
        self.cases = {case["id"]: dict(case) for case in cases or []}
        self.manual_marks: list[tuple[str, str]] = []

    def get_project(self, project_id):
        """Return the one known project."""
        return {"id": project_id} if project_id == "p-1" else None

    def list_workspace_records(self, project_id, record_type):
        """Return copies of one record type for the known project."""
        if project_id != "p-1":
            return None
        return [dict(item) for item in self.records.get(record_type, [])]

    def save_workspace_record(self, project_id, record_type, record):
        """Upsert by id, like the real storage."""
        rows = self.records.setdefault(record_type, [])
        item = dict(record)
        item.setdefault("id", f"{record_type}-{len(rows) + 1}")
        rows[:] = [row for row in rows if row.get("id") != item["id"]] + [item]
        return dict(item)

    def find_test_case(self, case_id, project_id):
        """Return ``(collection, case)`` for a live case."""
        case = self.cases.get(case_id)
        return ({"id": "col"}, dict(case)) if case else None

    def append_execution(self, project_id, case_id, result):
        """Record manual results written through ``mark_manual_test_result``."""
        self.manual_marks.append((case_id, result["status"]))

    def update_test_case(self, project_id, case_id, changes):
        """Accept manual status updates."""
        return {**self.cases.get(case_id, {}), **changes}

    def run(self, run_id="run-1"):
        """Return the stored run record."""
        return next(item for item in self.records["test-execution-runs"] if item["id"] == run_id)


def _request(username="qa.lead"):
    """Build a stand-in for the FastAPI request carrying the signed-in user."""
    return SimpleNamespace(state=SimpleNamespace(auth_user={"username": username}))


def _run(**overrides):
    """Return a run over four cases with no outcomes yet."""
    cases = [API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE]
    run = {
        "id": "run-1", "name": "Run 1", "status": "queued", "total": 4,
        "case_ids": [case["id"] for case in cases],
        "case_snapshots": {case["id"]: case for case in cases},
        "outcomes": [], "results": {}, "next_index": 0,
    }
    run.update(overrides)
    return run


@pytest.fixture
def db(monkeypatch):
    """Install a fake database holding one run and the live cases."""
    fake = FakeDatabase({"test-execution-runs": [_run()]}, [API_CASE, FLOW_CASE, MANUAL_CASE, UPLOAD_CASE])
    monkeypatch.setattr(main, "database", fake)
    return fake


# --- Rows and summary -------------------------------------------------------


def test_rows_merge_outcomes_verdicts_and_legacy_manual_results():
    """Verdicts win over automated results, which win over not executed."""
    run = _run(
        outcomes=[
            {"test_case_id": "api-1", "status": "failed", "http_status": 500},
            {"test_case_id": "flow-1", "status": "passed"},
            {"test_case_id": "man-1", "status": "failed", "failure_reason": "Logo missing", "manual_result": True},
        ],
        results={"api-1": {"status": "passed", "failure_reason": "", "remarks": "Flaky gateway", "history": []}},
    )
    rows = {row["case_id"]: row for row in main._run_case_rows(run)}
    assert rows["api-1"]["status"] == "passed" and rows["api-1"]["source"] == "tester"
    assert rows["api-1"]["overridden"] and rows["api-1"]["automated"]["http_status"] == 500
    assert rows["flow-1"]["status"] == "passed" and rows["flow-1"]["case_kind"] == "flow"
    assert rows["man-1"]["status"] == "failed" and rows["man-1"]["verdict"]["failure_reason"] == "Logo missing"
    assert rows["man-1"]["case_kind"] == "manual" and not rows["man-1"]["overridden"]
    assert rows["up-1"]["status"] == "not_executed" and rows["up-1"]["needs_upload"]


def test_summary_rates_and_bug_counts():
    """Blocked and skipped count as not executed; errors count as failed; bugs by run."""
    run = _run(
        case_ids=["a", "b", "c", "d", "e", "f"], case_snapshots={},
        outcomes=[
            {"test_case_id": "a", "status": "passed"},
            {"test_case_id": "b", "status": "passed"},
            {"test_case_id": "c", "status": "error"},
        ],
        results={
            "d": {"status": "failed", "failure_reason": "Wrong total"},
            "e": {"status": "blocked", "failure_reason": "UAT down"},
        },
    )
    bugs = [{"id": "b1", "status": "Open", "case_ids": ["d"]}, {"id": "b2", "status": "Closed", "case_ids": ["c"]}]
    rows = main._run_case_rows(run, bugs)
    summary = main._run_summary(rows, bugs)
    assert (summary["total"], summary["executed"], summary["passed"], summary["failed"]) == (6, 4, 2, 2)
    assert (summary["blocked"], summary["skipped"], summary["pending"], summary["not_executed"]) == (1, 0, 1, 2)
    assert (summary["execution_rate"], summary["pass_rate"], summary["fail_rate"]) == (66.7, 50.0, 50.0)
    assert (summary["bugs_recorded"], summary["open_bugs"], summary["errors"]) == (2, 1, 1)
    assert next(row for row in rows if row["case_id"] == "d")["bug_ids"] == ["b1"]


def test_summary_rates_are_none_before_anything_runs():
    """No executed cases means no pass or fail rate, not 0%."""
    summary = main._run_summary(main._run_case_rows(_run()))
    assert summary["executed"] == 0 and summary["pass_rate"] is None and summary["execution_rate"] == 0.0


# --- Automation job ---------------------------------------------------------


def test_job_skips_manual_cases_and_ends_in_progress(db, monkeypatch):
    """Automated cases run straight through; the manual case waits for a tester."""
    executed = []

    def fake_execute(request, files):
        """Pass every automated case."""
        executed.append(request["test_case_id"])
        return {"status": "passed", "response_status": 200, "latency_ms": 12}

    monkeypatch.setattr(main, "_execute_test_case_data", fake_execute)
    main._continue_execution_job("p-1", "run-1", {})
    run = db.run()
    assert executed == ["api-1", "flow-1", "up-1"]
    assert run["status"] == "in_progress"
    assert run["completed"] == 3 and run["automation_finished_at"]
    assert not run.get("waiting_case_id")


def test_job_keeps_verdicts_saved_while_it_runs(db, monkeypatch):
    """A verdict recorded mid-run survives the job's later writes."""

    def fake_execute(request, files):
        """Record a tester verdict for the manual case while automation is running."""
        if request["test_case_id"] == "api-1":
            main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="passed"), _request())
        return {"status": "passed"}

    monkeypatch.setattr(main, "_execute_test_case_data", fake_execute)
    main._continue_execution_job("p-1", "run-1", {})
    run = db.run()
    assert run["results"]["man-1"]["status"] == "passed"
    assert run["status"] == "passed"
    assert run["finished_at"]


def test_failed_automation_fails_the_run_once_every_case_has_a_status(db, monkeypatch):
    """A failure fails the run; blocked and skipped do not."""
    monkeypatch.setattr(main, "_execute_test_case_data",
                        lambda request, files: {"status": "failed" if request["test_case_id"] == "flow-1" else "passed"})
    main._continue_execution_job("p-1", "run-1", {})
    main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="skipped",
                                                             failure_reason="Not in this release"), _request())
    assert db.run()["status"] == "failed"
    main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["flow-1"], status="passed",
                                                             remarks="Retried by hand"), _request())
    assert db.run()["status"] == "passed"


# --- Tester verdicts ---------------------------------------------------------


def test_verdicts_need_a_reason_for_fail_block_and_skip(db):
    """Failed, blocked, and skipped without a reason are rejected."""
    for status in ("failed", "blocked", "skipped"):
        with pytest.raises(HTTPException) as caught:
            main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status=status), _request())
        assert caught.value.status_code == 422


def test_verdicts_reject_cases_outside_the_run(db):
    """Only cases in the run can be marked."""
    with pytest.raises(HTTPException) as caught:
        main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["other"], status="passed"), _request())
    assert caught.value.status_code == 422


def test_bulk_verdicts_record_history_actor_and_manual_case_status(db):
    """Bulk marking writes each case, keeps history, and syncs manual cases."""
    main.record_run_results("p-1", "run-1", RunResultRequest(
        case_ids=["man-1", "api-1"], status="failed", failure_reason="Totals wrong", remarks="See ticket"), _request())
    view = main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="passed"),
                                   _request("ana"))
    verdict = db.run()["results"]["man-1"]
    assert verdict["status"] == "passed" and verdict["by"] == "ana" and verdict["failure_reason"] == ""
    assert [entry["status"] for entry in verdict["history"]] == ["failed", "passed"]
    assert db.run()["results"]["api-1"]["remarks"] == "See ticket"
    assert db.manual_marks == [("man-1", "failed"), ("man-1", "passed")]
    assert view["summary"]["tester_verdicts"] == 2


def test_clearing_a_verdict_returns_the_case_to_its_earlier_state(db):
    """Clearing keeps a history entry and shows not executed again."""
    main.record_run_results("p-1", "run-1", RunResultRequest(case_ids=["man-1"], status="blocked",
                                                             failure_reason="No device"), _request())
    view = main.clear_run_result("p-1", "run-1", "man-1", _request())
    row = next(row for row in view["rows"] if row["case_id"] == "man-1")
    assert row["status"] == "not_executed"
    assert [entry["status"] for entry in db.run()["results"]["man-1"]["history"]] == ["blocked", "cleared"]
    with pytest.raises(HTTPException) as caught:
        main.clear_run_result("p-1", "run-1", "man-1", _request())
    assert caught.value.status_code == 404


def test_detail_includes_rows_summary_and_run_bugs(db):
    """The run page gets rows, metrics, and only this run's bugs."""
    db.records["bug-reports"] = [
        {"id": "b1", "title": "Receipt", "status": "Open", "run_id": "run-1", "case_ids": ["man-1"]},
        {"id": "b2", "title": "Elsewhere", "status": "Open", "run_id": "run-9", "case_ids": ["man-1"]},
    ]
    view = main.get_project_execution_run("p-1", "run-1")
    assert [bug["id"] for bug in view["bugs"]] == ["b1"]
    assert view["summary"]["bugs_recorded"] == 1 and len(view["rows"]) == 4
    listed = main.list_project_execution_runs("p-1")[0]
    assert "case_snapshots" not in listed and listed["summary"]["total"] == 4


# --- Re-run, legacy runs, and client-saved runs -------------------------------


def test_rerun_updates_the_automated_result(db, monkeypatch):
    """Running a case again appends a new automated outcome that the row shows."""
    db.run()["status"] = "failed"
    db.run()["outcomes"] = [{"test_case_id": "api-1", "status": "failed"}]
    monkeypatch.setattr(main, "_execute_test_case_data", lambda request, files: {"status": "passed"})
    view = main.rerun_run_case("p-1", "run-1", "api-1")
    row = next(row for row in view["rows"] if row["case_id"] == "api-1")
    assert row["status"] == "passed" and row["automated"]["rerun"]


@pytest.mark.parametrize("case_id,status", [("man-1", 422), ("up-1", 409), ("nope", 422)])
def test_rerun_refuses_manual_upload_and_unknown_cases(db, case_id, status):
    """Manual cases, cases whose files are gone, and outsiders cannot be re-run."""
    db.run()["status"] = "in_progress"
    with pytest.raises(HTTPException) as caught:
        main.rerun_run_case("p-1", "run-1", case_id)
    assert caught.value.status_code == status


def test_legacy_paused_run_resumes_on_any_verdict(db):
    """A run paused by the old flow resumes automation when a verdict is recorded."""
    db.run().update({"status": "waiting_manual", "waiting_case_id": "man-1", "next_index": 2})
    tasks = SimpleNamespace(calls=[], add_task=lambda *args: tasks.calls.append(args))
    main.record_run_manual_checkpoint("p-1", "run-1", ManualTestResultRequest(status="passed"), tasks, _request())
    assert db.run()["status"] == "queued" and db.run()["results"]["man-1"]["status"] == "passed"
    assert tasks.calls and tasks.calls[0][0] is main._continue_execution_job


def test_client_saved_runs_keep_verdicts_and_get_a_derived_status(db):
    """Whole-record saves from the Test Cases page keep verdicts and recompute status."""
    client_run = {"id": "run-c", "name": "Run C", "status": "running", "case_ids": ["api-1", "man-1"],
                  "outcomes": [{"test_case_id": "api-1", "status": "passed"}]}
    main.save_workspace_record("p-1", "test-execution-runs", client_run)
    main.record_run_results("p-1", "run-c", RunResultRequest(case_ids=["man-1"], status="passed"), _request())
    saved = main.save_workspace_record("p-1", "test-execution-runs", {**client_run, "status": "passed"})
    assert saved["results"]["man-1"]["status"] == "passed"
    assert saved["status"] == "passed"
    in_progress = main.save_workspace_record("p-1", "test-execution-runs", {
        "id": "run-2", "name": "Run 2", "status": "passed", "case_ids": ["api-1", "man-1"],
        "case_kinds": {"man-1": "manual"}, "outcomes": [{"test_case_id": "api-1", "status": "passed"}],
    })
    assert in_progress["status"] == "in_progress"
