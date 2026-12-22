"""Regression tests for the fixes listed in SECURITY_PERFORMANCE_AUDIT.md (S1 to S9)."""

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app import auth, main, outbound, quota
from app.schemas import ApiRequest, AuthLoginRequest, AuthRefreshRequest
from app.schemas import TestCaseGenerateRequest as GenerateRequest


@pytest.fixture(autouse=True)
def _auth_env(monkeypatch):
    """Give every test a valid, non-example auth configuration and clean counters."""
    monkeypatch.setenv("AUTH_USERNAME", "boot")
    monkeypatch.setenv("AUTH_PASSWORD", "bootstrap-password-1")
    monkeypatch.setenv("AUTH_JWT_SECRET", "k" * 40)
    main._LOGIN_FAILURES.clear()
    main._invalidate_auth_cache()
    quota.reset_counts()
    yield
    main._LOGIN_FAILURES.clear()
    main._invalidate_auth_cache()
    quota.reset_counts()


def _http_request(user: dict | None = None, headers: dict | None = None, client: str = "203.0.113.9"):
    """Build a Starlette request carrying an authenticated user, as the middleware leaves it."""
    scope = {
        "type": "http", "method": "POST", "path": "/", "query_string": b"",
        "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
        "client": (client, 50000),
    }
    request = Request(scope)
    if user is not None:
        request.state.auth_user = user
    return request


def _run_middleware(token: str, method: str = "GET", path: str = "/api/v1/projects/p-1/summary") -> object:
    """Run the auth middleware once and return either "PASSED" or the error response."""
    scope = {"type": "http", "method": method, "path": path, "query_string": b"",
             "headers": [(b"authorization", f"Bearer {token}".encode())]}

    async def call_next(_request):
        return "PASSED"

    return asyncio.run(main.require_project_api_auth(Request(scope), call_next))


# --- S1: deleted, disabled and demoted accounts -----------------------------

class _UserDb:
    """Users and memberships for middleware and refresh tests."""

    def __init__(self, users=None, members=None):
        self.users = users or {}
        self.members = members or {}
        self.revoked = []
        self.rotated_to = None

    def get_user_by_username(self, name):
        return self.users.get(name)

    def get_user_project_role(self, project_id, user_id):
        return self.members.get((project_id, user_id))

    def rotate_refresh_token(self, old_hash, new_hash, expiry, now):
        self.rotated_to = new_hash
        return "ghost"

    def revoke_refresh_token(self, token_hash):
        self.revoked.append(token_hash)


def test_access_token_of_deleted_user_is_refused(monkeypatch):
    """A valid token stops working as soon as the account is gone."""
    monkeypatch.setattr(main, "database", _UserDb())
    token, _ = auth.create_access_token("ghost", user_id="u-ghost", role="super_admin")
    result = _run_middleware(token)
    assert result.status_code == 401


def test_access_token_of_disabled_user_is_refused(monkeypatch):
    """Disabling an account ends its sessions."""
    monkeypatch.setattr(main, "database", _UserDb({"alice": {"id": "u-a", "role": "user", "is_active": False}}))
    token, _ = auth.create_access_token("alice", user_id="u-a", role="user")
    assert _run_middleware(token).status_code == 401


def test_role_comes_from_database_not_token(monkeypatch):
    """A token minted as super_admin gives no admin access once the account is a plain user."""
    monkeypatch.setattr(main, "database", _UserDb({"alice": {"id": "u-a", "role": "user", "is_active": True}}))
    token, _ = auth.create_access_token("alice", user_id="u-a", role="super_admin")
    assert _run_middleware(token, path="/api/v1/admin/users").status_code == 403
    assert _run_middleware(token).status_code == 403  # not a member of p-1 either


