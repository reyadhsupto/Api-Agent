"""Regression tests for PostgreSQL project persistence and API integration."""

import os
import uuid

import pytest
from fastapi import HTTPException
from app import main
from app.schemas import TestCaseGenerateRequest as GenerateRequest
from app.storage import Database, _execute


@pytest.fixture
def database():
    """Use an explicitly configured test database and clean created projects."""
    dsn = (
        os.getenv("API_AGENT_TEST_DATABASE_URL")
        or os.getenv("DATABASE_URL")
        or main.database.dsn
    )
    db = Database(dsn)
    before_ids = {project["id"] for project in db.list_projects()}
    yield db
    for project in db.list_projects():
        if project["id"] not in before_ids and not project.get("is_default"):
            db.delete_project(project["id"])


def test_postgres_data_survives_reopen_and_project_delete_cascades(database):
    """Projects, endpoints, cases, executions, and active selection persist."""
    project = database.create_project(f"Sample {uuid.uuid4()}", "Persistent project")
    project_id = project["id"]
    endpoint = database.add_endpoint(
        project_id,
        {"id": "endpoint-1", "method": "GET", "url": "https://example.test"},
    )
    testcase = {
        "id": "flow-1",
        "is_flow": True,
        "steps": [{"step_order": 1, "endpoint": endpoint, "assertions": {"status": []}}],
    }
    database.save_test_cases(project_id, [testcase])
    database.append_execution(project_id, "flow-1", {"test_case_id": "flow-1", "status": "passed"})
    database.set_current_project(project_id)

    reopened = Database(database.dsn)
    restored = reopened.get_project(project_id)
    assert restored["name"].startswith("Sample ")
    assert restored["endpoints"][0]["url"] == "https://example.test"
    assert restored["test_cases"][0]["steps"][0]["assertions"] == {"status": []}
    assert restored["executions"][0]["status"] == "passed"
    assert reopened.current_project_id() == project_id

    assert reopened.delete_project(project_id)
    assert reopened.get_project(project_id) is None
    assert reopened.current_project_id() != project_id
    assert any(item["is_default"] for item in reopened.list_projects())


def test_database_upserts_endpoint_and_test_case_instead_of_duplicating(database):
    """Repeated project saves update records by ID and preserve collection counts."""
    project_id = database.create_project("Upsert") ["id"]

    database.replace_endpoints(project_id, [{"id": "ep-1", "url": "/old"}])
    database.replace_endpoints(project_id, [{"id": "ep-1", "url": "/new"}])
    testcase = {"id": "tc-1", "name": "Before"}
    database.save_test_cases(project_id, [testcase])
    database.save_test_cases(project_id, [{"id": "tc-1", "name": "After"}])

    project = database.get_project(project_id)
    assert len(project["endpoints"]) == 1
    assert project["endpoints"][0]["url"] == "/new"
    assert len(project["test_cases"]) == 1
    assert project["test_cases"][0]["name"] == "After"


def test_successful_follow_up_archives_cases_and_moves_references_atomically(database):
    """Refined cases replace their sources in suites, plans and requirements; the source action is marked."""
    project_id = database.create_project(f"Refinement {uuid.uuid4()}")["id"]
    source_id, dropped_id, kept_id = (f"{name}-{uuid.uuid4()}" for name in ("source", "dropped", "kept"))
    refined_id = f"refined-{uuid.uuid4()}"
    database.save_test_cases(project_id, [
        {"id": source_id, "name": "Old scenario"}, {"id": dropped_id, "name": "Dropped"},
        {"id": kept_id, "name": "Unrelated"},
    ])
    database.append_execution(project_id, source_id, {"status": "passed"})
    run = database.save_test_run(project_id, "Regression", [source_id, kept_id, dropped_id])
    database.save_workspace_record(project_id, "test-plans", {"id": "plan-1", "name": "Plan",
                                                              "case_ids": [dropped_id, source_id]})
    database.save_workspace_record(project_id, "requirements", {"id": "req-1", "title": "Req",
                                                                "case_ids": [source_id]})
    origin = database.record_generation_activity(project_id, {
        "mode": "General", "status": "succeeded", "generated_case_ids": [source_id, dropped_id]})

    activity = database.save_follow_up_generation(
        project_id,
        [{"id": refined_id, "source_case_id": source_id, "name": "Updated scenario"}],
        {"mode": "General", "status": "succeeded", "generated_case_ids": [refined_id],
         "supersedes_activity_id": origin["id"], "archived_case_ids": [source_id, dropped_id]},
        [source_id, dropped_id],
    )

    project = database.get_project(project_id)
    cases = {item["id"]: item for item in project["test_cases"]}
    assert cases[source_id]["superseded_by_activity_id"] == activity["id"]
    assert cases[refined_id]["source_case_id"] == source_id
    assert database.list_test_case_executions(project_id, source_id, 10)[0]["status"] == "passed"
    saved_run = next(item for item in project["test_runs"] if item["id"] == run["id"])
    assert saved_run["case_ids"] == [refined_id, kept_id]
    plan = database.get_workspace_record(project_id, "test-plans", "plan-1")
    assert plan["case_ids"] == [refined_id]
    assert database.get_workspace_record(project_id, "requirements", "req-1")["case_ids"] == [refined_id]
    assert database.get_generation_activity(project_id, origin["id"])["superseded_by_activity_id"] == activity["id"]
    assert database.get_generation_activity(project_id, activity["id"])["archived_case_ids"] == [source_id, dropped_id]


