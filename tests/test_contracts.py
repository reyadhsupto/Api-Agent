"""Tests for API contract normalization and schema-derived dependency paths."""

import json

from app.contracts import build_dependency_graph, parse_contract_document


def test_openapi_json_lists_every_operation_and_resolves_schema_references():
    """OpenAPI preview includes deprecated methods and extracts referenced request/response fields."""
    document = {
        "openapi": "3.1.0",
        "info": {"title": "Shop API"},
        "servers": [{"url": "https://api.example.test/v1"}],
        "paths": {
            "/carts": {
                "post": {
                    "operationId": "createCart", "summary": "Create cart",
                    "responses": {"201": {"$ref": "#/components/responses/CartCreated"}},
                },
                "get": {"deprecated": True, "responses": {"200": {"description": "old"}}},
            },
            "/checkout/{cartId}": {
                "post": {
                    "parameters": [{"name": "cartId", "in": "path", "required": True}],
                    "requestBody": {"content": {"application/json": {"schema": {"$ref": "#/components/schemas/Checkout"}}}},
                    "responses": {"200": {"description": "ok"}},
                }
            },
        },
        "components": {
            "responses": {"CartCreated": {"description": "created", "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Cart"}}}}},
            "schemas": {
                "Cart": {"type": "object", "properties": {"cart_id": {"type": "string"}}},
                "Checkout": {"type": "object", "properties": {"payment": {"type": "string"}}},
            },
        },
    }

    preview = parse_contract_document(json.dumps(document), source_id="shop")

    assert len(preview["endpoints"]) == 3
    deprecated = next(item for item in preview["endpoints"] if item["method"] == "GET")
    assert deprecated["deprecated"] is True
    create = next(item for item in preview["endpoints"] if item["name"] == "Create cart")
    checkout = next(item for item in preview["endpoints"] if item["method"] == "POST" and "checkout" in item["url"])
    assert create["contract"]["response_fields"][0]["json_path"] == "$.cart_id"
    assert checkout["contract"]["request_fields"] == [
        {"name": "cartId", "path": "cartId", "target": "request.path.cartId", "in": "path"},
        {"name": "payment", "path": "payment", "target": "request.body.payment", "in": "body"},
    ]
    assert preview["dependencies"][0]["evidence"][0]["request_field"] == "request.path.cartId"


def test_openapi_yaml_requires_a_base_url_when_server_is_missing():
    """YAML paths remain listed and request base URL entry when server data is absent."""
    content = "openapi: 3.0.3\ninfo:\n  title: Catalog\npaths:\n  /items:\n    get:\n      responses:\n        '200': {description: ok}\n"
    preview = parse_contract_document(content, format_hint="openapi", source_id="catalog")

    assert preview["base_url_required"] is True
    assert preview["endpoints"][0]["url"] == "/items"
    assert preview["endpoints"][0]["_base_url_required"] is True


def test_missing_pyyaml_does_not_block_json_contracts(monkeypatch):
    """JSON imports remain usable while YAML input explains its missing dependency."""
    import app.contracts as contracts

    monkeypatch.setattr(contracts, "yaml", None)
    json_preview = parse_contract_document(json.dumps({
        "openapi": "3.0.3", "info": {"title": "JSON"},
        "paths": {"/health": {"get": {"responses": {"200": {"description": "ok"}}}}},
    }))

    assert len(json_preview["endpoints"]) == 1
    try:
        parse_contract_document("openapi: 3.0.3\npaths: {}\n")
    except ValueError as exc:
        assert "requires PyYAML" in str(exc)
    else:
        raise AssertionError("Expected a clear error for YAML without PyYAML")


