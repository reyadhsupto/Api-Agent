"""Tests for Release Sign-off documents: generation, prefill, and draft records."""

import pytest
from fastapi import HTTPException

from app import main


class FakeDatabase:
    """In-memory stand-in for the project and workspace-record storage calls used here."""

    def __init__(self, records: dict | None = None):
        """Store workspace records keyed by record type."""
        self.records = records or {}
        self.saved: list[tuple[str, dict]] = []

    def get_project(self, project_id):
        """Return one known project."""
        return {"id": project_id, "name": "Payments API"} if project_id == "p-1" else None

    def list_workspace_records(self, project_id, record_type):
        """Return records of one type for the known project."""
        return list(self.records.get(record_type, [])) if project_id == "p-1" else None

    def save_workspace_record(self, project_id, record_type, record):
        """Record the save and echo it back with an id."""
        self.saved.append((record_type, record))
        return {"id": "r-1", **record}


@pytest.fixture
def chat_calls(monkeypatch):
    """Fake the LLM call and collect the messages it receives."""
    calls: list[list[dict]] = []

    def fake_chat(messages, return_details=False):
        """Return a fixed draft and remember the prompt."""
        calls.append(messages)
        return {"content": "Drafted text", "provider_metadata": {"provider": "fake", "model": "m"}}

    monkeypatch.setattr(main, "openrouter_chat", fake_chat)
    return calls


DETAILS = {"in_scope": "Checkout and refunds", "release_name": "v2.4"}
APPROVERS = [
    {"name": "Priya", "role": "Product owner", "decision": "Approved", "date": "2026-12-20"},
    {"name": "Tom", "role": "Business", "decision": "Approved with conditions", "comments": "Fix PAY-41"},
    {"name": "", "role": "Ignored row without a name"},
]


@pytest.mark.parametrize("kind,purpose,marker", [
    ("uat_report", "", "UAT Report"),
    ("signoff_mail", "request", "asking the listed approvers to sign off"),
    ("signoff_mail", "confirm", "recording the UAT sign-off outcome"),
    ("release_mail", "", "QA release email"),
])
def test_each_kind_gets_its_structure_and_the_shared_rules(monkeypatch, chat_calls, kind, purpose, marker):
    """Every document kind uses its own structure plus the shared no-invention rules."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    body = {**DETAILS, "kind": kind, "signoff_purpose": purpose, "approvers": APPROVERS}
    result = main.generate_release_document("p-1", body)
    system = chat_calls[-1][0]["content"]
    assert marker in system
    assert "never invent" in system
    assert result["kind"] == kind
    assert result["content"] == "Drafted text"
    assert result["project_name"] == "Payments API"


def test_approvers_are_cleaned_and_reach_the_prompt(monkeypatch, chat_calls):
    """Nameless rows are dropped and unknown decisions become Pending."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    approvers = APPROVERS + [{"name": "Lena", "decision": "Maybe"}]
    result = main.generate_release_document("p-1", {**DETAILS, "kind": "uat_report", "approvers": approvers})
    assert [row["name"] for row in result["approvers"]] == ["Priya", "Tom", "Lena"]
    assert result["approvers"][2]["decision"] == "Pending"
    assert "Fix PAY-41" in chat_calls[-1][1]["content"]


@pytest.mark.parametrize("body", [
    {**DETAILS, "kind": "minutes"},
    {**DETAILS, "kind": "signoff_mail", "signoff_purpose": "remind", "approvers": APPROVERS},
    {**DETAILS, "kind": "signoff_mail", "signoff_purpose": "request", "approvers": []},
    {"kind": "uat_report"},
])
def test_invalid_generation_requests_are_rejected(monkeypatch, chat_calls, body):
    """Unknown kinds or purposes, sign-off mails without approvers, and empty scope return 422."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    with pytest.raises(HTTPException) as caught:
        main.generate_release_document("p-1", body)
    assert caught.value.status_code == 422
    assert not chat_calls


def test_legacy_release_mail_route_still_drafts_a_release_mail(monkeypatch, chat_calls):
    """The old endpoint forces kind=release_mail even if the body says otherwise."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    result = main.generate_qa_release_mail("p-1", {**DETAILS, "kind": "uat_report"})
    assert result["kind"] == "release_mail"
    assert "QA release email" in chat_calls[-1][0]["content"]