def test_case_reference_repair_fixes_data_left_by_older_versions(database):
    """The startup repair marks refined actions, follows refinements and drops deleted cases once."""
    project_id = database.create_project(f"Repair {uuid.uuid4()}")["id"]
    old_id, new_id, live_id = (f"{name}-{uuid.uuid4()}" for name in ("old", "new", "live"))
    origin = database.record_generation_activity(project_id, {
        "mode": "Single", "status": "succeeded", "generated_case_ids": [old_id]})
    follow = database.record_generation_activity(project_id, {
        "mode": "Single", "status": "succeeded", "generated_case_ids": [new_id],
        "supersedes_activity_id": origin["id"]})
    database.save_test_cases(project_id, [
        {"id": old_id, "superseded_by_activity_id": follow["id"]},
        {"id": new_id, "source_case_id": old_id}, {"id": live_id},
    ])
    run = database.save_test_run(project_id, "Old suite", [old_id, live_id])
    database.save_workspace_record(project_id, "test-plans", {"id": "plan-r", "name": "Plan",
                                                              "case_ids": ["deleted-case", old_id]})
    with database.session() as connection:
        _execute(connection, "DELETE FROM app_state WHERE key=?", ("repair:case_references:v1",))

    counts = database.repair_case_references()

    assert counts["actions"] >= 1 and counts["suites"] >= 1 and counts["plans"] >= 1
    suite = next(item for item in database.list_test_runs(project_id) if item["id"] == run["id"])
    assert suite["case_ids"] == [new_id, live_id]
    assert database.get_workspace_record(project_id, "test-plans", "plan-r")["case_ids"] == [new_id]
    assert database.get_generation_activity(project_id, origin["id"])["superseded_by_activity_id"] == follow["id"]
    assert database.repair_case_references() == {"actions": 0, "suites": 0, "plans": 0, "requirements": 0}


def test_plain_case_delete_trims_references_but_keeps_revisions(database):
    """With drop_empty_revisions off, a revision left without cases keeps its record."""
    project_id = database.create_project(f"Keep revision {uuid.uuid4()}")["id"]
    case_id = f"case-{uuid.uuid4()}"
    revision = database.save_test_case_revision(
        project_id, {"id": f"rev-{uuid.uuid4()}", "label": "R1", "source_activity_id": "act-r1"}, [{"id": case_id, "name": "Only case"}])
    run = database.save_test_run(project_id, "Suite", [case_id])

    result = database.cascade_delete_cases(project_id, [case_id], case_names={case_id: "Only case"},
                                           drop_empty_revisions=False)

    assert result["cases"] == 1 and result["revisions_deleted"] == 0
    assert next(item for item in database.list_test_runs(project_id) if item["id"] == run["id"])["case_ids"] == []
    revisions = {item["id"]: item for item in database.get_project(project_id)["test_case_revisions"]}
    assert revisions[revision["id"]]["case_ids"] == []


def test_legacy_endpoint_migration_is_repeatable_and_preserves_payload(database):
    """Legacy endpoint rows are assigned once without changing IDs, flags, or order."""
    project_id = database.create_project("Legacy migration") ["id"]
    legacy = {
        "id": "legacy-request-1", "name": "Existing", "method": "POST",
        "url": "https://example.test", "include": False, "headers": {"X-Key": "v"},
        "order": 7,
    }
    with database.session() as connection:
        connection.execute(
            "INSERT INTO endpoints(id,project_id,collection_id,ordinal,payload_json) VALUES(%s,%s,NULL,%s,%s)",
            (legacy["id"], project_id, 7, database._encode(legacy)),
        )

    database.migrate_legacy_endpoints()
    database.migrate_legacy_endpoints()
    project = database.get_project(project_id)

    assert len(project["collections"]) == 1
    assert project["collections"][0]["name"] == "Imported Endpoints"
    migrated = project["endpoints"][0]
    assert migrated["id"] == legacy["id"]
    assert migrated["include_for_generation"] is False
    assert migrated["headers"] == legacy["headers"]
    assert migrated["order"] == 7


