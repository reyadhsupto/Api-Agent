"""Tests for bug tracking: numbering, the status workflow, history, comments, and members."""

import pytest
from fastapi import HTTPException

from app import main
from app.schemas import BugCommentRequest, BugCreateRequest, BugUpdateRequest
from tests.test_run_delete import DeletingDatabase
from tests.test_run_results import _request


class BugDatabase(DeletingDatabase):
    """Adds project members to the in-memory store."""

    def list_project_members(self, project_id):
        """Two members, plus one row without a username that is skipped."""
        if project_id != "p-1":
            return None
        return [{"username": "ana.ruiz", "role": "editor", "user_id": "u2"},
                {"username": "qa.lead", "role": "owner", "user_id": "u1"},
                {"username": "", "role": "viewer"}]


@pytest.fixture
def db(monkeypatch):
    """Two bugs saved before numbers existed, one of them Resolved."""
    fake = BugDatabase({"bug-reports": [
        {"id": "old-2", "title": "Second", "status": "Resolved", "created_at": "2026-12-02T00:00:00Z"},
        {"id": "old-1", "title": "First", "status": "Open", "created_at": "2026-12-01T00:00:00Z"},
    ]})
    monkeypatch.setattr(main, "database", fake)
    return fake


def _create(title="Refund twice is accepted", **fields):
    """Report a bug as qa.lead."""
    return main.create_project_bug("p-1", BugCreateRequest(title=title, **fields), _request())


def _update(bug_id, user="qa.lead", **fields):
    """Change a bug as the given user."""
    return main.update_project_bug("p-1", bug_id, BugUpdateRequest(**fields), _request(user))


def test_older_bugs_get_numbers_once_in_creation_order(db):
    """Unnumbered bugs are numbered by creation time; Resolved reads as Fixed."""
    bugs = main.list_project_bugs("p-1")
    assert [(item["key"], item["title"], item["status"]) for item in bugs] == [
        ("BUG-2", "Second", "Fixed"), ("BUG-1", "First", "Open")]
    assert {item["id"]: item["number"] for item in db.records["bug-reports"]} == {"old-1": 1, "old-2": 2}
    assert [item["key"] for item in main.list_project_bugs("p-1")] == ["BUG-2", "BUG-1"]


def test_new_bugs_are_numbered_open_and_record_who_reported_them(db):
    """A new bug takes the next number, starts Open, and its history starts with created."""
    main.list_project_bugs("p-1")
    bug = _create(severity="Critical", case_ids=["c1", "c1", "c2"], run_id="run-1", run_name="UAT")
    assert (bug["key"], bug["status"], bug["reporter"], bug["severity"]) == ("BUG-3", "Open", "qa.lead", "Critical")
    assert bug["case_ids"] == ["c1", "c2"] and bug["run_name"] == "UAT"
    assert bug["history"][0]["type"] == "created" and 'run "UAT"' in bug["history"][0]["note"]


def test_changes_are_kept_in_history(db):
    """Assignee, severity, priority, links, and text edits each leave a history entry."""
    bug = _create(case_ids=["c1"])
    updated = _update(bug["id"], assignee="ana.ruiz", severity="Blocker", priority="High",
                      case_ids=["c2", "c3"], title="Refund accepted twice")
    kinds = [(entry["type"], entry.get("field")) for entry in updated["history"][1:]]
    assert kinds == [("edit", None), ("change", "severity"), ("change", "priority"), ("change", "assignee"), ("links", None)]
    assert updated["history"][4]["from"] == "" and updated["history"][4]["to"] == "ana.ruiz"
    assert updated["history"][5]["added"] == 2 and updated["history"][5]["removed"] == 1
    assert updated["title"] == "Refund accepted twice"


def test_unchanged_update_adds_nothing(db):
    """Sending the current values does not add history."""
    bug = _create()
    assert len(_update(bug["id"], severity="Major", priority="Medium")["history"]) == 1


