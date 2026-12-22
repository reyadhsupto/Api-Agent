"""Integration test for the TEXT-to-jsonb migration against a real PostgreSQL server.

The test changes column types, so it runs only when ``API_AGENT_TEST_DATABASE_URL``
names a server on this machine. It never falls back to ``DATABASE_URL``, which
may point at a shared or production database.
"""

import json
import os
import uuid

import psycopg
import pytest
from psycopg.rows import dict_row

from app.storage import Database, JSONB_COLUMNS

DSN = os.getenv("API_AGENT_TEST_DATABASE_URL", "")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _is_local(dsn: str) -> bool:
    """Return whether the connection string targets a server on this machine."""
    try:
        host = psycopg.conninfo.conninfo_to_dict(dsn).get("host") or "localhost"
    except psycopg.ProgrammingError:
        return False
    return host in LOCAL_HOSTS


pytestmark = pytest.mark.skipif(
    not DSN or not _is_local(DSN),
    reason="needs API_AGENT_TEST_DATABASE_URL pointing at a local PostgreSQL server",
)


def _types(connection) -> dict[tuple[str, str], str]:
    """Return the data type of every registered JSON column."""
    rows = connection.execute(
        "SELECT table_name,column_name,data_type FROM information_schema.columns "
        "WHERE table_schema=current_schema()"
    ).fetchall()
    return {(row["table_name"], row["column_name"]): row["data_type"] for row in rows}


def _revert_to_text(connection) -> None:
    """Turn every JSON column back into TEXT, the way older databases store them."""
    for table, column, default in JSONB_COLUMNS:
        connection.execute(f"ALTER TABLE {table} ALTER COLUMN {column} DROP DEFAULT")
        connection.execute(f"ALTER TABLE {table} ALTER COLUMN {column} TYPE text USING {column}::text")
        if default is not None:
            connection.execute(f"ALTER TABLE {table} ALTER COLUMN {column} SET DEFAULT '{default}'")


def test_text_columns_convert_once_with_repairs():
    """Legacy TEXT columns become jsonb; bad rows are repaired or block only their table."""
    db = Database(DSN)
    project_id = db.create_project(f"jsonb {uuid.uuid4()}", "")["id"]
    page_id = f"page-{uuid.uuid4()}"
    thread_id = f"thread-{uuid.uuid4()}"
    now = "2026-11-17T10:00:00Z"
    try:
        with psycopg.connect(DSN, row_factory=dict_row) as connection:
            _revert_to_text(connection)
            connection.execute(
                "INSERT INTO project_chat_threads(id,project_id,title,created_at,updated_at) VALUES(%s,%s,'T',%s,%s)",
                (thread_id, project_id, now, now))
            connection.execute(
                "INSERT INTO project_chat_messages(id,thread_id,ordinal,role,content,sources_json,"
                "endpoint_sources_json,provider_metadata_json,created_at) "
                "VALUES(%s,%s,0,'assistant','hi','[]','[]','2026-11-17T10:01:00Z',%s)",
                (f"m-{uuid.uuid4()}", thread_id, '{"provider":"anthropic"}'))
            connection.execute(
                "INSERT INTO test_runs(id,project_id,name,case_ids_json,created_at,updated_at) VALUES(%s,%s,%s,'',%s,%s)",
                (f"run-{uuid.uuid4()}", project_id, f"run {uuid.uuid4()}", now, now))
            connection.execute(
                "INSERT INTO test_cases(id,project_id,ordinal,payload_json) VALUES(%s,%s,0,%s)",
                (f"case-{uuid.uuid4()}", project_id, json.dumps({
                    "name": "Revised", "run_business_requirements": "Notes",
                    "generation_requirements": "Long context " * 100})))
            connection.execute(
                "INSERT INTO static_html_pages(id,slug,title,html_content,project_ids_json,created_at,updated_at) "
                "VALUES(%s,%s,'Page','<p></p>','not json',%s,%s)", (page_id, page_id, now, now))

        report = db.migrate_json_columns_to_jsonb()
        assert report["repaired_chat_rows"] == 1
        assert report["left_as_text"] == ["static_html_pages.project_ids_json"]
        with psycopg.connect(DSN, row_factory=dict_row) as connection:
            types = _types(connection)
            assert {f"{t}.{c}" for t, c, _d in JSONB_COLUMNS if types[(t, c)] != "jsonb"} == {
                "static_html_pages.project_ids_json"}
            message = connection.execute(
                "SELECT provider_metadata_json,created_at FROM project_chat_messages WHERE thread_id=%s",
                (thread_id,)).fetchone()
            assert message == {"provider_metadata_json": {"provider": "anthropic"}, "created_at": "2026-11-17T10:01:00Z"}
            assert connection.execute(
                "SELECT case_ids_json FROM test_runs WHERE project_id=%s", (project_id,)).fetchone()["case_ids_json"] == []

        assert db.migrate_inline_generation_requirements() == 1
        case = db.list_project_test_cases(project_id)["test_cases"][0]
        assert "generation_requirements" not in case and case["business_requirement_id"]
        assert db.migrate_inline_generation_requirements() == 0

        second = db.migrate_json_columns_to_jsonb()
        assert second["converted"] == [] and second["repaired_chat_rows"] == 0

        with psycopg.connect(DSN) as connection:
            connection.execute("UPDATE static_html_pages SET project_ids_json='[]' WHERE id=%s", (page_id,))
        assert db.migrate_json_columns_to_jsonb()["converted"] == ["static_html_pages.project_ids_json"]
    finally:
        with psycopg.connect(DSN) as connection:
            connection.execute("DELETE FROM static_html_pages WHERE id=%s", (page_id,))
        # Leave the schema converted even if an assertion failed part-way.
        with psycopg.connect(DSN) as connection:
            connection.execute("UPDATE static_html_pages SET project_ids_json='[]' "
                               "WHERE NOT pg_input_is_valid(project_ids_json::text,'jsonb')")
        db.migrate_json_columns_to_jsonb()
        db.delete_project(project_id)
        db.close()