def test_collection_request_crud_and_project_cascade(database):
    """Saved requests remain ordered in collections and cascade with their project."""
    project_id = database.create_project("Collection CRUD") ["id"]
    collection = database.create_collection(project_id, "Auth")
    saved = database.save_request(project_id, collection["id"], {
        "name": "Login", "method": "POST", "url": "/login",
        "include_for_generation": True,
        "assertions": {
            "status": [{"id": "status-1", "enabled": True, "expected_status": 201}],
            "response_schema": [{"id": "schema-1", "enabled": False, "schema": '{"type":"object"}'}],
        },
    })

    assert saved["id"]
    assert saved["assertions"]["status"][0]["expected_status"] == 201
    assert database.update_request(project_id, saved["id"], {"name": "Create session"})["name"] == "Create session"
    assert database.get_collection(project_id, collection["id"])["requests"][0]["id"] == saved["id"]
    assert database.delete_project(project_id)
    assert database.get_collection(project_id, collection["id"]) is None


def test_generation_order_persists_independently_of_collection_order(database):
    """Project flow order survives reopen and remains separate from collection order."""
    project_id = database.create_project("Generation order") ["id"]
    first_collection = database.create_collection(project_id, "First")
    second_collection = database.create_collection(project_id, "Second")
    first = database.save_request(project_id, first_collection["id"], {
        "name": "First request", "url": "/first", "include_for_generation": True,
    })
    second = database.save_request(project_id, second_collection["id"], {
        "name": "Second request", "url": "/second", "include_for_generation": True,
    })

    assert database.set_generation_order(project_id, [second["id"], first["id"]]) == [second["id"], first["id"]]
    reopened = Database(database.dsn).get_project(project_id)

    assert [item["id"] for item in reopened["endpoints"]] == [first["id"], second["id"]]
    assert reopened["generation_order_ids"] == [second["id"], first["id"]]


def test_generation_order_api_validates_project_owned_unique_ids(database, monkeypatch):
    """Generation-order route accepts valid requests and rejects invalid IDs."""
    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project("Generation order route") ["id"]
    request = database.add_endpoint(project_id, {
        "id": "order-route-request", "include_for_generation": True,
    })

    assert main.update_project_generation_order(project_id, {"request_ids": [request["id"]]}) == {
        "generation_order_ids": [request["id"]]
    }
    with pytest.raises(HTTPException) as duplicate_error:
        main.update_project_generation_order(project_id, {"request_ids": [request["id"], request["id"]]})
    assert duplicate_error.value.status_code == 422
    with pytest.raises(HTTPException) as unknown_error:
        main.update_project_generation_order(project_id, {"request_ids": ["missing"]})
    assert unknown_error.value.status_code == 422
    with pytest.raises(HTTPException) as missing_project_error:
        main.update_project_generation_order("missing-project", {"request_ids": []})
    assert missing_project_error.value.status_code == 404


def test_named_test_runs_upsert_unique_names_and_validate_project_cases(database):
    """Named runs preserve ordered IDs, update by ID, and stay project-scoped."""
    project_id = database.create_project("Named runs") ["id"]
    other_project_id = database.create_project("Other named runs") ["id"]
    database.save_test_cases(project_id, [
        {"id": "run-case-a", "name": "A"},
        {"id": "run-case-b", "name": "B"},
    ])
    database.save_test_cases(other_project_id, [{"id": "foreign-case", "name": "Foreign"}])

    created = database.save_test_run(project_id, "Smoke", ["run-case-b", "run-case-a"])
    updated = database.save_test_run(
        project_id, "Smoke updated", ["run-case-a"], created["id"],
    )

    assert updated["id"] == created["id"]
    assert updated["case_ids"] == ["run-case-a"]
    assert database.get_project(project_id)["test_runs"][0]["name"] == "Smoke updated"
    cleared = database.save_test_run(project_id, "Smoke updated", [], created["id"])
    assert cleared["case_ids"] == []
    with pytest.raises(FileExistsError):
        database.save_test_run(project_id, "SMOKE UPDATED", ["run-case-b"])
    with pytest.raises(ValueError, match="belong to the selected project"):
        database.save_test_run(project_id, "Foreign", ["foreign-case"])
    assert database.list_test_runs(other_project_id) == []
    assert database.delete_test_run(project_id, created["id"])
    assert database.list_test_runs(project_id) == []


def test_named_test_run_routes_return_project_scoped_crud(database, monkeypatch):
    """Run routes create, update, list, reject duplicate names, and delete."""
    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project("Named run routes") ["id"]
    database.save_test_cases(project_id, [{"id": "route-run-case", "name": "Case"}])

    created = main.create_project_test_run(project_id, {
        "name": "Quick check", "case_ids": ["route-run-case"],
    })
    updated = main.update_project_test_run(project_id, created["id"], {
        "name": "Quick check v2", "case_ids": ["route-run-case"],
    })

    assert main.list_project_test_runs(project_id)[0]["id"] == created["id"]
    assert updated["name"] == "Quick check v2"
    with pytest.raises(HTTPException) as duplicate_error:
        main.create_project_test_run(project_id, {
            "name": "quick CHECK V2", "case_ids": ["route-run-case"],
        })
    assert duplicate_error.value.status_code == 409
    with pytest.raises(HTTPException) as invalid_case_error:
        main.create_project_test_run(project_id, {
            "name": "Invalid", "case_ids": ["missing-case"],
        })
    assert invalid_case_error.value.status_code == 422
    assert main.delete_project_test_run(project_id, created["id"]) == {"message": "Test run deleted"}