def test_openapi_resolves_path_item_and_request_body_references():
    """Reusable path items and request bodies still produce complete endpoint previews."""
    document = {
        "openapi": "3.0.3", "info": {"title": "Reusable"},
        "servers": [{"url": "https://api.example.test"}],
        "paths": {"/orders": {"$ref": "#/components/pathItems/CreateOrder"}},
        "components": {
            "pathItems": {"CreateOrder": {
                "post": {
                    "requestBody": {"$ref": "#/components/requestBodies/Order"},
                    "responses": {"201": {"description": "created"}},
                },
            }},
            "requestBodies": {"Order": {"content": {"application/json": {
                "schema": {"type": "object", "properties": {"customer_id": {"type": "string"}}},
            }}}},
        },
    }

    preview = parse_contract_document(json.dumps(document), source_id="reusable")

    assert len(preview["endpoints"]) == 1
    assert preview["endpoints"][0]["url"] == "https://api.example.test/orders"
    assert preview["endpoints"][0]["contract"]["request_fields"][0]["name"] == "customer_id"


def test_swagger_2_converts_host_base_path_and_body_schema():
    """Swagger 2 host/schemes/basePath and definitions become executable request details."""
    document = {
        "swagger": "2.0", "info": {"title": "Legacy"}, "host": "legacy.example.test",
        "schemes": ["https"], "basePath": "/api", "definitions": {
            "Payload": {"type": "object", "properties": {"cart_id": {"type": "string", "default": "c-1"}}},
        },
        "paths": {"/orders": {"post": {
            "parameters": [{"name": "body", "in": "body", "schema": {"$ref": "#/definitions/Payload"}}],
            "responses": {"201": {"description": "created"}},
        }}},
    }
    preview = parse_contract_document(json.dumps(document), source_id="legacy")
    endpoint = preview["endpoints"][0]

    assert endpoint["url"] == "https://legacy.example.test/api/orders"
    assert endpoint["body"] == {"cart_id": "c-1"}
    assert endpoint["contract"]["request_fields"][0]["target"] == "request.body.cart_id"


def test_postman_nested_requests_preserve_disabled_headers_and_query_rows():
    """Nested Postman requests keep their folder, placeholders and disabled row state."""
    document = {
        "info": {"name": "Commerce", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
        "variable": [{"key": "baseUrl", "value": "https://api.example.test"}],
        "item": [{"name": "Cart", "item": [{"name": "Create", "request": {
            "method": "POST", "url": {"raw": "{{baseUrl}}/carts?verbose=true", "query": [
                {"key": "verbose", "value": "true", "disabled": True},
            ]},
            "header": [{"key": "X-Disabled", "value": "x", "disabled": True}],
            "body": {"mode": "raw", "raw": "{\"item\":1}"},
        }}]}],
    }
    preview = parse_contract_document(json.dumps(document), source_id="postman")
    endpoint = preview["endpoints"][0]

    assert endpoint["name"] == "Create"
    assert endpoint["folder_path"] == "Cart"
    assert endpoint["url"] == "{{baseUrl}}/carts"
    assert endpoint["_base_url_required"] is False
    assert preview["folders"] == ["Cart"]
    assert preview["variables"] == [{"key": "baseUrl", "value": "https://api.example.test", "enabled": True}]
    assert endpoint["headers"][0]["enabled"] is False
    assert endpoint["query_params"][0]["enabled"] is False
    assert endpoint["body"] == {"item": 1}


def _postman(items, **extra):
    """Wrap Postman items in a v2.1 collection document string."""
    return json.dumps({
        "info": {"name": "Shop", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
        "item": items, **extra,
    })


def _postman_request(name, url="{{baseUrl}}/items", **request):
    """Return one Postman request item."""
    return {"name": name, "request": {"method": "GET", "url": {"raw": url}, **request}}


def test_postman_deep_folders_become_one_level_path_names_in_document_order():
    """Nested folders join with " / " and root requests have no folder."""
    preview = parse_contract_document(_postman([
        _postman_request("Health"),
        {"name": "Payments", "item": [
            _postman_request("List payments"),
            {"name": "Refunds", "item": [_postman_request("Full refund")]},
        ]},
    ], variable=[{"key": "baseUrl", "value": "https://api.test"}]), source_id="pm")

    assert [(item["name"], item["folder_path"]) for item in preview["endpoints"]] == [
        ("Health", ""), ("List payments", "Payments"), ("Full refund", "Payments / Refunds"),
    ]
    assert preview["folders"] == ["Payments", "Payments / Refunds"]


def test_postman_auth_prefers_request_then_folder_then_inherit():
    """Request auth wins, folder auth is copied down, and collection auth is returned separately."""
    preview = parse_contract_document(_postman([
        {"name": "Admin", "auth": {"type": "basic", "basic": [
            {"key": "username", "value": "{{user}}"}, {"key": "password", "value": "{{pass}}"},
        ]}, "item": [
            _postman_request("Folder auth"),
            _postman_request("Own auth", auth={"type": "apikey", "apikey": [
                {"key": "key", "value": "X-Key"}, {"key": "value", "value": "{{apiKey}}"}, {"key": "in", "value": "header"},
            ]}),
            _postman_request("Open", auth={"type": "noauth"}),
        ]},
        _postman_request("Root"),
    ], auth={"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}"}]},
        variable=[{"key": "baseUrl", "value": "https://api.test"}]), source_id="pm")
    auth = {item["name"]: item["auth"] for item in preview["endpoints"]}

    assert preview["collection_auth"] == {"mode": "bearer", "token": "{{token}}"}
    assert auth["Folder auth"] == {"mode": "basic", "username": "{{user}}", "password": "{{pass}}"}
    assert auth["Own auth"] == {"mode": "apiKey", "apiKeyHeader": "X-Key", "apiKey": "{{apiKey}}"}
    assert auth["Open"] == {"mode": "none"}
    assert auth["Root"] == {"mode": "inherit"}
    assert preview["warnings"] == []


