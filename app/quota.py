"""Per-user limit on LLM calls.

Every LLM request goes through ``generator._chat_completion``, which calls
``consume_llm_call`` once per logical call (provider fallbacks do not count
twice). The signed-in user is taken from a context variable that the auth
middleware sets for each request; background tasks started from a request
inherit it. Calls made with no user in context (start-up work, scripts, tests)
are not counted.

Configuration:
    LLM_CALLS_PER_USER_PER_HOUR: calls allowed per user in any 60-minute
        window. Default 200. Set 0 to turn the limit off.

The counters live in this process's memory, so with several backend workers
each worker keeps its own count.
"""

import os
import threading
import time
from collections import deque
from contextvars import ContextVar

_WINDOW_SECONDS = 3600
_current_user: ContextVar[str | None] = ContextVar("llm_quota_user", default=None)
_calls: dict[str, deque] = {}
_guard = threading.Lock()


class LLMQuotaExceeded(RuntimeError):
    """Raised when a user has used up their LLM calls for the hour."""

    def __init__(self, limit: int, retry_after: int):
        """Store the limit and the wait time for the error response.

        Args:
            limit (int): Calls allowed per hour.
            retry_after (int): Seconds until the oldest counted call expires.
        """
        super().__init__(
            f"LLM call limit reached ({limit} per hour). Try again in about {max(1, retry_after // 60)} minutes."
        )
        self.limit = limit
        self.retry_after = retry_after


def llm_calls_per_hour() -> int:
    """Return the configured hourly limit; 0 means no limit.

    Returns:
        int: Calls allowed per user per hour.
    """
    raw = os.getenv("LLM_CALLS_PER_USER_PER_HOUR", "").strip()
    if not raw:
        return 200
    try:
        return max(0, int(raw))
    except ValueError:
        return 200


def set_current_user(username: str | None):
    """Record the signed-in user for LLM calls made while handling this request.

    Args:
        username (str | None): The user's login name.

    Returns:
        contextvars.Token: Pass to reset_current_user when the request ends.
    """
    return _current_user.set(username or None)


def reset_current_user(token) -> None:
    """Restore the user context saved by set_current_user.

    Args:
        token: The token set_current_user returned.
    """
    _current_user.reset(token)


def consume_llm_call() -> None:
    """Count one LLM call for the current user, or refuse it.

    Raises:
        LLMQuotaExceeded: If the user has reached the hourly limit.
    """
    username = _current_user.get()
    limit = llm_calls_per_hour()
    if not username or limit <= 0:
        return
    now = time.monotonic()
    with _guard:
        window = _calls.setdefault(username, deque())
        while window and now - window[0] >= _WINDOW_SECONDS:
            window.popleft()
        if len(window) >= limit:
            raise LLMQuotaExceeded(limit, int(_WINDOW_SECONDS - (now - window[0])) + 1)
        window.append(now)


def reset_counts() -> None:
    """Forget every counted call; used by tests."""
    with _guard:
        _calls.clear()
