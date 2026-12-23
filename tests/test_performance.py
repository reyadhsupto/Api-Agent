"""Tests for the performance fixes listed in SECURITY_PERFORMANCE_AUDIT.md (P1 to P7)."""

import asyncio

import pytest
from fastapi import BackgroundTasks, HTTPException
from starlette.requests import Request

from app import auth, main


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    """Use a valid signing secret and clear per-process caches between tests."""
    monkeypatch.setenv("AUTH_USERNAME", "boot")
    monkeypatch.setenv("AUTH_PASSWORD", "bootstrap-password-1")
    monkeypatch.setenv("AUTH_JWT_SECRET", "k" * 40)
    main._invalidate_auth_cache()
    yield
    main._invalidate_auth_cache()


class CountingDb:
    """Repository double that records which methods were called and how often."""

    def __init__(self, runs=None, bugs=None, cases=None):
        self.calls = []
        self.runs = runs or []
        self.bugs = bugs or []
        self.cases = cases or {}

    def _note(self, name):
        self.calls.append(name)

    def count(self, name):
        return self.calls.count(name)

    def project_exists(self, project_id):
        self._note("project_exists")
        return project_id == "p1"

    def latest_case_statuses(self, project_id):
        self._note("latest_case_statuses")
        return {"c1": "passed", "c2": "failed"} if project_id == "p1" else None

    def get_workspace_record(self, project_id, record_type, record_id):
        self._note("get_workspace_record")
        pool = self.runs if record_type == "test-execution-runs" else self.bugs
        return next((item for item in pool if item["id"] == record_id), None)

    def list_workspace_records(self, project_id, record_type):
        self._note(f"list:{record_type}")
        return self.bugs if record_type == "bug-reports" else self.runs

    def list_workspace_records_matching(self, project_id, record_type, field, value):
        self._note("matching")
        return [bug for bug in self.bugs if bug.get(field) == value]

    def list_execution_run_summaries(self, project_id):
        self._note("run_summaries")
        return [{key: value for key, value in run.items() if key != "case_snapshots"} for run in self.runs]

    def find_test_case(self, case_id, project_id=None):
        self._note("find_test_case")
        return (project_id, dict(self.cases[case_id])) if case_id in self.cases else None

    def find_test_cases(self, project_id, case_ids):
        self._note("find_test_cases")
        return {case_id: dict(self.cases[case_id]) for case_id in case_ids if case_id in self.cases}


# --- P1: latest status per case --------------------------------------------

def test_case_status_route_returns_only_statuses():
    """Status badges come from one small query, not 5,000 full execution records."""
    main.database, saved = CountingDb(), main.database
    try:
        assert main.list_case_statuses("p1") == {"statuses": {"c1": "passed", "c2": "failed"}, "last_run_at": {}}
        with pytest.raises(HTTPException) as caught:
            main.list_case_statuses("missing")
        assert caught.value.status_code == 404
    finally:
        main.database = saved


def test_case_status_route_returns_last_run_times():
    """Each case's latest status comes with the time it ran, from the same query."""

    class OutcomeDb(CountingDb):
        """Fake that offers the status-and-time lookup."""

        def latest_case_outcomes(self, project_id):
            """Return two cases' latest outcomes for the known project."""
            self._note("latest_case_outcomes")
            if project_id != "p1":
                return None
            return {
                "c1": {"status": "passed", "created_at": "2026-12-01T10:00:00Z"},
                "c2": {"status": "failed", "created_at": "2026-12-02T09:30:00Z"},
            }

    fake = OutcomeDb()
    main.database, saved = fake, main.database
    try:
        assert main.list_case_statuses("p1") == {
            "statuses": {"c1": "passed", "c2": "failed"},
            "last_run_at": {"c1": "2026-12-01T10:00:00Z", "c2": "2026-12-02T09:30:00Z"},
        }
        assert "latest_case_statuses" not in fake.calls
        with pytest.raises(HTTPException) as caught:
            main.list_case_statuses("missing")
        assert caught.value.status_code == 404
    finally:
        main.database = saved