def test_generated_cases_are_persisted_to_selected_project(database, monkeypatch):
    """The existing generation API stores results and avoids generated ID collisions."""
    project = database.create_project("Generated")
    monkeypatch.setattr(main, "database", database)
    monkeypatch.setattr(
        main,
        "generate_test_cases",
        lambda **kwargs: [{
            "id": "tc_1",
            "type": "positive",
            "name": "Generated case",
            "request": {"method": "GET", "url": "https://example.test"},
        }],
    )
    request = GenerateRequest(
        parsed_curl={"method": "GET", "url": "https://example.test"},
        project_id=project["id"],
    )

    first = main.generate_test_cases_endpoint(request)
    second = main.generate_test_cases_endpoint(request)
    saved = database.get_project(project["id"])["test_cases"]

    assert len(first) == len(second) == 1
    assert first[0]["id"] != second[0]["id"]
    assert len(saved) == 2


def test_generated_cases_keep_source_endpoint_group_metadata(database, monkeypatch):
    """Generation validates and persists its originating endpoint label and ID."""
    project = database.create_project("Endpoint grouping")
    monkeypatch.setattr(main, "database", database)
    database.add_endpoint(project["id"], {
        "id": "source-request", "name": "", "method": "GET",
        "url": "https://example.test/items",
    })
    monkeypatch.setattr(main, "generate_test_cases", lambda **kwargs: [{
        "type": "positive", "name": "Returns items",
        "request": {"method": "GET", "url": "https://example.test/items"},
    }])

    generated = main.generate_test_cases_endpoint(GenerateRequest(
        parsed_curl={"method": "GET", "url": "https://example.test/items"},
        project_id=project["id"], source_endpoint_id="source-request",
    ))

    assert generated[0]["source_endpoint_id"] == "source-request"
    assert generated[0]["source_endpoint_name"] == "https://example.test/items"
    assert database.get_project(project["id"])["test_cases"][0]["source_endpoint_id"] == "source-request"


def test_project_and_execution_routes_read_and_write_postgres(database, monkeypatch):
    """API CRUD operations and execution history use the PostgreSQL repository."""
    monkeypatch.setattr(main, "database", database)

    project = main.create_project({"name": "Route Project", "description": "CRUD"})
    project_id = project["id"]
    endpoint = main.add_endpoint(
        project_id,
        {"id": "route-ep", "method": "GET", "url": "https://example.test"},
    )
    assert endpoint["id"] == "route-ep"
    assert main.update_endpoint(project_id, "route-ep", {"url": "https://updated.test"})["url"] == "https://updated.test"
    assert main.replace_endpoints(project_id, {"endpoints": [endpoint]})["message"] == "Saved 1 endpoint(s)"

    testcase = {"id": "route-tc", "name": "Before", "request": {"url": "https://updated.test"}}
    main.save_test_cases(project_id, {"test_cases": [testcase]})
    main.update_test_case(project_id, "route-tc", {"name": "After"})
    assert main.get_test_cases(project_id)[0]["name"] == "After"

    monkeypatch.setattr(
        main,
        "execute_test_case",
        lambda testcase, assertions=None: {
            "test_case_id": testcase["id"],
            "status": "passed",
        },
    )
    result = main.execute_test_case_endpoint({"test_case_id": "route-tc", "project_id": project_id})
    assert result["status"] == "passed"
    assert main.get_project(project_id)["executions"][0]["test_case_id"] == "route-tc"

    main.delete_test_case(project_id, "route-tc")
    main.delete_endpoint(project_id, "route-ep")
    assert main.get_test_cases(project_id) == []
    assert database.get_project(project_id)["endpoints"] == []
    assert main.list_projects()[0]["name"] == "Default Project"


