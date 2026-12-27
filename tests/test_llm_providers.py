"""Tests for LLM provider dispatch, including the Anthropic Messages API provider."""

import pytest
import requests

from app import generator


class FakeResponse:
    """Minimal stand-in for ``requests.Response`` used by provider calls."""

    def __init__(self, payload: dict, status_code: int = 200, headers: dict | None = None):
        """
        Store a canned JSON payload and HTTP metadata.

        Args:
            payload (dict): JSON body returned by ``json()``.
            status_code (int): HTTP status code.
            headers (dict | None): Response headers.
        """
        self._payload = payload
        self.status_code = status_code
        self.headers = headers or {}
        self.text = str(payload)

    def json(self) -> dict:
        """
        Return the canned JSON payload.

        Returns:
            dict: The payload given at construction.
        """
        return self._payload

    def raise_for_status(self) -> None:
        """
        Raise ``requests.HTTPError`` for non-2xx status codes.

        Returns:
            None
        """
        if self.status_code >= 400:
            raise requests.HTTPError(f"HTTP {self.status_code}", response=self)


ANTHROPIC_REPLY = {
    "model": "claude-opus-5-5",
    "stop_reason": "end_turn",
    "content": [
        {"type": "thinking", "thinking": ""},
        {"type": "text", "text": "Hello "},
        {"type": "text", "text": "there"},
    ],
    "usage": {"input_tokens": 12, "output_tokens": 4},
}


@pytest.fixture
def anthropic_env(monkeypatch):
    """Configure only the Anthropic provider with default model settings."""
    for name in ("AMD_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "COHERE_API_KEY", "HUGGINGFACE_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    for name in ("ANTHROPIC_MODEL", "ANTHROPIC_EFFORT", "ANTHROPIC_SERVER_FALLBACK"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-anthropic-key")
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "anthropic")


def test_anthropic_request_shape(anthropic_env, monkeypatch):
    """Send the Messages API headers and body without sampling parameters."""
    captured = {}

    def fake_post(url, headers=None, json=None, timeout=None):
        captured.update(url=url, headers=headers, json=json)
        return FakeResponse(ANTHROPIC_REPLY, headers={"request-id": "req_123"})

    monkeypatch.setattr(generator.requests, "post", fake_post)
    generator.openrouter_chat([
        {"role": "system", "content": "Be precise."},
        {"role": "user", "content": "Hi"},
    ])

    assert captured["url"] == "https://api.anthropic.com/v1/messages"
    assert captured["headers"]["x-api-key"] == "test-anthropic-key"
    assert captured["headers"]["anthropic-version"] == "2026-10-21"
    body = captured["json"]
    assert body["model"] == "claude-opus-5-5"
    assert body["system"] == "Be precise."
    assert body["messages"] == [{"role": "user", "content": "Hi"}]
    assert body["output_config"] == {"effort": "high"}
    assert not {"temperature", "top_p", "top_k", "thinking"} & body.keys()


def test_anthropic_fallback_only_for_supported_models(anthropic_env, monkeypatch):
    """Request the server-side refusal fallback only where the model supports it."""
    seen = []

    def fake_post(url, headers=None, json=None, timeout=None):
        seen.append((headers, json))
        return FakeResponse(ANTHROPIC_REPLY)

    monkeypatch.setattr(generator.requests, "post", fake_post)
    generator.openrouter_chat([{"role": "user", "content": "Hi"}])
    monkeypatch.setenv("ANTHROPIC_MODEL", "claude-haiku-5-5")
    generator.openrouter_chat([{"role": "user", "content": "Hi"}])

    opus_headers, opus_body = seen[0]
    assert opus_headers["anthropic-beta"] == "server-side-fallback-2026-07-01"
    assert opus_body["fallbacks"] == "default"
    haiku_headers, haiku_body = seen[1]
    assert "anthropic-beta" not in haiku_headers
    assert "fallbacks" not in haiku_body


def test_anthropic_response_joins_text_and_reports_metadata(anthropic_env, monkeypatch):
    """Join text blocks, skip thinking blocks, and keep the request ID."""
    monkeypatch.setattr(
        generator.requests, "post",
        lambda *args, **kwargs: FakeResponse(ANTHROPIC_REPLY, headers={"request-id": "req_abc"}),
    )
    details = generator.openrouter_chat([{"role": "user", "content": "Hi"}], return_details=True)

    assert details["content"] == "Hello there"
    assert details["provider"] == "anthropic"
    assert details["model"] == "claude-opus-5-5"
    assert details["finish_reason"] == "end_turn"
    assert details["request_id"] == "req_abc"


def test_anthropic_blank_effort_is_omitted(anthropic_env, monkeypatch):
    """Leave output_config out when ANTHROPIC_EFFORT is blank."""
    captured = {}

    def fake_post(url, headers=None, json=None, timeout=None):
        captured["json"] = json
        return FakeResponse(ANTHROPIC_REPLY)

    monkeypatch.setenv("ANTHROPIC_EFFORT", "")
    monkeypatch.setattr(generator.requests, "post", fake_post)
    generator.openrouter_chat([{"role": "user", "content": "Hi"}])
    assert "output_config" not in captured["json"]


def test_anthropic_refusal_falls_through_to_next_provider(anthropic_env, monkeypatch):
    """A declined request records a failed attempt and the next provider answers."""
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "anthropic,openrouter")
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-openrouter-key")
    refusal = {
        "model": "claude-opus-5-5",
        "stop_reason": "refusal",
        "stop_details": {"type": "refusal", "category": "cyber"},
        "content": [],
    }
    openrouter_reply = {"model": "router-model", "choices": [{"message": {"content": "fallback answer"}, "finish_reason": "stop"}]}

    def fake_post(url, headers=None, json=None, timeout=None):
        return FakeResponse(refusal if "anthropic" in url else openrouter_reply)

    monkeypatch.setattr(generator.requests, "post", fake_post)
    trace = {}
    result = generator._chat_completion([{"role": "user", "content": "Hi"}], trace=trace)

    assert result["content"] == "fallback answer"
    assert result["provider_metadata"]["provider"] == "openrouter"
    first, second = trace["provider_attempts"]
    assert first["provider"] == "anthropic" and first["status"] == "failed"
    assert "cyber" in first["error"]
    assert second["provider"] == "openrouter" and second["status"] == "succeeded"