def _project_records() -> dict:
    """Return a run, a plan, requirements, and bugs for prefill tests."""
    return {
        "test-execution-runs": [{
            "id": "run-1", "name": "Run 18", "total": 5, "case_ids": ["a", "b", "c", "d", "e"],
            "outcomes": [
                {"test_case_id": "a", "status": "passed"},
                {"test_case_id": "b", "status": "passed"},
                {"test_case_id": "c", "status": "failed"},
                {"test_case_id": "d", "status": "passed", "manual_result": True},
            ],
        }],
        "test-plans": [{"id": "plan-1", "name": "Release 2.4", "description": "Checkout scope",
                        "requirement_ids": ["r1", "r2"], "case_ids": ["a"]}],
        "requirements": [
            {"id": "r1", "title": "Pay", "case_ids": ["a"]},
            {"id": "r2", "title": "Refund", "case_ids": ["z"]},
            {"id": "r3", "title": "Payout", "case_ids": []},
        ],
        "bug-reports": [
            {"title": "Typo", "severity": "Minor", "status": "Open", "priority": "Low"},
            {"title": "Double charge", "severity": "Critical", "status": "In Progress", "priority": "High"},
            {"title": "Fixed one", "severity": "Blocker", "status": "Closed"},
        ],
    }


def test_prefill_counts_run_outcomes_and_open_defects(monkeypatch):
    """Execution counts, pass rate, coverage, and open defects come from saved records."""
    monkeypatch.setattr(main, "database", FakeDatabase(_project_records()))
    result = main.prefill_release_details("p-1", run_id="run-1", plan_id=None)
    fields = result["fields"]
    assert fields["scenarios_executed"] == "4 of 5"
    assert (fields["passed"], fields["failed"], fields["manual"], fields["not_run"]) == ("3", "1", "1", "1")
    assert fields["pass_rate"] == "75%"
    assert fields["requirements_coverage"] == "2 of 3 requirements linked to cases (67%)"
    assert fields["open_defects"].splitlines() == [
        "- [Critical] Double charge (In Progress, High priority)",
        "- [Minor] Typo (Open, Low priority)",
    ]
    assert result["source"] == {"run": "Run 18"}
    assert "known_issues" not in fields


def test_prefill_notes_a_run_completed_early(monkeypatch):
    """A run closed with cases not run puts its reason in Known issues; a normal run does not."""
    records = _project_records()
    records["test-execution-runs"][0]["hold"] = {
        "state": "completed", "category": "Release called off", "reason": "Product moved the launch to Q2",
        "at": "2026-12-19T10:00:00Z", "by": "qa.lead",
    }
    monkeypatch.setattr(main, "database", FakeDatabase(records))
    fields = main.prefill_release_details("p-1", run_id="run-1", plan_id=None)["fields"]
    assert fields["known_issues"] == (
        'Test run "Run 18" was completed early on 2026-12-19 with 1 of 5 cases not run. '
        "Reason: Release called off: Product moved the launch to Q2."
    )


def test_prefill_with_a_plan_scopes_coverage_and_scope(monkeypatch):
    """A plan limits coverage to its requirements and cases and supplies scope text."""
    monkeypatch.setattr(main, "database", FakeDatabase(_project_records()))
    fields = main.prefill_release_details("p-1", run_id=None, plan_id="plan-1")["fields"]
    assert fields["requirements_coverage"] == "1 of 2 requirements linked to cases (50%)"
    assert fields["in_scope"] == "Release 2.4\nCheckout scope"
    assert "passed" not in fields


@pytest.mark.parametrize("run_id,plan_id,status", [
    ("missing", None, 404),
    (None, "missing", 404),
    (None, None, 422),
])
def test_prefill_rejects_unknown_sources(monkeypatch, run_id, plan_id, status):
    """Unknown runs or plans return 404; asking with neither returns 422."""
    monkeypatch.setattr(main, "database", FakeDatabase(_project_records()))
    with pytest.raises(HTTPException) as caught:
        main.prefill_release_details("p-1", run_id=run_id, plan_id=plan_id)
    assert caught.value.status_code == status


def test_drafts_without_kind_list_as_release_mails(monkeypatch):
    """Drafts saved before kinds existed appear as release mails."""
    records = {"qa-release-mails": [{"id": "old", "project_name": "P"}, {"id": "new", "project_name": "P", "kind": "uat_report"}]}
    monkeypatch.setattr(main, "database", FakeDatabase(records))
    rows = main.list_workspace_records("p-1", "qa-release-mails")
    assert [row["kind"] for row in rows] == ["release_mail", "uat_report"]


def test_saving_a_draft_validates_kind(monkeypatch):
    """Draft saves default the kind, clean approvers, and reject unknown kinds."""
    fake = FakeDatabase()
    monkeypatch.setattr(main, "database", fake)
    saved = main.save_workspace_record("p-1", "qa-release-mails", {"project_name": "P", "approvers": APPROVERS})
    assert saved["kind"] == "release_mail"
    assert len(saved["approvers"]) == 2
    with pytest.raises(HTTPException) as caught:
        main.save_workspace_record("p-1", "qa-release-mails", {"project_name": "P", "kind": "memo"})
    assert caught.value.status_code == 422
