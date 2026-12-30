"""Tests for request and collection scripts: validation, routes, Postman import and export."""

from types import SimpleNamespace
import sys

import pytest
from fastapi import HTTPException

from app import storage
from app.contracts import _postman_endpoints, _postman_scripts
from app.schemas import ContractImportRequest

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


def test_normalize_scripts_keeps_the_two_keys_as_text():
    """Unknown keys are dropped; missing and null scripts become empty."""
    assert main._normalize_scripts(None) == {"pre_request": "", "post_response": ""}
    assert main._normalize_scripts({"pre_request": "a()", "post_response": None, "other": "x"}) == {
        "pre_request": "a()", "post_response": "",
    }


@pytest.mark.parametrize("value", ["code", ["a"], {"pre_request": 5}, {"post_response": {"x": 1}}])
def test_normalize_scripts_rejects_bad_shapes(value):
    """Scripts must be an object of strings."""
    with pytest.raises(HTTPException) as error:
        main._normalize_scripts(value)
    assert error.value.status_code == 422


def test_normalize_scripts_rejects_oversized_scripts():
    """A script longer than the limit is refused."""
    main._normalize_scripts({"pre_request": "x" * main.SCRIPT_MAX_CHARS})
    with pytest.raises(HTTPException) as error:
        main._normalize_scripts({"post_response": "x" * (main.SCRIPT_MAX_CHARS + 1)})
    assert error.value.status_code == 422
    assert "post_response" in error.value.detail


class _Database:
    """Records request and collection-script saves."""

    def __init__(self):
        """Start with one collection."""
        self.saved = []
        self.scripts = None

    def save_request(self, project_id, collection_id, request):
        """Record a new request save."""
        self.saved.append(request)
        return {**request, "id": "r1", "collection_id": collection_id}

    def get_collection(self, project_id, collection_id):
        """Return the collection when it exists."""
        return {"id": collection_id} if collection_id == "c1" else None

    def update_request(self, project_id, request_id, request):
        """Record an update."""
        self.saved.append(request)
        return {**request, "id": request_id, "collection_id": "c1"}

    def update_collection_scripts(self, project_id, collection_id, scripts):
        """Record collection scripts."""
        if collection_id != "c1":
            return None
        self.scripts = scripts
        return {"id": collection_id, "scripts": scripts}


def test_request_saves_validate_scripts_and_keep_them(monkeypatch):
    """Both request save routes store validated scripts; payloads without scripts are untouched."""
    fake = _Database()
    monkeypatch.setattr(main, "database", fake)
    main.save_collection_request("p1", "c1", {"name": "Login", "scripts": {"post_response": "pm.test('x', () => {})", "junk": 1}})
    main.update_collection_request("p1", "c1", "r1", {"name": "Login"})
    assert fake.saved[0]["scripts"] == {"pre_request": "", "post_response": "pm.test('x', () => {})"}
    assert "scripts" not in fake.saved[1]
    with pytest.raises(HTTPException) as error:
        main.update_collection_request("p1", "c1", "r1", {"scripts": {"pre_request": 1}})
    assert error.value.status_code == 422


def test_collection_scripts_route_round_trips(monkeypatch):
    """The scripts route saves normalized scripts and 404s for an unknown collection."""
    fake = _Database()
    monkeypatch.setattr(main, "database", fake)
    result = main.update_collection_scripts("p1", "c1", {"scripts": {"pre_request": "console.log(1)"}})
    assert result["scripts"] == {"pre_request": "console.log(1)", "post_response": ""}
    assert fake.scripts == result["scripts"]
    with pytest.raises(HTTPException) as error:
        main.update_collection_scripts("p1", "missing", {"scripts": {}})
    assert error.value.status_code == 404


def _event(listen, lines, disabled=False):
    """Return one Postman event."""
    return {"listen": listen, "disabled": disabled, "script": {"type": "text/javascript", "exec": lines}}


def test_postman_scripts_reads_exec_lines_and_skips_disabled():
    """exec may be lines or one string; disabled events are skipped."""
    scripts = _postman_scripts([
        _event("prerequest", ["const a = 1;", "pm.variables.set('a', a);"]),
        _event("test", "pm.test('ok', () => {});"),
        _event("test", ["ignored()"], disabled=True),
        {"listen": "test"},
    ])
    assert scripts == {
        "pre_request": "const a = 1;\npm.variables.set('a', a);",
        "post_response": "pm.test('ok', () => {});",
    }


