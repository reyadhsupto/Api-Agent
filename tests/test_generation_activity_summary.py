"""Tests for the lightweight generation-activity listing used by the Revision dialog."""

import pytest
from fastapi import HTTPException

from app import main
from app.storage import Database


class FakeDatabase:
    """Record which listing the endpoint asked for."""

    def __init__(self):
        """Start with no calls."""
        self.calls: list[str] = []

    def list_generation_activity(self, project_id, limit, offset):
        """Return one full record."""
        self.calls.append("full")
        return [{"id": "a1", "prompt": "x" * 1000}]

    def list_generation_activity_summaries(self, project_id, limit, offset):
        """Return one summary record."""
        self.calls.append("summary")
        return [{"id": "a1", "status": "succeeded"}]

    def count_generation_activity(self, project_id):
        """Return the total."""
        return 1


def test_summary_view_uses_the_summary_query(monkeypatch):
    """view=summary returns summaries; the default stays the full records."""
    fake = FakeDatabase()
    monkeypatch.setattr(main, "database", fake)
    assert main.get_generation_activity("p-1", 500, 0, "summary")["activities"] == [{"id": "a1", "status": "succeeded"}]
    assert "prompt" in main.get_generation_activity("p-1", 500, 0)["activities"][0]
    assert fake.calls == ["summary", "full"]


def test_unknown_view_is_rejected(monkeypatch):
    """Only full and summary are accepted."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    with pytest.raises(HTTPException) as caught:
        main.get_generation_activity("p-1", 10, 0, "everything")
    assert caught.value.status_code == 422


def test_summary_sql_keeps_the_fields_the_revision_dialog_reads():
    """The summary carries every field the dialog filters and labels on, and no prompt or response."""
    sql = Database._ACTIVITY_SUMMARY_SQL
    for field in ("id", "status", "mode", "action", "business_requirements", "generated_case_ids",
                  "revision_id", "revision_label", "release_label", "superseded_by_activity_id",
                  "timestamp", "created_at", "endpoints"):
        assert f"'{field}'" in sql
    for heavy in ("prompt", "llm_response", "project_brief_context", "endpoint_snapshot"):
        assert f"'{heavy}'" not in sql
    assert "%" not in sql  # _execute turns ? into %s, so a literal % would break the query.