# --- P3: one run, not every run ---------------------------------------------

def _run(run_id, case_ids=("c1",)):
    """Build a stored run record."""
    return {"id": run_id, "name": run_id, "status": "running", "case_ids": list(case_ids),
            "case_snapshots": {case_id: {"id": case_id, "name": case_id} for case_id in case_ids},
            "outcomes": [{"test_case_id": case_ids[0], "status": "passed"}], "results": {}}


def test_loading_one_run_is_a_key_lookup(monkeypatch):
    """Automation and the run page read the run by key instead of listing all runs."""
    fake = CountingDb(runs=[_run("r1"), _run("r2")])
    monkeypatch.setattr(main, "database", fake)
    assert main._load_execution_run("p1", "r2")["id"] == "r2"
    assert fake.count("get_workspace_record") == 1
    assert fake.count("list:test-execution-runs") == 0
    with pytest.raises(HTTPException) as caught:
        main._load_execution_run("p1", "nope")
    assert caught.value.detail == "Test run not found"


def test_run_list_uses_slim_records_and_one_bug_query(monkeypatch):
    """The polled runs list reads trimmed records and all bugs once, whatever the run count."""
    runs = [_run(f"r{index}") for index in range(5)]
    bugs = [{"id": "b1", "run_id": "r3", "status": "Open", "case_ids": ["c1"]}]
    fake = CountingDb(runs=runs, bugs=bugs)
    monkeypatch.setattr(main, "database", fake)
    listed = main.list_project_execution_runs("p1")
    assert len(listed) == 5
    assert fake.count("run_summaries") == 1
    assert fake.count("list:bug-reports") == 1
    assert fake.count("matching") == 0
    by_id = {item["id"]: item for item in listed}
    assert by_id["r3"]["summary"]["bugs_recorded"] == 1
    assert by_id["r0"]["summary"]["passed"] == 1
    assert all("case_snapshots" not in item for item in listed)


# --- P2: run start reads its cases in one query -----------------------------

def test_starting_a_run_reads_cases_in_one_query(monkeypatch):
    """A 50-case run costs one case query, not fifty."""
    cases = {f"c{index}": {"id": f"c{index}", "name": f"Case {index}"} for index in range(50)}
    fake = CountingDb(cases=cases)
    fake.list_test_runs = lambda project_id: [{"id": "s1", "name": "Suite", "case_ids": list(cases)}]
    saved = {}
    monkeypatch.setattr(main, "database", fake)
    monkeypatch.setattr(main, "_persist_execution_job", lambda project_id, run: saved.setdefault("run", run))
    request = Request({"type": "http", "method": "POST", "path": "/", "query_string": b"", "headers": []})
    request.state.auth_user = {"username": "alice"}
    main._start_execution_run("p1", {"suite_ids": ["s1"]}, {}, request, BackgroundTasks())
    assert fake.count("find_test_cases") == 1
    assert fake.count("find_test_case") == 0
    assert len(saved["run"]["case_snapshots"]) == 50


def test_starting_a_run_reports_a_missing_case(monkeypatch):
    """A suite naming a deleted case still answers 409."""
    fake = CountingDb(cases={"c1": {"id": "c1"}})
    fake.list_test_runs = lambda project_id: [{"id": "s1", "name": "Suite", "case_ids": ["c1", "gone"]}]
    monkeypatch.setattr(main, "database", fake)
    request = Request({"type": "http", "method": "POST", "path": "/", "query_string": b"", "headers": []})
    with pytest.raises(HTTPException) as caught:
        main._start_execution_run("p1", {"suite_ids": ["s1"]}, {}, request, BackgroundTasks())
    assert caught.value.status_code == 409 and "gone" in caught.value.detail


# --- P2: cached account lookups in the middleware ---------------------------

class AuthDb:
    """Counts the middleware's account and membership reads."""

    def __init__(self):
        self.user_reads = 0
        self.role_reads = 0

    def get_user_by_username(self, name):
        self.user_reads += 1
        return {"id": "u-a", "role": "user", "is_active": True}

    def get_user_project_role(self, project_id, user_id):
        self.role_reads += 1
        return "editor"