def test_refresh_for_deleted_user_fails_and_revokes_new_token(monkeypatch):
    """Refreshing for a deleted account never falls back to a default role."""
    fake = _UserDb()
    monkeypatch.setattr(main, "database", fake)
    with pytest.raises(HTTPException) as caught:
        main.auth_refresh(AuthRefreshRequest(refresh_token="old-token"))
    assert caught.value.status_code == 401
    assert fake.revoked == [fake.rotated_to]


# --- S2: routes that take project_id in the body ---------------------------

def test_send_request_requires_project_membership(monkeypatch):
    """Sending a request with project variables needs access to that project."""
    monkeypatch.setattr(main, "database", _UserDb())
    sent = []
    monkeypatch.setattr(main.requests, "request", lambda **kwargs: sent.append(kwargs))
    outsider = _http_request({"username": "mallory", "user_id": "u-m", "role": "user"})
    with pytest.raises(HTTPException) as caught:
        main.send_api_request(ApiRequest(url="https://example.test", project_id="p-victim"), outsider)
    assert caught.value.status_code == 403
    assert sent == []


def test_generation_requires_editor(monkeypatch):
    """A viewer cannot spend LLM calls or write cases into a project."""
    monkeypatch.setattr(main, "database", _UserDb(members={("p-1", "u-v"): "viewer"}))
    viewer = _http_request({"username": "vic", "user_id": "u-v", "role": "user"})
    with pytest.raises(HTTPException) as caught:
        main.generate_test_cases_endpoint(GenerateRequest(project_id="p-1"), viewer)
    assert caught.value.status_code == 403


def test_execute_needs_project_and_editor(monkeypatch):
    """Running a saved case over HTTP names its project and needs editor access there."""

    class Db(_UserDb):
        def find_test_case(self, case_id, project_id):
            return ("p-victim", {"id": case_id, "request": {"url": "https://example.test"}})

    monkeypatch.setattr(main, "database", Db())
    outsider = _http_request({"username": "mallory", "user_id": "u-m", "role": "user"})
    with pytest.raises(HTTPException) as missing:
        main._execute_test_case_data({"test_case_id": "tc-1"}, {}, outsider)
    assert missing.value.status_code == 422
    with pytest.raises(HTTPException) as denied:
        main._execute_test_case_data({"test_case_id": "tc-1", "project_id": "p-victim"}, {}, outsider)
    assert denied.value.status_code == 403


def test_super_admin_passes_project_check(monkeypatch):
    """Super admins keep access to every project."""
    monkeypatch.setattr(main, "database", _UserDb())
    admin = _http_request({"username": "boot", "user_id": "u-b", "role": "super_admin"})
    main._require_project_access(admin, "p-any", "editor")


# --- S3: no shared current project -----------------------------------------

def test_memory_state_lists_only_callers_projects(monkeypatch):
    """The hydration endpoint no longer reveals a global current project."""

    class Db:
        def list_projects_for_user(self, user_id, is_super):
            return [{"id": "p-mine"}]

    monkeypatch.setattr(main, "database", Db())
    request = _http_request({"username": "alice", "user_id": "u-a", "role": "user"})
    assert main.memory_state(request) == {"projects": ["p-mine"], "current_project_id": None}


def test_current_project_route_is_gone():
    """The shadowed /projects/current route was removed."""
    paths = {getattr(route, "path", "") for route in main.app.routes}
    assert "/api/v1/projects/current" not in paths


# --- S4: env password does not override, throttling, revocation ------------

class _LoginDb:
    """One stored account whose password differs from AUTH_PASSWORD."""

    def __init__(self):
        self.user = {"id": "u-b", "username": "boot", "role": "super_admin", "is_active": True,
                     "password_hash": auth.hash_password("rotated-password-9")}
        self.stored_tokens = []

    def get_user_by_username(self, name):
        return self.user if name == "boot" else None

    def store_refresh_token(self, token_hash, username, expires_at):
        self.stored_tokens.append(username)


