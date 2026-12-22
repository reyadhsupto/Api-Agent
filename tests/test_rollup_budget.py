"""Tests for the configurable Knowledge Hub roll-up character budget."""

import pytest
from fastapi import HTTPException

from app import main


@pytest.mark.parametrize("value,expected", [
    (None, 200_000),
    ("", 200_000),
    ("not-a-number", 200_000),
    ("500000", 500_000),
    ("1_000_000", 1_000_000),
    ("1,500,000", 1_500_000),
    ("10", 12_000),
    ("99000000", 4_000_000),
])
def test_rollup_budget_reads_env_with_default_and_bounds(monkeypatch, value, expected):
    """Unset, blank, or invalid values use the default; others are clamped to the range."""
    if value is None:
        monkeypatch.delenv("PROJECT_ROLLUP_CHAR_BUDGET", raising=False)
    else:
        monkeypatch.setenv("PROJECT_ROLLUP_CHAR_BUDGET", value)
    assert main.project_rollup_char_budget() == expected


def test_rollup_budget_is_independent_of_the_page_draft_budget(monkeypatch):
    """The page draft budget no longer limits the project-wide roll-up."""
    monkeypatch.delenv("PROJECT_ROLLUP_CHAR_BUDGET", raising=False)
    monkeypatch.setenv("PROJECT_BRIEF_DRAFT_CHAR_BUDGET", "12000")
    assert main.project_rollup_char_budget() == 200_000


class FakeDatabase:
    """Supply roll-up sources large enough to exceed a small budget."""

    def get_project_knowledge_rollup_sources(self, project_id):
        """Return one large feature page and no endpoints."""
        return {"pages": [{"scope_type": "feature", "name": "Checkout", "version_number": 3, "content": "x" * 30_000}],
                "api_inventory": [], "feature_services": []}

    def list_project_brief_scopes(self, project_id):
        """Return the project-wide page."""
        return [{"scope_type": "project", "current_content": "Project rules"}]


def test_oversized_rollup_reports_size_limit_and_setting(monkeypatch):
    """The 413 names the prompt size, the limit, and the variable to raise."""
    monkeypatch.setattr(main, "database", FakeDatabase())
    monkeypatch.setenv("PROJECT_ROLLUP_CHAR_BUDGET", "20000")
    with pytest.raises(HTTPException) as caught:
        main.prepare_project_knowledge_rollup("p-1")
    assert caught.value.status_code == 413
    assert "over the roll-up limit of 20,000" in caught.value.detail
    assert "PROJECT_ROLLUP_CHAR_BUDGET" in caught.value.detail
