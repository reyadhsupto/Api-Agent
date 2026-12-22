"""Tests for deleting revisions and case collections with their cases: the impact and the delete call."""

import pytest
from fastapi import HTTPException

from app import main


def _case(case_id, revision_id=None, **fields):
    """Return a saved case with an optional revision."""
    return {"id": case_id, "name": case_id.replace("-", " ").title(), "revision_id": revision_id, **fields}


GENERAL = {"case_kind": "general", "case_collection_id": "g1", "case_collection_name": "Checkout"}
CASES = [
    _case("g-a", "r1", **GENERAL), _case("g-b", "r1", **GENERAL),
    _case("g-a2", "r2", **GENERAL), _case("g-b2", "r2", **GENERAL),
    _case("g-old", None, superseded_by_activity_id="act-1", **GENERAL),
    _case("api-x", "r1"), _case("api-1"),
    _case("t-a", test_collection_id="t1"), _case("t-b", test_collection_id="t1"),
]
REVISIONS = [
    {"id": "r1", "label": "December release", "ordinal": 1, "case_ids": ["g-a", "g-b", "api-x"]},
    {"id": "r2", "label": "January release", "ordinal": 2, "case_ids": ["g-a2", "g-b2"]},
]


class CascadeDatabase:
    """In-memory project with suites, plans, requirements, bugs, runs, and executions."""

    def __init__(self):
        """Build the project described by CASES and REVISIONS."""
        self.calls = []
        self.records = {
            "test-case-collections": [{"id": "t1", "name": "Smoke"}],
            "test-plans": [{"id": "p1", "name": "Release plan", "case_ids": ["g-b2", "api-1"]}],
            "requirements": [{"id": "req1", "title": "Refunds", "case_ids": ["g-a2"]}],
            "bug-reports": [{"id": "b1", "title": "Refund fails", "case_ids": ["g-a2"]},
                            {"id": "b2", "title": "Payment slow", "case_ids": ["api-1"]}],
            "test-execution-runs": [{"id": "run-1", "status": "running", "case_ids": ["g-a2"]},
                                    {"id": "run-2", "status": "passed", "case_ids": ["api-1"]}],
        }
        self.suites = [{"id": "s1", "name": "Smoke suite", "case_ids": ["g-a2", "t-a", "api-1"]},
                       {"id": "s2", "name": "Checkout suite", "case_ids": ["g-a2", "g-b2"]}]

    def get_project(self, project_id):
        """Return the project with every case, revision, and general collection."""
        if project_id != "p-1":
            return None
        return {"id": "p-1", "test_cases": [dict(item) for item in CASES],
                "test_case_revisions": [dict(item) for item in REVISIONS],
                "general_case_collections": [{"id": "g1", "name": "Checkout"}]}

    def list_workspace_records(self, project_id, record_type):
        """Return copies of one record type."""
        return [dict(item) for item in self.records.get(record_type, [])] if project_id == "p-1" else None

    def list_test_runs(self, project_id):
        """Return the saved suites."""
        return [dict(item) for item in self.suites]

    def count_case_executions(self, project_id, case_ids):
        """Pretend each case has two saved results."""
        return 2 * len(case_ids)

    def cascade_delete_cases(self, project_id, case_ids, **options):
        """Record the call and report counts."""
        self.calls.append((project_id, list(case_ids), options))
        return {"cases": len(case_ids)}


@pytest.fixture
def db(monkeypatch):
    """Install the in-memory project."""
    fake = CascadeDatabase()
    monkeypatch.setattr(main, "database", fake)
    return fake