def test_env_password_no_longer_overrides_stored_password(monkeypatch):
    """After the admin changes their password, the .env password stops working."""
    monkeypatch.setattr(main, "database", _LoginDb())
    with pytest.raises(HTTPException) as caught:
        main.auth_login(AuthLoginRequest(username="boot", password="bootstrap-password-1"))
    assert caught.value.status_code == 401
    ok = main.auth_login(AuthLoginRequest(username="boot", password="rotated-password-9"))
    assert ok["role"] == "super_admin"


def test_repeated_failures_are_throttled(monkeypatch):
    """The sixth bad password inside the window gets 429 with Retry-After."""
    monkeypatch.setattr(main, "database", _LoginDb())
    for _ in range(main._LOGIN_MAX_FAILURES):
        with pytest.raises(HTTPException) as caught:
            main.auth_login(AuthLoginRequest(username="boot", password="wrong-password"))
        assert caught.value.status_code == 401
    with pytest.raises(HTTPException) as blocked:
        main.auth_login(AuthLoginRequest(username="boot", password="rotated-password-9"))
    assert blocked.value.status_code == 429
    assert int(blocked.value.headers["Retry-After"]) > 0


def test_forwarded_for_trusted_only_from_private_peer():
    """A direct public caller cannot choose its throttle key with X-Forwarded-For."""
    spoofed = _http_request(headers={"X-Forwarded-For": "198.51.100.1"}, client="93.184.216.34")
    proxied = _http_request(headers={"X-Forwarded-For": "198.51.100.1"}, client="172.18.0.3")
    assert main._client_address(spoofed) == "93.184.216.34"
    assert main._client_address(proxied) == "198.51.100.1"


def test_admin_password_reset_revokes_sessions(monkeypatch):
    """Resetting a user's password signs that user out."""
    revoked = []

    class Db:
        def list_users(self):
            return [{"id": "u-a", "username": "alice", "role": "user", "is_active": True}]

        def update_user(self, user_id, **kwargs):
            return {"id": user_id, "username": "alice", "role": "user", "is_active": True}

        def revoke_user_refresh_tokens(self, username):
            revoked.append(username)
            return 1

    monkeypatch.setattr(main, "database", Db())
    admin = SimpleNamespace(state=SimpleNamespace(auth_user={"username": "boot", "user_id": "u-b", "role": "super_admin"}))
    main.admin_update_user(admin, "u-a", {"password": "brand-new-password"})
    assert revoked == ["alice"]


def test_short_admin_password_is_rejected(monkeypatch):
    """Admin-set passwords follow the same 8-character minimum."""
    monkeypatch.setattr(main, "database", SimpleNamespace(list_users=lambda: []))
    admin = SimpleNamespace(state=SimpleNamespace(auth_user={"username": "boot", "user_id": "u-b", "role": "super_admin"}))
    with pytest.raises(HTTPException) as caught:
        main.admin_update_user(admin, "u-a", {"password": "short"})
    assert caught.value.status_code == 422


# --- S5: outbound URL guard ------------------------------------------------

@pytest.mark.parametrize("url", [
    "http://169.254.169.254/latest/meta-data/",
    "http://[fe80::1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://100.100.100.200/",
    "file:///etc/passwd",
    "gopher://example.test/",
])
def test_metadata_and_bad_schemes_are_blocked(url):
    """Link-local, metadata and non-HTTP URLs are refused."""
    with pytest.raises(outbound.OutboundBlocked):
        outbound.validate_outbound_url(url)


def test_hostname_resolving_to_metadata_is_blocked(monkeypatch):
    """The check applies to resolved addresses, not just the literal host."""
    monkeypatch.setattr(outbound.socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("169.254.169.254", 80))])
    with pytest.raises(outbound.OutboundBlocked):
        outbound.validate_outbound_url("http://innocent.example/")


def test_local_targets_allowed_unless_private_blocking_is_on(monkeypatch):
    """Testing a local API works by default; operators can turn private ranges off."""
    outbound.validate_outbound_url("http://127.0.0.1:8080/health")
    monkeypatch.setenv("OUTBOUND_BLOCK_PRIVATE", "true")
    with pytest.raises(outbound.OutboundBlocked):
        outbound.validate_outbound_url("http://127.0.0.1:8080/health")
    with pytest.raises(outbound.OutboundBlocked):
        outbound.validate_outbound_url("http://10.1.2.3/")