def test_postman_unsupported_auth_inherits_and_warns():
    """Query-string API keys and OAuth2 fall back to inherit with a warning each."""
    preview = parse_contract_document(_postman([
        _postman_request("Query key", auth={"type": "apikey", "apikey": [{"key": "in", "value": "query"}]}),
    ], auth={"type": "oauth2", "oauth2": []},
        variable=[{"key": "baseUrl", "value": "https://api.test"}]), source_id="pm")

    assert preview["collection_auth"] is None
    assert preview["endpoints"][0]["auth"] == {"mode": "inherit"}
    assert len(preview["warnings"]) == 2
    assert any("query string" in text for text in preview["warnings"])
    assert any("oauth2" in text for text in preview["warnings"])


def test_postman_unset_host_variable_requires_a_value_and_override_fills_it():
    """An empty host variable is reported; a review base URL becomes its value."""
    document = _postman([_postman_request("List")], variable=[{"key": "baseUrl", "value": ""}])
    missing = parse_contract_document(document, source_id="pm")

    assert missing["endpoints"][0]["_base_url_required"] is True
    assert missing["missing_variables"] == ["baseUrl"]

    filled = parse_contract_document(document, source_id="pm", base_url="https://api.test")
    assert filled["endpoints"][0]["url"] == "{{baseUrl}}/items"
    assert filled["endpoints"][0]["_base_url_required"] is False
    assert filled["variables"] == [{"key": "baseUrl", "value": "https://api.test", "enabled": True}]


def test_postman_relative_url_without_placeholder_still_gets_the_base_url():
    """A plain relative path is joined to the review base URL as before."""
    preview = parse_contract_document(
        _postman([_postman_request("List", url="/items")]), source_id="pm", base_url="https://api.test/v1",
    )
    assert preview["endpoints"][0]["url"] == "https://api.test/v1/items"


def test_non_postman_previews_return_empty_import_extras():
    """OpenAPI previews carry the same keys so the review dialog can rely on them."""
    preview = parse_contract_document(json.dumps({
        "openapi": "3.0.0", "info": {"title": "A"}, "servers": [{"url": "https://api.test"}],
        "paths": {"/a": {"get": {"responses": {"200": {"description": "ok"}}}}},
    }), source_id="oa")
    assert preview["variables"] == [] and preview["folders"] == [] and preview["warnings"] == []
    assert preview["collection_auth"] is None


