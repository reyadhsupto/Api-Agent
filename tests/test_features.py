"""Unit tests for RBAC auth, variable interpolation, case numbering, SSRF validation, and static pages."""

import os
import tempfile

import pytest
from fastapi import HTTPException

from app import auth, executor, main


def test_password_hashing_and_jwt_role_claims(monkeypatch):
    """Verify scrypt password hashing and JWT role/user_id claims round-trip."""
    monkeypatch.setenv("AUTH_USERNAME", "admin")
    monkeypatch.setenv("AUTH_PASSWORD", "super-secret-password")
    monkeypatch.setenv("AUTH_JWT_SECRET", "a" * 40)

    hashed = auth.hash_password("my-password-123")
    assert hashed.startswith("scrypt$")
    assert auth.verify_password("my-password-123", hashed)
    assert not auth.verify_password("wrong-password", hashed)

    token, _ = auth.create_access_token("alice", user_id="u-1", role="user")
    claims = auth.validate_access_token_claims(token)
    assert claims == {"username": "alice", "user_id": "u-1", "role": "user"}
    assert auth.validate_access_token(token) == "alice"


def test_variable_interpolation_replaces_placeholders():
    """Verify {{var}} substitution across URL, headers, query params, and JSON body."""
    req = {
        "method": "POST",
        "url": "{{baseUrl}}/orders/{{orderId}}",
        "headers": {"Authorization": "Bearer {{token}}"},
        "query_params": {"env": "{{envName}}"},
        "body": {"id": "{{orderId}}", "nested": ["{{token}}"]},
    }
    resolved = executor.interpolate_request(
        req,
        {"baseUrl": "https://api.example.com", "orderId": "42", "token": "abc", "envName": "staging"},
    )
    assert resolved["url"] == "https://api.example.com/orders/42"
    assert resolved["headers"]["Authorization"] == "Bearer abc"
    assert resolved["query_params"]["env"] == "staging"
    assert resolved["body"] == {"id": "42", "nested": ["abc"]}


def test_project_abbreviation_and_case_numbering(monkeypatch):
    """Verify abbreviated test case numbering like HD_TC_001 without colliding with existing cases."""
    assert main._project_abbreviation("Hybrid Dispatch") == "HD"
    assert main._project_abbreviation("Payments") == "PAY"

    class FakeDatabase:
        def get_project(self, pid):
            return {
                "id": pid,
                "name": "Hybrid Dispatch",
                "test_cases": [{"id": "1", "name": "HD_TC_002: Existing case"}],
            }

    monkeypatch.setattr(main, "database", FakeDatabase())
    cases = [{"name": "Create order"}, {"name": "HD_TC_005: Already numbered"}]
    numbered = main._assign_case_numbers("p-1", cases)
    assert numbered[0]["name"] == "HD_TC_003: Create order"
    assert numbered[0]["case_number"] == "HD_TC_003"
    assert numbered[1]["name"] == "HD_TC_005: Already numbered"


def test_validate_outbound_url_blocks_metadata_and_bad_schemes():
    """Verify SSRF guard blocks non-HTTP schemes and cloud metadata IPs while allowing localhost."""
    main._validate_outbound_url("http://localhost:8000/health")
    main._validate_outbound_url("https://api.example.com/v1/users")

    with pytest.raises(HTTPException) as exc1:
        main._validate_outbound_url("file:///etc/passwd")
    assert exc1.value.status_code == 422

    with pytest.raises(HTTPException) as exc2:
        main._validate_outbound_url("http://169.254.169.254/latest/meta-data/")
    assert exc2.value.status_code == 422


def test_discover_static_pages(monkeypatch):
    """Verify static HTML discovery and manifest metadata ordering."""
    with tempfile.TemporaryDirectory() as tmpdir:
        with open(os.path.join(tmpdir, "food-calculator.html"), "w", encoding="utf-8") as f:
            f.write("<h1>Food Calculator</h1>")
        with open(os.path.join(tmpdir, "dss.html"), "w", encoding="utf-8") as f:
            f.write("<h1>DSS</h1>")
        with open(os.path.join(tmpdir, "manifest.json"), "w", encoding="utf-8") as f:
            f.write('[{"file": "dss.html", "title": "Decision Support", "order": 1}]')

        monkeypatch.setenv("STATIC_PAGES_DIR", tmpdir)
        pages = main._discover_static_pages()
        assert [p["slug"] for p in pages] == ["dss", "food-calculator"]
        assert pages[0]["title"] == "Decision Support"
        assert pages[1]["title"] == "Food Calculator"


def test_change_password_and_profile_routes(monkeypatch):
    """Verify change-password validation/hashing and profile permissions response."""
    from types import SimpleNamespace

    monkeypatch.setenv("AUTH_USERNAME", "admin")
    monkeypatch.setenv("AUTH_PASSWORD", "super-secret-password")
    monkeypatch.setenv("AUTH_JWT_SECRET", "a" * 40)

    stored = {
        "id": "u-1",
        "username": "alice",
        "password_hash": auth.hash_password("oldpass123"),
        "role": "user",
        "is_active": True,
        "created_at": "2026-12-03T00:00:00Z",
        "updated_at": "2026-12-03T00:00:00Z",
    }

    class FakeDatabase:
        def get_user_by_username(self, username):
            return stored if username == "alice" else None

        def update_user(self, user_id, **kwargs):
            if user_id == "u-1" and kwargs.get("password_hash"):
                stored["password_hash"] = kwargs["password_hash"]
            return stored

        def list_projects_for_user(self, user_id, is_super):
            return [{"id": "p-1", "name": "Hybrid Dispatch", "member_role": "editor"}]

        def revoke_user_refresh_tokens(self, username):
            revoked.append(username)
            return 1

    revoked = []
    monkeypatch.setattr(main, "database", FakeDatabase())
    fake_request = SimpleNamespace(
        state=SimpleNamespace(
            auth_username="alice",
            auth_user={"username": "alice", "user_id": "u-1", "role": "user"},
        )
    )

    prof = main.auth_profile(fake_request)
    assert prof["username"] == "alice"
    assert prof["project_permissions"][0]["role"] == "editor"

    with pytest.raises(HTTPException) as exc1:
        main.auth_change_password(
            fake_request,
            {"current_password": "oldpass123", "new_password": "newpass123", "confirm_password": "diff"},
        )
    assert exc1.value.status_code == 422

    with pytest.raises(HTTPException) as exc2:
        main.auth_change_password(
            fake_request,
            {"current_password": "wrong", "new_password": "newpass123", "confirm_password": "newpass123"},
        )
    assert exc2.value.status_code == 401

    ok = main.auth_change_password(
        fake_request,
        {"current_password": "oldpass123", "new_password": "newpass123", "confirm_password": "newpass123"},
    )
    # Changing the password signs the account out everywhere.
    assert ok == {"changed": True, "signed_out": True}
    assert revoked == ["alice"]
    assert auth.verify_password("newpass123", stored["password_hash"])


def test_resolve_project_variables_uses_fast_lookup(monkeypatch):
    """Verify _resolve_project_variables prefers Database.get_project_variables over get_project."""
    class FastDb:
        def get_project_variables(self, project_id, collection_id=None):
            assert project_id == "p-1"
            assert collection_id == "c-1"
            return {"baseUrl": "https://fast.example.com"}

        def get_project(self, _project_id):
            raise AssertionError("get_project should not be called when get_project_variables exists")

    monkeypatch.setattr(main, "database", FastDb())
    assert main._resolve_project_variables("p-1", "c-1") == {"baseUrl": "https://fast.example.com"}