def test_editing_saved_flow_keeps_old_execution_history(database, monkeypatch):
    """Flow edits update the same case row while retaining earlier execution results."""
    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project("Editable flow") ["id"]
    original = {
        "id": "editable-flow", "is_flow": True, "name": "Before",
        "steps": [{
            "step_order": 1,
            "endpoint": {"method": "GET", "url": "https://example.test/old"},
            "variable_mappings": [],
        }],
    }
    database.save_test_cases(project_id, [original])
    database.append_execution(project_id, "editable-flow", {"status": "passed"})
    updated = {
        **original,
        "name": "After",
        "steps": [
            original["steps"][0],
            {
                "step_order": 2,
                "endpoint_id": "saved-request",
                "endpoint": {"method": "POST", "url": "https://example.test/new"},
                "variable_mappings": [{
                    "from": "1:$.token", "to": "headers.Authorization",
                    "transform": "Bearer {value}",
                }],
            },
        ],
    }

    response = main.update_test_case(project_id, "editable-flow", updated)
    project = database.get_project(project_id)

    assert response["id"] == "editable-flow"
    assert len(project["test_cases"]) == 1
    assert len(project["test_cases"][0]["steps"]) == 2
    assert project["test_cases"][0]["steps"][1]["variable_mappings"][0]["to"] == "headers.Authorization"
    assert len(project["executions"]) == 1
    assert project["executions"][0]["status"] == "passed"


def test_execution_persists_unsaved_configuration_snapshot(database, monkeypatch):
    """Runs of unsaved edits persist their exact case snapshot without saving the case."""
    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project("Unsaved execution") ["id"]
    database.save_test_cases(project_id, [{
        "id": "unsaved-edit", "request": {"method": "GET", "url": "https://example.test/old"},
    }])
    captured = {}

    def fake_execute(test_case, assertions=None):
        captured.update(test_case)
        return {"test_case_id": test_case["id"], "status": "passed"}

    monkeypatch.setattr(main, "execute_test_case", fake_execute)
    main.execute_test_case_endpoint({
        "test_case_id": "unsaved-edit",
        "project_id": project_id,
        "test_case": {
            "id": "unsaved-edit",
            "request": {"method": "POST", "url": "https://example.test/edited", "query_params": {"q": "yes"}},
        },
    })

    project = database.get_project(project_id)
    assert captured["request"]["method"] == "POST"
    assert project["test_cases"][0]["request"]["url"] == "https://example.test/old"
    assert project["executions"][0]["test_case_snapshot"]["request"]["url"] == "https://example.test/edited"
    assert database.list_test_case_executions(project_id, "unsaved-edit")[0]["status"] == "passed"


def test_release_revision_keeps_baseline_and_links_new_case_ids(database, monkeypatch):
    """A revision stores a separate complete suite with source linkage and membership."""
    monkeypatch.setattr(main, "database", database)
    project = database.create_project("Release revisions")
    project_id = project["id"]
    endpoint = database.add_endpoint(project_id, {
        "id": "release-ep", "method": "GET", "url": "https://example.test/v2",
    })
    baseline = {
        "id": "baseline-case", "name": "Old case", "request": {"method": "GET", "url": "https://example.test/v1"},
    }
    database.save_test_cases(project_id, [baseline])
    source = database.record_generation_activity(project_id, {
        "business_requirements": "Previous rules", "generated_case_ids": ["baseline-case"],
    })
    captured = {}

    def fake_revision(cases, endpoints, previous, notes, trace, prior_release_notes=""):
        captured.update({"previous": previous, "notes": notes, "endpoints": endpoints})
        return [
            {"id": "temp-1", "source_case_id": "baseline-case", "name": "Updated", "type": "positive",
             "request": {"method": "GET", "url": endpoint["url"]}},
            {"id": "temp-new", "source_case_id": None, "name": "Added", "type": "negative",
             "request": {"method": "GET", "url": endpoint["url"]}},
        ]

    monkeypatch.setattr(main, "generate_test_case_revision", fake_revision)
    response = main.create_test_case_revision(project_id, main.TestCaseRevisionRequest(
        source_activity_id=source["id"], baseline_case_ids=["baseline-case"],
        release_label="Release 2", release_notes="Changed endpoint behavior", endpoint_ids=["release-ep"],
    ))
    stored = database.get_project(project_id)
    old_case = next(item for item in stored["test_cases"] if item["id"] == "baseline-case")

    assert captured == {"previous": "Previous rules", "notes": "Changed endpoint behavior", "endpoints": [endpoint]}
    assert old_case == baseline
    assert response["revision"]["label"] == "Release 2"
    assert len(response["revision"]["case_ids"]) == 2
    revised_cases = [item for item in stored["test_cases"] if item.get("revision_id") == response["revision"]["id"]]
    assert len(revised_cases) == 2
    assert next(item for item in revised_cases if item.get("source_case_id"))["source_case_id"] == "baseline-case"


def test_test_case_update_rejects_invalid_mapping_target(database, monkeypatch):
    """Unsupported mapping destinations return an actionable API validation error."""
    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project("Invalid mapping") ["id"]
    testcase = {
        "id": "invalid-map", "is_flow": True,
        "steps": [
            {
                "step_order": 1,
                "endpoint": {"method": "POST", "url": "https://example.test/login"},
                "variable_mappings": [],
            },
            {
                "step_order": 2,
                "endpoint": {"method": "GET", "url": "https://example.test/profile"},
                "variable_mappings": [{"from": "$.token", "to": "unknown.target"}],
            },
        ],
    }
    database.save_test_cases(project_id, [testcase])

    with pytest.raises(HTTPException) as error:
        main.update_test_case(project_id, "invalid-map", testcase)
    assert "unsupported destination" in error.value.detail