def test_deleting_the_latest_revision_rolls_back_and_lists_every_link(db):
    """The previous revision becomes the latest; suites, plans, requirements, bugs, and runs are counted."""
    impact = main.get_revision_delete_impact("p-1", "r2")
    assert impact["name"] == "January release"
    assert impact["cases"] == {"total": 2, "older": 0, "current": 2, "manual": 2, "executions": 4,
                               "names": ["G A2", "G B2"]}
    assert impact["latest_changes"] == [{"group": "General · Checkout", "was": "January release", "now": "December release"}]
    assert impact["revisions_deleted"] == [] and impact["revisions_trimmed"] == []
    assert impact["suites"] == [{"id": "s1", "name": "Smoke suite", "removed": 1, "remaining": 2},
                                {"id": "s2", "name": "Checkout suite", "removed": 2, "remaining": 0}]
    assert impact["plans"] == [{"id": "p1", "name": "Release plan", "removed": 1, "remaining": 1}]
    assert impact["requirements"] == [{"id": "req1", "name": "Refunds", "removed": 1, "remaining": 0}]
    assert impact["bugs"] == [{"id": "b1", "name": "Refund fails", "removed": 1, "remaining": 0}]
    assert impact["runs"] == {"total": 1, "active": 1}
    assert "case_ids" not in impact and "case_names" not in impact


def test_deleting_an_older_revision_counts_historical_cases(db):
    """Cases of a revision that is no longer the latest count as older; the API scope loses its revision."""
    impact = main.get_revision_delete_impact("p-1", "r1")
    assert (impact["cases"]["total"], impact["cases"]["older"], impact["cases"]["current"]) == (3, 2, 1)
    assert impact["latest_changes"] == [{"group": "API test cases", "was": "December release", "now": None}]


def test_deleting_a_general_collection_takes_every_version_and_empty_revisions(db):
    """All cases of the collection go, superseded ones included; a revision left empty is deleted too."""
    impact = main.get_case_collection_delete_impact("p-1", "general", "g1")
    assert impact["name"] == "Checkout" and impact["cases"]["total"] == 5 and impact["cases"]["older"] == 3
    assert impact["revisions_deleted"] == [{"id": "r2", "name": "January release"}]
    assert impact["revisions_trimmed"] == [{"id": "r1", "name": "December release", "removed": 2, "remaining": 1}]
    assert impact["latest_changes"] == []


def test_deleting_a_test_case_collection(db):
    """A test-case collection takes its cases and trims suites that hold them."""
    impact = main.get_case_collection_delete_impact("p-1", "test", "t1")
    assert impact["name"] == "Smoke" and impact["cases"]["total"] == 2
    assert impact["suites"] == [{"id": "s1", "name": "Smoke suite", "removed": 1, "remaining": 2}]


def test_delete_passes_the_planned_cases_to_storage(db):
    """The delete uses the same plan as the impact, with names for unlinked bugs."""
    result = main.delete_test_case_revision("p-1", "r2")
    assert result["deleted"] and result["latest_changes"][0]["now"] == "December release"
    project_id, case_ids, options = db.calls[-1]
    assert (project_id, case_ids) == ("p-1", ["g-a2", "g-b2"])
    assert options["revision_ids"] == ["r2"] and options["general_collection_id"] is None
    assert options["case_names"] == {"g-a2": "G A2", "g-b2": "G B2"}

    main.delete_case_collection("p-1", "general", "g1")
    assert db.calls[-1][2]["general_collection_id"] == "g1" and db.calls[-1][2]["revision_ids"] == []
    main.delete_case_collection("p-1", "test", "t1")
    assert db.calls[-1][2]["test_collection_id"] == "t1" and sorted(db.calls[-1][1]) == ["t-a", "t-b"]


def test_generic_record_delete_of_a_test_case_collection_cascades(db):
    """Deleting the collection record through the generic route also deletes its cases."""
    main.delete_workspace_record("p-1", "test-case-collections", "t1")
    assert db.calls and sorted(db.calls[-1][1]) == ["t-a", "t-b"]


@pytest.mark.parametrize("call", [
    lambda: main.get_revision_delete_impact("p-x", "r1"),
    lambda: main.get_revision_delete_impact("p-1", "nope"),
    lambda: main.get_case_collection_delete_impact("p-1", "general", "nope"),
    lambda: main.get_case_collection_delete_impact("p-1", "api", "g1"),
    lambda: main.delete_case_collection("p-1", "test", "nope"),
])
def test_unknown_targets_are_404(db, call):
    """Unknown projects, revisions, collections, and collection types are 404 and delete nothing."""
    with pytest.raises(HTTPException) as caught:
        call()
    assert caught.value.status_code == 404
    assert db.calls == []