def test_postman_import_maps_collection_folder_and_request_scripts():
    """Collection scripts come back separately; folder scripts are wrapped in front of each request's."""
    document = {
        "info": {"name": "Shop", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
        "event": [_event("prerequest", ["console.log('collection')"])],
        "item": [
            {
                "name": "Auth",
                "event": [_event("test", ["const token = 1;"])],
                "item": [{
                    "name": "Login",
                    "event": [_event("test", ["const token = pm.response.json().token;", "pm.collectionVariables.set('token', token);"])],
                    "request": {"method": "POST", "url": "https://api.test/login"},
                }],
            },
            {"name": "Health", "request": {"method": "GET", "url": "https://api.test/health"}},
        ],
    }
    endpoints, _title, extras = _postman_endpoints(document, "s1")
    login = next(item for item in endpoints if item["name"] == "Login")
    health = next(item for item in endpoints if item["name"] == "Health")
    assert extras["collection_scripts"] == {"pre_request": "console.log('collection')", "post_response": ""}
    assert login["scripts"]["pre_request"] == ""
    assert login["scripts"]["post_response"] == (
        '// From folder "Auth"\n{\nconst token = 1;\n}\n'
        "const token = pm.response.json().token;\npm.collectionVariables.set('token', token);"
    )
    assert "scripts" not in health


class _ImportDatabase:
    """Import double that records the storage arguments."""

    def __init__(self):
        """Start with one empty project."""
        self.project = {"id": "p1", "endpoints": [], "collections": [{"id": "c1", "name": "Shop"}]}
        self.calls = []

    def get_project(self, project_id):
        """Return the project."""
        return self.project if project_id == "p1" else None

    def get_project_variables(self, project_id, collection_id):
        """No saved variables."""
        return {}

    def import_requests(self, project_id, collection_id, requests_data, **kwargs):
        """Record the call."""
        self.calls.append({"endpoints": requests_data, **kwargs})
        self.project["endpoints"] = [dict(item, collection_id=collection_id) for item in requests_data]
        return {"imported": self.project["endpoints"], "scripts_applied": bool(kwargs.get("collection_scripts"))}


def test_import_route_forwards_collection_and_request_scripts(monkeypatch):
    """The import route validates and forwards scripts, and reports scripts_applied."""
    fake = _ImportDatabase()
    monkeypatch.setattr(main, "database", fake)
    result = main.import_contract_requests("p1", ContractImportRequest(
        collection_id="c1",
        endpoints=[{
            "id": "e1", "name": "Login", "method": "POST", "url": "https://api.test/login",
            "scripts": {"post_response": "pm.test('x', () => {})"},
        }],
        collection_scripts={"pre_request": "console.log(1)"},
    ))
    assert fake.calls[0]["collection_scripts"] == {"pre_request": "console.log(1)", "post_response": ""}
    assert fake.calls[0]["endpoints"][0]["scripts"] == {"pre_request": "", "post_response": "pm.test('x', () => {})"}
    assert result["scripts_applied"] is True


def test_import_route_skips_empty_collection_scripts(monkeypatch):
    """Empty collection scripts are not sent to storage."""
    fake = _ImportDatabase()
    monkeypatch.setattr(main, "database", fake)
    main.import_contract_requests("p1", ContractImportRequest(
        collection_id="c1",
        endpoints=[{"id": "e1", "name": "Health", "method": "GET", "url": "https://api.test/health"}],
        collection_scripts={"pre_request": "", "post_response": ""},
    ))
    assert "collection_scripts" not in fake.calls[0]


def test_postman_export_writes_events():
    """Exported collections carry request and collection scripts as Postman events."""
    exported = main._postman_collection({
        "id": "c1", "name": "Shop",
        "scripts": {"pre_request": "console.log('a')\nconsole.log('b')", "post_response": ""},
        "requests": [
            {"name": "Login", "method": "POST", "url": "https://api.test/login",
             "scripts": {"pre_request": "", "post_response": "pm.test('ok', () => {});"}},
            {"name": "Health", "method": "GET", "url": "https://api.test/health"},
        ],
    })
    assert exported["event"] == [{"listen": "prerequest", "script": {"type": "text/javascript", "exec": ["console.log('a')", "console.log('b')"]}}]
    assert exported["item"][0]["event"] == [{"listen": "test", "script": {"type": "text/javascript", "exec": ["pm.test('ok', () => {});"]}}]
    assert "event" not in exported["item"][1]
    # Round trip: importing the export gives the same scripts back.
    endpoints, _title, extras = _postman_endpoints({**exported, "info": {**exported["info"]}}, "s1")
    assert extras["collection_scripts"]["pre_request"] == "console.log('a')\nconsole.log('b')"
    assert endpoints[0]["scripts"]["post_response"] == "pm.test('ok', () => {});"