def test_anthropic_http_error_falls_through(anthropic_env, monkeypatch):
    """A non-2xx Anthropic response is recorded with its status and the chain continues."""
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "anthropic,openrouter")
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-openrouter-key")
    openrouter_reply = {"model": "router-model", "choices": [{"message": {"content": "ok"}}]}

    def fake_post(url, headers=None, json=None, timeout=None):
        if "anthropic" in url:
            return FakeResponse({"type": "error", "error": {"type": "overloaded_error"}}, status_code=529)
        return FakeResponse(openrouter_reply)

    monkeypatch.setattr(generator.requests, "post", fake_post)
    trace = {}
    generator._chat_completion([{"role": "user", "content": "Hi"}], trace=trace)
    assert trace["provider_attempts"][0]["http_status"] == 529


def test_default_order_starts_with_anthropic(monkeypatch):
    """The default precedence tries Anthropic first; unknown names still fail."""
    monkeypatch.delenv("LLM_PROVIDER_ORDER", raising=False)
    assert generator._configured_provider_order()[0] == "anthropic"
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "anthropic,nope")
    with pytest.raises(RuntimeError, match="unsupported provider"):
        generator._configured_provider_order()


def test_invalid_effort_is_a_configuration_error(anthropic_env, monkeypatch):
    """Reject an unsupported effort value before calling the API."""
    monkeypatch.setenv("ANTHROPIC_EFFORT", "extreme")
    with pytest.raises(RuntimeError, match="ANTHROPIC_EFFORT"):
        generator._anthropic_effort()


def test_provider_errors_carry_the_api_reason_without_the_key(anthropic_env, monkeypatch):
    """A 400 names Anthropic's own reason, and an echoed key is redacted."""
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "anthropic,amd")
    monkeypatch.setenv("AMD_API_KEY", "amd-secret-key")

    def fake_post(url, headers=None, json=None, timeout=None):
        if "anthropic" in url:
            return FakeResponse({"type": "error", "error": {"type": "invalid_request_error",
                                 "message": "max_tokens: too small"}}, status_code=400)
        return FakeResponse({"error": "Invalid key amd-secret-key"}, status_code=401)

    monkeypatch.setattr(generator.requests, "post", fake_post)
    trace = {}
    with pytest.raises(RuntimeError) as error:
        generator._chat_completion([{"role": "user", "content": "Hi"}], trace=trace)
    text = str(error.value)
    assert "anthropic: anthropic HTTP 400: max_tokens: too small" in text
    assert "amd HTTP 401: Invalid key [redacted]" in text
    assert "amd-secret-key" not in text
    assert [item["http_status"] for item in trace["provider_attempts"]] == [400, 401]


def test_empty_reasoning_reply_says_the_limit_was_spent_thinking(monkeypatch):
    """An empty OpenRouter reply reports finish_reason and the reasoning cause."""
    monkeypatch.setenv("OPENROUTER_MODEL", "router/reasoner:free")
    reply = {"choices": [{"finish_reason": "length", "message": {"content": None, "reasoning": "Let me think"}}]}
    monkeypatch.setattr(generator.requests, "post", lambda *args, **kwargs: FakeResponse(reply))
    with pytest.raises(ValueError, match=r"finish_reason=length, max_tokens=1200; the model spent the output limit on reasoning"):
        generator._openai_compatible_call("openrouter", [{"role": "user", "content": "Hi"}], "key", 1200)