def test_cascade_delete_cases_cleans_every_reference_in_one_transaction(database):
    """Cases, executions, revisions, suites, plans, requirements, bugs, and the collection are cleaned together."""
    project_id = database.create_project(f"Cascade {uuid.uuid4()}", "")["id"]
    cases = [
        {"id": f"{project_id}-g1", "name": "Gift card", "case_kind": "general", "case_collection_id": "col-1"},
        {"id": f"{project_id}-g2", "name": "Refund", "case_kind": "general", "case_collection_id": "col-1"},
        {"id": f"{project_id}-api", "name": "Create payment", "request": {"method": "GET", "url": "https://x"}},
    ]
    database.save_test_cases(project_id, cases)
    g1, g2, api = (case["id"] for case in cases)
    database.append_execution(project_id, g1, {"test_case_id": g1, "status": "passed"})
    with database.session() as connection:
        _execute(connection,
            "INSERT INTO general_case_collections(project_id,id,name,created_at) VALUES(?,?,?,?)",
            (project_id, "col-1", "Checkout", "2026-12-22T00:00:00Z"))
    only_general = database.save_test_case_revision(project_id, {"label": "R1", "source_activity_id": "a"}, cases[:2])
    mixed = database.save_test_case_revision(project_id, {"label": "R2", "source_activity_id": "b"}, cases)
    suite = database.save_test_run(project_id, f"Suite {uuid.uuid4()}", [g1, api])
    database.save_workspace_record(project_id, "test-plans", {"id": "plan-1", "name": "Plan", "case_ids": [g2, api]})
    database.save_workspace_record(project_id, "requirements", {"id": "req-1", "title": "Req", "case_ids": [g1]})
    database.save_workspace_record(project_id, "bug-reports", {"id": "bug-1", "title": "Bug", "case_ids": [g1, api]})
    database.save_workspace_record(project_id, "bug-reports", {"id": "bug-2", "title": "Other", "case_ids": [api]})

    result = database.cascade_delete_cases(project_id, [g1, g2], general_collection_id="col-1",
                                           case_names={g1: "Gift card", g2: "Refund"})

    assert result["cases"] == 2 and result["executions"] == 1
    assert (result["revisions_deleted"], result["revisions_updated"]) == (1, 1)
    assert (result["suites_updated"], result["plans_updated"], result["requirements_updated"], result["bugs_updated"]) == (1, 1, 1, 1)
    assert result["collection_deleted"]
    project = database.get_project(project_id)
    assert [item["id"] for item in project["test_cases"]] == [api]
    assert [item["id"] for item in project["test_case_revisions"]] == [mixed["id"]]
    assert project["test_case_revisions"][0]["case_ids"] == [api]
    assert only_general["id"] not in {item["id"] for item in project["test_case_revisions"]}
    assert next(item for item in database.list_test_runs(project_id) if item["id"] == suite["id"])["case_ids"] == [api]
    records = {record_type: {item["id"]: item for item in database.list_workspace_records(project_id, record_type)}
               for record_type in ("test-plans", "requirements", "bug-reports")}
    assert records["test-plans"]["plan-1"]["case_ids"] == [api]
    assert records["requirements"]["req-1"]["case_ids"] == []
    assert records["bug-reports"]["bug-1"]["case_ids"] == [api]
    assert [item["name"] for item in records["bug-reports"]["bug-1"]["deleted_cases"]] == ["Gift card"]
    assert "deleted_cases" not in records["bug-reports"]["bug-2"]
    assert database.list_general_case_collections(project_id) == []
    assert database.count_case_executions(project_id, [g1]) == 0


