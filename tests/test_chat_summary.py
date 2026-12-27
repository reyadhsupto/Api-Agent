"""Tests for chat memory summaries: limits from the context budget, and failures that do not block answers."""

from types import SimpleNamespace
import sys

from app import storage
from app.schemas import ProjectChatMessageRequest

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


def test_summary_limits_follow_the_context_budget():
    """Half the budget for the summary, and budget/4 output tokens."""
    assert main._chat_summary_limits(24000) == (12000, 6000)
    assert main._chat_summary_limits(100000) == (50000, 25000)
    assert main._chat_summary_limits(6000) == (3000, 1500)


class FakeDatabase:
    """Chat thread with 14 messages, so the two oldest leave the recent window."""

    def __init__(self):
        """Build the thread and record updates."""
        self.updates = []
        self.thread = {
            "id": "t1", "archived": False, "title": "Chat", "model": "", "context_summary": "old summary",
            "summary_through_ordinal": -1,
            "messages": [{"ordinal": index, "role": "user" if index % 2 == 0 else "assistant", "content": f"m{index}"}
                         for index in range(14)],
        }

    def get_chat_thread(self, project_id, thread_id):
        """Return the thread."""
        return self.thread

    def update_chat_thread(self, project_id, thread_id, values):
        """Record a thread update."""
        self.updates.append(values)
        return {**self.thread, **values}

    def append_chat_exchange(self, project_id, thread_id, user_text, answer, *rest):
        """Return the thread with the exchange appended."""
        return {**self.thread, "messages": self.thread["messages"] + [{"content": user_text}, {"content": answer}]}


def _send(monkeypatch, summarize):
    """Send one chat message with a fake summarizer; return the result, the calls and the database."""
    database = FakeDatabase()
    calls = []

    def fake_chat(messages, model=None, max_tokens=None, return_details=False):
        calls.append({"messages": messages, "max_tokens": max_tokens})
        if not return_details:
            return summarize()
        return {"content": "the answer", "provider_metadata": {"model": "m"}}

    monkeypatch.setattr(main, "database", database)
    monkeypatch.setattr(main, "_retrieved_project_context", lambda project_id, text: ([], []))
    monkeypatch.setattr(main, "openrouter_chat", fake_chat)
    monkeypatch.setenv("PROJECT_CHAT_CONTEXT_CHAR_BUDGET", "20000")
    monkeypatch.delenv("PROJECT_CHAT_RECENT_MESSAGES", raising=False)
    result = main.send_project_chat_message("p1", "t1", ProjectChatMessageRequest(content="question"))
    return result, calls, database


def test_summary_call_uses_budget_limits(monkeypatch):
    """The summary call asks for budget/4 tokens and states the character target."""
    result, calls, database = _send(monkeypatch, lambda: "new summary")
    assert calls[0]["max_tokens"] == 5000
    assert "under 10000 characters" in calls[0]["messages"][0]["content"]
    assert database.updates[0] == {"context_summary": "new summary", "summary_through_ordinal": 1}
    assert "new summary" in calls[1]["messages"][0]["content"]
    assert result["answer"] == "the answer"


def test_failed_summary_still_answers_with_the_previous_summary(monkeypatch):
    """A summary failure is logged; the answer uses the old summary and the turns stay queued."""
    def fail():
        raise RuntimeError("All configured LLM providers failed.")

    result, calls, database = _send(monkeypatch, fail)
    assert result["answer"] == "the answer"
    assert database.updates == []
    assert "old summary" in calls[1]["messages"][0]["content"]