def _graph_endpoint(endpoint_id, method, path, request_fields, response_fields):
    """Create a small contract-backed endpoint used by dependency graph tests."""
    return {
        "id": endpoint_id, "method": method, "url": path, "name": endpoint_id,
        "contract": {"source_id": "graph", "request_fields": request_fields, "response_fields": response_fields},
    }


def test_dependency_graph_ranks_longer_maximal_paths_and_ignores_generic_id():
    """Normalized field names link across steps while generic IDs do not create edges."""
    endpoints = [
        _graph_endpoint("cart", "POST", "/carts", [], [
            {"name": "cart_id", "json_path": "$.cart_id"}, {"name": "id", "json_path": "$.id"},
        ]),
        _graph_endpoint("checkout", "POST", "/checkout", [
            {"name": "cartId", "target": "request.path.cartId"},
        ], [{"name": "order_id", "json_path": "$.order_id"}]),
        _graph_endpoint("receipt", "GET", "/orders", [
            {"name": "order-id", "target": "request.body.order_id"},
        ], []),
        _graph_endpoint("generic", "GET", "/items", [{"name": "id", "target": "request.path.id"}], []),
    ]
    graph = build_dependency_graph(endpoints)

    assert [(item["from"], item["to"]) for item in graph["dependencies"]] == [
        ("cart", "checkout"), ("checkout", "receipt"),
    ]
    assert [item["endpoint_ids"] for item in graph["candidate_flows"]] == [["cart", "checkout", "receipt"]]
    assert graph["candidate_flows"][0]["dependency_count"] == 2


def test_cycle_edges_are_reported_but_not_used_for_executable_candidates():
    """Cycle evidence remains visible while cyclic edges do not become flow sequences."""
    endpoints = [
        _graph_endpoint("a", "POST", "/a", [{"name": "b_id", "target": "request.body.b_id"}], [{"name": "a_id", "json_path": "$.a_id"}]),
        _graph_endpoint("b", "POST", "/b", [{"name": "a_id", "target": "request.path.a_id"}], [{"name": "b_id", "json_path": "$.b_id"}]),
    ]
    graph = build_dependency_graph(endpoints)

    assert len(graph["dependencies"]) == 2
    assert all(edge["cyclic"] for edge in graph["dependencies"])
    assert graph["candidate_flows"] == []


def test_prose_extraction_uses_llm_proposal_evidence(monkeypatch):
    """Prose extraction normalizes endpoint proposals and preserves the excerpt for review."""
    from app import generator

    monkeypatch.setattr(generator, "_call_llm_with_fallback", lambda prompt: json.dumps([{
        "method": "GET", "path": "/users/{user_id}", "name": "Get user",
        "source_excerpt": "GET /users/{user_id}", "confidence": 0.9,
    }]))
    preview = parse_contract_document(
        "The API exposes GET /users/{user_id} to retrieve a user.",
        format_hint="text", base_url="https://api.example.test", source_id="docs",
    )

    assert len(preview["endpoints"]) == 1
    assert preview["endpoints"][0]["url"] == "https://api.example.test/users/{user_id}"
    assert preview["endpoints"][0]["source_excerpt"] == "GET /users/{user_id}"


def _prose_preview(monkeypatch, proposals, base_url=""):
    """Preview prose docs with a stubbed extraction model returning ``proposals``."""
    from app import generator

    monkeypatch.setattr(generator, "_call_llm_with_fallback", lambda prompt: json.dumps(proposals))
    return parse_contract_document("docs", format_hint="text", base_url=base_url, source_id="docs")