def test_import_requests_files_folders_and_adds_only_new_variables_and_auth(database):
    """Import reuses or creates folders, keeps existing variables, and sets auth only once."""
    project = database.create_project(f"Import {uuid.uuid4()}")
    project_id = project["id"]
    collection = database.create_collection(project_id, "Shop")
    collection_id = collection["id"]
    existing_folder = database.create_folder(project_id, collection_id, "payments")
    database.update_collection_variables(project_id, collection_id, [
        {"key": "baseUrl", "value": "https://kept.test", "enabled": True},
    ])

    def request(name, folder_path):
        """Return one imported request preview."""
        return {"id": str(uuid.uuid4()), "name": name, "method": "GET", "url": "{{baseUrl}}/x",
                "folder_path": folder_path, "headers": [], "query_params": []}

    result = database.import_requests(project_id, collection_id, [
        request("List", "Payments"), request("Refund", "Payments / Refunds"),
        request("Root", ""), request("Again", "Payments / Refunds"),
    ], variables=[
        {"key": "baseUrl", "value": "https://imported.test", "enabled": True},
        {"key": "token", "value": "t", "enabled": True},
    ], collection_auth={"mode": "bearer", "token": "{{token}}"})

    assert result["folders_reused"] == 1 and result["folders_created"] == 1
    assert result["variables_added"] == ["token"] and result["variables_kept"] == ["baseUrl"]
    assert result["auth_applied"] is True
    assert all("folder_path" not in item for item in result["imported"])
    saved = next(item for item in database.get_project(project_id)["collections"] if item["id"] == collection_id)
    by_name = {folder["name"]: folder["id"] for folder in saved["folders"]}
    assert by_name["payments"] == existing_folder["id"]
    endpoints = {item["name"]: item for item in database.get_project(project_id)["endpoints"]}
    assert endpoints["List"]["folder_id"] == existing_folder["id"]
    assert endpoints["Refund"]["folder_id"] == endpoints["Again"]["folder_id"] == by_name["Payments / Refunds"]
    assert endpoints["Root"]["folder_id"] is None
    assert [(row["key"], row["value"]) for row in saved["variables"]] == [
        ("baseUrl", "https://kept.test"), ("token", "t"),
    ]
    assert saved["auth"] == {"mode": "bearer", "token": "{{token}}"}
    assert database.endpoint_collection_ids(project_id, [endpoints["List"]["id"]]) == {
        endpoints["List"]["id"]: collection_id,
    }

    second = database.import_requests(project_id, collection_id, [request("Later", "")],
                                      collection_auth={"mode": "basic", "username": "u", "password": "p"})
    assert second["auth_applied"] is False


