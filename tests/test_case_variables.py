"""Collection and environment variables in test-case and flow execution."""

from types import SimpleNamespace
import sys

from app import executor, storage

if "app.main" not in sys.modules:
    _database_class = storage.Database
    storage.Database = lambda: SimpleNamespace()
    from app import main
    storage.Database = _database_class
else:
    from app import main


class _RunDatabase:
    """Execution double: one case, endpoint collections and per-collection variables."""

    def __init__(self, test_case, collections, variables):
        """Store the case, endpoint-to-collection map and collection variables."""
        self.test_case = test_case
        self.collections = collections
        self.variables = variables
        self.saved = []

    def find_test_case(self, test_case_id, project_id):
        """Return the stored case for its ID."""
        return ("project-1", self.test_case) if test_case_id == self.test_case["id"] else None

    def endpoint_collection_ids(self, project_id, endpoint_ids):
        """Return the collection of each known endpoint."""
        return {key: self.collections[key] for key in endpoint_ids if key in self.collections}

    def get_project_variables(self, project_id, collection_id):
        """Return one collection's variables merged with an environment value."""
        return {"env": "from-env", **self.variables.get(collection_id, {})}

    def append_execution(self, project_id, test_case_id, result):
        """Record the stored history entry."""
        self.saved.append(result)


class _Response:
    """Minimal response returned by the patched outbound request."""

    status_code = 200
    headers = {}


def _capture_requests(monkeypatch):
    """Patch outbound HTTP and return the list of sent request kwargs."""
    sent = []

    def fake_request(**kwargs):
        """Record the request and return a 200 response."""
        sent.append(kwargs)
        return _Response()

    monkeypatch.setattr(executor, "guarded_request", fake_request)
    monkeypatch.setattr(executor, "read_body", lambda response: ("{}", False))
    return sent


def _single_case():
    """Return a saved single case whose host and token are placeholders."""
    return {
        "id": "case-1", "name": "List", "type": "positive", "source_endpoint_id": "ep-1",
        "request": {
            "method": "GET", "url": "{{baseUrl}}/items",
            "headers": [
                {"key": "Authorization", "value": "Bearer {{token}}", "enabled": True},
                {"key": "X-Off", "value": "{{token}}", "enabled": False},
            ],
            "query_params": [{"key": "env", "value": "{{env}}", "enabled": True}],
            "body": None,
        },
        "assertions": {"status": {"enabled": True, "expected_status": 200}},
    }


def test_single_case_runs_with_its_collection_variables_and_stores_placeholders(monkeypatch):
    """The request is resolved from its collection; history keeps the saved placeholders."""
    sent = _capture_requests(monkeypatch)
    fake = _RunDatabase(_single_case(), {"ep-1": "col-a"},
                        {"col-a": {"baseUrl": "https://a.test", "token": "secret-a"}})
    monkeypatch.setattr(main, "database", fake)

    result = main._execute_test_case_data({"test_case_id": "case-1", "project_id": "project-1"}, {})

    assert sent[0]["url"] == "https://a.test/items"
    assert sent[0]["headers"] == {"Authorization": "Bearer secret-a"}
    assert sent[0]["params"] == {"env": "from-env"}
    assert result["request_headers"] == {"Authorization": "Bearer {{token}}"}
    stored = fake.saved[0]
    assert stored["request_headers"] == {"Authorization": "Bearer {{token}}"}
    assert stored["request_query_params"] == {"env": "{{env}}"}
    assert "secret-a" not in str(stored)


def test_flow_steps_each_use_their_own_collection(monkeypatch):
    """Each flow step is resolved against the collection of its own request."""
    sent = _capture_requests(monkeypatch)
    step = lambda order, endpoint: {  # noqa: E731 - small local builder
        "step_id": f"s{order}", "step_order": order, "endpoint_id": endpoint.get("id"),
        "endpoint": endpoint, "assertions": {"status": {"enabled": True, "expected_status": 200}},
        "variable_mappings": [],
    }
    case = {
        "id": "case-1", "name": "Flow", "type": "positive", "is_flow": True, "steps": [
            step(1, {"id": "ep-a", "method": "GET", "url": "{{baseUrl}}/one",
                     "headers": {"Authorization": "Bearer {{token}}"}}),
            step(2, {"id": "ep-b", "collection_id": "col-b", "method": "GET", "url": "{{baseUrl}}/two",
                     "headers": {"Authorization": "Bearer {{token}}"}}),
        ],
    }
    fake = _RunDatabase(case, {"ep-a": "col-a"}, {
        "col-a": {"baseUrl": "https://a.test", "token": "secret-a"},
        "col-b": {"baseUrl": "https://b.test", "token": "secret-b"},
    })
    monkeypatch.setattr(main, "database", fake)

    main._execute_test_case_data({"test_case_id": "case-1", "project_id": "project-1"}, {})

    assert [item["url"] for item in sent] == ["https://a.test/one", "https://b.test/two"]
    assert [item["headers"]["Authorization"] for item in sent] == ["Bearer secret-a", "Bearer secret-b"]
    stored_steps = fake.saved[0]["step_results"]
    assert [item["request_headers"]["Authorization"] for item in stored_steps] == ["Bearer {{token}}"] * 2
    assert "secret-" not in str(fake.saved[0])


def test_interpolated_row_headers_keep_disabled_flags():
    """Resolving variables must not turn ``enabled: False`` into a truthy string."""
    resolved = executor.interpolate_request(
        {"url": "{{h}}", "headers": [{"key": "X", "value": "{{h}}", "enabled": False}]}, {"h": "v"},
    )
    assert resolved["headers"] == [{"key": "X", "value": "v", "enabled": False}]
