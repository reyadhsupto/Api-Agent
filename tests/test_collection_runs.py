"""Tests for collection runner history: request validation and routes."""

from types import SimpleNamespace
import sys

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import storage
from app.schemas import CollectionRunCreate

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


def _run(**changes):
    """Return a valid run body with optional changes."""
    body = {
        "collection_id": "c1", "folder_id": None, "name": "Auth API", "status": "completed", "message": "",
        "started_at": "2026-12-28T10:00:00Z", "finished_at": "2026-12-28T10:00:05Z", "duration_ms": 5000,
        "summary": {"requests": 1}, "config": {"iterations": 1},
        "results": [{"name": "Login", "outcome": "passed"}],
    }
    body.update(changes)
    return CollectionRunCreate(**body)


class _Database:
    """Records run history calls."""

    def __init__(self):
        """Start empty."""
        self.saved = []

    def save_collection_run(self, project_id, run, created_by=None):
        """Record a save; unknown projects return None."""
        if project_id != "p1":
            return None
        self.saved.append((run, created_by))
        return {"id": "run1", "name": run["name"], "status": run["status"]}

    def list_collection_runs(self, project_id, limit=50, cursor=None):
        """Return one page, or raise for a bad cursor."""
        if cursor == "bad":
            raise storage.InvalidCursorError("Invalid cursor")
        if project_id != "p1":
            return None
        return {"runs": [{"id": "run1"}], "next_cursor": None, "limit": limit}

    def get_collection_run(self, project_id, run_id):
        """Return one run when it exists."""
        return {"id": run_id, "results": []} if (project_id, run_id) == ("p1", "run1") else None

    def delete_collection_run(self, project_id, run_id):
        """Delete when it exists."""
        return (project_id, run_id) == ("p1", "run1")


def _request(username="qa.lead"):
    """Return a request stand-in carrying the signed-in user."""
    return SimpleNamespace(state=SimpleNamespace(auth_username=username))


@pytest.mark.parametrize("changes", [
    {"status": "running"},
    {"name": ""},
    {"duration_ms": -1},
    {"results": [{}] * 5001},
])
def test_run_body_is_validated(changes):
    """Status must be final, the name present, the duration positive, and results at most 5000."""
    with pytest.raises(ValidationError):
        _run(**changes)


def test_create_run_saves_with_the_user_and_404s_for_unknown_projects(monkeypatch):
    """A run is saved with who ran it; an unknown project is a 404."""
    fake = _Database()
    monkeypatch.setattr(main, "database", fake)
    saved = main.create_collection_run("p1", _run(), _request())
    assert saved == {"id": "run1", "name": "Auth API", "status": "completed"}
    assert fake.saved[0][1] == "qa.lead"
    assert fake.saved[0][0]["results"] == [{"name": "Login", "outcome": "passed"}]
    with pytest.raises(HTTPException) as error:
        main.create_collection_run("nope", _run(), _request())
    assert error.value.status_code == 404


def test_create_run_refuses_runs_over_the_size_limit(monkeypatch):
    """A run larger than the limit is a 413 and is not saved."""
    fake = _Database()
    monkeypatch.setattr(main, "database", fake)
    monkeypatch.setattr(main, "COLLECTION_RUN_MAX_BYTES", 400)
    with pytest.raises(HTTPException) as error:
        main.create_collection_run("p1", _run(results=[{"body": "x" * 500}]), _request())
    assert error.value.status_code == 413
    assert "too large" in error.value.detail
    assert fake.saved == []


def test_list_get_and_delete_runs(monkeypatch):
    """Listing pages runs, a bad cursor is a 422, and unknown runs are 404s."""
    monkeypatch.setattr(main, "database", _Database())
    assert main.list_collection_runs("p1", limit=10)["runs"] == [{"id": "run1"}]
    with pytest.raises(HTTPException) as error:
        main.list_collection_runs("p1", cursor="bad")
    assert error.value.status_code == 422
    with pytest.raises(HTTPException) as error:
        main.list_collection_runs("nope")
    assert error.value.status_code == 404
    assert main.get_collection_run("p1", "run1")["id"] == "run1"
    assert main.delete_collection_run("p1", "run1") == {"deleted": True}
    for call in (main.get_collection_run, main.delete_collection_run):
        with pytest.raises(HTTPException) as error:
            call("p1", "missing")
        assert error.value.status_code == 404


def test_run_history_keeps_two_hundred_runs():
    """The storage limit matches the documented 200 runs per project."""
    assert storage.Database.COLLECTION_RUNS_KEPT == 200