def test_workflow_needs_notes_where_it_matters(db):
    """Fixed needs no note; Closed and Reopened do; closing keeps the resolution."""
    bug = _create()
    fixed = _update(bug["id"], status="Fixed")
    assert fixed["status"] == "Fixed" and fixed["fixed_at"]
    _update(bug["id"], status="Ready for retest")
    with pytest.raises(HTTPException) as caught:
        _update(bug["id"], status="Closed")
    assert caught.value.status_code == 422
    closed = _update(bug["id"], status="Closed", note="Verified on build 2.4.1", user="ana.ruiz")
    assert closed["resolution"] == "Verified on build 2.4.1" and closed["closed_by"] == "ana.ruiz"
    with pytest.raises(HTTPException):
        _update(bug["id"], status="Reopened")
    reopened = _update(bug["id"], status="Reopened", note="Fails again on 2.4.2")
    assert reopened["resolution"] == "" and reopened["closed_at"] is None and reopened["reopen_count"] == 1
    assert [entry["to"] for entry in reopened["history"] if entry["type"] == "status"] == [
        "Fixed", "Ready for retest", "Closed", "Reopened"]


def test_duplicate_points_at_another_bug(db):
    """Duplicate needs a note and another existing bug."""
    first, second = _create("First"), _create("Second")
    with pytest.raises(HTTPException) as caught:
        _update(second["id"], status="Duplicate", note="Same as first")
    assert caught.value.status_code == 422
    with pytest.raises(HTTPException):
        _update(second["id"], status="Duplicate", note="Same", duplicate_of=second["id"])
    with pytest.raises(HTTPException) as caught:
        _update(second["id"], status="Duplicate", note="Same", duplicate_of="nope")
    assert caught.value.status_code == 404
    dup = _update(second["id"], status="Duplicate", note="Same as first", duplicate_of=first["id"])
    assert dup["duplicate_of"] == {"id": first["id"], "key": first["key"], "title": "First"}


def test_comments_and_notes_without_a_status_change(db):
    """Comments land in history; a note sent alone is a comment too."""
    bug = _create()
    commented = main.comment_on_project_bug("p-1", bug["id"], BugCommentRequest(text="Seen on Safari only"), _request("ana.ruiz"))
    assert commented["history"][-1] == {**commented["history"][-1], "type": "comment", "by": "ana.ruiz", "text": "Seen on Safari only"}
    assert _update(bug["id"], note="Checked again")["history"][-1]["type"] == "comment"


def test_closed_statuses_drive_open_bug_counts():
    """Fixed and Ready for retest are still open; Closed, Won't fix, and Duplicate are not."""
    open_like = [status for status in main.BUG_STATUSES if status.lower() not in main._CLOSED_BUG_STATUSES]
    assert open_like == ["Open", "In Progress", "Fixed", "Ready for retest", "Reopened"]


def test_generic_saves_keep_number_and_history(db):
    """Older clients saving whole records cannot drop or rewrite the number and history."""
    bug = _create()
    saved = main.save_workspace_record("p-1", "bug-reports", {
        "id": bug["id"], "title": "Edited elsewhere", "status": "Resolved", "number": 99, "history": []})
    assert saved["number"] == bug["number"] and len(saved["history"]) == 1 and saved["status"] == "Fixed"
    created = main.save_workspace_record("p-1", "bug-reports", {"title": "From an old client"}, _request())
    assert created["number"] == bug["number"] + 1 and created["history"][0]["type"] == "created"


def test_members_and_unknown_bugs(db):
    """Members list usernames and roles; unknown bugs and projects are 404."""
    assert main.list_project_members_for_assignment("p-1") == [
        {"username": "ana.ruiz", "role": "editor"}, {"username": "qa.lead", "role": "owner"}]
    with pytest.raises(HTTPException) as caught:
        _update("nope", status="Fixed")
    assert caught.value.status_code == 404
    with pytest.raises(HTTPException) as caught:
        main.list_project_bugs("p-x")
    assert caught.value.status_code == 404