def test_configured_networks_are_blocked(monkeypatch):
    """OUTBOUND_BLOCKED_NETWORKS adds ranges; a bad entry does not disable the rest."""
    monkeypatch.setenv("OUTBOUND_BLOCKED_NETWORKS", "not-a-cidr, 192.0.2.0/24")
    with pytest.raises(outbound.OutboundBlocked):
        outbound.validate_outbound_url("http://192.0.2.10/")
    outbound.validate_outbound_url("http://198.51.100.10/")


class _Resp:
    """Response double for the redirect tests."""

    def __init__(self, status, location=None, text="ok"):
        self.status_code = status
        self.headers = {"Location": location} if location else {}
        self.text = text
        self.url = ""


def test_redirect_to_metadata_is_not_followed(monkeypatch):
    """A public URL that redirects to the metadata service is stopped before the second hop."""
    calls = []

    def fake(**kwargs):
        calls.append(kwargs["url"])
        return _Resp(302, "http://169.254.169.254/latest/")

    monkeypatch.setattr(outbound.requests, "request", fake)
    with pytest.raises(outbound.OutboundBlocked):
        outbound.guarded_request("GET", "http://198.51.100.7/start", timeout=5)
    assert calls == ["http://198.51.100.7/start"]


def test_redirect_303_switches_to_get_and_drops_body_and_cross_host_credentials(monkeypatch):
    """Followed redirects behave like a browser and do not leak credentials to a new host."""
    calls = []
    replies = iter([_Resp(303, "http://198.51.100.8/done"), _Resp(200)])

    def fake(**kwargs):
        calls.append(kwargs)
        return next(replies)

    monkeypatch.setattr(outbound.requests, "request", fake)
    outbound.guarded_request(
        "POST", "http://198.51.100.7/form", headers={"Authorization": "Bearer t", "X-Keep": "1"},
        json={"a": 1}, params={"q": "1"}, timeout=5,
    )
    second = calls[1]
    assert second["method"] == "GET"
    assert "json" not in second and "params" not in second
    assert second["headers"] == {"X-Keep": "1"}
    assert all(call["allow_redirects"] is False for call in calls)


def test_redirect_limit(monkeypatch):
    """Endless redirects end with an error."""
    monkeypatch.setattr(outbound.requests, "request", lambda **kwargs: _Resp(302, "/again"))
    monkeypatch.setenv("OUTBOUND_MAX_REDIRECTS", "2")
    with pytest.raises(outbound.OutboundBlocked):
        outbound.guarded_request("GET", "http://198.51.100.7/", timeout=5)


def test_send_route_reports_blocked_url_as_422(monkeypatch):
    """The request sender turns a blocked URL into a 422."""
    with pytest.raises(HTTPException) as caught:
        main.send_api_request(ApiRequest(url="http://169.254.169.254/"))
    assert caught.value.status_code == 422


def test_executor_reports_blocked_url_as_error_result():
    """A saved case pointing at the metadata service records an error instead of sending."""
    from app import executor
    result = executor.execute_test_case({"id": "tc", "request": {"method": "GET", "url": "http://169.254.169.254/"}})
    assert result["status"] == "error"
    assert "blocked" in result["assertion_detail"]


# --- S6: size limits and LLM quota -----------------------------------------

def test_response_body_is_truncated(monkeypatch):
    """Large bodies are cut to MAX_RESPONSE_BODY_BYTES and flagged."""

    class Streamed:
        encoding = "utf-8"

        def iter_content(self, size):
            yield b"a" * 6
            yield b"b" * 6

        def close(self):
            self.closed = True

    monkeypatch.setenv("MAX_RESPONSE_BODY_BYTES", "8")
    text, truncated = outbound.read_body(Streamed())
    assert text == "aaaaaabb" and truncated is True
    assert outbound.read_body(_Resp(200, text="small")) == ("small", False)