def test_keyset_pages_return_every_row_once_even_with_equal_ordinals(database):
    """Cursor pages cover each case and endpoint exactly once, in order."""
    import json as _json

    project_id = database.create_project(f"Paging {uuid.uuid4()}")["id"]
    database.save_test_cases(project_id, [{"id": f"case-{index:02d}", "name": str(index)} for index in range(7)])
    for index in range(7):
        database.add_endpoint(project_id, {"id": f"ep-{index:02d}", "method": "GET", "url": f"https://x.test/{index}"})
    with database.session() as connection:
        # Equal ordinals: the id breaks the tie, so no row is skipped.
        _execute(connection, "UPDATE test_cases SET ordinal=1 WHERE project_id=? AND id IN ('case-02','case-03','case-04')", (project_id,))
        _execute(connection, "UPDATE endpoints SET ordinal=1 WHERE project_id=? AND id IN ('ep-02','ep-03','ep-04')", (project_id,))

    case_ids, cursor, pages = [], None, 0
    while True:
        page = _json.loads(database.list_project_test_cases_json(project_id, limit=3, include_total=False, cursor=cursor))
        case_ids += [case["id"] for case in page["test_cases"]]
        pages += 1
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert pages == 3
    assert sorted(case_ids) == [f"case-{index:02d}" for index in range(7)]
    assert len(case_ids) == len(set(case_ids))

    endpoint_ids, cursor = [], None
    while True:
        page = database.list_project_endpoints(project_id, limit=3, cursor=cursor)
        endpoint_ids += [endpoint["id"] for endpoint in page["endpoints"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert sorted(endpoint_ids) == [f"ep-{index:02d}" for index in range(7)]
    assert len(endpoint_ids) == len(set(endpoint_ids))
    # Offset paging keeps working without a cursor.
    assert [item["id"] for item in database.list_project_endpoints(project_id, limit=2, offset=2)["endpoints"]] == endpoint_ids[2:4]


def test_case_list_view_trims_provenance_and_save_keeps_it(database, monkeypatch):
    """view=list drops unread fields in SQL; saving the trimmed row keeps them."""
    import json as _json

    monkeypatch.setattr(main, "database", database)
    project_id = database.create_project(f"List view {uuid.uuid4()}")["id"]
    contract = {"source_id": "s", "request_fields": [{"name": "id"}]}
    stored = {
        "id": "flow-list", "name": "Flow", "is_flow": True,
        "knowledge_fact_snapshot": [{"id": "f1"}], "knowledge_hub_versions": [{"id": "v1"}],
        "project_brief_versions": [{"id": "v1"}],
        "request": {"method": "GET", "url": "https://x.test/a", "contract": contract, "source_excerpt": "GET /a"},
        "steps": [
            {"step_id": "s1", "endpoint": {"url": "https://x.test/a", "contract": contract, "source_excerpt": "GET /a"}},
            {"step_id": "s2", "endpoint": {"url": "https://x.test/b", "contract": contract}},
            {"step_id": "s3", "endpoint": None},
        ],
    }
    database.save_test_cases(project_id, [stored, {"id": "plain", "name": "No request"}])

    rows = _json.loads(database.list_project_test_cases_json(project_id, view="list"))["test_cases"]
    row = next(item for item in rows if item["id"] == "flow-list")
    for key in ("knowledge_fact_snapshot", "knowledge_hub_versions", "project_brief_versions"):
        assert key not in row
    assert "contract" not in row["request"] and "source_excerpt" not in row["request"]
    assert [step["step_id"] for step in row["steps"]] == ["s1", "s2", "s3"]
    assert all("contract" not in step["endpoint"] for step in row["steps"][:2])
    assert row["steps"][2]["endpoint"] is None
    assert row["steps"][0]["endpoint"]["url"] == "https://x.test/a"
    assert next(item for item in rows if item["id"] == "plain") == {"id": "plain", "name": "No request"}

    row["name"] = "Edited"
    main.save_test_cases(project_id, {"test_cases": [row]})
    full = next(item for item in database.get_project(project_id)["test_cases"] if item["id"] == "flow-list")
    assert full["name"] == "Edited"
    assert full["knowledge_fact_snapshot"] == [{"id": "f1"}]
    assert full["request"]["contract"] == contract
    assert full["steps"][0]["endpoint"]["source_excerpt"] == "GET /a"
    assert full["steps"][1]["endpoint"]["contract"] == contract


def test_collection_scripts_persist_and_import_sets_them_only_once(database):
    """scripts_json round-trips; an import sets collection scripts only while there are none."""
    project_id = database.create_project(f"Scripts {uuid.uuid4()}")["id"]
    collection = database.create_collection(project_id, "Shop")
    assert database.get_collection(project_id, collection["id"])["scripts"] == {"pre_request": "", "post_response": ""}

    first = database.import_requests(
        project_id, collection["id"],
        [{"id": f"r-{uuid.uuid4()}", "name": "Login", "method": "POST", "url": "https://x.test/login",
          "scripts": {"pre_request": "", "post_response": "pm.test('ok', () => {})"}}],
        collection_scripts={"pre_request": "console.log('first')", "post_response": ""},
    )
    assert first["scripts_applied"] is True
    second = database.import_requests(
        project_id, collection["id"],
        [{"id": f"r-{uuid.uuid4()}", "name": "Health", "method": "GET", "url": "https://x.test/health"}],
        collection_scripts={"pre_request": "console.log('second')", "post_response": ""},
    )
    assert second["scripts_applied"] is False
    stored = database.get_collection(project_id, collection["id"])
    assert stored["scripts"]["pre_request"] == "console.log('first')"
    login = next(item for item in stored["requests"] if item["name"] == "Login")
    assert login["scripts"]["post_response"] == "pm.test('ok', () => {})"

    updated = database.update_collection_scripts(project_id, collection["id"], {"pre_request": "", "post_response": "x()"})
    assert updated["scripts"] == {"pre_request": "", "post_response": "x()"}
    parts = database.get_project_parts(project_id, {"collections"})
    assert parts["collections"][0]["scripts"]["post_response"] == "x()"
    assert "scripts_json" not in parts["collections"][0]


def test_collection_runs_round_trip_page_and_prune(database, monkeypatch):
    """Runs save with results, list newest first in keyset pages without results, prune, and delete."""
    project_id = database.create_project(f"Runs {uuid.uuid4()}")["id"]
    monkeypatch.setattr(Database, "COLLECTION_RUNS_KEPT", 3)
    ids = []
    for index in range(4):
        saved = database.save_collection_run(project_id, {
            "collection_id": "c1", "folder_id": None, "name": f"Run {index}", "status": "completed", "message": "",
            "started_at": "2026-12-28T10:00:00Z", "finished_at": "2026-12-28T10:00:01Z", "duration_ms": 1000,
            "summary": {"requests": index}, "config": {"iterations": 1}, "results": [{"name": "Login", "index": index}],
        }, "qa.lead")
        assert "results" not in saved and saved["summary"] == {"requests": index}
        ids.append(saved["id"])
    first = database.list_collection_runs(project_id, limit=2)
    assert [run["name"] for run in first["runs"]] == ["Run 3", "Run 2"]
    assert "results" not in first["runs"][0]
    second = database.list_collection_runs(project_id, limit=2, cursor=first["next_cursor"])
    assert [run["name"] for run in second["runs"]] == ["Run 1"]
    assert second["next_cursor"] is None
    assert database.get_collection_run(project_id, ids[0]) is None
    full = database.get_collection_run(project_id, ids[3])
    assert full["results"] == [{"name": "Login", "index": 3}] and full["created_by"] == "qa.lead"
    assert database.delete_collection_run(project_id, ids[3]) is True
    assert database.delete_collection_run(project_id, ids[3]) is False
    assert database.save_collection_run("missing-project", {"status": "completed", "started_at": "x", "finished_at": "x"}) is None
