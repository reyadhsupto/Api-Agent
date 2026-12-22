#!/usr/bin/env python3
"""Report how each JSON column is stored and whether it can be converted to jsonb.

Read-only: the connection is opened in read-only mode and nothing is written.
It prints counts only, never stored values, so it is safe to run against a
production database before deploying the jsonb migration.

Accepts:
    --dsn: PostgreSQL connection string. Defaults to ``DATABASE_URL``.

Returns:
    None. Prints one line per column and exits 1 if any TEXT column holds a
    value that is not valid JSON (that table would be kept as TEXT).
"""

import argparse
import os
import pathlib
import sys

import psycopg
from psycopg.rows import dict_row

# Run from the repository, or piped into the backend container
# (`python - < scripts/check_json_columns.py`), where /app holds the package.
_SCRIPT = pathlib.Path(globals().get("__file__") or "")
ROOT = _SCRIPT.resolve().parent.parent if _SCRIPT.is_file() else pathlib.Path.cwd()
sys.path.insert(0, str(ROOT))

from app.storage import JSONB_COLUMNS  # noqa: E402  (needs the path above)


def column_types(connection) -> dict[tuple[str, str], str]:
    """Return ``(table, column) -> data_type`` for the registered JSON columns.

    Args:
        connection: An open read-only connection.

    Returns:
        dict: Data type per column; columns that do not exist are absent.
    """
    tables = sorted({table for table, _column, _default in JSONB_COLUMNS})
    rows = connection.execute(
        "SELECT table_name,column_name,data_type FROM information_schema.columns "
        "WHERE table_schema=current_schema() AND table_name=ANY(%s)",
        (tables,),
    ).fetchall()
    return {(row["table_name"], row["column_name"]): row["data_type"] for row in rows}


def column_report(connection, table: str, column: str, data_type: str, validates: bool) -> dict:
    """Count rows, empty values and invalid JSON values in one column.

    Args:
        connection: An open read-only connection.
        table: Table name from the registry.
        column: Column name from the registry.
        data_type: Current data type of the column.
        validates: Whether the server has ``pg_input_is_valid`` (PostgreSQL 16+).

    Returns:
        dict: ``rows``, ``empty`` and ``invalid`` (None when it cannot be checked).
    """
    if data_type == "jsonb":
        row = connection.execute(f"SELECT COUNT(*) AS rows FROM {table}").fetchone()
        return {"rows": row["rows"], "empty": 0, "invalid": 0}
    invalid_sql = (
        f"COUNT(*) FILTER (WHERE NULLIF(btrim({column}),'') IS NOT NULL "
        f"AND NOT pg_input_is_valid({column},'jsonb'))" if validates else "NULL"
    )
    row = connection.execute(
        f"SELECT COUNT(*) AS rows, COUNT(*) FILTER (WHERE NULLIF(btrim({column}),'') IS NULL) AS empty, "
        f"{invalid_sql} AS invalid FROM {table}"
    ).fetchone()
    return dict(row)


def swapped_chat_rows(connection) -> int:
    """Count chat messages whose metadata and timestamp were stored the wrong way round.

    Args:
        connection: An open read-only connection; the metadata column must be TEXT.

    Returns:
        int: Rows the migration will swap back before converting the column.
    """
    row = connection.execute(
        "SELECT COUNT(*) AS count FROM project_chat_messages "
        "WHERE NOT pg_input_is_valid(provider_metadata_json,'jsonb') "
        "AND left(btrim(created_at),1)='{' AND pg_input_is_valid(created_at,'jsonb')"
    ).fetchone()
    return int(row["count"])


def main() -> int:
    """Print the report and return the process exit code."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=os.getenv("DATABASE_URL", ""))
    args = parser.parse_args()
    if not args.dsn:
        print("Set DATABASE_URL or pass --dsn.", file=sys.stderr)
        return 2
    with psycopg.connect(args.dsn, connect_timeout=10, row_factory=dict_row) as connection:
        connection.read_only = True
        validates = int(connection.info.server_version) >= 160000
        types = column_types(connection)
        blocked = False
        swapped = 0
        if validates and types.get(("project_chat_messages", "provider_metadata_json")) == "text":
            swapped = swapped_chat_rows(connection)
        print(f"{'column':52} {'type':6} {'rows':>7} {'empty':>6} {'invalid':>8}")
        for table, column, _default in JSONB_COLUMNS:
            data_type = types.get((table, column))
            if data_type is None:
                print(f"{table + '.' + column:52} {'-':6} (column not created yet)")
                continue
            report = column_report(connection, table, column, data_type, validates)
            invalid = report["invalid"]
            if table == "project_chat_messages" and column == "provider_metadata_json" and invalid:
                invalid -= swapped
            shown = "?" if invalid is None else str(invalid)
            print(f"{table + '.' + column:52} {data_type:6} {report['rows']:>7} {report['empty']:>6} {shown:>8}")
            if invalid:
                blocked = True
        if swapped:
            print(f"\nproject_chat_messages: {swapped} rows have metadata and timestamp swapped; "
                  "the migration swaps them back before converting.")
        if not validates:
            print("\nPostgreSQL is older than 16, so values cannot be checked up front. "
                  "The migration tries each table and keeps it as TEXT if the cast fails.")
        if blocked:
            print("\nColumns with invalid values stay TEXT until those rows are fixed.")
        return 1 if blocked else 0


if __name__ == "__main__":
    sys.exit(main())