def _multipart_request(file_bytes: bytes) -> Request:
    """Build a multipart request the way the web client sends uploads."""
    boundary = "XBOUNDARY"
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"request\"\r\n\r\n"
        f"{json.dumps({'url': 'https://example.test'})}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"upload_f1\"; filename=\"a.bin\"\r\n"
        "Content-Type: application/octet-stream\r\n\r\n"
    ).encode() + file_bytes + f"\r\n--{boundary}--\r\n".encode()
    scope = {"type": "http", "method": "POST", "path": "/", "query_string": b"",
             "headers": [(b"content-type", f"multipart/form-data; boundary={boundary}".encode())]}
    sent = {"done": False}

    async def receive():
        if sent["done"]:
            return {"type": "http.disconnect"}
        sent["done"] = True
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(scope, receive)


def test_upload_over_limit_is_rejected(monkeypatch):
    """Uploads beyond MAX_UPLOAD_BYTES get 413; smaller ones are read whole."""
    monkeypatch.setenv("MAX_UPLOAD_BYTES", "1000")
    payload, files = asyncio.run(main._read_http_payload(_multipart_request(b"x" * 500)))
    assert files["f1"][1] == b"x" * 500 and payload["url"] == "https://example.test"
    with pytest.raises(HTTPException) as caught:
        asyncio.run(main._read_http_payload(_multipart_request(b"x" * 1500)))
    assert caught.value.status_code == 413


def test_llm_quota_per_user(monkeypatch):
    """The limit counts per signed-in user and ignores calls with no user."""
    monkeypatch.setenv("LLM_CALLS_PER_USER_PER_HOUR", "2")
    quota.consume_llm_call()  # no user in context: not counted
    token = quota.set_current_user("alice")
    try:
        quota.consume_llm_call()
        quota.consume_llm_call()
        with pytest.raises(quota.LLMQuotaExceeded) as caught:
            quota.consume_llm_call()
        assert caught.value.retry_after > 0
    finally:
        quota.reset_current_user(token)
    other = quota.set_current_user("bob")
    try:
        quota.consume_llm_call()
    finally:
        quota.reset_current_user(other)


def test_wrapped_quota_error_becomes_429():
    """Routes wrap LLM errors as 502; a quota cause is answered with 429 instead."""
    try:
        try:
            raise quota.LLMQuotaExceeded(2, 120)
        except quota.LLMQuotaExceeded as exc:
            raise HTTPException(status_code=502, detail="LLM failed") from exc
    except HTTPException as wrapped:
        response = asyncio.run(main._http_exception_with_quota(_http_request(), wrapped))
    assert response.status_code == 429
    assert response.headers["retry-after"] == "120"


# --- S7: example secrets ---------------------------------------------------

@pytest.mark.parametrize("name,value", [
    ("AUTH_JWT_SECRET", "replace_with_a_random_secret_at_least_32_characters"),
    ("AUTH_PASSWORD", "change_this_local_password"),
])
def test_example_secrets_are_refused(monkeypatch, name, value):
    """Copying .env.example unchanged fails closed."""
    monkeypatch.setenv(name, value)
    with pytest.raises(RuntimeError):
        auth.configured_credentials()


# --- S8: static pages are sandboxed ----------------------------------------

def test_static_page_response_is_sandboxed(monkeypatch):
    """Opening a static page directly still gives it an opaque origin."""

    class Db:
        def get_static_html_page(self, slug):
            return {"html_content": "<p>hi</p>", "enabled": True, "project_ids": []}

    monkeypatch.setattr(main, "database", Db())
    request = _http_request({"username": "alice", "user_id": "u-a", "role": "user"})
    response = main.get_static_page(request, "tool")
    assert response.headers["content-security-policy"].startswith("sandbox")