def _call(token, method="GET", path="/api/v1/projects/p1/summary"):
    """Run the middleware once."""
    scope = {"type": "http", "method": method, "path": path, "query_string": b"",
             "headers": [(b"authorization", f"Bearer {token}".encode())]}

    async def call_next(_request):
        return "PASSED"

    return asyncio.run(main.require_project_api_auth(Request(scope), call_next))


def test_middleware_caches_account_lookups(monkeypatch):
    """Back-to-back requests reuse the account and role for a few seconds."""
    fake = AuthDb()
    monkeypatch.setattr(main, "database", fake)
    token, _ = auth.create_access_token("alice", user_id="u-a", role="user")
    assert _call(token) == "PASSED" and _call(token) == "PASSED"
    assert fake.user_reads == 1 and fake.role_reads == 1


def test_account_writes_clear_the_cache(monkeypatch):
    """A membership change is seen by the very next request."""
    fake = AuthDb()
    monkeypatch.setattr(main, "database", fake)
    token, _ = auth.create_access_token("alice", user_id="u-a", role="user")
    _call(token)
    _call(token, method="PUT", path="/api/v1/projects/p1/members/u-b")
    _call(token)
    assert fake.user_reads == 2


def test_cache_can_be_turned_off(monkeypatch):
    """AUTH_CACHE_SECONDS=0 reads the account on every request."""
    monkeypatch.setenv("AUTH_CACHE_SECONDS", "0")
    fake = AuthDb()
    monkeypatch.setattr(main, "database", fake)
    token, _ = auth.create_access_token("alice", user_id="u-a", role="user")
    _call(token)
    _call(token)
    assert fake.user_reads == 2


# --- P4: partial project loads ----------------------------------------------

def test_partial_project_load_asks_for_sections(monkeypatch):
    """Hot paths request only what they use; repositories without it get the full load."""
    asked = []

    class Partial:
        def get_project_parts(self, project_id, sections):
            asked.append(sections)
            return {"id": project_id, "test_cases": []}

    monkeypatch.setattr(main, "database", Partial())
    main._load_project("p1", "test_cases")
    assert asked == [{"test_cases"}]

    class FullOnly:
        def get_project(self, project_id):
            return {"id": project_id, "everything": True}

    monkeypatch.setattr(main, "database", FullOnly())
    assert main._load_project("p1", "test_cases")["everything"] is True
    assert main._load_project(None, "test_cases") is None


def test_save_cases_reads_project_once(monkeypatch):
    """Saving cases checks them against one load and counts without reloading."""
    loads = []

    class Db:
        def get_project_parts(self, project_id, sections):
            loads.append(sections)
            return {"id": project_id, "test_cases": [{"id": "old"}], "test_case_revisions": []}

        def save_test_cases(self, project_id, cases):
            return True

    monkeypatch.setattr(main, "database", Db())
    result = main.save_test_cases("p1", {"test_cases": [{"id": "old"}, {"id": "new"}]})
    assert result["count"] == 2
    assert loads == [{"test_cases", "test_case_revisions"}]


# --- P7: upload bytes do not outlive their run forever ----------------------

def test_held_run_uploads_expire(monkeypatch):
    """Uploads kept for a paused run are dropped after RUN_UPLOAD_RETENTION_HOURS."""
    main._EXECUTION_RUN_FILES.pop("r-old", None)
    main._hold_run_files("r-old", {"f": ("a.bin", b"x", "application/octet-stream")})
    main._EXECUTION_RUN_FILES_AT["r-old"] -= 3 * 3600
    monkeypatch.setenv("RUN_UPLOAD_RETENTION_HOURS", "2")
    main._hold_run_files("r-new", {})
    try:
        assert "r-old" not in main._EXECUTION_RUN_FILES
        assert "r-new" in main._EXECUTION_RUN_FILES
    finally:
        main._EXECUTION_RUN_FILES.pop("r-new", None)
        main._EXECUTION_RUN_FILES_AT.pop("r-new", None)