def test_prose_form_bodies_become_field_rows(monkeypatch):
    """Form-encoded and multipart bodies are detected and saved as editable fields."""
    preview = _prose_preview(monkeypatch, [
        {"method": "POST", "base_url": "https://api.test/v1", "path": "/token",
         "headers": {"Content-Type": "application/x-www-form-urlencoded; charset=utf-8", "X-Trace": "1"},
         "body": {"grant_type": "password", "scope": ["read"]}},
        {"method": "POST", "base_url": "https://api.test/v1", "path": "/files", "body_type": "multipart/form-data",
         "body_fields": [{"key": "file", "value": "a.pdf", "kind": "file"}, {"key": "title", "value": "Q3"}]},
    ])
    token, upload = preview["endpoints"]

    assert token["body_type"] == "urlencoded" and token["body"] is None
    assert [(row["key"], row["value"], row["kind"]) for row in token["body_fields"]] == [
        ("grant_type", "password", "text"), ("scope", '["read"]', "text"),
    ]
    assert token["headers"] == {"X-Trace": "1"}
    assert upload["body_type"] == "multipart"
    assert [(row["key"], row["value"], row["kind"]) for row in upload["body_fields"]] == [
        ("file", "", "file"), ("title", "Q3", "text"),
    ]
    assert upload["include_body"] is True


def test_prose_json_text_and_xml_bodies(monkeypatch):
    """JSON strings are parsed; XML and text bodies stay strings."""
    preview = _prose_preview(monkeypatch, [
        {"method": "POST", "path": "/a", "body_type": "json", "body": '{"n": 1}'},
        {"method": "POST", "path": "/b", "body_type": "xml", "body": "<order/>"},
        {"method": "POST", "path": "/c", "body_type": "text", "body": {"note": "x"}},
        {"method": "GET", "path": "/d", "body_type": None, "body": None},
    ], base_url="https://api.test")
    types = [(item["body_type"], item["body"]) for item in preview["endpoints"]]

    assert types[0] == ("json", {"n": 1})
    assert types[1] == ("xml", "<order/>")
    assert types[2][0] == "text" and json.loads(types[2][1]) == {"note": "x"}
    assert types[3] == ("json", None) and preview["endpoints"][3]["include_body"] is False


def test_prose_urls_keep_their_path_so_the_base_can_be_swapped(monkeypatch):
    """Full URLs split at the documented base; a supplied base replaces it."""
    proposals = [
        {"method": "GET", "base_url": "https://api.test/v1", "path": "https://api.test/v1/orders"},
        {"method": "GET", "path": "https://other.test/health"},
    ]
    preview = _prose_preview(monkeypatch, proposals)
    orders, health = preview["endpoints"]

    assert orders["url"] == "https://api.test/v1/orders"
    assert orders["contract"]["path"] == "/orders" and orders["contract"]["base_url"] == "https://api.test/v1"
    assert health["contract"]["path"] == "/health" and health["contract"]["base_url"] == "https://other.test"
    assert preview["base_url_variable"] is None
    assert preview["base_url"] in {"https://api.test/v1", "https://other.test"}

    staged = _prose_preview(monkeypatch, proposals, base_url="https://staging.test/v2/")
    assert [item["url"] for item in staged["endpoints"]] == [
        "https://staging.test/v2/orders", "https://staging.test/v2/health",
    ]
    assert staged["base_url"] == "https://staging.test/v2"


def test_preview_reports_the_base_url_and_its_postman_variable():
    """OpenAPI previews name their server base; Postman previews name the host variable."""
    openapi = parse_contract_document(json.dumps({
        "openapi": "3.0.0", "info": {"title": "A"}, "servers": [{"url": "https://api.test/v1"}],
        "paths": {"/a": {"get": {"responses": {"200": {"description": "ok"}}}}},
    }), source_id="oa")
    assert openapi["base_url"] == "https://api.test/v1" and openapi["base_url_variable"] is None
    assert openapi["endpoints"][0]["contract"]["path"] == "/a"

    postman = parse_contract_document(_postman(
        [_postman_request("List")], variable=[{"key": "baseUrl", "value": "https://api.test"}],
    ), source_id="pm")
    assert postman["base_url"] == "https://api.test" and postman["base_url_variable"] == "baseUrl"
