"""PostgreSQL persistence for projects, endpoints, test cases, and executions."""

import base64
import binascii
import hashlib
import json
import logging
import os
import re
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Iterator

import psycopg
from psycopg.rows import dict_row

try:
    from psycopg_pool import ConnectionPool
except ImportError:  # pragma: no cover - optional when pooling is disabled
    ConnectionPool = None

logger = logging.getLogger(__name__)


# Every JSON column and the default it had as TEXT. A None default means the
# column never had one. The jsonb migration and scripts/check_json_columns.py
# both read this list.
JSONB_COLUMNS: tuple[tuple[str, str, str | None], ...] = (
    ("projects", "generation_order_json", "[]"),
    ("collections", "auth_json", '{"mode":"none"}'),
    ("collections", "variables_json", "[]"),
    ("collections", "scripts_json", "{}"),
    ("endpoints", "payload_json", None),
    ("test_cases", "payload_json", None),
    ("test_runs", "case_ids_json", "[]"),
    ("project_workspace_records", "payload_json", None),
    ("executions", "payload_json", None),
    ("generation_activity", "payload_json", None),
    ("test_case_generation_jobs", "payload_json", None),
    ("project_brief_versions", "source_snapshot_json", "{}"),
    ("project_chat_messages", "sources_json", "[]"),
    ("project_chat_messages", "endpoint_sources_json", "[]"),
    ("project_chat_messages", "provider_metadata_json", "{}"),
    ("project_knowledge_submissions", "proposal_json", "[]"),
    ("project_knowledge_submissions", "conflicts_json", "[]"),
    ("project_knowledge_submissions", "questions_json", "[]"),
    ("project_knowledge_events", "payload_json", "{}"),
    ("test_case_revisions", "case_ids_json", "[]"),
    ("project_environments", "variables_json", "[]"),
    ("endpoint_responses", "headers_json", "{}"),
    ("collection_runs", "summary_json", "{}"),
    ("collection_runs", "config_json", "{}"),
    ("collection_runs", "results_json", "[]"),
    ("static_html_pages", "project_ids_json", "[]"),
)

# Shared with initialize() so schema changes from several processes never interleave.
SCHEMA_LOCK_KEY = 866421


GENERATION_JOB_RESULT_RETENTION_DAYS_DEFAULT = 7
GENERATION_JOB_RESULT_RETENTION_DAYS_RANGE = (1, 3650)
_WARNED_ENV: set[str] = set()


def _env_int(name: str, default: int, minimum: int, maximum: int) -> int:
    """Read a whole-number setting from the environment, clamped to a range.

    An unset or blank variable gives ``default``; an invalid one gives
    ``default`` and a single warning; an out-of-range one is clamped with a
    single warning.

    Args:
        name: Environment variable name.
        default: Value used when the variable is unset or invalid.
        minimum: Smallest accepted value.
        maximum: Largest accepted value.

    Returns:
        int: The effective value.
    """
    raw = os.getenv(name, "").strip().replace("_", "").replace(",", "")
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        if name not in _WARNED_ENV:
            _WARNED_ENV.add(name)
            logger.warning("%s=%r is not a whole number; using %s.", name, os.getenv(name), default)
        return default
    clamped = max(minimum, min(maximum, value))
    if clamped != value and name not in _WARNED_ENV:
        _WARNED_ENV.add(name)
        logger.warning("%s=%s is outside %s to %s; using %s.", name, value, minimum, maximum, clamped)
    return clamped


def generation_job_result_retention_days() -> int:
    """Return how many days a finished generation job keeps its result."""
    low, high = GENERATION_JOB_RESULT_RETENTION_DAYS_RANGE
    return _env_int("GENERATION_JOB_RESULT_RETENTION_DAYS",
                    GENERATION_JOB_RESULT_RETENTION_DAYS_DEFAULT, low, high)


# Keys the lighter case list (``view=list``) leaves out of each case. Only the
# backend reads them (export, revisions, provenance); the save route copies
# them back from the stored case, so a client that saves a list row keeps them.
CASE_LIST_OMITTED_KEYS: tuple[str, ...] = (
    "knowledge_fact_snapshot", "knowledge_hub_versions", "project_brief_versions",
)
# Keys left out of the request copy inside a case and each flow step's endpoint.
ENDPOINT_COPY_OMITTED_KEYS: tuple[str, ...] = ("contract", "source_excerpt")

LIST_PAGE_MAX = 5000


class InvalidCursorError(ValueError):
    """Raised when a list cursor is not one this server issued."""


def encode_list_cursor(ordinal: int, row_id: str) -> str:
    """Return the opaque cursor that points just after one list row.

    Args:
        ordinal: The row's ordinal, the first sort key.
        row_id: The row's id, the tie-breaking sort key.

    Returns:
        URL-safe base64 of ``"<ordinal>:<id>"`` without padding.
    """
    raw = f"{int(ordinal)}:{row_id}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_list_cursor(cursor: str) -> tuple[int, str]:
    """Return the ``(ordinal, id)`` position a list cursor points after.

    Args:
        cursor: A cursor from ``encode_list_cursor``.

    Returns:
        The ordinal and id of the last row of the previous page.

    Raises:
        InvalidCursorError: When the cursor is malformed.
    """
    text = str(cursor or "").strip()
    if not text or len(text) > 512:
        raise InvalidCursorError("Invalid cursor")
    try:
        raw = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)).decode("utf-8")
        ordinal_text, row_id = raw.split(":", 1)
        ordinal = int(ordinal_text)
    except (binascii.Error, UnicodeDecodeError, ValueError) as error:
        raise InvalidCursorError("Invalid cursor") from error
    if not row_id:
        raise InvalidCursorError("Invalid cursor")
    return ordinal, row_id


def _sql_key_removal(expression: str, keys: tuple[str, ...]) -> str:
    """Return SQL that removes constant keys from a jsonb object expression.

    Args:
        expression: A SQL expression of type jsonb.
        keys: Constant key names (letters and underscores only).

    Returns:
        The parenthesized SQL expression.
    """
    for key in keys:
        if not re.fullmatch(r"[a-z_]+", key):
            raise ValueError(f"Unsafe key for SQL: {key}")
    return "(" + expression + "".join(f" - '{key}'" for key in keys) + ")"


def _case_list_projection(column: str) -> str:
    """Return SQL that trims a stored case to what the case list sends.

    The SQL holds no ``?`` or ``%``, because ``_execute`` rewrites them.

    Args:
        column: The jsonb expression holding the stored case.

    Returns:
        A SQL expression of type text.
    """
    endpoint = _sql_key_removal("(s.step->'endpoint')", ENDPOINT_COPY_OMITTED_KEYS)
    request = _sql_key_removal(f"({column}->'request')", ENDPOINT_COPY_OMITTED_KEYS)
    base = _sql_key_removal(column, CASE_LIST_OMITTED_KEYS)
    steps = (
        "(SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(s.step->'endpoint')='object' "
        f"THEN jsonb_set(s.step,'{{endpoint}}',{endpoint}) ELSE s.step END ORDER BY s.n),'[]'::jsonb) "
        f"FROM jsonb_array_elements({column}->'steps') WITH ORDINALITY AS s(step,n))"
    )
    return (
        f"(CASE WHEN jsonb_typeof({column})<>'object' THEN {column} ELSE ({base}"
        f" || (CASE WHEN jsonb_typeof({column}->'request')='object' "
        f"THEN jsonb_build_object('request',{request}) ELSE '{{}}'::jsonb END)"
        f" || (CASE WHEN jsonb_typeof({column}->'steps')='array' "
        f"THEN jsonb_build_object('steps',{steps}) ELSE '{{}}'::jsonb END)) END)::text"
    )


_CASE_LIST_PROJECTION = _case_list_projection("c.payload")


def _now() -> str:
    """Return a UTC ISO-8601 timestamp for persisted records."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


GENERATION_ACTIVITY_STATUSES = ("succeeded", "failed", "superseded")
KNOWLEDGE_ACTIVITY_TYPES = (
    "extracted", "extraction_failed", "hub_page_created",
    "hub_feature_services_updated", "hub_draft_prepared",
    "hub_draft_failed", "hub_rollup_draft_prepared", "hub_rollup_draft_failed",
    "hub_update_saved", "hub_version_restored",
)
# Knowledge Activity filter groups; each is a fixed subset of the allowlist above.
KNOWLEDGE_ACTIVITY_GROUPS = {
    "drafts": ("hub_draft_prepared", "hub_draft_failed", "hub_rollup_draft_prepared", "hub_rollup_draft_failed"),
    "saves": ("hub_update_saved", "hub_version_restored"),
    "pages": ("hub_page_created", "hub_feature_services_updated"),
    "extraction": ("extracted", "extraction_failed"),
}
KNOWLEDGE_ACTIVITY_STATUSES = ("completed", "draft_ready", "failed")
ACTIVITY_SEARCH_MAX_CHARS = 200


def _like_pattern(text: str) -> str:
    """Return a contains-pattern for ILIKE with the LIKE wildcards escaped.

    Args:
        text: The user's search text.

    Returns:
        ``%text%`` with backslash, percent and underscore escaped by a backslash,
        for use with ``ESCAPE '\\'``.
    """
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def generation_activity_filter_sql(filters: dict | None, column: str = "payload_json") -> tuple[str, list]:
    """Build the optional WHERE conditions for listing generation activity.

    Every value is passed as a parameter; only fixed SQL text is concatenated.

    Args:
        filters: Optional ``status`` (succeeded, failed, superseded), ``mode`` and
            ``q`` (case-insensitive search over requirements, labels, mode and error).
        column: The generation_activity JSON column expression.

    Returns:
        A string of `` AND ...`` conditions (empty when nothing is filtered) and
        its parameters in order.
    """
    filters = filters or {}
    payload = f"({column})::jsonb"
    superseded = f"COALESCE({payload}->>'superseded_by_activity_id', '') <> ''"
    clauses: list[str] = []
    params: list = []
    status = str(filters.get("status") or "").strip()
    if status == "superseded":
        clauses.append(superseded)
    elif status in ("succeeded", "failed"):
        clauses.append(f"{payload}->>'status' = ?")
        params.append(status)
        if status == "succeeded":
            clauses.append(f"NOT ({superseded})")
    mode = str(filters.get("mode") or "").strip()
    if mode:
        clauses.append(f"{payload}->>'mode' = ?")
        params.append(mode)
    query = str(filters.get("q") or "").strip()[:ACTIVITY_SEARCH_MAX_CHARS]
    if query:
        clauses.append(
            f"concat_ws(' ', {payload}->>'business_requirements', {payload}->>'release_label', "
            f"{payload}->>'revision_label', {payload}->>'mode', {payload}->>'error') ILIKE ? ESCAPE '\\'"
        )
        params.append(_like_pattern(query))
    return "".join(f" AND {clause}" for clause in clauses), params


def knowledge_activity_filter_sql(filters: dict | None) -> tuple[str, list]:
    """Build the event-type list and optional conditions for Knowledge Activity.

    Args:
        filters: Optional ``group`` (a key of KNOWLEDGE_ACTIVITY_GROUPS),
            ``status`` (completed, draft_ready, failed) and ``q`` (source name,
            source type, and page, scope or feature names).

    Returns:
        A string of `` AND ...`` conditions for alias ``e`` (events) and ``s``
        (submissions), always including the event-type allowlist, and its
        parameters in order.
    """
    filters = filters or {}
    group = str(filters.get("group") or "").strip()
    types = KNOWLEDGE_ACTIVITY_GROUPS.get(group, KNOWLEDGE_ACTIVITY_TYPES)
    clauses = [f"e.event_type IN ({','.join('?' for _ in types)})"]
    params: list = list(types)
    payload = "(CASE WHEN jsonb_typeof(e.payload_json::jsonb)='object' THEN e.payload_json::jsonb ELSE '{}'::jsonb END)"
    failed = f"(e.event_type LIKE ? OR COALESCE({payload}->>'error', '') <> '')"
    status = str(filters.get("status") or "").strip()
    if status == "failed":
        clauses.append(failed)
        params.append("%\\_failed")
    elif status == "draft_ready":
        clauses.append(f"e.event_type IN (?, ?) AND NOT {failed}")
        params.extend(["hub_draft_prepared", "hub_rollup_draft_prepared", "%\\_failed"])
    elif status == "completed":
        clauses.append(f"e.event_type NOT IN (?, ?) AND NOT {failed}")
        params.extend(["hub_draft_prepared", "hub_rollup_draft_prepared", "%\\_failed"])
    query = str(filters.get("q") or "").strip()[:ACTIVITY_SEARCH_MAX_CHARS]
    if query:
        clauses.append(
            "concat_ws(' ', s.source_name, s.source_type, e.event_type, "
            f"{payload}->>'scope_name', {payload}->>'feature_name', "
            f"(SELECT string_agg(concat_ws(' ', page->>'scope_name', page->>'name'), ' ') "
            f"FROM jsonb_array_elements(CASE WHEN jsonb_typeof({payload}->'pages')='array' "
            f"THEN {payload}->'pages' ELSE '[]'::jsonb END) AS page)) ILIKE ? ESCAPE '\\'"
        )
        params.append(_like_pattern(query))
    return "".join(f" AND {clause}" for clause in clauses), params


def remap_case_ids(members: list[str], mapping: dict[str, list[str]]) -> list[str]:
    """Replace case IDs in an ordered list, keeping each ID once.

    Args:
        members: Ordered case IDs of a suite, Test Plan or requirement.
        mapping: Old ID to the IDs that take its place, in order; an empty list drops it.

    Returns:
        list[str]: The new ordered list. Each replacement sits where its old ID was.
    """
    updated: list[str] = []
    for case_id in members:
        for value in mapping.get(case_id, [case_id]):
            if value not in updated:
                updated.append(value)
    return updated


def refinement_case_mapping(superseded_case_ids: list[str], refined_cases: list[dict]) -> dict[str, list[str]]:
    """Map each refined source case to the new cases made from it.

    A source case the model dropped maps to an empty list. New cases with no
    source are not added anywhere: people choose where they belong.
    """
    mapping: dict[str, list[str]] = {str(case_id): [] for case_id in superseded_case_ids}
    for case in refined_cases:
        source_id = str(case.get("source_case_id") or "")
        if source_id in mapping and case.get("id"):
            mapping[source_id].append(str(case["id"]))
    return mapping


def case_repair_mapping(
    referenced: set[str], cases: dict[str, dict], outputs: dict[str, list[str]],
) -> dict[str, list[str]]:
    """Decide what each referenced case ID should become.

    Args:
        referenced: Case IDs that suites, Test Plans or requirements list.
        cases: Saved cases by ID, each with ``superseded_by`` (the refinement
            action ID, or empty) and ``source_case_id``.
        outputs: Case IDs generated by each refinement action.

    Returns:
        dict[str, list[str]]: Only IDs that change. A deleted case maps to an
        empty list; a refined case maps to its newest versions, following
        refinements of refinements.
    """
    def resolve(case_id: str, seen: frozenset) -> list[str]:
        """Return the live IDs that stand for one case ID."""
        case = cases.get(case_id)
        if case is None or case_id in seen:
            return []
        action_id = case.get("superseded_by") or ""
        if not action_id:
            return [case_id]
        successors = [value for value in outputs.get(action_id, [])
                      if (cases.get(value) or {}).get("source_case_id") == case_id]
        resolved: list[str] = []
        for value in successors:
            for item in resolve(value, seen | {case_id}):
                if item not in resolved:
                    resolved.append(item)
        return resolved

    mapping: dict[str, list[str]] = {}
    for case_id in referenced:
        target = resolve(case_id, frozenset())
        if target != [case_id]:
            mapping[case_id] = target
    return mapping


def _execute(connection, query: str, params=()):
    """Run existing repository SQL using psycopg's positional placeholders."""
    return connection.execute(query.replace("?", "%s"), params)


def _collection_scripts(value) -> dict:
    """Return stored collection scripts as ``pre_request``/``post_response`` strings.

    Args:
        value: The ``scripts_json`` column, decoded or as text; may be missing.

    Returns:
        dict: Both keys, empty when unset or unreadable.
    """
    try:
        data = _json_value(value, {})
    except (TypeError, json.JSONDecodeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return {key: str(data.get(key) or "") for key in ("pre_request", "post_response")}


def _json_value(value, default=None):
    """Return a JSON column value as Python data, whatever its storage type.

    psycopg returns ``jsonb`` columns already decoded, while legacy ``TEXT``
    columns come back as strings. Both are accepted so the code keeps working
    on a table the jsonb migration has not converted yet, or after a rollback.

    Args:
        value: Decoded data, a JSON string, bytes, or None.
        default: Value returned for None, an empty string, or invalid JSON.

    Returns:
        The decoded value, or ``default`` when there is nothing valid to decode.
    """
    if value is None:
        return default
    if isinstance(value, (bytes, bytearray, memoryview)):
        value = bytes(value).decode("utf-8", errors="replace")
    if isinstance(value, str):
        if not value.strip():
            return default
        try:
            return json.loads(value)
        except (TypeError, ValueError):
            return default
    return value


def _strip_nul(value):
    """Replace NUL characters, which PostgreSQL jsonb cannot store, in nested data."""
    if isinstance(value, str):
        return value.replace("\x00", "\ufffd")
    if isinstance(value, dict):
        return {_strip_nul(key) if isinstance(key, str) else key: _strip_nul(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_strip_nul(item) for item in value]
    return value


def _coerce_variable_value(value, value_type: str | None):
    """Resolve a Postman-style value, retaining legacy explicit type metadata."""
    kind = str(value_type or "").lower()
    if not kind:
        if isinstance(value, (bool, int, float)):
            return value
        normalized = str(value or "").strip()
        if normalized == "true":
            return True
        if normalized == "false":
            return False
        if normalized == "null":
            return None
        if re.fullmatch(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?", normalized, re.IGNORECASE):
            try:
                number = float(normalized)
                if number == number and number not in {float("inf"), float("-inf")}:
                    return int(number) if number.is_integer() else number
            except (TypeError, ValueError):
                pass
        return str(value or "")
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        normalized = str(value or "").strip().lower()
        if normalized == "true":
            return True
        if normalized == "false":
            return False
        return str(value or "")
    if kind in {"integer", "float"}:
        try:
            number = float(value)
            if number != number or number in {float("inf"), float("-inf")}:
                raise ValueError
            if kind == "integer" and not number.is_integer():
                return str(value or "")
            return int(number) if kind == "integer" else number
        except (TypeError, ValueError):
            return str(value or "")
    return "" if value is None else str(value)


class Database:
    """PostgreSQL repository that keeps the API's nested JSON payloads intact."""

    def __init__(self, dsn: str | None = None):
        """Create the database wrapper and initialize its PostgreSQL schema."""
        self.dsn = dsn or os.getenv(
            "DATABASE_URL",
            "postgresql://api_agent:api_agent@localhost:5432/api_agent",
        )
        self.pooling_enabled = os.getenv("DATABASE_POOLING", "false").strip().lower() in {
            "1", "true", "yes", "on",
        }
        self.pool = None
        if self.pooling_enabled:
            if ConnectionPool is None:
                logger.warning("DATABASE_POOLING is true but psycopg_pool is not installed; using direct connections.")
                self.pooling_enabled = False
            else:
                # A zero minimum lets max_idle retire every idle connection,
                # which is useful with serverless databases such as Neon.
                min_size = max(0, int(os.getenv("DATABASE_POOL_MIN_SIZE", "0")))
                max_size = max(1, min_size, int(os.getenv("DATABASE_POOL_MAX_SIZE", "10")))
                max_idle_seconds = max(0.0, float(os.getenv("DATABASE_POOL_MAX_IDLE_SECONDS", "60")))
                self.pool = ConnectionPool(
                    self.dsn,
                    min_size=min_size,
                    max_size=max_size,
                    max_idle=max_idle_seconds,
                    # Neon or an intermediate pooler can close an idle socket
                    # while it is still present in this process's pool. Check
                    # it at checkout and replace it before application use.
                    check=ConnectionPool.check_connection,
                    kwargs={"connect_timeout": 10, "row_factory": dict_row},
                    open=True,
                )
        self.initialize()

    def close(self) -> None:
        """Close the PostgreSQL connection pool if enabled."""
        if self.pool is not None:
            self.pool.close()
            self.pool = None

    def connect(self) -> psycopg.Connection:
        """Open a PostgreSQL connection that returns rows as dictionaries."""
        return psycopg.connect(self.dsn, connect_timeout=10, row_factory=dict_row)

    @contextmanager
    def session(self) -> Iterator[psycopg.Connection]:
        """Commit or roll back one operation and always close or return its connection."""
        if self.pool is not None:
            with self.pool.connection() as connection:
                try:
                    yield connection
                    connection.commit()
                except Exception:
                    self._rollback_safely(connection)
                    raise
            return
        connection = self.connect()
        try:
            yield connection
            connection.commit()
        except Exception:
            self._rollback_safely(connection)
            raise
        finally:
            connection.close()

    @staticmethod
    def _rollback_safely(connection: psycopg.Connection) -> None:
        """Roll back a failed transaction without hiding its original error.

        A lost PostgreSQL socket can make rollback raise a second error while
        unwinding the session context. Closing that connection lets the pool
        discard it and ensures callers receive the original database failure.

        Args:
            connection: Connection whose operation failed.
        """
        try:
            connection.rollback()
        except Exception:
            logger.warning("PostgreSQL rollback failed; discarding the unusable connection.")
            try:
                connection.close()
            except Exception:
                logger.debug("Failed to close an unusable PostgreSQL connection.", exc_info=True)

    def initialize(self) -> None:
        """Create normalized tables and indexes if this is a fresh database."""
        with self.session() as connection:
            # Serialise DDL across processes and test workers. Two concurrent
            # initialisations otherwise take ALTER TABLE locks in different
            # orders and PostgreSQL reports a deadlock.
            _execute(connection, "SELECT pg_advisory_xact_lock(?)", (SCHEMA_LOCK_KEY,))
            schema = """
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    generation_order_json JSONB NOT NULL DEFAULT '[]',
                    is_default BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS collections (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    ordinal INTEGER NOT NULL,
                    auth_json JSONB NOT NULL DEFAULT '{"mode":"none"}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS endpoints (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    collection_id TEXT,
                    ordinal INTEGER NOT NULL,
                    payload_json JSONB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS endpoint_migrations (
                    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                    migrated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_endpoints_project_order
                    ON endpoints(project_id, ordinal);
                CREATE INDEX IF NOT EXISTS idx_endpoints_project_keyset
                    ON endpoints(project_id, ordinal, id);
                CREATE TABLE IF NOT EXISTS test_cases (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    ordinal INTEGER NOT NULL,
                    payload_json JSONB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS general_case_collections (
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(project_id,id)
                );
                CREATE INDEX IF NOT EXISTS idx_general_case_collections_project
                    ON general_case_collections(project_id,LOWER(name));
                CREATE INDEX IF NOT EXISTS idx_test_cases_project_order
                    ON test_cases(project_id, ordinal);
                CREATE INDEX IF NOT EXISTS idx_test_cases_project_keyset
                    ON test_cases(project_id, ordinal, id);
                CREATE TABLE IF NOT EXISTS test_runs (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    case_ids_json JSONB NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_test_runs_project_name
                    ON test_runs(project_id, LOWER(name));
                CREATE INDEX IF NOT EXISTS idx_test_runs_project_updated
                    ON test_runs(project_id, updated_at);
                CREATE TABLE IF NOT EXISTS project_workspace_records (
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    record_type TEXT NOT NULL,
                    id TEXT NOT NULL,
                    payload_json JSONB NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY(project_id,record_type,id)
                );
                CREATE INDEX IF NOT EXISTS idx_workspace_records_type_updated
                    ON project_workspace_records(project_id,record_type,updated_at DESC);
                CREATE TABLE IF NOT EXISTS executions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    test_case_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    payload_json JSONB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_executions_project
                    ON executions(project_id, created_at);
                CREATE INDEX IF NOT EXISTS idx_executions_case
                    ON executions(project_id, test_case_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS generation_activity (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL,
                    payload_json JSONB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_generation_activity_project_time
                    ON generation_activity(project_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS test_case_generation_jobs (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    status TEXT NOT NULL,
                    payload_json JSONB NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_generation_jobs_project_updated
                    ON test_case_generation_jobs(project_id, updated_at DESC);
                CREATE TABLE IF NOT EXISTS project_chat_threads (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    model TEXT NOT NULL DEFAULT '',
                    context_summary TEXT NOT NULL DEFAULT '',
                    summary_through_ordinal INTEGER NOT NULL DEFAULT -1,
                    feature_brief TEXT NOT NULL DEFAULT '',
                    archived BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chat_threads_project_updated
                    ON project_chat_threads(project_id, archived, updated_at DESC);
                CREATE TABLE IF NOT EXISTS project_brief_scopes (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    scope_type TEXT NOT NULL,
                    name TEXT NOT NULL,
                    legacy_thread_id TEXT UNIQUE REFERENCES project_chat_threads(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_brief_scopes_project_name
                    ON project_brief_scopes(project_id, scope_type, LOWER(name)) WHERE scope_type<>'legacy';
                CREATE INDEX IF NOT EXISTS idx_brief_scopes_project_updated
                    ON project_brief_scopes(project_id, updated_at DESC);
                CREATE TABLE IF NOT EXISTS knowledge_hub_feature_services (
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    feature_scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    microservice_scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(feature_scope_id, microservice_scope_id)
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_hub_feature_services_project
                    ON knowledge_hub_feature_services(project_id, feature_scope_id);
                CREATE TABLE IF NOT EXISTS knowledge_hub_migrations (
                    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                    migrated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS project_brief_versions (
                    id TEXT PRIMARY KEY,
                    scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    version_number INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    is_current BOOLEAN NOT NULL DEFAULT FALSE,
                    source_thread_id TEXT REFERENCES project_chat_threads(id) ON DELETE SET NULL,
                    source_snapshot_json JSONB NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    UNIQUE(scope_id, version_number)
                );
                CREATE INDEX IF NOT EXISTS idx_brief_versions_scope
                    ON project_brief_versions(scope_id, version_number DESC);
                CREATE UNIQUE INDEX IF NOT EXISTS idx_brief_versions_one_current
                    ON project_brief_versions(scope_id) WHERE is_current=TRUE;
                CREATE TABLE IF NOT EXISTS project_chat_messages (
                    id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL REFERENCES project_chat_threads(id) ON DELETE CASCADE,
                    ordinal INTEGER NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    sources_json JSONB NOT NULL DEFAULT '[]',
                    endpoint_sources_json JSONB NOT NULL DEFAULT '[]',
                    provider_metadata_json JSONB NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    UNIQUE(thread_id, ordinal)
                );
                CREATE INDEX IF NOT EXISTS idx_chat_messages_thread_order
                    ON project_chat_messages(thread_id, ordinal);
                CREATE TABLE IF NOT EXISTS project_knowledge_entries (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Product knowledge',
                    content TEXT NOT NULL,
                    source_name TEXT NOT NULL DEFAULT 'User authored',
                    approved BOOLEAN NOT NULL DEFAULT TRUE,
                    retired BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_project_updated
                    ON project_knowledge_entries(project_id, retired, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_knowledge_search
                    ON project_knowledge_entries USING GIN (
                        to_tsvector('english', title || ' ' || category || ' ' || content)
                    );
                CREATE TABLE IF NOT EXISTS project_knowledge_submissions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    source_type TEXT NOT NULL,
                    source_name TEXT NOT NULL,
                    source_text TEXT NOT NULL,
                    thread_id TEXT REFERENCES project_chat_threads(id) ON DELETE SET NULL,
                    message_id TEXT,
                    question_id TEXT,
                    gist TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending_review',
                    proposal_json JSONB NOT NULL DEFAULT '[]',
                    conflicts_json JSONB NOT NULL DEFAULT '[]',
                    questions_json JSONB NOT NULL DEFAULT '[]',
                    extraction_error TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    reviewed_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_submissions_project
                    ON project_knowledge_submissions(project_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS project_knowledge_facts (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'confirmed',
                    active BOOLEAN NOT NULL DEFAULT TRUE,
                    source_submission_id TEXT NOT NULL REFERENCES project_knowledge_submissions(id),
                    source_proposal_id TEXT NOT NULL,
                    supersedes_fact_id TEXT REFERENCES project_knowledge_facts(id) ON DELETE SET NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_facts_project_scope
                    ON project_knowledge_facts(project_id, scope_id, active, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_knowledge_facts_search
                    ON project_knowledge_facts USING GIN (
                        to_tsvector('english', title || ' ' || content)
                    );
                CREATE TABLE IF NOT EXISTS project_knowledge_questions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    scope_id TEXT NOT NULL REFERENCES project_brief_scopes(id) ON DELETE CASCADE,
                    submission_id TEXT NOT NULL REFERENCES project_knowledge_submissions(id),
                    question TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open',
                    answer_submission_id TEXT REFERENCES project_knowledge_submissions(id),
                    answer_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_questions_project_scope
                    ON project_knowledge_questions(project_id, scope_id, status, created_at DESC);
                CREATE TABLE IF NOT EXISTS project_knowledge_events (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    submission_id TEXT REFERENCES project_knowledge_submissions(id) ON DELETE SET NULL,
                    event_type TEXT NOT NULL,
                    payload_json JSONB NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_knowledge_events_project
                    ON project_knowledge_events(project_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS test_case_revisions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    ordinal INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    source_activity_id TEXT NOT NULL,
                    previous_requirements TEXT NOT NULL DEFAULT '',
                    previous_release_notes TEXT NOT NULL DEFAULT '',
                    release_notes TEXT NOT NULL DEFAULT '',
                    case_ids_json JSONB NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    UNIQUE(project_id, ordinal)
                );
                CREATE TABLE IF NOT EXISTS app_state (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
                    token_hash TEXT PRIMARY KEY,
                    username TEXT NOT NULL,
                    expires_at BIGINT NOT NULL,
                    revoked BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_auth_refresh_expiry
                    ON auth_refresh_tokens(expires_at);
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'user',
                    is_active BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS project_members (
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    role TEXT NOT NULL DEFAULT 'editor',
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(project_id, user_id)
                );
                CREATE INDEX IF NOT EXISTS idx_project_members_user
                    ON project_members(user_id);
                CREATE TABLE IF NOT EXISTS collection_folders (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    ordinal INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_collection_folders_collection
                    ON collection_folders(collection_id, ordinal);
                CREATE TABLE IF NOT EXISTS project_environments (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    variables_json JSONB NOT NULL DEFAULT '[]',
                    is_active BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_project_environments_project
                    ON project_environments(project_id, name);
                CREATE TABLE IF NOT EXISTS endpoint_responses (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    status_code INTEGER NOT NULL,
                    headers_json JSONB NOT NULL DEFAULT '{}',
                    body TEXT NOT NULL DEFAULT '',
                    elapsed_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_endpoint_responses_endpoint
                    ON endpoint_responses(endpoint_id, created_at DESC);
                CREATE TABLE IF NOT EXISTS collection_runs (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    ordinal BIGINT NOT NULL,
                    collection_id TEXT,
                    folder_id TEXT,
                    name TEXT NOT NULL,
                    status TEXT NOT NULL,
                    message TEXT NOT NULL DEFAULT '',
                    started_at TEXT NOT NULL,
                    finished_at TEXT NOT NULL,
                    duration_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
                    summary_json JSONB NOT NULL DEFAULT '{}',
                    config_json JSONB NOT NULL DEFAULT '{}',
                    results_json JSONB NOT NULL DEFAULT '[]',
                    created_by TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_collection_runs_project
                    ON collection_runs(project_id, ordinal DESC, id DESC);
                CREATE TABLE IF NOT EXISTS business_requirements (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    content TEXT NOT NULL DEFAULT '',
                    run_requirements TEXT NOT NULL DEFAULT '',
                    effective_context TEXT NOT NULL DEFAULT '',
                    content_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_business_requirements_hash
                    ON business_requirements(project_id, content_hash);
                CREATE TABLE IF NOT EXISTS static_html_pages (
                    id TEXT PRIMARY KEY,
                    slug TEXT NOT NULL UNIQUE,
                    title TEXT NOT NULL,
                    hint TEXT NOT NULL DEFAULT '',
                    icon TEXT NOT NULL DEFAULT 'file',
                    serial_order INTEGER NOT NULL DEFAULT 100,
                    html_content TEXT NOT NULL,
                    project_ids_json JSONB NOT NULL DEFAULT '[]',
                    enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_static_html_pages_order
                    ON static_html_pages(serial_order, LOWER(title));
                """
            for statement in schema.split(";"):
                if statement.strip():
                    _execute(connection, statement)
            _execute(
                connection,
                "ALTER TABLE projects ADD COLUMN IF NOT EXISTS generation_order_json JSONB NOT NULL DEFAULT '[]'",
            )
            _execute(connection, "ALTER TABLE endpoints ADD COLUMN IF NOT EXISTS collection_id TEXT")
            _execute(connection, "ALTER TABLE endpoints ADD COLUMN IF NOT EXISTS folder_id TEXT")
            _execute(connection, "ALTER TABLE collections ADD COLUMN IF NOT EXISTS variables_json JSONB NOT NULL DEFAULT '[]'")
            _execute(connection, "ALTER TABLE collections ADD COLUMN IF NOT EXISTS auth_json JSONB NOT NULL DEFAULT '{\"mode\":\"none\"}'")
            _execute(connection, "ALTER TABLE collections ADD COLUMN IF NOT EXISTS scripts_json JSONB NOT NULL DEFAULT '{}'")
            _execute(connection, "ALTER TABLE project_brief_versions ADD COLUMN IF NOT EXISTS draft_event_id TEXT")
            _execute(connection, "ALTER TABLE project_brief_versions ADD COLUMN IF NOT EXISTS source_snapshot_json JSONB NOT NULL DEFAULT '{}'")
            _execute(connection, "ALTER TABLE test_case_revisions ADD COLUMN IF NOT EXISTS previous_release_notes TEXT NOT NULL DEFAULT ''")
            _execute(connection, "ALTER TABLE project_chat_messages ADD COLUMN IF NOT EXISTS sources_json JSONB NOT NULL DEFAULT '[]'")
            _execute(connection, "ALTER TABLE project_chat_messages ADD COLUMN IF NOT EXISTS endpoint_sources_json JSONB NOT NULL DEFAULT '[]'")
            _execute(connection, "ALTER TABLE project_chat_messages ADD COLUMN IF NOT EXISTS provider_metadata_json JSONB NOT NULL DEFAULT '{}'")
            _execute(connection, "ALTER TABLE project_chat_threads ADD COLUMN IF NOT EXISTS summary_through_ordinal INTEGER NOT NULL DEFAULT -1")
            _execute(connection, "CREATE INDEX IF NOT EXISTS idx_collections_project_order ON collections(project_id, ordinal)")
            _execute(connection, "CREATE INDEX IF NOT EXISTS idx_endpoints_collection_order ON endpoints(collection_id, ordinal)")
            _execute(connection, "CREATE INDEX IF NOT EXISTS idx_endpoints_folder_order ON endpoints(folder_id, ordinal)")
            _execute(connection, """
                DO $$ BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_endpoints_collection') THEN
                        ALTER TABLE endpoints ADD CONSTRAINT fk_endpoints_collection
                            FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE;
                    END IF;
                END $$;
            """)
            _execute(connection, """
                DO $$ BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_endpoints_folder') THEN
                        ALTER TABLE endpoints ADD CONSTRAINT fk_endpoints_folder
                            FOREIGN KEY (folder_id) REFERENCES collection_folders(id) ON DELETE SET NULL;
                    END IF;
                END $$;
            """)
        self.migrate_json_columns_to_jsonb()
        self.ensure_default_project()
        self.migrate_legacy_endpoints()
        self.migrate_legacy_chat_briefs()
        self.migrate_approved_knowledge_to_hub()
        self.migrate_general_case_collections()
        self.migrate_inline_business_requirements()
        self.migrate_inline_generation_requirements()
        self.repair_case_references()
        self.prune_generation_job_results()

    def json_column_types(self, connection) -> dict[tuple[str, str], str]:
        """Return the current data type of every registered JSON column.

        Args:
            connection: An open PostgreSQL connection.

        Returns:
            dict: ``(table, column) -> data_type``, for example ``"text"`` or ``"jsonb"``.
        """
        tables = sorted({table for table, _column, _default in JSONB_COLUMNS})
        rows = _execute(
            connection,
            "SELECT table_name,column_name,data_type FROM information_schema.columns "
            "WHERE table_schema=current_schema() AND table_name=ANY(?)",
            (tables,),
        ).fetchall()
        wanted = {(table, column) for table, column, _default in JSONB_COLUMNS}
        return {
            (row["table_name"], row["column_name"]): row["data_type"]
            for row in rows if (row["table_name"], row["column_name"]) in wanted
        }

    @staticmethod
    def _supports_input_validation(connection) -> bool:
        """Return whether the server has pg_input_is_valid (PostgreSQL 16 or later)."""
        return int(connection.info.server_version) >= 160000

    def repair_swapped_chat_metadata(self, connection) -> int:
        """Swap back chat rows whose provider metadata and timestamp were written in reverse.

        An older insert stored the timestamp in ``provider_metadata_json`` and the
        metadata in ``created_at``. Only rows where the metadata column is not JSON
        and the timestamp column is a JSON object are touched.

        Args:
            connection: An open connection; the metadata column must still be TEXT.

        Returns:
            int: Number of rows repaired.
        """
        result = _execute(
            connection,
            "UPDATE project_chat_messages "
            "SET provider_metadata_json=created_at, created_at=provider_metadata_json "
            "WHERE NOT pg_input_is_valid(provider_metadata_json,'jsonb') "
            "AND left(btrim(created_at),1)='{' AND pg_input_is_valid(created_at,'jsonb')",
        )
        return int(result.rowcount or 0)

    def migrate_json_columns_to_jsonb(self) -> dict:
        """Convert the JSON columns stored as TEXT to jsonb, one table at a time.

        Safe to run on every start: columns already jsonb are skipped, so a
        converted database costs one catalog query. Each table is converted in
        its own short transaction with a single ALTER TABLE, so the table is
        rewritten once. A table holding a value that is not valid JSON is left
        as TEXT and logged; the application reads both forms.

        Returns:
            dict: ``converted`` and ``left_as_text`` lists of ``table.column``,
            ``invalid`` counts per column, and ``repaired_chat_rows``.
        """
        report = {"converted": [], "left_as_text": [], "invalid": {}, "repaired_chat_rows": 0}
        with self.session() as connection:
            types = self.json_column_types(connection)
        pending: dict[str, list[tuple[str, str | None]]] = {}
        for table, column, default in JSONB_COLUMNS:
            if types.get((table, column)) == "text":
                pending.setdefault(table, []).append((column, default))
        for table, columns in pending.items():
            with self.session() as connection:
                _execute(connection, "SELECT pg_advisory_xact_lock(?)", (SCHEMA_LOCK_KEY,))
                # Another process may have converted it while this one waited.
                current = self.json_column_types(connection)
                columns = [(column, default) for column, default in columns
                           if current.get((table, column)) == "text"]
                if not columns:
                    continue
                validates = self._supports_input_validation(connection)
                if validates and table == "project_chat_messages" and any(
                    column == "provider_metadata_json" for column, _default in columns
                ):
                    report["repaired_chat_rows"] = self.repair_swapped_chat_metadata(connection)
                    if report["repaired_chat_rows"]:
                        logger.info("Repaired %s chat messages with swapped metadata and timestamp.",
                                    report["repaired_chat_rows"])
                if validates:
                    invalid = {}
                    for column, _default in columns:
                        count = _execute(
                            connection,
                            f"SELECT COUNT(*) AS count FROM {table} "
                            f"WHERE NULLIF(btrim({column}),'') IS NOT NULL "
                            f"AND NOT pg_input_is_valid({column},'jsonb')",
                        ).fetchone()["count"]
                        if count:
                            invalid[f"{table}.{column}"] = int(count)
                    if invalid:
                        report["invalid"].update(invalid)
                        report["left_as_text"].extend(f"{table}.{column}" for column, _default in columns)
                        for name, count in invalid.items():
                            logger.warning("Kept %s as TEXT: %s rows are not valid JSON. "
                                           "Fix them and restart to convert it to jsonb.", name, count)
                        continue
                clauses = []
                for column, default in columns:
                    fallback = default if default is not None else "{}"
                    clauses.append(f"ALTER COLUMN {column} DROP DEFAULT")
                    clauses.append(
                        f"ALTER COLUMN {column} TYPE jsonb "
                        f"USING COALESCE(NULLIF(btrim({column}),''),'{fallback}')::jsonb"
                    )
                    if default is not None:
                        clauses.append(f"ALTER COLUMN {column} SET DEFAULT '{default}'::jsonb")
                try:
                    with connection.transaction():
                        _execute(connection, f"ALTER TABLE {table} " + ", ".join(clauses))
                except psycopg.Error as exc:
                    # Only reached on PostgreSQL before 16, where values can't be
                    # validated up front. The savepoint keeps the table as it was.
                    report["left_as_text"].extend(f"{table}.{column}" for column, _default in columns)
                    logger.warning("Kept %s as TEXT: conversion to jsonb failed (%s).",
                                   table, str(exc).splitlines()[0])
                    continue
                report["converted"].extend(f"{table}.{column}" for column, _default in columns)
                logger.info("Converted %s to jsonb.", ", ".join(f"{table}.{column}" for column, _default in columns))
        return report

    def migrate_general_case_collections(self) -> None:
        """Seed collection groups from saved General cases without changing cases."""
        with self.session() as connection:
            # Run as a single statement. The previous Python loop made one
            # database round-trip per General case on every process startup,
            # which is especially slow through Neon's pooled endpoint.
            _execute(connection,
                "INSERT INTO general_case_collections(project_id,id,name,created_at) "
                "SELECT project_id, "
                "COALESCE(NULLIF(payload_json::jsonb->>'case_collection_id',''),?), "
                "COALESCE(NULLIF(BTRIM(payload_json::jsonb->>'case_collection_name'),''),?), ? "
                "FROM test_cases "
                "WHERE payload_json::jsonb->>'case_kind'='general' "
                "ON CONFLICT(project_id,id) DO NOTHING",
                ("__general_scenarios__", "General scenarios", _now()),
            )

    def list_general_case_collections(self, project_id: str) -> list[dict] | None:
        """List saved General scenario groups for a project."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT id,name,created_at FROM general_case_collections WHERE project_id=? "
                "ORDER BY LOWER(name),id", (project_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def create_general_case_collection(self, project_id: str, name: str) -> dict | None:
        """Persist an empty or populated General scenario collection."""
        name = str(name or "").strip()
        if not name:
            raise ValueError("Collection name is required.")
        if len(name) > 100:
            raise ValueError("Collection name must be 100 characters or fewer.")
        collection = {"id": str(uuid.uuid4()), "name": name, "created_at": _now()}
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(connection,
                "INSERT INTO general_case_collections(project_id,id,name,created_at) VALUES(?,?,?,?)",
                (project_id, collection["id"], name, collection["created_at"]),
            )
        return collection

    def migrate_approved_knowledge_to_hub(self) -> None:
        """Seed legacy durable documents and approved facts into Hub versions once.

        Existing brief versions and fact/submission rows remain untouched. The
        migration appends source-labeled content to a new current document
        version, making the Hub the active durable generation context.
        """
        with self.session() as connection:
            projects = _execute(connection, "SELECT id FROM projects").fetchall()
            for project in projects:
                project_id = str(project["id"])
                if _execute(connection, "SELECT 1 FROM knowledge_hub_migrations WHERE project_id=?", (project_id,)).fetchone():
                    continue
                scopes = _execute(connection,
                    "SELECT id,scope_type,name FROM project_brief_scopes WHERE project_id=? ORDER BY created_at,id",
                    (project_id,),
                ).fetchall()
                overview = next((row for row in scopes if row["scope_type"] == "project"), None)
                if overview:
                    legacy_versions = _execute(connection,
                        "SELECT s.name,v.content,v.source_thread_id,v.version_number FROM project_brief_scopes s "
                        "JOIN project_brief_versions v ON v.scope_id=s.id AND v.is_current=TRUE "
                        "WHERE s.project_id=? AND s.scope_type='legacy' ORDER BY s.created_at,s.id",
                        (project_id,),
                    ).fetchall()
                    facts_by_scope: dict[str, list[dict]] = {}
                    facts = _execute(connection,
                        "SELECT f.id,f.scope_id,f.title,f.content,f.status,f.source_submission_id,s.source_name "
                        "FROM project_knowledge_facts f JOIN project_knowledge_submissions s ON s.id=f.source_submission_id "
                        "WHERE f.project_id=? AND f.active=TRUE AND f.status IN ('confirmed','assumed') "
                        "ORDER BY f.created_at,f.id", (project_id,),
                    ).fetchall()
                    for fact in facts:
                        facts_by_scope.setdefault(str(fact["scope_id"]), []).append(dict(fact))
                    for scope in scopes:
                        scope_id = str(scope["id"])
                        current = _execute(connection,
                            "SELECT content FROM project_brief_versions WHERE scope_id=? AND is_current=TRUE",
                            (scope_id,),
                        ).fetchone()
                        additions = []
                        if scope["scope_type"] == "project":
                            for legacy in legacy_versions:
                                additions.append(
                                    f"### Imported legacy knowledge: {legacy['name']}\n\n{legacy['content']}"
                                )
                        scoped_facts = facts_by_scope.get(scope_id, [])
                        if scoped_facts:
                            additions.append("## Migrated reviewed knowledge\n\n" + "\n".join(
                                f"- **{fact['title']}** ({fact['status']}): {fact['content']} "
                                f"[source: {fact['source_name']}; fact_id: {fact['id']}; submission_id: {fact['source_submission_id']}]"
                                for fact in scoped_facts
                            ))
                        if not additions:
                            continue
                        content = str(current["content"] if current else "").strip()
                        content = "\n\n".join(part for part in [content, *additions] if part)
                        now = _now()
                        version_number = _execute(connection,
                            "SELECT COALESCE(MAX(version_number),0)+1 AS next_version FROM project_brief_versions WHERE scope_id=?",
                            (scope_id,),
                        ).fetchone()["next_version"]
                        _execute(connection, "UPDATE project_brief_versions SET is_current=FALSE WHERE scope_id=?", (scope_id,))
                        _execute(connection,
                            "INSERT INTO project_brief_versions(id,scope_id,version_number,content,is_current,created_at) VALUES(?,?,?,?,TRUE,?)",
                            (str(uuid.uuid4()), scope_id, version_number, content, now),
                        )
                        _execute(connection,
                            "UPDATE project_brief_scopes SET updated_at=? WHERE id=?", (now, scope_id),
                        )
                _execute(connection,
                    "INSERT INTO knowledge_hub_migrations(project_id,migrated_at) VALUES(?,?)",
                    (project_id, _now()),
                )

    def list_knowledge_hub_scopes(self, project_id: str) -> list[dict] | None:
        """List Hub pages with reusable microservice links for each feature."""
        scopes = self.list_project_brief_scopes(project_id)
        if scopes is None:
            return None
        with self.session() as connection:
            links = _execute(connection,
                "SELECT feature_scope_id,microservice_scope_id FROM knowledge_hub_feature_services WHERE project_id=?",
                (project_id,),
            ).fetchall()
        by_feature: dict[str, list[str]] = {}
        for link in links:
            by_feature.setdefault(str(link["feature_scope_id"]), []).append(str(link["microservice_scope_id"]))
        for scope in scopes:
            scope["microservice_scope_ids"] = by_feature.get(str(scope["id"]), [])
        return scopes

    def set_knowledge_hub_feature_services(
        self, project_id: str, feature_scope_id: str, microservice_scope_ids: list[str],
    ) -> list[str] | None:
        """Replace a feature's linked microservices after validating page types."""
        selected = list(dict.fromkeys(str(value) for value in microservice_scope_ids))
        with self.session() as connection:
            feature = _execute(connection,
                "SELECT id,name FROM project_brief_scopes WHERE project_id=? AND id=? AND scope_type='feature'",
                (project_id, feature_scope_id),
            ).fetchone()
            if not feature:
                return None
            previous = [dict(row) for row in _execute(connection,
                "SELECT s.id,s.name FROM knowledge_hub_feature_services h "
                "JOIN project_brief_scopes s ON s.id=h.microservice_scope_id "
                "WHERE h.project_id=? AND h.feature_scope_id=? ORDER BY s.name,s.id",
                (project_id, feature_scope_id),
            ).fetchall()]
            if selected:
                rows = _execute(connection,
                    "SELECT id,name FROM project_brief_scopes WHERE project_id=? AND scope_type='microservice' AND id=ANY(?)",
                    (project_id, selected),
                ).fetchall()
                if {str(row["id"]) for row in rows} != set(selected):
                    raise ValueError("Every linked page must be a microservice in this project.")
            _execute(connection,
                "DELETE FROM knowledge_hub_feature_services WHERE project_id=? AND feature_scope_id=?",
                (project_id, feature_scope_id),
            )
            for service_id in selected:
                _execute(connection,
                    "INSERT INTO knowledge_hub_feature_services(project_id,feature_scope_id,microservice_scope_id,created_at) VALUES(?,?,?,?)",
                    (project_id, feature_scope_id, service_id, _now()),
                )
            selected_rows = [dict(row) for row in _execute(connection,
                "SELECT id,name FROM project_brief_scopes WHERE project_id=? AND id=ANY(?) ORDER BY name,id",
                (project_id, selected or ["__none__"]),
            ).fetchall()] if selected else []
            if {str(item["id"]) for item in previous} != set(selected):
                self._insert_knowledge_hub_event(connection, project_id, "hub_feature_services_updated", {
                    "feature_scope_id": feature_scope_id,
                    "feature_name": feature["name"],
                    "previous_microservices": previous,
                    "microservices": selected_rows,
                })
        return selected

    @staticmethod
    def _insert_knowledge_hub_event(connection, project_id: str, event_type: str, payload: dict) -> dict:
        """Append one Knowledge Hub event inside the caller's transaction."""
        event = {
            "id": str(uuid.uuid4()), "project_id": project_id,
            "event_type": event_type, "payload": payload, "created_at": _now(),
        }
        _execute(connection,
            "INSERT INTO project_knowledge_events(id,project_id,submission_id,event_type,payload_json,created_at) "
            "VALUES(?,?,NULL,?,?,?)",
            (event["id"], project_id, event_type, Database._encode(payload), event["created_at"]),
        )
        return event

    def record_knowledge_hub_event(self, project_id: str, event_type: str, payload: dict) -> dict | None:
        """Persist an append-only Hub operation or draft event for the project."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            return self._insert_knowledge_hub_event(connection, project_id, event_type, payload)

    def save_knowledge_hub_update(
        self, project_id: str, pages: list[dict], source_thread_id: str | None,
        draft_event_id: str | None = None,
    ) -> list[dict] | None:
        """Append several reviewed page versions atomically as one Hub update."""
        if not pages or len({str(item.get("scope_id")) for item in pages}) != len(pages):
            raise ValueError("Choose one version per Hub page.")
        now = _now()
        saved = []
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            if source_thread_id and not _execute(connection,
                "SELECT 1 FROM project_chat_threads WHERE project_id=? AND id=? AND archived=FALSE",
                (project_id, source_thread_id),
            ).fetchone():
                return None
            ids = [str(item.get("scope_id") or "") for item in pages]
            owned = _execute(connection,
                "SELECT id,name,scope_type FROM project_brief_scopes WHERE project_id=? AND id=ANY(?) AND scope_type<>'legacy'",
                (project_id, ids),
            ).fetchall()
            owned_by_id = {str(row["id"]): dict(row) for row in owned}
            if set(owned_by_id) != set(ids):
                return None
            for item in pages:
                scope_id = str(item["scope_id"])
                content = str(item.get("content") or "").strip()
                if not content:
                    raise ValueError("Hub page content cannot be empty.")
                number = _execute(connection,
                    "SELECT COALESCE(MAX(version_number),0)+1 AS next_version FROM project_brief_versions WHERE scope_id=?",
                    (scope_id,),
                ).fetchone()["next_version"]
                _execute(connection, "UPDATE project_brief_versions SET is_current=FALSE WHERE scope_id=?", (scope_id,))
                version = {"id": str(uuid.uuid4()), "scope_id": scope_id, "version_number": number,
                           "content": content, "source_thread_id": source_thread_id,
                           "draft_event_id": draft_event_id, "created_at": now,
                           "is_current": True, "source_snapshot": item.get("source_snapshot") or {}}
                _execute(connection,
                    "INSERT INTO project_brief_versions(id,scope_id,version_number,content,is_current,source_thread_id,draft_event_id,source_snapshot_json,created_at) VALUES(?,?,?,?,TRUE,?,?,?,?)",
                    (version["id"], scope_id, number, content, source_thread_id, draft_event_id,
                     self._encode(version["source_snapshot"]), now),
                )
                _execute(connection, "UPDATE project_brief_scopes SET updated_at=? WHERE id=?", (now, scope_id))
                saved.append(version)
            self._insert_knowledge_hub_event(connection, project_id, "hub_update_saved", {
                "source_thread_id": source_thread_id,
                "draft_event_id": draft_event_id,
                "pages": [{
                    **owned_by_id[str(version["scope_id"])],
                    "scope_id": str(version["scope_id"]),
                    "version_id": str(version["id"]),
                    "version_number": int(version["version_number"]),
                    "content": version["content"],
                    "source_snapshot": version["source_snapshot"],
                } for version in saved],
            })
        return saved

    def restore_knowledge_hub_version(self, project_id: str, scope_id: str, version_id: str) -> dict | None:
        """Restore old content by appending a new version rather than mutating history."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT v.content,v.source_snapshot_json FROM project_brief_versions v JOIN project_brief_scopes s ON s.id=v.scope_id "
                "WHERE s.project_id=? AND s.id=? AND v.id=? AND s.scope_type<>'legacy'",
                (project_id, scope_id, version_id),
            ).fetchone()
        if not row:
            return None
        try:
            source_snapshot = _json_value(row["source_snapshot_json"], {})
        except (TypeError, json.JSONDecodeError):
            source_snapshot = {}
        return self.save_project_brief_version(
            project_id, scope_id, str(row["content"]), source_snapshot=source_snapshot,
        )

    def migrate_legacy_chat_briefs(self) -> None:
        """Preserve existing thread briefs as independent project brief scopes."""
        with self.session() as connection:
            projects = _execute(connection, "SELECT id FROM projects").fetchall()
            for project in projects:
                project_id = str(project["id"])
                overview = _execute(
                    connection,
                    "SELECT id FROM project_brief_scopes WHERE project_id=? AND scope_type='project' LIMIT 1",
                    (project_id,),
                ).fetchone()
                if not overview:
                    now = _now()
                    _execute(connection,
                        "INSERT INTO project_brief_scopes(id,project_id,scope_type,name,created_at,updated_at) "
                        "VALUES(?,?,?,?,?,?)",
                        (str(uuid.uuid4()), project_id, "project", "Project overview", now, now),
                    )
                threads = _execute(
                    connection,
                    "SELECT id,title,feature_brief FROM project_chat_threads "
                    "WHERE project_id=? AND feature_brief<>'' ORDER BY created_at,id",
                    (project_id,),
                ).fetchall()
                for thread in threads:
                    linked = _execute(
                        connection,
                        "SELECT id FROM project_brief_scopes WHERE legacy_thread_id=?",
                        (thread["id"],),
                    ).fetchone()
                    if linked:
                        continue
                    now = _now()
                    scope_id = str(uuid.uuid4())
                    scope_name = f"Legacy brief · {str(thread['title'] or 'Project chat')[:160]}"
                    _execute(connection,
                        "INSERT INTO project_brief_scopes(id,project_id,scope_type,name,legacy_thread_id,created_at,updated_at) "
                        "VALUES(?,?,?,?,?,?,?)",
                        (scope_id, project_id, "legacy", scope_name, thread["id"], now, now),
                    )
                    _execute(connection,
                        "INSERT INTO project_brief_versions(id,scope_id,version_number,content,is_current,source_thread_id,created_at) "
                        "VALUES(?,?,?,?,?,?,?)",
                        (str(uuid.uuid4()), scope_id, 1, thread["feature_brief"], True, thread["id"], now),
                    )

    def list_project_brief_scopes(self, project_id: str) -> list[dict] | None:
        """List project brief scopes with their current version and version count."""
        if self.ensure_project_overview_scope(project_id) is None:
            return None
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT s.id,s.project_id,s.scope_type,s.name,s.created_at,s.updated_at,"
                "v.id AS current_version_id,v.version_number AS current_version_number,"
                "v.content AS current_content,v.created_at AS current_version_created_at,"
                "v.source_snapshot_json AS current_source_snapshot_json,"
                "(SELECT COUNT(*) FROM project_brief_versions allv WHERE allv.scope_id=s.id) AS version_count "
                "FROM project_brief_scopes s LEFT JOIN project_brief_versions v "
                "ON v.scope_id=s.id AND v.is_current=TRUE WHERE s.project_id=? "
                "ORDER BY CASE s.scope_type WHEN 'project' THEN 0 WHEN 'feature' THEN 1 "
                "WHEN 'microservice' THEN 2 ELSE 3 END, LOWER(s.name),s.id",
                (project_id,),
            ).fetchall()
        scopes = []
        for row in rows:
            scope = dict(row)
            try:
                scope["current_source_snapshot"] = _json_value(scope.pop("current_source_snapshot_json"), {})
            except (TypeError, json.JSONDecodeError):
                scope["current_source_snapshot"] = {}
                scope.pop("current_source_snapshot_json", None)
            scopes.append(scope)
        return scopes

    def ensure_project_overview_scope(self, project_id: str) -> dict | None:
        """Return or create the empty project-wide Hub scope without adding content."""
        with self.session() as connection:
            _execute(connection, "SELECT pg_advisory_xact_lock(hashtext(?))", (project_id,))
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            row = _execute(connection,
                "SELECT id,name,created_at,updated_at FROM project_brief_scopes "
                "WHERE project_id=? AND scope_type='project' LIMIT 1",
                (project_id,),
            ).fetchone()
            if row:
                return {**dict(row), "project_id": project_id, "scope_type": "project"}
            now = _now()
            scope = {
                "id": str(uuid.uuid4()), "project_id": project_id,
                "scope_type": "project", "name": "Project knowledge",
                "created_at": now, "updated_at": now,
            }
            _execute(connection,
                "INSERT INTO project_brief_scopes(id,project_id,scope_type,name,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?)",
                (scope["id"], project_id, "project", scope["name"], now, now),
            )
            return scope

    def get_project_brief_scope(self, project_id: str, scope_id: str) -> dict | None:
        """Fetch one project-owned brief scope and its current version."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT s.id,s.project_id,s.scope_type,s.name,s.created_at,s.updated_at,"
                "v.id AS current_version_id,v.version_number AS current_version_number,"
                "v.content AS current_content,v.created_at AS current_version_created_at "
                "FROM project_brief_scopes s LEFT JOIN project_brief_versions v "
                "ON v.scope_id=s.id AND v.is_current=TRUE WHERE s.project_id=? AND s.id=?",
                (project_id, scope_id),
            ).fetchone()
        return dict(row) if row else None

    def create_project_brief_scope(self, project_id: str, scope_type: str, name: str) -> dict | None:
        """Create a durable project, feature, or microservice brief scope."""
        now = _now()
        scope = {
            "id": str(uuid.uuid4()), "project_id": project_id,
            "scope_type": scope_type, "name": name.strip(),
            "created_at": now, "updated_at": now,
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(connection,
                "INSERT INTO project_brief_scopes(id,project_id,scope_type,name,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?)",
                (scope["id"], project_id, scope_type, scope["name"], now, now),
            )
        return scope

    def list_project_brief_versions(self, project_id: str, scope_id: str) -> list[dict] | None:
        """List versions only when the requested scope belongs to the project."""
        with self.session() as connection:
            if not _execute(connection,
                "SELECT 1 FROM project_brief_scopes WHERE project_id=? AND id=?",
                (project_id, scope_id),
            ).fetchone():
                return None
            rows = _execute(connection,
                "SELECT v.* FROM project_brief_versions v JOIN project_brief_scopes s ON s.id=v.scope_id "
                "WHERE s.project_id=? AND s.id=? ORDER BY v.version_number DESC",
                (project_id, scope_id),
            ).fetchall()
        versions = []
        for row in rows:
            version = dict(row)
            try:
                version["source_snapshot"] = _json_value(version.pop("source_snapshot_json", "{}"), {})
            except (TypeError, json.JSONDecodeError):
                version["source_snapshot"] = {}
                version.pop("source_snapshot_json", None)
            versions.append(version)
        return versions

    def get_project_knowledge_rollup_sources(self, project_id: str) -> dict | None:
        """Return current feature/service pages and a compact API inventory snapshot."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            page_rows = _execute(connection,
                "SELECT s.id,s.scope_type,s.name,v.id AS version_id,v.version_number,v.content "
                "FROM project_brief_scopes s LEFT JOIN project_brief_versions v "
                "ON v.scope_id=s.id AND v.is_current=TRUE "
                "WHERE s.project_id=? AND s.scope_type IN ('feature','microservice') "
                "ORDER BY s.scope_type,LOWER(s.name),s.id",
                (project_id,),
            ).fetchall()
            collection_rows = _execute(connection,
                "SELECT id,name FROM collections WHERE project_id=? ORDER BY LOWER(name),id",
                (project_id,),
            ).fetchall()
            endpoint_rows = _execute(connection,
                "SELECT id,collection_id,payload_json FROM endpoints WHERE project_id=? ORDER BY collection_id,id",
                (project_id,),
            ).fetchall()
            link_rows = _execute(connection,
                "SELECT feature_scope_id,microservice_scope_id FROM knowledge_hub_feature_services "
                "WHERE project_id=? ORDER BY feature_scope_id,microservice_scope_id",
                (project_id,),
            ).fetchall()
        pages = [dict(row) for row in page_rows]
        inventories = {str(row["id"]): {
            "id": str(row["id"]), "name": str(row["name"]), "endpoints": [],
        } for row in collection_rows}
        inventories.setdefault("__unassigned__", {
            "id": "", "name": "Unassigned endpoints", "endpoints": [],
        })
        for row in endpoint_rows:
            endpoint = self._decode(row["payload_json"])
            collection_id = str(row["collection_id"] or "")
            bucket_id = collection_id or "__unassigned__"
            if bucket_id not in inventories:
                inventories[bucket_id] = {
                    "id": collection_id, "name": "Unassigned endpoints", "endpoints": [],
                }
            inventories[bucket_id]["endpoints"].append({
                "id": str(row["id"]), "name": str(endpoint.get("name") or "Untitled request"),
                "method": str(endpoint.get("method") or "GET").upper(),
                "url": str(endpoint.get("url") or ""),
            })
        inventory = [item for item in inventories.values() if item["endpoints"] or item["id"]]
        feature_services = [{
            "feature_scope_id": str(row["feature_scope_id"]),
            "microservice_scope_id": str(row["microservice_scope_id"]),
        } for row in link_rows]
        snapshot = {
            "page_versions": [{"scope_id": str(item["id"]), "version_id": item.get("version_id")}
                              for item in pages],
            "api_inventory": inventory,
            "feature_services": feature_services,
        }
        return {
            "pages": pages, "api_inventory": inventory,
            "feature_services": feature_services, "source_snapshot": snapshot,
        }

    def save_project_brief_version(
        self, project_id: str, scope_id: str, content: str, source_thread_id: str | None = None,
        source_snapshot: dict | None = None,
    ) -> dict | None:
        """Append a reviewed brief version and atomically make it current."""
        now = _now()
        version = {
            "id": str(uuid.uuid4()), "scope_id": scope_id, "content": content,
            "source_thread_id": source_thread_id, "source_snapshot": source_snapshot or {}, "created_at": now,
        }
        with self.session() as connection:
            scope = _execute(connection,
                "SELECT id FROM project_brief_scopes WHERE project_id=? AND id=?",
                (project_id, scope_id),
            ).fetchone()
            if not scope:
                return None
            if source_thread_id and not _execute(connection,
                "SELECT 1 FROM project_chat_threads WHERE project_id=? AND id=?",
                (project_id, source_thread_id),
            ).fetchone():
                return None
            number = _execute(connection,
                "SELECT COALESCE(MAX(version_number),0)+1 AS next_version FROM project_brief_versions WHERE scope_id=?",
                (scope_id,),
            ).fetchone()["next_version"]
            _execute(connection,
                "UPDATE project_brief_versions SET is_current=FALSE WHERE scope_id=?",
                (scope_id,),
            )
            _execute(connection,
                "INSERT INTO project_brief_versions(id,scope_id,version_number,content,is_current,source_thread_id,source_snapshot_json,created_at) "
                "VALUES(?,?,?,?,TRUE,?,?,?)",
                (version["id"], scope_id, number, content, source_thread_id,
                 self._encode(version["source_snapshot"]), now),
            )
            _execute(connection,
                "UPDATE project_brief_scopes SET updated_at=? WHERE id=? AND project_id=?",
                (now, scope_id, project_id),
            )
        return {**version, "version_number": number, "is_current": True}

    def restore_project_brief_version(self, project_id: str, scope_id: str, version_id: str) -> dict | None:
        """Make an existing immutable version current without deleting later versions."""
        now = _now()
        with self.session() as connection:
            version = _execute(connection,
                "SELECT v.* FROM project_brief_versions v JOIN project_brief_scopes s ON s.id=v.scope_id "
                "WHERE s.project_id=? AND s.id=? AND v.id=?",
                (project_id, scope_id, version_id),
            ).fetchone()
            if not version:
                return None
            _execute(connection, "UPDATE project_brief_versions SET is_current=FALSE WHERE scope_id=?", (scope_id,))
            _execute(connection, "UPDATE project_brief_versions SET is_current=TRUE WHERE id=?", (version_id,))
            _execute(connection, "UPDATE project_brief_scopes SET updated_at=? WHERE id=?", (now, scope_id))
        return {**dict(version), "is_current": True}

    def get_current_project_brief_context(self, project_id: str, selected_scope_ids: list[str]) -> list[dict] | None:
        """Return explicitly selected Hub scopes at their current versions."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            selected_ids = list(dict.fromkeys(str(item) for item in selected_scope_ids))
            if not selected_ids:
                return []
            rows = _execute(connection,
                "SELECT s.id AS scope_id,s.scope_type,s.name AS scope_name,v.id AS version_id,"
                "v.version_number,v.content,v.created_at FROM project_brief_scopes s "
                "LEFT JOIN project_brief_versions v ON v.scope_id=s.id AND v.is_current=TRUE "
                "WHERE s.project_id=? AND s.id=ANY(?) ORDER BY CASE s.scope_type WHEN 'project' THEN 0 ELSE 1 END,LOWER(s.name)",
                (project_id, selected_ids),
            ).fetchall()
            if len(rows) != len(selected_ids):
                return []
        return [dict(row) for row in rows if row["version_id"] and row["content"].strip()]

    def migrate_legacy_endpoints(self) -> None:
        """Move each project's pre-collection endpoints into one saved collection once."""
        with self.session() as connection:
            projects = _execute(connection, "SELECT id FROM projects").fetchall()
            for project in projects:
                project_id = project["id"]
                migrated = _execute(
                    connection,
                    "SELECT 1 FROM endpoint_migrations WHERE project_id=?",
                    (project_id,),
                ).fetchone()
                if migrated:
                    continue
                rows = _execute(
                    connection,
                    "SELECT id, ordinal, payload_json FROM endpoints WHERE project_id=? AND collection_id IS NULL ORDER BY ordinal, id",
                    (project_id,),
                ).fetchall()
                if rows:
                    collection = _execute(
                        connection,
                        "SELECT id FROM collections WHERE project_id=? AND name='Imported Endpoints' ORDER BY ordinal LIMIT 1",
                        (project_id,),
                    ).fetchone()
                    if collection:
                        collection_id = collection["id"]
                    else:
                        collection_id = str(uuid.uuid4())
                        ordinal = _execute(
                            connection,
                            "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM collections WHERE project_id=?",
                            (project_id,),
                        ).fetchone()["ordinal"]
                        now = _now()
                        _execute(
                            connection,
                            "INSERT INTO collections(id,project_id,name,ordinal,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                            (collection_id, project_id, "Imported Endpoints", ordinal, now, now),
                        )
                    for row in rows:
                        payload = self._decode(row["payload_json"])
                        payload["collection_id"] = collection_id
                        payload.setdefault("include_for_generation", payload.get("include", True))
                        _execute(
                            connection,
                            "UPDATE endpoints SET collection_id=?, payload_json=? WHERE id=?",
                            (collection_id, self._encode(payload), row["id"]),
                        )
                _execute(
                    connection,
                    "INSERT INTO endpoint_migrations(project_id,migrated_at) VALUES(?,?) ON CONFLICT(project_id) DO NOTHING",
                    (project_id, _now()),
                )

    def ensure_default_project(self) -> str:
        """Create the standalone project when none exists and return its ID."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT id FROM projects WHERE is_default = TRUE ORDER BY created_at LIMIT 1"
            ).fetchone()
            if row:
                return row["id"]
            project_id = str(uuid.uuid4())
            now = _now()
            _execute(connection,
                "INSERT INTO projects(id, name, description, is_default, created_at, updated_at) VALUES(?,?,?,?,?,?)",
                (project_id, "Default Project", "Standalone generated tests and endpoints", True, now, now),
            )
            _execute(connection,
                "INSERT INTO app_state(key, value) VALUES('current_project_id', ?) ON CONFLICT(key) DO NOTHING",
                (project_id,),
            )
            return project_id

    @staticmethod
    def _decode(payload: str) -> dict:
        """Decode a persisted JSON object from a jsonb value or legacy JSON text."""
        if isinstance(payload, (bytes, bytearray, memoryview)):
            payload = bytes(payload).decode("utf-8")
        return json.loads(payload) if isinstance(payload, str) else payload

    @staticmethod
    def _encode(payload: dict) -> str:
        """Encode an API payload as compact UTF-8 JSON that jsonb accepts.

        The text form is sent for jsonb and legacy TEXT columns alike: psycopg
        passes strings untyped, so PostgreSQL parses it into the column's type.
        jsonb rejects the NUL character, so any is replaced first.
        """
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if "\\u0000" in text:
            text = json.dumps(_strip_nul(payload), ensure_ascii=False, separators=(",", ":"))
        return text

    def project_exists(self, project_id: str) -> bool:
        """Return whether a project exists without loading any child records."""
        with self.session() as connection:
            return bool(_execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone())

    def get_project_summary(self, project_id: str) -> dict | None:
        """Return project metadata and child counts without loading payload JSON."""
        with self.session() as connection:
            project = _execute(
                connection,
                "SELECT id,name,description,created_at,updated_at,generation_order_json FROM projects WHERE id=?",
                (project_id,),
            ).fetchone()
            if not project:
                return None
            summary = dict(project)
            try:
                summary["generation_order_ids"] = _json_value(summary.pop("generation_order_json", "[]"), [])
            except (TypeError, json.JSONDecodeError):
                summary["generation_order_ids"] = []
                summary.pop("generation_order_json", None)
            tables = (
                ("collections", "collections"),
                ("endpoints", "endpoints"),
                ("test_cases", "test_cases"),
                ("revisions", "test_case_revisions"),
                ("suites", "test_runs"),
                ("executions", "executions"),
            )
            # One round trip for all six counts.
            row = _execute(
                connection,
                "SELECT " + ",".join(
                    f"(SELECT COUNT(*) FROM {table} WHERE project_id=?) AS {key}" for key, table in tables
                ),
                tuple(project_id for _ in tables),
            ).fetchone()
            summary["counts"] = {key: int(row[key] or 0) for key, _ in tables}
            return summary

    def list_collections(self, project_id: str, include_requests: bool = True) -> list[dict]:
        """Return collection metadata, optionally including ordered request payloads."""
        with self.session() as connection:
            collections = _execute(
                connection,
                "SELECT * FROM collections WHERE project_id=? ORDER BY ordinal,id",
                (project_id,),
            ).fetchall()
            result = []
            for collection in collections:
                item = dict(collection)
                try:
                    item["auth"] = _json_value(item.pop("auth_json", "{\"mode\":\"none\"}"), {'mode': 'none'})
                    if not isinstance(item["auth"], dict):
                        item["auth"] = {"mode": "none"}
                except (TypeError, json.JSONDecodeError):
                    item["auth"] = {"mode": "none"}
                    item.pop("auth_json", None)
                try:
                    item["variables"] = _json_value(item.pop("variables_json", "[]"), [])
                    if not isinstance(item["variables"], list):
                        item["variables"] = []
                except (TypeError, json.JSONDecodeError):
                    item["variables"] = []
                    item.pop("variables_json", None)
                item["scripts"] = _collection_scripts(item.pop("scripts_json", None))
                item["folders"] = [
                    dict(folder_row) for folder_row in _execute(
                        connection,
                        "SELECT id,project_id,collection_id,name,ordinal,created_at,updated_at "
                        "FROM collection_folders WHERE collection_id=? ORDER BY ordinal,id",
                        (item["id"],),
                    ).fetchall()
                ]
                item["request_count"] = _execute(
                    connection,
                    "SELECT COUNT(*) AS count FROM endpoints WHERE collection_id=?",
                    (item["id"],),
                ).fetchone()["count"]
                item["requests"] = []
                if include_requests:
                    item["requests"] = [
                        {**self._decode(row["payload_json"]), "folder_id": row["folder_id"]}
                        for row in _execute(
                            connection,
                            "SELECT payload_json,folder_id FROM endpoints WHERE collection_id=? ORDER BY ordinal,id",
                            (item["id"],),
                        ).fetchall()
                    ]
                result.append(item)
            return result

    def list_project_endpoints(
        self, project_id: str, collection_id: str | None = None,
        limit: int = LIST_PAGE_MAX, offset: int = 0, search: str | None = None,
        cursor: str | None = None,
    ) -> dict | None:
        """Return one page of saved endpoints, in project order.

        With ``cursor`` the page starts after the row the cursor names
        (keyset paging) and ``offset`` is ignored; without it, ``offset``
        works as before. ``next_cursor`` names the next page, or is None on
        the last one.

        Raises:
            InvalidCursorError: When ``cursor`` is malformed.
        """
        limit = max(1, min(int(limit), LIST_PAGE_MAX))
        offset = max(0, int(offset))
        after = decode_list_cursor(cursor) if cursor else None
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            clauses = ["e.project_id=?"]
            params: list[object] = [project_id]
            if collection_id:
                clauses.append("e.collection_id=?")
                params.append(collection_id)
            if search:
                # payload_json is jsonb; lower() needs text.
                clauses.append("LOWER(e.payload_json::text) LIKE ?")
                params.append("%" + search.casefold() + "%")
            where = " AND ".join(clauses)
            total = _execute(connection, f"SELECT COUNT(*) AS count FROM endpoints e WHERE {where}", params).fetchone()["count"]
            page_where, page_params = where, list(params)
            if after:
                page_where += " AND (e.ordinal,e.id) > (?,?)"
                page_params.extend(after)
            rows = _execute(
                connection,
                f"SELECT e.id,e.collection_id,e.folder_id,e.ordinal,e.payload_json FROM endpoints e WHERE {page_where} "
                "ORDER BY e.ordinal,e.id LIMIT ? OFFSET ?",
                [*page_params, limit + 1, 0 if after else offset],
            ).fetchall()
            next_cursor = None
            if len(rows) > limit:
                rows = rows[:limit]
                next_cursor = encode_list_cursor(rows[-1]["ordinal"], rows[-1]["id"])
            endpoints = [
                {**self._decode(row["payload_json"]), "id": row["id"], "collection_id": row["collection_id"], "folder_id": row["folder_id"]}
                for row in rows
            ]
            return {
                "endpoints": endpoints, "total": total, "limit": limit,
                "offset": 0 if after else offset, "next_cursor": next_cursor,
            }

    def list_project_test_cases(self, project_id: str, limit: int = 5000, offset: int = 0) -> dict | None:
        """Return saved test cases as an independent paginated project slice."""
        limit = max(1, min(int(limit), 5000))
        offset = max(0, int(offset))
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            total = _execute(connection, "SELECT COUNT(*) AS count FROM test_cases WHERE project_id=?", (project_id,)).fetchone()["count"]
            rows = _execute(
                connection,
                "SELECT payload_json FROM test_cases WHERE project_id=? ORDER BY ordinal,id LIMIT ? OFFSET ?",
                (project_id, limit, offset),
            ).fetchall()
            return {
                "test_cases": [self._decode(row["payload_json"]) for row in rows],
                "total": total, "limit": limit, "offset": offset,
            }

    def list_project_test_cases_json(
        self, project_id: str, limit: int = LIST_PAGE_MAX, offset: int = 0,
        include_total: bool = True, cursor: str | None = None, view: str = "full",
    ) -> str | None:
        """Return one page of the test-case envelope as a JSON string.

        Test-case payloads are already stored as JSON, so this HTTP path
        joins them without decoding and re-encoding each case. With ``cursor``
        the page starts after the row the cursor names (keyset paging) and
        ``offset`` is ignored. ``next_cursor`` names the next page, or is null
        on the last one. ``view="list"`` trims each case in SQL (see
        ``CASE_LIST_OMITTED_KEYS`` and ``ENDPOINT_COPY_OMITTED_KEYS``).

        Raises:
            InvalidCursorError: When ``cursor`` is malformed.
        """
        limit = max(1, min(int(limit), LIST_PAGE_MAX))
        offset = max(0, int(offset))
        after = decode_list_cursor(cursor) if cursor else None
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            total = None
            if include_total:
                total = _execute(
                    connection,
                    "SELECT COUNT(*) AS count FROM test_cases WHERE project_id=?",
                    (project_id,),
                ).fetchone()["count"]
            where = "t.project_id=?"
            params: list[object] = [project_id]
            if after:
                where += " AND (t.ordinal,t.id) > (?,?)"
                params.extend(after)
            if view == "list":
                # The projection reads the column as jsonb through c.payload.
                select = (
                    f"SELECT t.id,t.ordinal,{_CASE_LIST_PROJECTION} AS payload_json FROM test_cases t "
                    "CROSS JOIN LATERAL (SELECT t.payload_json::jsonb AS payload) c "
                )
            else:
                # ::text keeps this a string for both jsonb and legacy TEXT columns.
                select = "SELECT t.id,t.ordinal,t.payload_json::text AS payload_json FROM test_cases t "
            rows = _execute(
                connection,
                select + f"WHERE {where} ORDER BY t.ordinal,t.id LIMIT ? OFFSET ?",
                [*params, limit + 1, 0 if after else offset],
            ).fetchall()
            next_cursor = None
            if len(rows) > limit:
                rows = rows[:limit]
                next_cursor = encode_list_cursor(rows[-1]["ordinal"], rows[-1]["id"])
            payloads = []
            for row in rows:
                raw = str(row["payload_json"] or "{}").strip()
                # Stored payloads are written by the application and should
                # already be valid JSON objects. Keep a safe fallback for an
                # old malformed row rather than corrupting the response body.
                if not (raw.startswith("{") and raw.endswith("}")):
                    try:
                        raw = json.dumps(self._decode(raw), ensure_ascii=False, separators=(",", ":"))
                    except (TypeError, json.JSONDecodeError):
                        raw = "{}"
                payloads.append(raw)
            fields = [f'"test_cases":[{",".join(payloads)}]']
            if include_total:
                fields.append(f'"total":{int(total or 0)}')
            fields.extend((
                f'"limit":{limit}', f'"offset":{0 if after else offset}',
                f'"next_cursor":{json.dumps(next_cursor)}',
            ))
            return "{" + ",".join(fields) + "}"

    def list_project_revisions(self, project_id: str) -> list[dict] | None:
        """Return project revisions without loading cases, endpoints, or executions."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT * FROM test_case_revisions WHERE project_id=? ORDER BY ordinal,id",
                (project_id,),
            ).fetchall()
            return [self._decode_revision(row) for row in rows]

    def list_project_executions(self, project_id: str, limit: int = 5000, offset: int = 0) -> dict | None:
        """Return execution records only when a history view explicitly requests them."""
        limit = max(1, min(int(limit), 5000))
        offset = max(0, int(offset))
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            total = _execute(connection, "SELECT COUNT(*) AS count FROM executions WHERE project_id=?", (project_id,)).fetchone()["count"]
            rows = _execute(
                connection,
                "SELECT id,created_at,payload_json FROM executions WHERE project_id=? ORDER BY created_at,id LIMIT ? OFFSET ?",
                (project_id, limit, offset),
            ).fetchall()
            return {
                "executions": [
                    {**self._decode(row["payload_json"]), "execution_id": row["id"], "created_at": row["created_at"]}
                    for row in rows
                ],
                "total": total, "limit": limit, "offset": offset,
            }

    def latest_case_statuses(self, project_id: str) -> dict[str, str] | None:
        """Return each test case's most recent execution status.

        Args:
            project_id (str): Project whose executions are read.

        Returns:
            dict[str, str] | None: ``{test_case_id: status}``, or None when the
            project does not exist.
        """
        outcomes = self.latest_case_outcomes(project_id)
        if outcomes is None:
            return None
        return {case_id: item["status"] for case_id, item in outcomes.items()}

    def latest_case_outcomes(self, project_id: str) -> dict[str, dict[str, str]] | None:
        """Return each test case's most recent execution status and time.

        Uses idx_executions_case, so it reads one row per case instead of every
        execution with its stored case and response body.

        Args:
            project_id (str): Project whose executions are read.

        Returns:
            dict[str, dict[str, str]] | None: ``{test_case_id: {"status": ...,
            "created_at": ...}}``, or None when the project does not exist.
        """
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT DISTINCT ON (test_case_id) test_case_id, created_at, payload_json->>'status' AS status "
                "FROM executions WHERE project_id=? ORDER BY test_case_id, created_at DESC, id DESC",
                (project_id,),
            ).fetchall()
            return {
                row["test_case_id"]: {"status": row["status"], "created_at": row["created_at"]}
                for row in rows if row["status"]
            }

    def latest_case_results(self, project_id: str, case_ids: list[str]) -> dict[str, dict]:
        """Return each case's newest execution, reading only its result fields.

        Response bodies and request snapshots stay in the database; the CSV
        export needs only the status, HTTP status, check detail, failure reason
        and time.

        Args:
            project_id (str): Owning project.
            case_ids (list[str]): Cases to read.

        Returns:
            dict[str, dict]: ``{case_id: {status, response_status,
            assertion_detail, failure_reason, created_at}}`` for cases that ran.
        """
        wanted = list(dict.fromkeys(str(value) for value in case_ids if value))
        if not wanted:
            return {}
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT DISTINCT ON (test_case_id) test_case_id, created_at, "
                "payload_json->>'status' AS status, payload_json->'response_status' AS response_status, "
                "LEFT(payload_json->>'assertion_detail', 2000) AS assertion_detail, "
                "LEFT(payload_json->>'failure_reason', 2000) AS failure_reason "
                "FROM executions WHERE project_id=? AND test_case_id=ANY(?) "
                "ORDER BY test_case_id, created_at DESC, id DESC",
                (project_id, wanted),
            ).fetchall()
        return {
            row["test_case_id"]: {
                "status": row["status"],
                "response_status": row["response_status"] if isinstance(row["response_status"], int) else None,
                "assertion_detail": row["assertion_detail"] or "",
                "failure_reason": row["failure_reason"] or "",
                "created_at": row["created_at"],
            }
            for row in rows if row["status"]
        }

    def get_collection(self, project_id: str, collection_id: str) -> dict | None:
        """Return one collection and its saved requests, scoped to its project."""
        return next(
            (item for item in self.list_collections(project_id) if item["id"] == collection_id),
            None,
        )

    def create_collection(self, project_id: str, name: str) -> dict | None:
        """Create a project collection with a stable UUID and display order."""
        if not self.get_project(project_id):
            return None
        collection_id = str(uuid.uuid4())
        now = _now()
        with self.session() as connection:
            ordinal = _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM collections WHERE project_id=?",
                (project_id,),
            ).fetchone()["ordinal"]
            _execute(
                connection,
                "INSERT INTO collections(id,project_id,name,ordinal,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (collection_id, project_id, name, ordinal, now, now),
            )
        return self.get_collection(project_id, collection_id)

    def update_collection(self, project_id: str, collection_id: str, updates: dict) -> dict | None:
        """Rename a collection and return its refreshed representation."""
        with self.session() as connection:
            updated = _execute(
                connection,
                "UPDATE collections SET name=?,updated_at=? WHERE id=? AND project_id=?",
                (updates.get("name", "").strip(), _now(), collection_id, project_id),
            ).rowcount
            if not updated:
                return None
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
        return self.get_collection(project_id, collection_id)

    def update_collection_auth(self, project_id: str, collection_id: str, auth: dict) -> dict | None:
        """Replace a collection's parent authentication configuration."""
        with self.session() as connection:
            updated = _execute(
                connection,
                "UPDATE collections SET auth_json=?,updated_at=? WHERE id=? AND project_id=?",
                (self._encode(auth), _now(), collection_id, project_id),
            ).rowcount
            if not updated:
                return None
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
        return self.get_collection(project_id, collection_id)

    def update_collection_scripts(self, project_id: str, collection_id: str, scripts: dict) -> dict | None:
        """Replace the scripts that run around every request of a collection.

        Args:
            project_id (str): Owning project.
            collection_id (str): Collection to update.
            scripts (dict): ``pre_request`` and ``post_response`` strings.

        Returns:
            dict | None: The updated collection, or None when it does not exist.
        """
        with self.session() as connection:
            updated = _execute(
                connection,
                "UPDATE collections SET scripts_json=?,updated_at=? WHERE id=? AND project_id=?",
                (self._encode(scripts), _now(), collection_id, project_id),
            ).rowcount
            if not updated:
                return None
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
        return self.get_collection(project_id, collection_id)

    def delete_collection(self, project_id: str, collection_id: str) -> bool:
        """Delete a collection and cascade-delete its saved requests."""
        with self.session() as connection:
            deleted = _execute(
                connection,
                "DELETE FROM collections WHERE id=? AND project_id=?",
                (collection_id, project_id),
            ).rowcount
            if deleted:
                _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return bool(deleted)

    def save_request(self, project_id: str, collection_id: str, request: dict) -> dict | None:
        """Create or update a saved request in the requested project collection."""
        item = dict(request)
        if not item.get("id"):
            item["id"] = str(uuid.uuid4())
        request_id = item["id"]
        item["collection_id"] = collection_id
        item.setdefault("name", "Untitled Request")
        item.setdefault("include_for_generation", False)
        with self.session() as connection:
            collection = _execute(
                connection,
                "SELECT id FROM collections WHERE id=? AND project_id=?",
                (collection_id, project_id),
            ).fetchone()
            if not collection:
                return None
            existing = _execute(connection, "SELECT project_id,collection_id,folder_id,ordinal FROM endpoints WHERE id=?", (request_id,)).fetchone()
            if existing and existing["project_id"] != project_id:
                raise ValueError("Request ID already belongs to another project.")
            ordinal = existing["ordinal"] if existing and existing["collection_id"] == collection_id else _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM endpoints WHERE collection_id=?",
                (collection_id,),
            ).fetchone()["ordinal"]
            folder_id = item.get("folder_id") if "folder_id" in item else (existing.get("folder_id") if existing else None)
            if folder_id is not None:
                folder_ok = _execute(
                    connection,
                    "SELECT 1 FROM collection_folders WHERE id=? AND collection_id=? AND project_id=?",
                    (folder_id, collection_id, project_id),
                ).fetchone()
                if not folder_ok:
                    folder_id = None
            item["folder_id"] = folder_id
            item["order"] = ordinal
            _execute(
                connection,
                "INSERT INTO endpoints(id,project_id,collection_id,folder_id,ordinal,payload_json) VALUES(?,?,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET collection_id=excluded.collection_id,folder_id=excluded.folder_id,ordinal=excluded.ordinal,payload_json=excluded.payload_json",
                (request_id, project_id, collection_id, folder_id, ordinal, self._encode(item)),
            )
            now = _now()
            _execute(connection, "UPDATE collections SET updated_at=? WHERE id=?", (now, collection_id))
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
        return item

    def import_requests(
        self, project_id: str, collection_id: str, requests_data: list[dict],
        variables: list[dict] | None = None, collection_auth: dict | None = None,
        collection_scripts: dict | None = None,
    ) -> dict | None:
        """Persist a reviewed endpoint batch with its folders, variables and auth atomically.

        Requests with a ``folder_path`` go into the destination folder of that
        name, which is reused when it exists (case-insensitive) or created.
        Imported variables are added only for keys the collection does not have,
        and collection auth and scripts are set only while the collection has none.

        Args:
            project_id (str): Owning project identifier.
            collection_id (str): Destination collection identifier.
            requests_data (list[dict]): Reviewed normalized endpoint records.
            variables (list[dict] | None): Collection variable rows from the source.
            collection_auth (dict | None): Collection auth from the source.
            collection_scripts (dict | None): Collection scripts from the source.

        Returns:
            dict | None: ``imported`` requests plus folder, variable and auth
            counts, or None if the collection is missing.

        Raises:
            ValueError: If a request ID already exists in another import/destination.
        """
        saved = []
        result = {"imported": saved, "folders_created": 0, "folders_reused": 0,
                  "variables_added": [], "variables_kept": [], "auth_applied": False,
                  "scripts_applied": False}
        with self.session() as connection:
            collection = _execute(
                connection,
                "SELECT id,variables_json,auth_json,scripts_json FROM collections WHERE id=? AND project_id=?",
                (collection_id, project_id),
            ).fetchone()
            if not collection:
                return None
            now = _now()
            folder_ids: dict[str, str] = {}
            existing_folders = {
                str(row["name"]).strip().lower(): str(row["id"]) for row in _execute(
                    connection, "SELECT id,name FROM collection_folders WHERE collection_id=? AND project_id=?",
                    (collection_id, project_id),
                ).fetchall()
            }
            for request in requests_data:
                path = str(request.get("folder_path") or "").strip()
                if not path or path in folder_ids:
                    continue
                found = existing_folders.get(path.lower())
                if found:
                    folder_ids[path] = found
                    result["folders_reused"] += 1
                    continue
                folder_id = str(uuid.uuid4())
                folder_ordinal = _execute(
                    connection,
                    "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM collection_folders WHERE collection_id=?",
                    (collection_id,),
                ).fetchone()["ordinal"]
                _execute(
                    connection,
                    "INSERT INTO collection_folders(id,project_id,collection_id,name,ordinal,created_at,updated_at) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (folder_id, project_id, collection_id, path, folder_ordinal, now, now),
                )
                folder_ids[path] = folder_id
                existing_folders[path.lower()] = folder_id
                result["folders_created"] += 1
            ordinal = _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM endpoints WHERE collection_id=?",
                (collection_id,),
            ).fetchone()["ordinal"]
            for offset, request in enumerate(requests_data):
                item = dict(request)
                item["id"] = item.get("id") or str(uuid.uuid4())
                existing = _execute(
                    connection,
                    "SELECT project_id,collection_id FROM endpoints WHERE id=?",
                    (item["id"],),
                ).fetchone()
                if existing:
                    if existing["project_id"] != project_id or existing["collection_id"] != collection_id:
                        raise ValueError("An imported request ID already belongs to another saved collection.")
                    raise ValueError("An imported request ID already exists in the destination collection.")
                folder_id = folder_ids.get(str(item.pop("folder_path", "") or "").strip())
                item["collection_id"] = collection_id
                item["folder_id"] = folder_id
                item["include_for_generation"] = False
                item["include"] = False
                item["order"] = ordinal + offset
                _execute(
                    connection,
                    "INSERT INTO endpoints(id,project_id,collection_id,folder_id,ordinal,payload_json) "
                    "VALUES(?,?,?,?,?,?)",
                    (item["id"], project_id, collection_id, folder_id, ordinal + offset, self._encode(item)),
                )
                saved.append(item)
            current = [row for row in _json_value(collection["variables_json"], []) or [] if isinstance(row, dict)]
            keys = {str(row.get("key") or "").strip() for row in current}
            added = []
            for row in variables or []:
                key = str(row.get("key") or "").strip() if isinstance(row, dict) else ""
                if not key:
                    continue
                if key in keys:
                    result["variables_kept"].append(key)
                    continue
                keys.add(key)
                added.append({**row, "key": key})
                result["variables_added"].append(key)
            if added:
                _execute(connection, "UPDATE collections SET variables_json=? WHERE id=?",
                         (self._encode(current + added), collection_id))
            current_auth = _json_value(collection["auth_json"], {}) or {}
            if (collection_auth and collection_auth.get("mode") not in {None, "", "none"}
                    and str(current_auth.get("mode") or "none") == "none"):
                _execute(connection, "UPDATE collections SET auth_json=? WHERE id=?",
                         (self._encode(collection_auth), collection_id))
                result["auth_applied"] = True
            current_scripts = _collection_scripts(collection["scripts_json"])
            incoming_scripts = _collection_scripts(collection_scripts)
            if (any(incoming_scripts.values())
                    and not any(value.strip() for value in current_scripts.values())):
                _execute(connection, "UPDATE collections SET scripts_json=? WHERE id=?",
                         (self._encode(incoming_scripts), collection_id))
                result["scripts_applied"] = True
            if saved or added or result["auth_applied"] or result["scripts_applied"] or result["folders_created"]:
                _execute(connection, "UPDATE collections SET updated_at=? WHERE id=?", (now, collection_id))
                _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
        return result

    def endpoint_collection_ids(self, project_id: str, endpoint_ids: list[str]) -> dict[str, str]:
        """Return the collection of each saved request, reading only those two columns."""
        wanted = list(dict.fromkeys(str(value) for value in endpoint_ids if value))
        if not wanted:
            return {}
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT id,collection_id FROM endpoints WHERE project_id=? AND id=ANY(?)",
                (project_id, wanted)).fetchall()
        return {str(row["id"]): str(row["collection_id"]) for row in rows if row["collection_id"]}

    def update_request(self, project_id: str, request_id: str, updates: dict) -> dict | None:
        """Merge request fields while keeping the request's collection membership."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id,collection_id,folder_id,payload_json FROM endpoints WHERE id=? AND project_id=?",
                (request_id, project_id),
            ).fetchone()
            if not row:
                return None
            item = self._decode(row["payload_json"])
            item.update(updates)
            item["collection_id"] = row["collection_id"]
            if "folder_id" in updates:
                folder_id = updates.get("folder_id")
                if folder_id is not None:
                    folder_ok = _execute(
                        connection,
                        "SELECT 1 FROM collection_folders WHERE id=? AND collection_id=? AND project_id=?",
                        (folder_id, row["collection_id"], project_id),
                    ).fetchone()
                    if not folder_ok:
                        folder_id = None
                item["folder_id"] = folder_id
            else:
                folder_id = row.get("folder_id")
                item.setdefault("folder_id", folder_id)
            _execute(
                connection,
                "UPDATE endpoints SET folder_id=?, payload_json=? WHERE id=?",
                (folder_id, self._encode(item), request_id),
            )
            now = _now()
            _execute(connection, "UPDATE collections SET updated_at=? WHERE id=?", (now, row["collection_id"]))
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
            return item

    def set_collection_generation_eligibility(
        self, project_id: str, collection_id: str, enabled: bool,
    ) -> dict | None:
        """Bulk-update a collection's eligibility and reconcile project order atomically.

        @param project_id: Project that owns the collection.
        @param collection_id: Collection whose requests will be changed.
        @param enabled: Whether the collection's requests may be generated.
        @returns: Updated request IDs, counts, and canonical project request order;
            None when the collection does not belong to the project.
        """
        now = _now()
        with self.session() as connection:
            collection = _execute(
                connection,
                "SELECT id FROM collections WHERE project_id=? AND id=?",
                (project_id, collection_id),
            ).fetchone()
            if not collection:
                return None

            # Payloads are JSON objects stored as text. PostgreSQL updates every
            # request in one statement while this session keeps the whole change atomic.
            _execute(
                connection,
                "UPDATE endpoints SET payload_json="
                "jsonb_set(jsonb_set(payload_json::jsonb, '{include_for_generation}', "
                "to_jsonb(?::boolean), TRUE), '{include}', to_jsonb(?::boolean), TRUE) "
                "WHERE project_id=? AND collection_id=?",
                (enabled, enabled, project_id, collection_id),
            )

            project = _execute(
                connection,
                "SELECT generation_order_json FROM projects WHERE id=?",
                (project_id,),
            ).fetchone()
            if not project:
                return None
            try:
                saved_order = _json_value(project["generation_order_json"], [])
            except (TypeError, json.JSONDecodeError):
                saved_order = []
            if not isinstance(saved_order, list):
                saved_order = []

            rows = _execute(
                connection,
                "SELECT e.id,e.collection_id,e.payload_json FROM endpoints e "
                "LEFT JOIN collections c ON c.id=e.collection_id "
                "WHERE e.project_id=? ORDER BY COALESCE(c.ordinal,0),e.ordinal,e.id",
                (project_id,),
            ).fetchall()
            request_ids = [str(row["id"]) for row in rows if row["collection_id"] == collection_id]
            eligible_ids: set[str] = set()
            for row in rows:
                payload = self._decode(row["payload_json"])
                if bool(payload.get("include_for_generation", payload.get("include", False))):
                    eligible_ids.add(str(row["id"]))
            canonical_order: list[str] = []
            for request_id in saved_order:
                request_id = str(request_id)
                if request_id in eligible_ids and request_id not in canonical_order:
                    canonical_order.append(request_id)
            canonical_order.extend(
                str(row["id"])
                for row in rows
                if str(row["id"]) in eligible_ids and str(row["id"]) not in canonical_order
            )
            _execute(
                connection,
                "UPDATE projects SET generation_order_json=?,updated_at=? WHERE id=?",
                (json.dumps(canonical_order, ensure_ascii=False, separators=(",", ":")), now, project_id),
            )
            _execute(
                connection,
                "UPDATE collections SET updated_at=? WHERE project_id=? AND id=?",
                (now, project_id, collection_id),
            )

        return {
            "collection_id": collection_id,
            "enabled": enabled,
            "request_ids": request_ids,
            "request_count": len(request_ids),
            "enabled_count": len(request_ids) if enabled else 0,
            "generation_order_ids": canonical_order,
        }

    def delete_request(self, project_id: str, request_id: str) -> bool:
        """Delete a saved request and compact its collection's ordering."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT collection_id FROM endpoints WHERE id=? AND project_id=?",
                (request_id, project_id),
            ).fetchone()
            if not row:
                return False
            collection_id = row["collection_id"]
            _execute(connection, "DELETE FROM endpoints WHERE id=?", (request_id,))
            remaining = _execute(
                connection,
                "SELECT id,payload_json FROM endpoints WHERE collection_id=? ORDER BY ordinal,id",
                (collection_id,),
            ).fetchall()
            for ordinal, endpoint in enumerate(remaining):
                payload = self._decode(endpoint["payload_json"])
                payload["order"] = ordinal
                _execute(
                    connection,
                    "UPDATE endpoints SET ordinal=?,payload_json=? WHERE id=?",
                    (ordinal, self._encode(payload), endpoint["id"]),
                )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return True

    def _ensure_legacy_collection(self, project_id: str) -> str:
        """Get or create the compatibility collection used by old endpoint routes."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id FROM collections WHERE project_id=? AND name='Imported Endpoints' ORDER BY ordinal LIMIT 1",
                (project_id,),
            ).fetchone()
            if row:
                return row["id"]
            collection_id = str(uuid.uuid4())
            now = _now()
            ordinal = _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM collections WHERE project_id=?",
                (project_id,),
            ).fetchone()["ordinal"]
            _execute(
                connection,
                "INSERT INTO collections(id,project_id,name,ordinal,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (collection_id, project_id, "Imported Endpoints", ordinal, now, now),
            )
            return collection_id

    PROJECT_SECTIONS = frozenset({
        "endpoints", "collections", "collection_names", "environments", "test_cases",
        "general_case_collections", "test_runs", "test_case_revisions", "executions",
    })

    def get_project(self, project_id: str) -> dict | None:
        """Fetch the project and all of its ordered child data from PostgreSQL.

        Args:
            project_id (str): Project identifier to load.

        Returns:
            dict | None: Project aggregate with canonical generation order, or None if absent.
        """
        return self.get_project_parts(project_id, None)

    def get_project_parts(self, project_id: str, sections: set[str] | None) -> dict | None:
        """Fetch project metadata plus only the named child sections.

        ``get_project`` reads every endpoint, case, revision and execution
        (with full payloads); most routes need one or two of those. Sections
        are the keys of the full aggregate, plus ``collection_names``, which
        returns ``collections`` as ``{id, name}`` rows without their requests.

        Args:
            project_id (str): Project identifier to load.
            sections (set[str] | None): Sections to include; None means all
                (``collection_names`` is then ignored in favour of full collections).

        Returns:
            dict | None: The partial aggregate, or None if the project is absent.
        """
        wanted = set(self.PROJECT_SECTIONS - {"collection_names"}) if sections is None else set(sections)
        with self.session() as connection:
            project = _execute(connection, "SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
            if not project:
                return None
            result = dict(project)
            result.pop("is_default", None)
            result["endpoints"] = [] if "endpoints" not in wanted else [
                {
                    **self._decode(row["payload_json"]),
                    "folder_id": row["folder_id"],
                }
                for row in _execute(connection,
                    "SELECT e.payload_json, e.folder_id FROM endpoints e LEFT JOIN collections c ON c.id=e.collection_id "
                    "WHERE e.project_id = ? ORDER BY COALESCE(c.ordinal,0),e.ordinal,e.id",
                    (project_id,),
                )
            ]
            try:
                saved_order = _json_value(result.pop("generation_order_json", "[]"), [])
            except (TypeError, json.JSONDecodeError):
                saved_order = []
                result.pop("generation_order_json", None)
            eligible_ids = {
                endpoint.get("id")
                for endpoint in result["endpoints"]
                if endpoint.get("include_for_generation", endpoint.get("include", False))
            }
            generation_order = []
            for request_id in saved_order if isinstance(saved_order, list) else []:
                if request_id in eligible_ids and request_id not in generation_order:
                    generation_order.append(request_id)
            generation_order.extend(
                endpoint["id"]
                for endpoint in result["endpoints"]
                if endpoint.get("id") in eligible_ids and endpoint["id"] not in generation_order
            )
            result["generation_order_ids"] = generation_order
            result["collections"] = []
            if "collection_names" in wanted and "collections" not in wanted:
                result["collections"] = [dict(row) for row in _execute(
                    connection, "SELECT id,name FROM collections WHERE project_id=? ORDER BY ordinal,id", (project_id,),
                ).fetchall()]
            for collection_row in [] if "collections" not in wanted else _execute(
                connection,
                "SELECT * FROM collections WHERE project_id=? ORDER BY ordinal,id",
                (project_id,),
            ):
                collection = dict(collection_row)
                try:
                    collection["variables"] = _json_value(collection.pop("variables_json", "[]"), [])
                except (TypeError, json.JSONDecodeError):
                    collection["variables"] = []
                    collection.pop("variables_json", None)
                try:
                    collection["auth"] = _json_value(collection.pop("auth_json", "{\"mode\":\"none\"}"), {'mode': 'none'})
                    if not isinstance(collection["auth"], dict):
                        collection["auth"] = {"mode": "none"}
                except (TypeError, json.JSONDecodeError):
                    collection["auth"] = {"mode": "none"}
                    collection.pop("auth_json", None)
                collection["scripts"] = _collection_scripts(collection.pop("scripts_json", None))
                collection["folders"] = [
                    dict(folder_row)
                    for folder_row in _execute(
                        connection,
                        "SELECT id,project_id,collection_id,name,ordinal,created_at,updated_at "
                        "FROM collection_folders WHERE collection_id=? ORDER BY ordinal,id",
                        (collection["id"],),
                    )
                ]
                collection["requests"] = [
                    {**self._decode(row["payload_json"]), "folder_id": row["folder_id"]}
                    for row in _execute(
                        connection,
                        "SELECT payload_json, folder_id FROM endpoints WHERE collection_id=? ORDER BY ordinal,id",
                        (collection["id"],),
                    )
                ]
                result["collections"].append(collection)
            result["environments"] = [] if "environments" not in wanted else [
                {
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "name": row["name"],
                    "is_active": bool(row["is_active"]),
                    "variables": self._decode_list(row["variables_json"]),
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                }
                for row in _execute(
                    connection,
                    "SELECT * FROM project_environments WHERE project_id=? ORDER BY LOWER(name),id",
                    (project_id,),
                )
            ]
            result["test_cases"] = [] if "test_cases" not in wanted else [
                self._decode(row["payload_json"])
                for row in _execute(connection,
                    "SELECT payload_json FROM test_cases WHERE project_id = ? ORDER BY ordinal, id",
                    (project_id,),
                )
            ]
            result["general_case_collections"] = [] if "general_case_collections" not in wanted else [dict(row) for row in _execute(
                connection,
                "SELECT id,name,created_at FROM general_case_collections WHERE project_id=? ORDER BY LOWER(name),id",
                (project_id,),
            ).fetchall()]
            result["test_runs"] = [] if "test_runs" not in wanted else [
                self._decode_test_run(row)
                for row in _execute(
                    connection,
                    "SELECT * FROM test_runs WHERE project_id=? ORDER BY updated_at DESC,id",
                    (project_id,),
                )
            ]
            result["test_case_revisions"] = [] if "test_case_revisions" not in wanted else [
                self._decode_revision(row) for row in _execute(
                    connection,
                    "SELECT * FROM test_case_revisions WHERE project_id=? ORDER BY ordinal,id",
                    (project_id,),
                )
            ]
            result["executions"] = [] if "executions" not in wanted else [
                {**self._decode(row["payload_json"]), "execution_id": row["id"], "created_at": row["created_at"]}
                for row in _execute(connection,
                    "SELECT id,created_at,payload_json FROM executions WHERE project_id = ? ORDER BY created_at, id",
                    (project_id,),
                )
            ]
            return result

    @staticmethod
    def _decode_test_run(row: dict) -> dict:
        """Decode a database row into the named-run API response shape.

        Args:
            row (dict): Stored run fields, including encoded case IDs.

        Returns:
            dict: Run metadata with ``case_ids`` decoded as a list.
        """
        run = dict(row)
        try:
            run["case_ids"] = _json_value(run.pop("case_ids_json", "[]"), [])
        except (TypeError, json.JSONDecodeError):
            run["case_ids"] = []
            run.pop("case_ids_json", None)
        return run

    def list_test_runs(self, project_id: str) -> list[dict] | None:
        """List saved named runs for one project.

        Args:
            project_id (str): Project whose reusable runs are requested.

        Returns:
            list[dict] | None: Decoded run records, or ``None`` if absent.
        """
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT * FROM test_runs WHERE project_id=? ORDER BY updated_at DESC,id",
                (project_id,),
            ).fetchall()
            return [self._decode_test_run(row) for row in rows]

    def save_test_run(
        self, project_id: str, name: str, case_ids: list[str], run_id: str | None = None,
    ) -> dict | None:
        """Create or update a unique named run after validating case ownership.

        Args:
            project_id (str): Project that owns the reusable run.
            name (str): Non-empty run name, unique within the project.
            case_ids (list[str]): Ordered, unique case IDs to include.
            run_id (str | None): Existing run ID to update, if provided.

        Returns:
            dict | None: Saved run, or ``None`` if the project is absent.

        Raises:
            ValueError: The name or case membership is invalid.
            LookupError: The requested run is not owned by the project.
            FileExistsError: Another run already uses the requested name.
        """
        clean_name = name.strip()
        ordered_ids = list(dict.fromkeys(case_ids))
        if not clean_name:
            raise ValueError("Test run name is required.")
        if len(ordered_ids) != len(case_ids):
            raise ValueError("A test case can appear only once in a run.")
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            owned_cases = {
                row["id"] for row in _execute(
                    connection, "SELECT id FROM test_cases WHERE project_id=?", (project_id,),
                ).fetchall()
            }
            if any(case_id not in owned_cases for case_id in ordered_ids):
                raise ValueError("Every test case in a run must belong to the selected project.")
            if run_id:
                existing = _execute(
                    connection, "SELECT id FROM test_runs WHERE id=? AND project_id=?",
                    (run_id, project_id),
                ).fetchone()
                if not existing:
                    raise LookupError("Test run not found.")
            duplicate = _execute(
                connection,
                "SELECT id FROM test_runs WHERE project_id=? AND LOWER(name)=LOWER(?) AND id<>?",
                (project_id, clean_name, run_id or ""),
            ).fetchone()
            if duplicate:
                raise FileExistsError("A test run with this name already exists in the project.")
            now = _now()
            saved_id = run_id or str(uuid.uuid4())
            if run_id:
                _execute(
                    connection,
                    "UPDATE test_runs SET name=?,case_ids_json=?,updated_at=? WHERE id=? AND project_id=?",
                    (clean_name, self._encode(ordered_ids), now, saved_id, project_id),
                )
            else:
                _execute(
                    connection,
                    "INSERT INTO test_runs(id,project_id,name,case_ids_json,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                    (saved_id, project_id, clean_name, self._encode(ordered_ids), now, now),
                )
            row = _execute(
                connection, "SELECT * FROM test_runs WHERE id=?", (saved_id,),
            ).fetchone()
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
            return self._decode_test_run(row)

    def delete_test_run(self, project_id: str, run_id: str) -> bool:
        """Delete a project-scoped run without changing its referenced cases.

        Args:
            project_id (str): Project that owns the reusable run.
            run_id (str): Stable ID of the run to delete.

        Returns:
            bool: Whether a matching run was deleted.
        """
        with self.session() as connection:
            deleted = _execute(
                connection, "DELETE FROM test_runs WHERE id=? AND project_id=?",
                (run_id, project_id),
            ).rowcount
            if deleted:
                _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return bool(deleted)

    def set_generation_order(self, project_id: str, request_ids: list[str]) -> list[str] | None:
        """Persist the project's ordered saved-request IDs.

        Args:
            project_id (str): Project that owns the order.
            request_ids (list[str]): Unique saved-request IDs in desired order.

        Returns:
            list[str] | None: Canonical eligible order, or None if the project is missing.

        Raises:
            ValueError: If IDs are duplicated or do not belong to the project.
        """
        if len(request_ids) != len(set(request_ids)):
            raise ValueError("Request IDs in the generation order must be unique.")
        with self.session() as connection:
            project = _execute(
                connection,
                "SELECT generation_order_json FROM projects WHERE id=?",
                (project_id,),
            ).fetchone()
            if not project:
                return None
            known_ids = {
                row["id"]
                for row in _execute(
                    connection,
                    "SELECT id FROM endpoints WHERE project_id=?",
                    (project_id,),
                ).fetchall()
            }
            unknown_ids = [request_id for request_id in request_ids if request_id not in known_ids]
            if unknown_ids:
                raise ValueError("Every generation-order request must belong to this project.")
            _execute(
                connection,
                "UPDATE projects SET generation_order_json=?,updated_at=? WHERE id=?",
                (json.dumps(request_ids, ensure_ascii=False, separators=(",", ":")), _now(), project_id),
            )
        return self.get_project(project_id)["generation_order_ids"]

    def list_projects(self) -> list[dict]:
        """Return project summaries with endpoint and test counts."""
        with self.session() as connection:
            rows = _execute(connection,
                """SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
                          p.is_default,
                          (SELECT COUNT(*) FROM endpoints e WHERE e.project_id=p.id) endpoint_count,
                          (SELECT COUNT(*) FROM test_cases t WHERE t.project_id=p.id) test_case_count
                   FROM projects p ORDER BY p.is_default DESC, p.created_at, p.name"""
            ).fetchall()
            return [dict(row) for row in rows]

    def create_project(self, name: str, description: str = "") -> dict:
        """Create a project and select it as the active project."""
        project_id = str(uuid.uuid4())
        now = _now()
        with self.session() as connection:
            _execute(connection,
                "INSERT INTO projects(id,name,description,created_at,updated_at) VALUES(?,?,?,?,?)",
                (project_id, name, description, now, now),
            )
            _execute(connection,
                "INSERT INTO app_state(key,value) VALUES('current_project_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (project_id,),
            )
            _execute(connection,
                "INSERT INTO project_brief_scopes(id,project_id,scope_type,name,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?)",
                (str(uuid.uuid4()), project_id, "project", "Project overview", now, now),
            )
        return self.get_project(project_id)

    def update_project(self, project_id: str, updates: dict) -> dict | None:
        """Update project metadata and return the refreshed aggregate."""
        project = self.get_project(project_id)
        if not project:
            return None
        name = updates.get("name", project["name"])
        description = updates.get("description", project["description"])
        with self.session() as connection:
            _execute(connection,
                "UPDATE projects SET name=?, description=?, updated_at=? WHERE id=?",
                (name, description, _now(), project_id),
            )
        return self.get_project(project_id)

    def delete_project(self, project_id: str) -> bool:
        """Delete a project and its dependent rows, then select a remaining project."""
        with self.session() as connection:
            deleted = _execute(connection, "DELETE FROM projects WHERE id=?", (project_id,)).rowcount
            if not deleted:
                return False
            active = _execute(connection,
                "SELECT value FROM app_state WHERE key='current_project_id'"
            ).fetchone()
            if active and active["value"] == project_id:
                next_project = _execute(connection,
                    "SELECT id FROM projects ORDER BY is_default DESC, created_at LIMIT 1"
                ).fetchone()
                if next_project:
                    _execute(connection,
                        "UPDATE app_state SET value=? WHERE key='current_project_id'",
                        (next_project["id"],),
                    )
                else:
                    _execute(connection, "DELETE FROM app_state WHERE key='current_project_id'")
        self.ensure_default_project()
        return True

    def set_current_project(self, project_id: str) -> bool:
        """Persist the selected project ID if it exists."""
        with self.session() as connection:
            exists = _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone()
            if not exists:
                return False
            _execute(connection,
                "INSERT INTO app_state(key,value) VALUES('current_project_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (project_id,),
            )
            return True

    def current_project_id(self) -> str:
        """Return the saved active project, repairing missing state if necessary."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT value FROM app_state WHERE key='current_project_id'"
            ).fetchone()
            if row and _execute(connection, "SELECT 1 FROM projects WHERE id=?", (row["value"],)).fetchone():
                return row["value"]
        default_id = self.ensure_default_project()
        self.set_current_project(default_id)
        return default_id

    def replace_endpoints(self, project_id: str, endpoints: list[dict]) -> bool:
        """Replace the compatibility endpoint collection atomically."""
        if not self.get_project(project_id):
            return False
        collection_id = self._ensure_legacy_collection(project_id)
        with self.session() as connection:
            request_ids = [item.get("id") for item in endpoints if item.get("id")]
            for request_id in request_ids:
                existing = _execute(
                    connection,
                    "SELECT project_id,collection_id FROM endpoints WHERE id=?",
                    (request_id,),
                ).fetchone()
                if existing and (
                    existing["project_id"] != project_id
                    or existing["collection_id"] != collection_id
                ):
                    raise ValueError("An endpoint ID already belongs to another saved collection.")
            _execute(connection, "DELETE FROM endpoints WHERE collection_id=?", (collection_id,))
            for ordinal, endpoint in enumerate(endpoints):
                item = dict(endpoint)
                item.setdefault("id", str(uuid.uuid4()))
                item.setdefault("order", ordinal)
                item["collection_id"] = collection_id
                item.setdefault("include_for_generation", item.get("include", True))
                item.setdefault("include", item.get("include_for_generation", True))
                _execute(connection,
                    "INSERT INTO endpoints(id,project_id,collection_id,ordinal,payload_json) VALUES(?,?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,collection_id=excluded.collection_id,ordinal=excluded.ordinal,payload_json=excluded.payload_json",
                    (item["id"], project_id, collection_id, ordinal, self._encode(item)),
                )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return True

    def add_endpoint(self, project_id: str, endpoint: dict) -> dict | None:
        """Insert or replace an endpoint by ID without creating duplicates."""
        project = self.get_project(project_id)
        if not project:
            return None
        item = dict(endpoint)
        item.setdefault("id", str(uuid.uuid4()))
        collection_id = self._ensure_legacy_collection(project_id)
        existing = next((ep for ep in project["endpoints"] if ep.get("id") == item["id"]), None)
        if existing:
            item = {**existing, **item}
        item["collection_id"] = collection_id
        item.setdefault("include_for_generation", item.get("include", True))
        item.setdefault("include", item.get("include_for_generation", True))
        return self.save_request(project_id, collection_id, item)

    def update_endpoint(self, project_id: str, endpoint_id: str, updates: dict) -> dict | None:
        """Update one endpoint payload and preserve unmodified fields."""
        project = self.get_project(project_id)
        if not project:
            return None
        endpoint = next((item for item in project["endpoints"] if item["id"] == endpoint_id), None)
        if endpoint is None:
            return None
        compatibility_updates = dict(updates)
        if "include" in compatibility_updates:
            compatibility_updates.setdefault("include_for_generation", compatibility_updates["include"])
        return self.update_request(project_id, endpoint_id, compatibility_updates)

    def delete_endpoint(self, project_id: str, endpoint_id: str) -> bool:
        """Delete an endpoint and compact the remaining endpoint order."""
        project = self.get_project(project_id)
        if not project:
            return False
        return self.delete_request(project_id, endpoint_id)

    def save_test_cases(self, project_id: str, test_cases: list[dict]) -> bool:
        """Upsert cases by ID in one transaction, retaining stable display order."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return False
            for testcase in test_cases:
                item = dict(testcase)
                item.setdefault("id", str(uuid.uuid4()))
                row = _execute(connection,
                    "SELECT ordinal,payload_json FROM test_cases WHERE id=? AND project_id=?",
                    (item["id"], project_id),
                ).fetchone()
                if item.get("is_flow") or isinstance(item.get("steps"), list):
                    old_steps = self._decode(row["payload_json"]).get("steps", []) if row else []
                    for index, step in enumerate(item.get("steps", []), start=1):
                        if not step.get("step_id"):
                            prior_id = old_steps[index - 1].get("step_id") if index <= len(old_steps) else None
                            step["step_id"] = prior_id or str(uuid.uuid4())
                        step["step_order"] = index
                ordinal = row["ordinal"] if row else _execute(connection,
                    "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM test_cases WHERE project_id=?",
                    (project_id,),
                ).fetchone()["ordinal"]
                _execute(connection,
                    "INSERT INTO test_cases(id,project_id,ordinal,payload_json) VALUES(?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, ordinal=excluded.ordinal, payload_json=excluded.payload_json",
                    (item["id"], project_id, ordinal, self._encode(item)),
                )
                if item.get("case_kind") == "general":
                    collection_id = str(item.get("case_collection_id") or "__general_scenarios__")
                    collection_name = str(item.get("case_collection_name") or "General scenarios").strip()
                    _execute(connection,
                        "INSERT INTO general_case_collections(project_id,id,name,created_at) VALUES(?,?,?,?) "
                        "ON CONFLICT(project_id,id) DO UPDATE SET name=excluded.name",
                        (project_id, collection_id, collection_name or "General scenarios", _now()),
                    )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return True

    def list_workspace_records(self, project_id: str, record_type: str) -> list[dict] | None:
        """List project-owned workflow records in most recently updated order."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT payload_json FROM project_workspace_records WHERE project_id=? AND record_type=? ORDER BY updated_at DESC,id",
                (project_id, record_type),
            ).fetchall()
        return [self._decode(row["payload_json"]) for row in rows]

    def get_workspace_record(self, project_id: str, record_type: str, record_id: str) -> dict | None:
        """Return one workflow record by primary key.

        Args:
            project_id (str): Owning project.
            record_type (str): Workspace record type, such as ``test-execution-runs``.
            record_id (str): Record ID.

        Returns:
            dict | None: The record, or None when it does not exist.
        """
        with self.session() as connection:
            row = _execute(connection,
                "SELECT payload_json FROM project_workspace_records WHERE project_id=? AND record_type=? AND id=?",
                (project_id, record_type, record_id),
            ).fetchone()
        return self._decode(row["payload_json"]) if row else None

    def list_execution_run_summaries(self, project_id: str) -> list[dict] | None:
        """List test runs without the heavy parts, newest first.

        Case snapshots and automation outcomes (with step results and response
        bodies) are reduced in PostgreSQL to the fields run summaries need:
        each snapshot's name, kind and flow flag, and each outcome's case,
        status and manual flag.

        Args:
            project_id (str): Owning project.

        Returns:
            list[dict] | None: Slim run records, or None for an unknown project.
        """
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT (payload_json::jsonb - 'case_snapshots' - 'outcomes') "
                "|| jsonb_build_object("
                "  'case_snapshots', COALESCE((SELECT jsonb_object_agg(key, jsonb_strip_nulls(jsonb_build_object("
                "      'name', value->'name', 'case_kind', value->'case_kind', 'is_flow', value->'is_flow')))"
                "    FROM jsonb_each(CASE WHEN jsonb_typeof(payload_json::jsonb->'case_snapshots')='object' "
                "      THEN payload_json::jsonb->'case_snapshots' ELSE '{}'::jsonb END)), '{}'::jsonb),"
                "  'outcomes', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object("
                "      'test_case_id', value->'test_case_id', 'status', value->'status',"
                "      'manual_result', value->'manual_result', 'failure_reason', value->'failure_reason')))"
                "    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload_json::jsonb->'outcomes')='array' "
                "      THEN payload_json::jsonb->'outcomes' ELSE '[]'::jsonb END)), '[]'::jsonb)"
                ") AS payload_json "
                "FROM project_workspace_records WHERE project_id=? AND record_type='test-execution-runs' "
                "ORDER BY updated_at DESC,id",
                (project_id,),
            ).fetchall()
        return [self._decode(row["payload_json"]) for row in rows]

    def list_workspace_records_matching(
        self, project_id: str, record_type: str, field: str, value: str,
    ) -> list[dict] | None:
        """Return workspace records whose top-level ``field`` equals ``value``.

        The match runs in PostgreSQL, so only matching records are transferred.
        Tables are small today; if this filter becomes hot, an expression index
        on ``(project_id, record_type, (payload_json->>'run_id'))`` is the place
        to add one.

        Args:
            project_id: Owning project.
            record_type: Workspace record type, such as ``bug-reports``.
            field: Top-level payload key to compare.
            value: Text value the key must equal.

        Returns:
            list[dict] | None: Matching records, newest first, or None for an unknown project.
        """
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT payload_json FROM project_workspace_records "
                "WHERE project_id=? AND record_type=? AND payload_json::jsonb->>?=? "
                "ORDER BY updated_at DESC,id",
                (project_id, record_type, field, str(value)),
            ).fetchall()
        return [self._decode(row["payload_json"]) for row in rows]

    def save_workspace_record(self, project_id: str, record_type: str, record: dict) -> dict | None:
        """Create or update a project-scoped workflow record without changing its identity."""
        now = _now()
        item = dict(record)
        item_id = str(item.get("id") or uuid.uuid4())
        item["id"] = item_id
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            existing = _execute(connection,
                "SELECT created_at FROM project_workspace_records WHERE project_id=? AND record_type=? AND id=?",
                (project_id, record_type, item_id),
            ).fetchone()
            item["project_id"] = project_id
            item["created_at"] = (existing["created_at"] if existing else item.get("created_at")) or now
            item["updated_at"] = now
            _execute(connection,
                "INSERT INTO project_workspace_records(project_id,record_type,id,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?) "
                "ON CONFLICT(project_id,record_type,id) DO UPDATE SET payload_json=excluded.payload_json,updated_at=excluded.updated_at",
                (project_id, record_type, item_id, self._encode(item), item["created_at"], now),
            )
        return item

    def delete_workspace_record(self, project_id: str, record_type: str, record_id: str) -> bool:
        """Delete one workflow record, always scoped to its project and type."""
        with self.session() as connection:
            return bool(_execute(connection,
                "DELETE FROM project_workspace_records WHERE project_id=? AND record_type=? AND id=?",
                (project_id, record_type, record_id),
            ).rowcount)

    def save_follow_up_generation(
        self, project_id: str, test_cases: list[dict], activity: dict,
        superseded_case_ids: list[str],
    ) -> dict | None:
        """Atomically save a refinement, its activity, and superseded source markers."""
        now = _now()
        activity_id = str(uuid.uuid4())
        payload = {
            **activity, "id": activity_id, "project_id": project_id, "created_at": now,
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            for testcase in test_cases:
                item = dict(testcase)
                item.setdefault("id", str(uuid.uuid4()))
                row = _execute(connection,
                    "SELECT ordinal,payload_json FROM test_cases WHERE id=? AND project_id=?",
                    (item["id"], project_id),
                ).fetchone()
                ordinal = row["ordinal"] if row else _execute(connection,
                    "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM test_cases WHERE project_id=?",
                    (project_id,),
                ).fetchone()["ordinal"]
                _execute(connection,
                    "INSERT INTO test_cases(id,project_id,ordinal,payload_json) VALUES(?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,ordinal=excluded.ordinal,payload_json=excluded.payload_json",
                    (item["id"], project_id, ordinal, self._encode(item)),
                )
            for case_id in superseded_case_ids:
                row = _execute(connection,
                    "SELECT payload_json FROM test_cases WHERE id=? AND project_id=?",
                    (case_id, project_id),
                ).fetchone()
                if row is None:
                    raise ValueError(f"Cannot supersede missing source case {case_id}.")
                source_case = self._decode(row["payload_json"])
                if source_case.get("superseded_by_activity_id"):
                    raise ValueError(f"Source case {case_id} has already been superseded.")
                source_case["superseded_by_activity_id"] = activity_id
                _execute(connection,
                    "UPDATE test_cases SET payload_json=? WHERE id=? AND project_id=?",
                    (self._encode(source_case), case_id, project_id),
                )
            # Suites, Test Plans and requirements follow each refined case to its
            # new version, so they keep the same coverage instead of losing it.
            self._rewrite_case_references(
                connection, project_id, refinement_case_mapping(superseded_case_ids, test_cases), now,
            )
            _execute(connection,
                "INSERT INTO generation_activity(id,project_id,created_at,payload_json) VALUES(?,?,?,?)",
                (activity_id, project_id, now, self._encode(payload)),
            )
            source_activity_id = str(activity.get("supersedes_activity_id") or "")
            if source_activity_id:
                _execute(connection,
                    "UPDATE generation_activity SET payload_json=jsonb_set(payload_json::jsonb,"
                    "'{superseded_by_activity_id}',to_jsonb(?::text)) WHERE project_id=? AND id=?",
                    (activity_id, project_id, source_activity_id),
                )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
        return payload

    def _rewrite_case_references(
        self, connection, project_id: str, mapping: dict[str, list[str]], now: str,
    ) -> dict[str, int]:
        """Replace or drop case IDs in suites, Test Plans and requirements.

        Args:
            connection: Open transaction to write in.
            project_id: Owning project.
            mapping: Old case ID to the IDs that take its place; an empty list drops it.
            now: Timestamp written on every changed record.

        Returns:
            dict[str, int]: How many suites, plans and requirements changed.
        """
        counts = {"suites": 0, "plans": 0, "requirements": 0}
        if not mapping:
            return counts
        for row in _execute(connection,
                "SELECT id,case_ids_json FROM test_runs WHERE project_id=?", (project_id,)).fetchall():
            members = [str(value) for value in _json_value(row["case_ids_json"], [])]
            updated = remap_case_ids(members, mapping)
            if updated != members:
                _execute(connection,
                    "UPDATE test_runs SET case_ids_json=?,updated_at=? WHERE project_id=? AND id=?",
                    (self._encode(updated), now, project_id, row["id"]))
                counts["suites"] += 1
        kinds = {"test-plans": "plans", "requirements": "requirements"}
        for row in _execute(connection,
                "SELECT record_type,id,payload_json FROM project_workspace_records "
                "WHERE project_id=? AND record_type=ANY(?)", (project_id, list(kinds))).fetchall():
            payload = _json_value(row["payload_json"], {})
            if not isinstance(payload, dict):
                continue
            members = [str(value) for value in payload.get("case_ids") or []]
            updated = remap_case_ids(members, mapping)
            if updated == members:
                continue
            payload["case_ids"] = updated
            payload["updated_at"] = now
            _execute(connection,
                "UPDATE project_workspace_records SET payload_json=?,updated_at=? "
                "WHERE project_id=? AND record_type=? AND id=?",
                (self._encode(payload), now, project_id, row["record_type"], row["id"]))
            counts[kinds[row["record_type"]]] += 1
        return counts

    def existing_test_case_ids(self, project_id: str, test_case_ids: list[str]) -> set[str]:
        """Return which of the given IDs are saved cases of the project."""
        wanted = list(dict.fromkeys(str(value) for value in test_case_ids))
        if not wanted:
            return set()
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT id FROM test_cases WHERE project_id=? AND id=ANY(?)", (project_id, wanted)).fetchall()
        return {str(row["id"]) for row in rows}

    def repair_case_references(self) -> dict[str, int]:
        """Repair references left by older versions, once per database.

        Older versions did not mark a refined generation action as superseded,
        and single, bulk and delete-all case deletes left the deleted IDs in
        suites, Test Plans and requirements. This marks each refined action,
        points every reference to a refined case at its newest version, and
        drops references to deleted cases. Run snapshots and bugs are left as
        they are, because they record history.

        Returns:
            dict[str, int]: Counts of actions marked and records changed.
        """
        marker = "repair:case_references:v1"
        counts = {"actions": 0, "suites": 0, "plans": 0, "requirements": 0}
        with self.session() as connection:
            if _execute(connection, "SELECT 1 FROM app_state WHERE key=?", (marker,)).fetchone():
                return counts
            counts["actions"] = _execute(connection, """
                UPDATE generation_activity AS source
                SET payload_json = jsonb_set(source.payload_json::jsonb, '{superseded_by_activity_id}',
                                             to_jsonb(follow.id))
                FROM (
                    SELECT DISTINCT ON (project_id, payload_json::jsonb->>'supersedes_activity_id')
                           id, project_id, payload_json::jsonb->>'supersedes_activity_id' AS source_id
                    FROM generation_activity
                    WHERE COALESCE(payload_json::jsonb->>'supersedes_activity_id', '') <> ''
                    ORDER BY project_id, payload_json::jsonb->>'supersedes_activity_id', created_at DESC, id DESC
                ) AS follow
                WHERE source.project_id = follow.project_id AND source.id = follow.source_id
                  AND COALESCE(source.payload_json::jsonb->>'superseded_by_activity_id', '') = ''
            """).rowcount
            cases: dict[str, dict[str, dict]] = {}
            for row in _execute(connection,
                    "SELECT project_id,id,payload_json::jsonb->>'superseded_by_activity_id' AS superseded_by,"
                    "payload_json::jsonb->>'source_case_id' AS source_case_id FROM test_cases").fetchall():
                cases.setdefault(str(row["project_id"]), {})[str(row["id"])] = {
                    "superseded_by": str(row["superseded_by"] or ""),
                    "source_case_id": str(row["source_case_id"] or ""),
                }
            outputs: dict[str, list[str]] = {}
            for row in _execute(connection,
                    "SELECT id,payload_json::jsonb->'generated_case_ids' AS generated FROM generation_activity "
                    "WHERE COALESCE(payload_json::jsonb->>'supersedes_activity_id', '') <> ''").fetchall():
                outputs[str(row["id"])] = [str(value) for value in _json_value(row["generated"], []) or []]
            project_ids = {str(row["project_id"]) for row in _execute(connection,
                "SELECT project_id FROM test_runs UNION SELECT project_id FROM project_workspace_records "
                "WHERE record_type IN ('test-plans','requirements')").fetchall()}
            now = _now()
            for project_id in sorted(project_ids):
                project_cases = cases.get(project_id, {})
                referenced = self._referenced_case_ids(connection, project_id)
                mapping = case_repair_mapping(referenced, project_cases, outputs)
                changed = self._rewrite_case_references(connection, project_id, mapping, now)
                for key, value in changed.items():
                    counts[key] += value
            _execute(connection, "INSERT INTO app_state(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
                     (marker, now))
        if any(counts.values()):
            logger.info("Repaired case references: %s", counts)
        return counts

    @staticmethod
    def _referenced_case_ids(connection, project_id: str) -> set[str]:
        """Collect every case ID that a suite, Test Plan or requirement of the project lists."""
        referenced: set[str] = set()
        for row in _execute(connection,
                "SELECT case_ids_json FROM test_runs WHERE project_id=?", (project_id,)).fetchall():
            referenced.update(str(value) for value in _json_value(row["case_ids_json"], []) or [])
        for row in _execute(connection,
                "SELECT payload_json FROM project_workspace_records WHERE project_id=? "
                "AND record_type IN ('test-plans','requirements')", (project_id,)).fetchall():
            payload = _json_value(row["payload_json"], {})
            if isinstance(payload, dict):
                referenced.update(str(value) for value in payload.get("case_ids") or [])
        return referenced

    def delete_test_case(self, project_id: str, test_case_id: str) -> bool:
        """Delete a test case by project and ID."""
        with self.session() as connection:
            deleted = _execute(connection,
                "DELETE FROM test_cases WHERE project_id=? AND id=?", (project_id, test_case_id)
            ).rowcount
            if deleted:
                _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return bool(deleted)

    def delete_test_cases(self, project_id: str, test_case_ids: list[str]) -> int | None:
        """Delete an owned batch of cases and their execution history atomically."""
        selected = list(dict.fromkeys(str(value) for value in test_case_ids))
        if not selected:
            raise ValueError("Select at least one test case to delete.")
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT id FROM test_cases WHERE project_id=? AND id=ANY(?)", (project_id, selected),
            ).fetchall()
            if {str(row["id"]) for row in rows} != set(selected):
                raise ValueError("One or more selected test cases were not found.")
            _execute(connection,
                "DELETE FROM executions WHERE project_id=? AND test_case_id=ANY(?)",
                (project_id, selected),
            )
            deleted = _execute(connection,
                "DELETE FROM test_cases WHERE project_id=? AND id=ANY(?)",
                (project_id, selected),
            ).rowcount
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
        return int(deleted)

    def count_case_executions(self, project_id: str, test_case_ids: list[str]) -> int:
        """Return how many saved execution results belong to the given cases."""
        if not test_case_ids:
            return 0
        with self.session() as connection:
            row = _execute(connection,
                "SELECT COUNT(*) AS total FROM executions WHERE project_id=? AND test_case_id=ANY(?)",
                (project_id, list(test_case_ids)),
            ).fetchone()
        return int(row["total"] if row else 0)

    def cascade_delete_cases(
        self, project_id: str, test_case_ids: list[str], *,
        revision_ids: list[str] | None = None,
        general_collection_id: str | None = None,
        test_collection_id: str | None = None,
        case_names: dict[str, str] | None = None,
        drop_empty_revisions: bool = True,
    ) -> dict | None:
        """Delete cases with everything that points at them, in one transaction.

        Removes the cases and their execution results, then trims the deleted
        IDs from suites, revisions, Test Plans, and requirements. Revisions in
        ``revision_ids``, and revisions left without cases, are deleted. Bug
        reports stay: deleted cases are unlinked and listed on the bug under
        ``deleted_cases`` with their names. The given general collection or
        test-case collection record is deleted as well.

        Args:
            project_id: Owning project.
            test_case_ids: Cases to delete; unknown IDs are ignored.
            revision_ids: Revisions to delete whatever cases they keep.
            general_collection_id: General collection row to delete, if any.
            test_collection_id: ``test-case-collections`` record to delete, if any.
            case_names: Case names by ID, recorded on unlinked bugs.
            drop_empty_revisions: Delete revisions left without cases. Plain case
                deletes pass False, so revision records stay as the UI promises.

        Returns:
            dict | None: Counts of what changed, or None for an unknown project.
        """
        deleted_ids = list(dict.fromkeys(str(value) for value in test_case_ids))
        deleted = set(deleted_ids)
        drop_revisions = {str(value) for value in revision_ids or []}
        names = case_names or {}
        now = _now()
        counts = {
            "cases": 0, "executions": 0, "revisions_deleted": 0, "revisions_updated": 0,
            "suites_updated": 0, "plans_updated": 0, "requirements_updated": 0, "bugs_updated": 0,
            "collection_deleted": False,
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            if deleted_ids:
                counts["executions"] = _execute(connection,
                    "DELETE FROM executions WHERE project_id=? AND test_case_id=ANY(?)", (project_id, deleted_ids),
                ).rowcount
                counts["cases"] = _execute(connection,
                    "DELETE FROM test_cases WHERE project_id=? AND id=ANY(?)", (project_id, deleted_ids),
                ).rowcount

            for row in _execute(connection,
                    "SELECT id,case_ids_json FROM test_case_revisions WHERE project_id=?", (project_id,)).fetchall():
                members = [str(value) for value in _json_value(row["case_ids_json"], [])]
                kept = [value for value in members if value not in deleted]
                if str(row["id"]) in drop_revisions or (drop_empty_revisions and members and not kept):
                    _execute(connection, "DELETE FROM test_case_revisions WHERE project_id=? AND id=?",
                             (project_id, row["id"]))
                    counts["revisions_deleted"] += 1
                elif kept != members:
                    _execute(connection, "UPDATE test_case_revisions SET case_ids_json=? WHERE project_id=? AND id=?",
                             (self._encode(kept), project_id, row["id"]))
                    counts["revisions_updated"] += 1

            for row in _execute(connection,
                    "SELECT id,case_ids_json FROM test_runs WHERE project_id=?", (project_id,)).fetchall():
                members = [str(value) for value in _json_value(row["case_ids_json"], [])]
                kept = [value for value in members if value not in deleted]
                if kept != members:
                    _execute(connection, "UPDATE test_runs SET case_ids_json=?,updated_at=? WHERE project_id=? AND id=?",
                             (self._encode(kept), now, project_id, row["id"]))
                    counts["suites_updated"] += 1

            record_counts = {"test-plans": "plans_updated", "requirements": "requirements_updated",
                             "bug-reports": "bugs_updated"}
            rows = _execute(connection,
                "SELECT record_type,id,payload_json FROM project_workspace_records "
                "WHERE project_id=? AND record_type=ANY(?)",
                (project_id, list(record_counts)),
            ).fetchall()
            for row in rows:
                payload = _json_value(row["payload_json"], {})
                members = [str(value) for value in payload.get("case_ids") or []] if isinstance(payload, dict) else []
                removed = [value for value in members if value in deleted]
                if not removed:
                    continue
                payload["case_ids"] = [value for value in members if value not in deleted]
                if row["record_type"] == "bug-reports":
                    payload["deleted_cases"] = [*(payload.get("deleted_cases") or []), *(
                        {"id": value, "name": names.get(value, ""), "deleted_at": now} for value in removed
                    )]
                payload["updated_at"] = now
                _execute(connection,
                    "UPDATE project_workspace_records SET payload_json=?,updated_at=? "
                    "WHERE project_id=? AND record_type=? AND id=?",
                    (self._encode(payload), now, project_id, row["record_type"], row["id"]),
                )
                counts[record_counts[row["record_type"]]] += 1

            if general_collection_id:
                counts["collection_deleted"] = bool(_execute(connection,
                    "DELETE FROM general_case_collections WHERE project_id=? AND id=?",
                    (project_id, general_collection_id),
                ).rowcount) or counts["cases"] > 0
            if test_collection_id:
                counts["collection_deleted"] = bool(_execute(connection,
                    "DELETE FROM project_workspace_records WHERE project_id=? AND record_type=? AND id=?",
                    (project_id, "test-case-collections", test_collection_id),
                ).rowcount)
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
        return counts

    def clear_test_cases(self, project_id: str) -> bool:
        """Remove every saved case and its execution history from a project."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return False
            _execute(connection, "DELETE FROM executions WHERE project_id=?", (project_id,))
            _execute(connection, "DELETE FROM test_cases WHERE project_id=?", (project_id,))
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return True

    def clear_test_case_executions(self, project_id: str, test_case_id: str) -> None:
        """Remove execution results for one case after its request configuration changes."""
        with self.session() as connection:
            _execute(
                connection,
                "DELETE FROM executions WHERE project_id=? AND test_case_id=?",
                (project_id, test_case_id),
            )

    def update_test_case(self, project_id: str, test_case_id: str, updates: dict) -> dict | None:
        """Merge updates into a saved test case and return the persisted object."""
        project = self.get_project(project_id)
        if not project:
            return None
        testcase = next((item for item in project["test_cases"] if item["id"] == test_case_id), None)
        if testcase is None:
            return None
        testcase.update(updates)
        self.save_test_cases(project_id, [testcase])
        return testcase

    def find_test_case(self, test_case_id: str, project_id: str | None = None) -> tuple[str, dict] | None:
        """Find a test case in the requested project or across all projects.

        One primary-key lookup; it used to load every project in full and
        search their case lists in Python.
        """
        with self.session() as connection:
            if project_id:
                row = _execute(connection,
                    "SELECT project_id,payload_json FROM test_cases WHERE id=? AND project_id=?",
                    (test_case_id, project_id),
                ).fetchone()
            else:
                row = _execute(connection,
                    "SELECT project_id,payload_json FROM test_cases WHERE id=?",
                    (test_case_id,),
                ).fetchone()
        if row is None:
            return None
        testcase = self._decode(row["payload_json"])
        return (str(row["project_id"]), testcase) if isinstance(testcase, dict) else None

    def find_test_cases(self, project_id: str, test_case_ids: list[str]) -> dict[str, dict]:
        """Load many test cases of one project in a single query.

        Args:
            project_id (str): Owning project.
            test_case_ids (list[str]): Case IDs to load.

        Returns:
            dict[str, dict]: ``{case_id: case}`` for the IDs that exist.
        """
        ids = [str(item) for item in dict.fromkeys(test_case_ids or [])]
        if not ids:
            return {}
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT id,payload_json FROM test_cases WHERE project_id=? AND id = ANY(?)",
                (project_id, ids),
            ).fetchall()
        found = {}
        for row in rows:
            case = self._decode(row["payload_json"])
            if isinstance(case, dict):
                found[str(row["id"])] = case
        return found

    def append_execution(self, project_id: str, test_case_id: str, result: dict) -> None:
        """Persist an execution result with a creation timestamp."""
        with self.session() as connection:
            _execute(connection,
                "INSERT INTO executions(id,project_id,test_case_id,created_at,payload_json) VALUES(?,?,?,?,?)",
                (str(uuid.uuid4()), project_id, test_case_id, _now(), self._encode(result)),
            )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))

    def list_test_case_executions(self, project_id: str, test_case_id: str, limit: int = 100) -> list[dict] | None:
        """Return newest execution outcomes and their executed configuration snapshots."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT id,created_at,payload_json FROM executions WHERE project_id=? AND test_case_id=? "
                "ORDER BY created_at DESC,id DESC LIMIT ?",
                (project_id, test_case_id, max(1, min(int(limit), 500))),
            ).fetchall()
        return [{**self._decode(row["payload_json"]), "execution_id": row["id"], "created_at": row["created_at"]} for row in rows]

    @staticmethod
    def _decode_revision(row: dict) -> dict:
        """Decode revision membership from its normalized project row."""
        revision = dict(row)
        try:
            revision["case_ids"] = _json_value(revision.pop("case_ids_json", "[]"), [])
        except (TypeError, json.JSONDecodeError):
            revision["case_ids"] = []
        return revision

    def get_generation_activity(self, project_id: str, activity_id: str) -> dict | None:
        """Fetch one generation record scoped to its owning project."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT payload_json FROM generation_activity WHERE project_id=? AND id=?",
                (project_id, activity_id),
            ).fetchone()
        return self._decode(row["payload_json"]) if row else None

    def dismiss_generation_clarifications(self, project_id: str, activity_id: str) -> dict | None:
        """Persist that a user dismissed clarification questions for an activity."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT payload_json FROM generation_activity WHERE project_id=? AND id=?",
                (project_id, activity_id),
            ).fetchone()
            if row is None:
                return None
            payload = self._decode(row["payload_json"])
            if not payload.get("clarification_dismissed_at"):
                payload["clarification_dismissed_at"] = _now()
                _execute(
                    connection,
                    "UPDATE generation_activity SET payload_json=? WHERE project_id=? AND id=?",
                    (self._encode(payload), project_id, activity_id),
                )
        return payload

    def save_test_case_revision(self, project_id: str, revision: dict, test_cases: list[dict]) -> dict | None:
        """Atomically persist a revision, its generated cases, and ordered membership."""
        now = _now()
        case_ids = [str(item["id"]) for item in test_cases]
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            ordinal = _execute(connection,
                "SELECT COALESCE(MAX(ordinal)+1,1) AS ordinal FROM test_case_revisions WHERE project_id=?",
                (project_id,),
            ).fetchone()["ordinal"]
            revision_id = revision.get("id") or str(uuid.uuid4())
            for testcase in test_cases:
                item = dict(testcase)
                row = _execute(connection,
                    "SELECT ordinal FROM test_cases WHERE id=? AND project_id=?", (item["id"], project_id)
                ).fetchone()
                case_ordinal = row["ordinal"] if row else _execute(connection,
                    "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM test_cases WHERE project_id=?", (project_id,)
                ).fetchone()["ordinal"]
                _execute(connection,
                    "INSERT INTO test_cases(id,project_id,ordinal,payload_json) VALUES(?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET payload_json=excluded.payload_json",
                    (item["id"], project_id, case_ordinal, self._encode(item)),
                )
            payload = {
                "id": revision_id, "project_id": project_id, "ordinal": ordinal,
                "label": revision["label"], "source_activity_id": revision["source_activity_id"],
                "previous_requirements": revision.get("previous_requirements", ""),
                "previous_release_notes": revision.get("previous_release_notes", ""),
                "release_notes": revision.get("release_notes", ""),
                "case_ids": case_ids, "created_at": now,
            }
            _execute(connection,
                "INSERT INTO test_case_revisions(id,project_id,ordinal,label,source_activity_id,previous_requirements,previous_release_notes,release_notes,case_ids_json,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                (revision_id, project_id, ordinal, payload["label"], payload["source_activity_id"],
                 payload["previous_requirements"], payload["previous_release_notes"], payload["release_notes"],
                 self._encode(case_ids), now),
            )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (now, project_id))
        return payload

    def record_generation_activity(self, project_id: str, activity: dict) -> dict | None:
        """Append one generation action and return its persisted activity record."""
        activity_id = str(uuid.uuid4())
        created_at = _now()
        payload = {**activity, "id": activity_id, "project_id": project_id, "created_at": created_at}
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(
                connection,
                "INSERT INTO generation_activity(id,project_id,created_at,payload_json) VALUES(?,?,?,?)",
                (activity_id, project_id, created_at, self._encode(payload)),
            )
        return payload

    def create_test_case_generation_job(self, project_id: str, mode: str, payload: dict) -> dict | None:
        """Persist a queued generation job before model processing begins."""
        now = _now()
        job = {
            "id": str(uuid.uuid4()), "project_id": project_id, "mode": mode,
            "status": "queued", "result": None, "error": None,
            "created_at": now, "updated_at": now,
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(connection,
                "INSERT INTO test_case_generation_jobs(id,project_id,status,payload_json,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?)",
                (job["id"], project_id, job["status"], self._encode({**job, "payload": payload}), now, now),
            )
        try:
            self.prune_generation_job_results()
        except psycopg.Error:
            # Pruning is housekeeping; it must never stop a job from starting.
            logger.warning("Could not clear old generation job results.", exc_info=True)
        return job

    def update_test_case_generation_job(
        self, project_id: str, job_id: str, status: str, *, result: dict | None = None,
        error: str | None = None,
    ) -> dict | None:
        """Update a job state and its eventual response or readable error.

        The fields are merged in PostgreSQL, so the stored request payload and
        any earlier result are not read back just to write them again.
        """
        now = _now()
        with self.session() as connection:
            row = _execute(connection,
                "UPDATE test_case_generation_jobs SET status=?,updated_at=?,payload_json=("
                "payload_json::jsonb || jsonb_build_object("
                "'status', ?::text, 'result', ?::jsonb, 'error', ?::text, 'updated_at', ?::text)) "
                "WHERE project_id=? AND id=? "
                "RETURNING (payload_json::jsonb - 'payload' - 'result') AS job",
                (status, now, status, self._encode(result), error, now, project_id, job_id),
            ).fetchone()
        if row is None:
            return None
        job = _json_value(row["job"], {})
        job["result"] = result
        return job

    def get_test_case_generation_job(self, project_id: str, job_id: str) -> dict | None:
        """Fetch a generation job without exposing its submitted payload.

        Clients poll this every few seconds, so only the status fields are read;
        the result, which can be megabytes, is included once the job succeeded.
        """
        with self.session() as connection:
            row = _execute(connection,
                "SELECT id,(payload_json::jsonb - 'payload' - 'result') AS job,"
                "CASE WHEN payload_json::jsonb->>'status'='succeeded' "
                "THEN payload_json::jsonb->'result' END AS result "
                "FROM test_case_generation_jobs WHERE project_id=? AND id=?",
                (project_id, job_id),
            ).fetchone()
        if row is None:
            return None
        job = _json_value(row["job"], {})
        job["result"] = _json_value(row["result"], None)
        # The table key is authoritative if an older or malformed payload has
        # a stale embedded ID. This keeps the polling response aligned to its URL.
        job["id"] = str(row["id"])
        job["project_id"] = project_id
        return {key: value for key, value in job.items() if key != "payload"}

    def get_test_case_generation_job_payload(self, project_id: str, job_id: str) -> dict | None:
        """Return the stored worker payload for a job owned by this project."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT payload_json::jsonb->'payload' AS payload FROM test_case_generation_jobs "
                "WHERE project_id=? AND id=?",
                (project_id, job_id),
            ).fetchone()
        payload = _json_value(row["payload"], None) if row else None
        return payload if isinstance(payload, dict) else None

    def prune_generation_job_results(self, retention_days: int | None = None) -> int:
        """Clear the stored result of finished generation jobs past the retention period.

        A job's result is only needed until the client that polled it has
        received it; the cases and the generation activity it produced are saved
        separately. The job row stays, with ``result_cleared_at`` set.

        Args:
            retention_days: Days to keep results; defaults to
                ``GENERATION_JOB_RESULT_RETENTION_DAYS`` (7).

        Returns:
            int: Number of jobs whose result was cleared.
        """
        days = retention_days if retention_days is not None else generation_job_result_retention_days()
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat().replace("+00:00", "Z")
        now = _now()
        with self.session() as connection:
            result = _execute(connection,
                "UPDATE test_case_generation_jobs SET payload_json=("
                "jsonb_set(payload_json::jsonb, '{result}', 'null'::jsonb) "
                "|| jsonb_build_object('result_cleared_at', ?::text)) "
                "WHERE status IN ('succeeded','failed') AND updated_at < ? "
                "AND jsonb_typeof(payload_json::jsonb->'result') IS DISTINCT FROM 'null' "
                "AND payload_json::jsonb->'result' IS NOT NULL",
                (now, cutoff),
            )
            cleared = int(result.rowcount or 0)
        if cleared:
            logger.info("Cleared the stored result of %s generation jobs older than %s days.", cleared, days)
        return cleared

    def get_or_create_general_case_collection(self, project_id: str, name: str) -> dict | None:
        """Resolve a named General scenario group or create a distinct group."""
        clean_name = str(name or "").strip() or "General scenarios"
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            row = _execute(connection,
                "SELECT id,name,created_at FROM general_case_collections "
                "WHERE project_id=? AND LOWER(name)=LOWER(?) ORDER BY created_at,id LIMIT 1",
                (project_id, clean_name),
            ).fetchone()
            if row:
                return dict(row)
            item = {"id": str(uuid.uuid4()), "name": clean_name, "created_at": _now()}
            _execute(connection,
                "INSERT INTO general_case_collections(project_id,id,name,created_at) VALUES(?,?,?,?)",
                (project_id, item["id"], item["name"], item["created_at"]),
            )
        return item

    def create_chat_thread(self, project_id: str, title: str, model: str) -> dict | None:
        """Create a persistent project chat thread."""
        now = _now()
        thread = {
            "id": str(uuid.uuid4()), "project_id": project_id,
            "title": title.strip() or "New project chat", "model": model,
            "context_summary": "", "feature_brief": "", "archived": False,
            "created_at": now, "updated_at": now, "messages": [],
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(connection,
                "INSERT INTO project_chat_threads(id,project_id,title,model,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                (thread["id"], project_id, thread["title"], model, now, now),
            )
        return thread

    def list_chat_threads(self, project_id: str, include_archived: bool = False) -> list[dict] | None:
        """List a project's chat threads, newest activity first."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT id,project_id,title,model,context_summary,feature_brief,archived,created_at,updated_at "
                "FROM project_chat_threads WHERE project_id=? AND (? OR archived=FALSE) ORDER BY updated_at DESC,id",
                (project_id, include_archived),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_chat_thread(self, project_id: str, thread_id: str) -> dict | None:
        """Load a thread and all of its messages only when it belongs to the project."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT * FROM project_chat_threads WHERE id=? AND project_id=?",
                (thread_id, project_id),
            ).fetchone()
            if not row:
                return None
            thread = dict(row)
            thread["messages"] = [dict(message) for message in _execute(connection,
                "SELECT id,ordinal,role,content,sources_json,endpoint_sources_json,provider_metadata_json,created_at FROM project_chat_messages "
                "WHERE thread_id=? ORDER BY ordinal,id", (thread_id,),
            ).fetchall()]
            for message in thread["messages"]:
                try:
                    message["knowledge_sources"] = _json_value(message.pop("sources_json", "[]"), [])
                except (TypeError, json.JSONDecodeError):
                    message["knowledge_sources"] = []
                try:
                    message["endpoint_sources"] = _json_value(message.pop("endpoint_sources_json", "[]"), [])
                except (TypeError, json.JSONDecodeError):
                    message["endpoint_sources"] = []
                try:
                    message["provider_metadata"] = _json_value(message.pop("provider_metadata_json", "{}"), {})
                except (TypeError, json.JSONDecodeError):
                    message["provider_metadata"] = {}
        return thread

    def append_chat_exchange(self, project_id: str, thread_id: str, user_text: str,
                             assistant_text: str, model: str, sources: list[dict] | None = None,
                             endpoint_sources: list[dict] | None = None,
                             provider_metadata: dict | None = None) -> dict | None:
        """Atomically append a user/assistant exchange to a project-owned thread."""
        now = _now()
        with self.session() as connection:
            thread = _execute(connection,
                "SELECT id FROM project_chat_threads WHERE id=? AND project_id=? AND archived=FALSE",
                (thread_id, project_id),
            ).fetchone()
            if not thread:
                return None
            ordinal = _execute(connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM project_chat_messages WHERE thread_id=?",
                (thread_id,),
            ).fetchone()["ordinal"]
            for offset, (role, content, source_data, endpoint_data, provider_data) in enumerate((
                ("user", user_text, [], [], {}),
                ("assistant", assistant_text, sources or [], endpoint_sources or [], provider_metadata or {}),
            )):
                _execute(connection,
                    "INSERT INTO project_chat_messages(id,thread_id,ordinal,role,content,sources_json,endpoint_sources_json,provider_metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                    (str(uuid.uuid4()), thread_id, ordinal + offset, role, content,
                     self._encode(source_data), self._encode(endpoint_data), self._encode(provider_data), now),
                )
            _execute(connection,
                "UPDATE project_chat_threads SET model=?,updated_at=? "
                "WHERE id=? AND project_id=?",
                (model, now, thread_id, project_id),
            )
        return self.get_chat_thread(project_id, thread_id)

    def update_chat_thread(self, project_id: str, thread_id: str, updates: dict) -> dict | None:
        """Update a thread title, summary, feature brief, or archive state."""
        allowed = {key: updates[key] for key in ("title", "context_summary", "summary_through_ordinal", "feature_brief", "archived") if key in updates}
        if not allowed:
            return self.get_chat_thread(project_id, thread_id)
        allowed["updated_at"] = _now()
        columns = ",".join(f"{key}=?" for key in allowed)
        with self.session() as connection:
            changed = _execute(connection,
                f"UPDATE project_chat_threads SET {columns} WHERE id=? AND project_id=?",
                (*allowed.values(), thread_id, project_id),
            ).rowcount
            if not changed:
                return None
        return self.get_chat_thread(project_id, thread_id)

    def delete_chat_thread(self, project_id: str, thread_id: str) -> bool:
        """Delete one project-owned thread and its messages permanently.

        Related message rows cascade with the thread. Legacy brief references
        detach through their foreign-key rules, and generation activity remains
        intact as an independent audit record.

        Args:
            project_id (str): Project that owns the thread.
            thread_id (str): Thread to delete.

        Returns:
            bool: Whether a matching project-owned thread was deleted.
        """
        with self.session() as connection:
            deleted = _execute(
                connection,
                "DELETE FROM project_chat_threads WHERE id=? AND project_id=?",
                (thread_id, project_id),
            ).rowcount
        return bool(deleted)

    def list_knowledge_entries(self, project_id: str, include_retired: bool = False) -> list[dict] | None:
        """List project knowledge entries in recently updated order."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(connection,
                "SELECT * FROM project_knowledge_entries WHERE project_id=? AND (? OR retired=FALSE) "
                "ORDER BY updated_at DESC,title,id", (project_id, include_retired),
            ).fetchall()
        return [dict(row) for row in rows]

    def save_knowledge_entry(self, project_id: str, entry: dict) -> dict | None:
        """Create or update a project-scoped knowledge entry."""
        now = _now()
        entry_id = str(entry.get("id") or uuid.uuid4())
        payload = {
            "id": entry_id, "project_id": project_id,
            "title": str(entry.get("title", "")).strip(),
            "category": str(entry.get("category") or "Product knowledge").strip(),
            "content": str(entry.get("content", "")).strip(),
            "source_name": str(entry.get("source_name") or "User authored").strip(),
            "approved": bool(entry.get("approved", True)),
            "retired": bool(entry.get("retired", False)),
            "created_at": entry.get("created_at") or now, "updated_at": now,
        }
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            existing = _execute(connection,
                "SELECT project_id,created_at FROM project_knowledge_entries WHERE id=?",
                (entry_id,),
            ).fetchone()
            if existing:
                if existing["project_id"] != project_id:
                    return None
                payload["created_at"] = existing["created_at"]
            _execute(connection,
                "INSERT INTO project_knowledge_entries(id,project_id,title,category,content,source_name,approved,retired,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,category=excluded.category,"
                "content=excluded.content,source_name=excluded.source_name,approved=excluded.approved,"
                "retired=excluded.retired,updated_at=excluded.updated_at",
                tuple(payload[key] for key in ("id","project_id","title","category","content","source_name","approved","retired","created_at","updated_at")),
            )
        return payload

    def search_knowledge_entries(self, project_id: str, query: str, limit: int = 5) -> list[dict]:
        """Retrieve approved, active project facts matching a natural-language query."""
        terms = " ".join(word for word in query.split() if len(word) > 1)[:1000]
        if not terms:
            return []
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT id,title,category,content,source_name,ts_rank(to_tsvector('english',title || ' ' || category || ' ' || content), "
                "websearch_to_tsquery('english',?)) AS relevance FROM project_knowledge_entries "
                "WHERE project_id=? AND approved=TRUE AND retired=FALSE "
                "AND to_tsvector('english',title || ' ' || category || ' ' || content) @@ websearch_to_tsquery('english',?) "
                "ORDER BY relevance DESC,updated_at DESC LIMIT ?",
                (terms, project_id, terms, max(1, min(int(limit), 10))),
            ).fetchall()
        return [dict(row) for row in rows]

    def create_knowledge_submission(
        self, project_id: str, scope_id: str, source_type: str, source_name: str,
        source_text: str, thread_id: str | None = None, message_id: str | None = None,
        question_id: str | None = None,
    ) -> dict | None:
        """Persist original source text before extraction so failures are recoverable."""
        now, submission_id = _now(), str(uuid.uuid4())
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM project_brief_scopes WHERE id=? AND project_id=?", (scope_id, project_id)).fetchone():
                return None
            if thread_id and not _execute(connection, "SELECT 1 FROM project_chat_threads WHERE id=? AND project_id=?", (thread_id, project_id)).fetchone():
                return None
            if question_id:
                question = _execute(connection, "SELECT scope_id FROM project_knowledge_questions WHERE id=? AND project_id=? AND status='open'", (question_id, project_id)).fetchone()
                if not question or str(question["scope_id"]) != str(scope_id):
                    return None
            _execute(connection,
                "INSERT INTO project_knowledge_submissions(id,project_id,scope_id,source_type,source_name,source_text,thread_id,message_id,question_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (submission_id, project_id, scope_id, source_type, source_name, source_text, thread_id, message_id, question_id, now),
            )
            payload = {"id": submission_id, "project_id": project_id, "scope_id": scope_id,
                "source_type": source_type, "source_name": source_name, "source_text": source_text,
                "thread_id": thread_id, "message_id": message_id, "question_id": question_id,
                "gist": "", "status": "pending_review", "proposals": [], "conflicts": [],
                "questions": [], "extraction_error": "", "created_at": now}
        return payload

    def save_knowledge_extraction(
        self, project_id: str, submission_id: str, extraction: dict | None,
        error: str = "", prompt_messages: list[dict] | None = None,
        raw_response: str = "", provider_metadata: dict | None = None,
    ) -> dict | None:
        """Append extraction output to its source submission without losing source text."""
        extraction = extraction or {}
        proposals = extraction.get("proposals") if isinstance(extraction.get("proposals"), list) else []
        normalized = [{**item, "id": str(uuid.uuid4())} for item in proposals if isinstance(item, dict)]
        questions = extraction.get("questions") if isinstance(extraction.get("questions"), list) else []
        now = _now()
        with self.session() as connection:
            row = _execute(connection, "SELECT * FROM project_knowledge_submissions WHERE id=? AND project_id=?", (submission_id, project_id)).fetchone()
            if not row:
                return None
            status = "failed" if error else ("pending_review" if normalized else "reviewed")
            _execute(connection,
                "UPDATE project_knowledge_submissions SET gist=?,status=?,proposal_json=?,conflicts_json=?,questions_json=?,extraction_error=? WHERE id=? AND project_id=?",
                (str(extraction.get("gist") or ""), status, self._encode({"items": normalized}),
                 self._encode({"items": extraction.get("conflicts", []) if isinstance(extraction.get("conflicts"), list) else []}),
                 self._encode({"items": [str(q) for q in questions if str(q).strip()]}), error, submission_id, project_id),
            )
            for question in questions:
                question = str(question).strip()
                if question:
                    exists = _execute(connection,
                        "SELECT 1 FROM project_knowledge_questions WHERE project_id=? AND submission_id=? AND question=?",
                        (project_id, submission_id, question),
                    ).fetchone()
                    if not exists:
                        _execute(connection,
                            "INSERT INTO project_knowledge_questions(id,project_id,scope_id,submission_id,question,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                            (str(uuid.uuid4()), project_id, row["scope_id"], submission_id, question, now, now),
                        )
            _execute(connection,
                "INSERT INTO project_knowledge_events(id,project_id,submission_id,event_type,payload_json,created_at) VALUES(?,?,?,?,?,?)",
                (str(uuid.uuid4()), project_id, submission_id, "extracted" if not error else "extraction_failed",
                 self._encode({"gist": str(extraction.get("gist") or ""), "proposals": normalized,
                    "conflicts": extraction.get("conflicts", []), "questions": questions, "error": error,
                    "prompt_messages": prompt_messages or extraction.get("prompt_messages", []),
                    "raw_response": raw_response or extraction.get("raw_response", ""),
                    "provider_metadata": provider_metadata or extraction.get("provider_metadata", {})}), now),
            )
            result = dict(row)
            result.update({"gist": str(extraction.get("gist") or ""), "status": status,
                "proposal_json": self._encode({"items": normalized}), "conflicts_json": self._encode({"items": extraction.get("conflicts", [])}),
                "questions_json": self._encode({"items": [str(q) for q in questions if str(q).strip()]}), "extraction_error": error})
        return self._decode_knowledge_submission(result)

    @staticmethod
    def _decode_knowledge_submission(row: dict) -> dict:
        """Decode the submission's JSON fields to API-friendly lists."""
        item = dict(row)
        for column, output in (("proposal_json", "proposals"), ("conflicts_json", "conflicts"), ("questions_json", "questions")):
            try:
                item[output] = _json_value(item.pop(column), {}).get("items", [])
            except (TypeError, ValueError, AttributeError):
                item[output] = []
        return item

    def get_knowledge_question(self, project_id: str, question_id: str) -> dict | None:
        """Return one project knowledge question, or None if it is not in this project."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT * FROM project_knowledge_questions WHERE project_id=? AND id=?",
                (project_id, question_id),
            ).fetchone()
        return dict(row) if row else None

    def get_knowledge_submission(self, project_id: str, submission_id: str) -> dict | None:
        """Return one decoded knowledge submission, or None if it is not in this project."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT * FROM project_knowledge_submissions WHERE project_id=? AND id=?",
                (project_id, submission_id),
            ).fetchone()
        return self._decode_knowledge_submission(dict(row)) if row else None

    def get_project_overview_scope(self, project_id: str) -> dict | None:
        """Return the project-wide knowledge scope, or None if the project has none."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT id,scope_type,name FROM project_brief_scopes "
                "WHERE project_id=? AND scope_type='project' ORDER BY created_at,id LIMIT 1",
                (project_id,),
            ).fetchone()
        return dict(row) if row else None

    def list_knowledge_ledger(self, project_id: str) -> dict | None:
        """Return project scopes, active/history facts, source submissions, questions, and events."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            scopes = [dict(row) for row in _execute(connection,
                "SELECT id,scope_type,name FROM project_brief_scopes WHERE project_id=? ORDER BY scope_type,name", (project_id,)).fetchall()]
            facts = [dict(row) for row in _execute(connection,
                "SELECT f.*,s.source_name,s.source_type,s.source_text FROM project_knowledge_facts f JOIN project_knowledge_submissions s ON s.id=f.source_submission_id WHERE f.project_id=? ORDER BY f.created_at DESC", (project_id,)).fetchall()]
            submissions = [self._decode_knowledge_submission(dict(row)) for row in _execute(connection,
                "SELECT * FROM project_knowledge_submissions WHERE project_id=? ORDER BY created_at DESC", (project_id,)).fetchall()]
            questions = [dict(row) for row in _execute(connection,
                "SELECT * FROM project_knowledge_questions WHERE project_id=? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,created_at DESC", (project_id,)).fetchall()]
            # Draft events carry every drafted page; the ledger lists events, so
            # it returns their page count instead of the pages themselves.
            events = [dict(row) for row in _execute(connection,
                "SELECT id,project_id,submission_id,event_type,created_at,"
                "(payload_json::jsonb - 'pages') AS payload_json,"
                "CASE WHEN jsonb_typeof(payload_json::jsonb->'pages')='array' "
                "THEN jsonb_array_length(payload_json::jsonb->'pages') ELSE 0 END AS page_count "
                "FROM project_knowledge_events WHERE project_id=? ORDER BY created_at DESC LIMIT 500", (project_id,)).fetchall()]
            legacy = [dict(row) for row in _execute(connection,
                "SELECT * FROM project_knowledge_entries WHERE project_id=? ORDER BY updated_at DESC", (project_id,)).fetchall()]
        for event in events:
            try: event["payload"] = _json_value(event.pop("payload_json"), {})
            except (TypeError, ValueError): event["payload"] = {}
        decisions_by_submission = {}
        for event in events:
            if event.get("event_type") in {"fact_approved", "proposal_rejected"}:
                proposal_id = str((event.get("payload") or {}).get("proposal_id") or "")
                if proposal_id:
                    decisions_by_submission.setdefault(str(event.get("submission_id")), set()).add(proposal_id)
        for submission in submissions:
            submission["reviewed_proposal_ids"] = sorted(decisions_by_submission.get(str(submission["id"]), set()))
        return {"scopes": scopes, "facts": facts, "submissions": submissions, "questions": questions, "events": events, "legacy_entries": legacy}

    # Hub draft events hold every drafted page (hundreds of KB each). The list
    # only shows page names and counts, so this projection is all it reads.
    _KNOWLEDGE_ACTIVITY_SUMMARY_SQL = (
        "(SELECT jsonb_build_object("
        "'status', p->'status', 'error', p->'error', "
        "'source_thread_id', p->'source_thread_id', 'draft_event_id', p->'draft_event_id', "
        "'scope_name', p->'scope_name', 'feature_name', p->'feature_name', 'scope_id', p->'scope_id', "
        "'pages', COALESCE((SELECT jsonb_agg(jsonb_build_object("
        "'scope_name', page->'scope_name', 'name', page->'name')) "
        "FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p->'pages')='array' "
        "THEN p->'pages' ELSE '[]'::jsonb END) AS page), '[]'::jsonb), "
        "'microservice_count', CASE WHEN jsonb_typeof(p->'microservices')='array' "
        "THEN jsonb_array_length(p->'microservices') ELSE 0 END, "
        "'proposal_count', CASE WHEN jsonb_typeof(p->'proposals')='array' "
        "THEN jsonb_array_length(p->'proposals') ELSE 0 END) "
        "FROM (SELECT CASE WHEN jsonb_typeof(e.payload_json::jsonb)='object' "
        "THEN e.payload_json::jsonb ELSE '{}'::jsonb END AS p) AS event_payload)"
    )

    def list_knowledge_activity(self, project_id: str, limit: int = 25, offset: int = 0,
                                filters: dict | None = None) -> dict | None:
        """Return a paged event summary without large prompt and response bodies.

        Args:
            project_id: The project ID.
            limit: Page size, 1 to 100.
            offset: Number of events to skip.
            filters: Optional ``group``, ``status`` and ``q``; see
                knowledge_activity_filter_sql. The total counts the filtered events.

        Returns:
            ``{"events", "total", "limit", "offset"}``, or None for an unknown project.
        """
        limit = max(1, min(int(limit), 100))
        offset = max(0, int(offset))
        conditions, params = knowledge_activity_filter_sql(filters)
        source = ("FROM project_knowledge_events e "
                  "LEFT JOIN project_knowledge_submissions s ON s.id=e.submission_id "
                  f"WHERE e.project_id=?{conditions}")
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            total = _execute(connection,
                f"SELECT COUNT(*) AS total {source}",
                (project_id, *params),
            ).fetchone()["total"]
            rows = _execute(connection,
                "SELECT e.id,e.submission_id,e.event_type,e.created_at,"
                f"{self._KNOWLEDGE_ACTIVITY_SUMMARY_SQL} AS payload_json,"
                f"s.source_name,s.source_type {source} "
                "ORDER BY e.created_at DESC,e.id DESC LIMIT ? OFFSET ?",
                (project_id, *params, limit, offset),
            ).fetchall()
        events = []
        for row in rows:
            payload = _json_value(row["payload_json"], {})
            if not isinstance(payload, dict):
                payload = {}
            pages = payload.get("pages") or []
            page_names = [str(item.get("scope_name") or item.get("name")) for item in pages
                          if isinstance(item, dict) and (item.get("scope_name") or item.get("name"))]
            if not page_names and payload.get("scope_name"):
                page_names = [str(payload["scope_name"])]
            if not page_names and payload.get("feature_name"):
                page_names = [str(payload["feature_name"])]
            page_count = len(pages) or int(payload.get("microservice_count") or 0)
            if not page_count and payload.get("scope_id"):
                page_count = 1
            events.append({
                "id": row["id"], "submission_id": row["submission_id"],
                "event_type": row["event_type"], "created_at": row["created_at"],
                "source_name": row["source_name"], "source_type": row["source_type"],
                "summary": {
                    "status": payload.get("status"), "error": payload.get("error"),
                    "source_thread_id": payload.get("source_thread_id"),
                    "draft_event_id": payload.get("draft_event_id"),
                    "page_names": page_names,
                    "page_count": page_count,
                    "proposal_count": int(payload.get("proposal_count") or 0),
                },
            })
        return {"events": events, "total": int(total), "limit": limit, "offset": offset}

    def get_knowledge_activity(self, project_id: str, event_id: str) -> dict | None:
        """Return one full knowledge event and its retained source submission."""
        with self.session() as connection:
            row = _execute(connection,
                "SELECT * FROM project_knowledge_events WHERE project_id=? AND id=?",
                (project_id, event_id),
            ).fetchone()
            if not row:
                return None
            event = dict(row)
            submission_row = None
            if event.get("submission_id"):
                submission_row = _execute(connection,
                    "SELECT * FROM project_knowledge_submissions WHERE project_id=? AND id=?",
                    (project_id, event["submission_id"]),
                ).fetchone()
        try:
            event["payload"] = _json_value(event.pop("payload_json"), {})
        except (TypeError, ValueError):
            event["payload"] = {}
        event["submission"] = (
            self._decode_knowledge_submission(dict(submission_row)) if submission_row else {}
        )
        return event

    def review_knowledge_submission(self, project_id: str, submission_id: str, decisions: list[dict]) -> dict | None:
        """Apply fact proposals atomically and append events for every decision."""
        now = _now()
        with self.session() as connection:
            row = _execute(connection, "SELECT * FROM project_knowledge_submissions WHERE id=? AND project_id=?", (submission_id, project_id)).fetchone()
            if not row:
                return None
            submission = self._decode_knowledge_submission(dict(row))
            if submission["status"] not in {"pending_review", "reviewed"}:
                raise ValueError("This submission has no reviewable extraction.")
            proposals = {str(item.get("id")): item for item in submission["proposals"]}
            prior_decisions = set()
            for event in _execute(connection,
                "SELECT payload_json FROM project_knowledge_events WHERE project_id=? AND submission_id=? AND event_type IN ('fact_approved','proposal_rejected')",
                (project_id, submission_id),
            ).fetchall():
                try: prior_decisions.add(str(_json_value(event["payload_json"], {}).get("proposal_id")))
                except (TypeError, ValueError): pass
            scopes = {str(item["id"]) for item in _execute(connection, "SELECT id FROM project_brief_scopes WHERE project_id=?", (project_id,)).fetchall()}
            submitted_ids = [str(item.get("proposal_id")) for item in decisions]
            if len(submitted_ids) != len(set(submitted_ids)):
                raise ValueError("A proposal can be reviewed only once per submission.")
            for decision in decisions:
                proposal = proposals.get(str(decision.get("proposal_id")))
                if not proposal:
                    raise ValueError("A selected proposal does not belong to this submission.")
                if str(decision.get("proposal_id")) in prior_decisions:
                    raise ValueError("A proposal in this submission has already been reviewed.")
                operation = str(proposal.get("operation") or "add").lower()
                target_id = ""
                if decision.get("decision") == "approve":
                    scope_id = str(decision.get("scope_id") or submission["scope_id"])
                    target_id = str(proposal.get("target_fact_id") or "")
                    if operation in {"update", "supersede"}:
                        target = _execute(connection, "SELECT id,scope_id FROM project_knowledge_facts WHERE id=? AND project_id=? AND active=TRUE", (target_id, project_id)).fetchone()
                        if not target:
                            raise ValueError("The fact selected for correction is no longer active.")
                        scope_id = str(target["scope_id"])
                        _execute(connection, "UPDATE project_knowledge_facts SET active=FALSE WHERE id=?", (target_id,))
                    if scope_id not in scopes:
                        raise ValueError("Selected scope does not belong to this project.")
                    fact_id = str(uuid.uuid4())
                    _execute(connection,
                        "INSERT INTO project_knowledge_facts(id,project_id,scope_id,title,content,status,source_submission_id,source_proposal_id,supersedes_fact_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (fact_id, project_id, scope_id, str(proposal.get("title") or "Product fact").strip(),
                         str(proposal.get("content") or "").strip(), decision.get("status", "confirmed"), submission_id,
                         proposal["id"], target_id or None, now),
                    )
                _execute(connection,
                    "INSERT INTO project_knowledge_events(id,project_id,submission_id,event_type,payload_json,created_at) VALUES(?,?,?,?,?,?)",
                    (str(uuid.uuid4()), project_id, submission_id, "fact_approved" if decision.get("decision") == "approve" else "proposal_rejected",
                     self._encode({"proposal_id": proposal["id"], "decision": decision.get("decision"), "fact_id": fact_id if decision.get("decision") == "approve" else None}), now),
                )
                if decision.get("decision") == "approve" and target_id and operation in {"update", "supersede"}:
                    _execute(connection,
                        "INSERT INTO project_knowledge_events(id,project_id,submission_id,event_type,payload_json,created_at) VALUES(?,?,?,?,?,?)",
                        (str(uuid.uuid4()), project_id, submission_id, "fact_superseded",
                         self._encode({"old_fact_id": target_id, "new_fact_id": fact_id, "proposal_id": proposal["id"]}), now),
                    )
            if submission.get("question_id") and any(
                item.get("decision") == "approve" and item.get("status", "confirmed") != "needs-clarification"
                for item in decisions
            ):
                _execute(connection,
                    "UPDATE project_knowledge_questions SET status='answered',answer_submission_id=?,answer_text=?,updated_at=? WHERE id=? AND project_id=? AND status='open'",
                    (submission_id, submission["source_text"], now, submission["question_id"], project_id),
                )
            decided = prior_decisions | {str(item.get("proposal_id")) for item in decisions}
            remaining = set(proposals) - decided
            _execute(connection,
                "UPDATE project_knowledge_submissions SET status=?,reviewed_at=? WHERE id=?",
                ("pending_review" if remaining else "reviewed", None if remaining else now, submission_id),
            )
        return self.list_knowledge_ledger(project_id)

    def dismiss_knowledge_question(self, project_id: str, question_id: str) -> dict | None:
        """Dismiss an open question and retain that decision in the event log."""
        now = _now()
        with self.session() as connection:
            row = _execute(connection, "SELECT * FROM project_knowledge_questions WHERE id=? AND project_id=? AND status='open'", (question_id, project_id)).fetchone()
            if not row: return None
            _execute(connection, "UPDATE project_knowledge_questions SET status='dismissed',updated_at=? WHERE id=?", (now, question_id))
            _execute(connection, "INSERT INTO project_knowledge_events(id,project_id,submission_id,event_type,payload_json,created_at) VALUES(?,?,?,?,?,?)",
                (str(uuid.uuid4()), project_id, row["submission_id"], "question_dismissed", self._encode({"question_id": question_id}), now))
        return dict(row)

    def retrieve_knowledge_facts(self, project_id: str, scope_ids: list[str], query: str, coverage: str = "changed", limit: int = 40) -> list[dict]:
        """Retrieve approved facts in selected scopes, ranked by full-text relevance."""
        if not scope_ids: return []
        terms = " ".join(word for word in re.findall(r"[a-zA-Z0-9]+", query) if len(word) > 1)[:1000]
        with self.session() as connection:
            if coverage == "full" or not terms:
                rows = _execute(connection,
                    "SELECT f.id,f.scope_id,f.title,f.content,f.status,f.source_submission_id,f.source_proposal_id,f.supersedes_fact_id,f.created_at,s.source_name,s.source_type FROM project_knowledge_facts f JOIN project_knowledge_submissions s ON s.id=f.source_submission_id WHERE f.project_id=? AND f.active=TRUE AND f.status IN ('confirmed','assumed') AND f.scope_id=ANY(?) ORDER BY f.created_at DESC LIMIT ?",
                    (project_id, scope_ids, max(1, min(limit, 100)))).fetchall()
            else:
                rows = _execute(connection,
                    "SELECT f.id,f.scope_id,f.title,f.content,f.status,f.source_submission_id,f.source_proposal_id,f.supersedes_fact_id,f.created_at,s.source_name,s.source_type,ts_rank(to_tsvector('english',f.title||' '||f.content),websearch_to_tsquery('english',?)) AS relevance FROM project_knowledge_facts f JOIN project_knowledge_submissions s ON s.id=f.source_submission_id WHERE f.project_id=? AND f.active=TRUE AND f.status IN ('confirmed','assumed') AND f.scope_id=ANY(?) AND to_tsvector('english',f.title||' '||f.content) @@ websearch_to_tsquery('english',?) ORDER BY relevance DESC,f.created_at DESC LIMIT ?",
                    (terms, project_id, scope_ids, terms, max(1, min(limit, 100)))).fetchall()
                recent = _execute(connection,
                    "SELECT f.id,f.scope_id,f.title,f.content,f.status,f.source_submission_id,f.source_proposal_id,f.supersedes_fact_id,f.created_at,s.source_name,s.source_type FROM project_knowledge_facts f JOIN project_knowledge_submissions s ON s.id=f.source_submission_id WHERE f.project_id=? AND f.active=TRUE AND f.status IN ('confirmed','assumed') AND f.scope_id=ANY(?) ORDER BY f.created_at DESC LIMIT ?",
                    (project_id, scope_ids, max(1, min(limit // 3 or 1, 20)))).fetchall()
                ranked = [dict(row) for row in rows]
                seen = {str(item["id"]) for item in ranked}
                ranked.extend(dict(row) for row in recent if str(row["id"]) not in seen)
                return ranked[:max(1, min(limit, 100))]
        return [dict(row) for row in rows]

    def list_open_knowledge_questions(self, project_id: str, scope_ids: list[str]) -> list[dict]:
        """List unresolved questions that belong to selected brief scopes."""
        if not scope_ids: return []
        with self.session() as connection:
            rows = _execute(connection, "SELECT id,scope_id,question,created_at FROM project_knowledge_questions WHERE project_id=? AND status='open' AND scope_id=ANY(?) ORDER BY created_at DESC LIMIT 30", (project_id, scope_ids)).fetchall()
        return [dict(row) for row in rows]

    def list_active_knowledge_facts(self, project_id: str, limit: int = 100) -> list[dict]:
        """Return a bounded target set for extraction and fact review prompts."""
        with self.session() as connection:
            rows = _execute(connection,
                "SELECT id,scope_id,title,content,status FROM project_knowledge_facts WHERE project_id=? AND active=TRUE ORDER BY created_at DESC LIMIT ?",
                (project_id, max(1, min(int(limit), 200))),
            ).fetchall()
        return [dict(row) for row in rows]

    def list_generation_activity(self, project_id: str, limit: int = 100, offset: int = 0,
                                 filters: dict | None = None) -> list[dict] | None:
        """Return the newest generation records for one project.

        Args:
            project_id: The project ID.
            limit: Maximum number of records to return.
            offset: Number of records to skip.
            filters: Optional ``status``, ``mode`` and ``q``; see
                generation_activity_filter_sql.

        Returns:
            List of generation activity records, or None if project not found.
        """
        conditions, params = generation_activity_filter_sql(filters)
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                f"SELECT payload_json FROM generation_activity WHERE project_id=?{conditions} "
                "ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
                (project_id, *params, max(1, min(int(limit), 500)), max(0, int(offset))),
            ).fetchall()
        return [self._decode(row["payload_json"]) for row in rows]

    # Fields the Revision dialog needs to list source actions. Generation records
    # carry prompts, model responses, and context snapshots that can reach
    # megabytes each, so the summary is built in PostgreSQL and only these
    # fields cross the network.
    _ACTIVITY_SUMMARY_SQL = """
        SELECT jsonb_build_object(
            'id', p->'id',
            'status', p->'status',
            'mode', p->'mode',
            'action', p->'action',
            'activity_type', p->'activity_type',
            'project_id', p->'project_id',
            'project_name', p->'project_name',
            'error', CASE WHEN jsonb_typeof(p->'error') = 'string'
                THEN to_jsonb(left(p->>'error', 500)) ELSE p->'error' END,
            'business_requirements', CASE
                WHEN jsonb_typeof(p->'business_requirements') = 'string'
                    THEN to_jsonb(left(p->>'business_requirements', 1000))
                ELSE p->'business_requirements' END,
            'generated_case_ids', p->'generated_case_ids',
            'revision_id', p->'revision_id',
            'revision_label', p->'revision_label',
            'release_label', p->'release_label',
            'superseded_by_activity_id', p->'superseded_by_activity_id',
            'provider', p->'provider_metadata'->'provider',
            'model', p->'provider_metadata'->'model',
            'timestamp', p->'timestamp',
            'created_at', p->'created_at',
            'endpoints', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', endpoint->'id'))
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p->'endpoints') = 'array'
                                               THEN p->'endpoints' ELSE '[]'::jsonb END) AS endpoint
            ), '[]'::jsonb)
        )::text AS summary_json
        FROM (
            SELECT created_at, id, payload_json::jsonb AS p
            FROM generation_activity
            WHERE project_id=?{conditions}
            ORDER BY created_at DESC, id DESC
            LIMIT ? OFFSET ?
        ) AS page
        ORDER BY page.created_at DESC, page.id DESC
    """

    def list_generation_activity_summaries(self, project_id: str, limit: int = 100, offset: int = 0,
                                           filters: dict | None = None) -> list[dict] | None:
        """Return the newest generation records with only their listing fields.

        Keeps id, status, mode, action, business requirements (first 1,000
        characters), generated case IDs, revision labels, timestamps, and
        endpoint IDs; drops prompts, responses, and context snapshots.

        Args:
            project_id: The project ID.
            limit: Maximum number of records to return (1 to 500).
            offset: Number of records to skip.
            filters: Optional ``status``, ``mode`` and ``q``; see
                generation_activity_filter_sql.

        Returns:
            List of summary records, or None if the project does not exist.
        """
        conditions, params = generation_activity_filter_sql(filters)
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection, self._ACTIVITY_SUMMARY_SQL.replace("{conditions}", conditions),
                (project_id, *params, max(1, min(int(limit), 500)), max(0, int(offset))),
            ).fetchall()
        summaries = []
        for row in rows:
            item = self._decode(row["summary_json"])
            # Keep the key absent rather than null when the record never had it.
            summaries.append({key: value for key, value in item.items()
                              if value is not None or key == "business_requirements"})
        return summaries

    def count_generation_activity(self, project_id: str, filters: dict | None = None) -> int | None:
        """Return how many generation records a project holds.

        The list route is paged, so the page length cannot stand in for the total
        number of records. This counts the rows with a parameterised query.

        Args:
            project_id: The project ID.
            filters: Optional ``status``, ``mode`` and ``q``, the same as the list.

        Returns:
            int | None: Record count, or None when the project does not exist.
        """
        conditions, params = generation_activity_filter_sql(filters)
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            row = _execute(
                connection,
                f"SELECT COUNT(*) AS total FROM generation_activity WHERE project_id=?{conditions}",
                (project_id, *params),
            ).fetchone()
        return int(row["total"]) if row else 0

    def list_generation_activity_modes(self, project_id: str) -> list[str]:
        """Return the distinct generation modes a project has recorded, sorted.

        Args:
            project_id: The project ID.

        Returns:
            Mode names, without blanks; empty for an unknown project.
        """
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT DISTINCT payload_json::jsonb->>'mode' AS mode FROM generation_activity "
                "WHERE project_id=? AND COALESCE(payload_json::jsonb->>'mode', '') <> '' ORDER BY 1",
                (project_id,),
            ).fetchall()
        return [str(row["mode"]) for row in rows]

    def store_refresh_token(self, token_hash: str, username: str, expires_at: int) -> None:
        """Persist only the hash of a refresh credential."""
        with self.session() as connection:
            _execute(connection,
                "INSERT INTO auth_refresh_tokens(token_hash,username,expires_at,revoked,created_at) VALUES(?,?,?,FALSE,?)",
                (token_hash, username, int(expires_at), _now()),
            )

    def rotate_refresh_token(
        self, old_hash: str, new_hash: str, expires_at: int, now: int,
    ) -> str | None:
        """Atomically consume one valid token and store its replacement."""
        with self.session() as connection:
            row = _execute(connection,
                "UPDATE auth_refresh_tokens SET revoked=TRUE WHERE token_hash=? AND revoked=FALSE AND expires_at>? RETURNING username",
                (old_hash, int(now)),
            ).fetchone()
            if not row:
                return None
            username = str(row["username"])
            _execute(connection,
                "INSERT INTO auth_refresh_tokens(token_hash,username,expires_at,revoked,created_at) VALUES(?,?,?,FALSE,?)",
                (new_hash, username, int(expires_at), _now()),
            )
            return username

    def revoke_refresh_token(self, token_hash: str) -> None:
        """Revoke a refresh credential if it is present."""
        with self.session() as connection:
            _execute(connection,
                "UPDATE auth_refresh_tokens SET revoked=TRUE WHERE token_hash=? AND revoked=FALSE",
                (token_hash,),
            )

    @staticmethod
    def _decode_list(value: str | None) -> list:
        """Decode a JSON array column safely."""
        try:
            parsed = _json_value(value, [])
            return parsed if isinstance(parsed, list) else []
        except (TypeError, json.JSONDecodeError):
            return []

    # --- RBAC Users & Project ACL ---

    def ensure_bootstrap_super_admin(self, username: str, password_hash: str) -> dict:
        """Ensure the configured bootstrap super_admin user exists and is active."""
        now = _now()
        with self.session() as connection:
            existing = _execute(
                connection,
                "SELECT id,username,password_hash,role,is_active,created_at,updated_at FROM users WHERE username=?",
                (username,),
            ).fetchone()
            if existing:
                if existing["role"] != "super_admin" or not existing["is_active"]:
                    _execute(
                        connection,
                        "UPDATE users SET role='super_admin', is_active=TRUE, updated_at=? WHERE id=?",
                        (now, existing["id"]),
                    )
                user = dict(existing)
                user["role"] = "super_admin"
                user["is_active"] = True
                return user
            user_id = str(uuid.uuid4())
            _execute(
                connection,
                "INSERT INTO users(id,username,password_hash,role,is_active,created_at,updated_at) VALUES(?,?,?,'super_admin',TRUE,?,?)",
                (user_id, username, password_hash, now, now),
            )
            return {
                "id": user_id,
                "username": username,
                "password_hash": password_hash,
                "role": "super_admin",
                "is_active": True,
                "created_at": now,
                "updated_at": now,
            }

    def get_user_by_username(self, username: str) -> dict | None:
        """Fetch one user record by username."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id,username,password_hash,role,is_active,created_at,updated_at FROM users WHERE username=?",
                (username,),
            ).fetchone()
            return dict(row) if row else None

    def get_user_by_id(self, user_id: str) -> dict | None:
        """Fetch one user record by ID without password hash."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id,username,role,is_active,created_at,updated_at FROM users WHERE id=?",
                (user_id,),
            ).fetchone()
            return dict(row) if row else None

    def list_users(self) -> list[dict]:
        """List all users without exposing password hashes."""
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT id,username,role,is_active,created_at,updated_at FROM users ORDER BY LOWER(username),id",
            ).fetchall()
            return [dict(row) for row in rows]

    def create_user(self, username: str, password_hash: str, role: str = "user") -> dict:
        """Create a new user account."""
        now = _now()
        user_id = str(uuid.uuid4())
        clean_role = role if role in {"super_admin", "user"} else "user"
        with self.session() as connection:
            if _execute(connection, "SELECT 1 FROM users WHERE LOWER(username)=LOWER(?)", (username,)).fetchone():
                raise ValueError("Username already exists.")
            _execute(
                connection,
                "INSERT INTO users(id,username,password_hash,role,is_active,created_at,updated_at) VALUES(?,?,?,?,TRUE,?,?)",
                (user_id, username, password_hash, clean_role, now, now),
            )
        return {
            "id": user_id,
            "username": username,
            "role": clean_role,
            "is_active": True,
            "created_at": now,
            "updated_at": now,
        }

    def update_user(
        self,
        user_id: str,
        role: str | None = None,
        is_active: bool | None = None,
        password_hash: str | None = None,
    ) -> dict | None:
        """Update user role, active flag, or password hash."""
        now = _now()
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id,username,role,is_active,created_at,updated_at FROM users WHERE id=?",
                (user_id,),
            ).fetchone()
            if not row:
                return None
            next_role = role if role in {"super_admin", "user"} else row["role"]
            next_active = bool(row["is_active"]) if is_active is None else bool(is_active)
            if password_hash:
                _execute(
                    connection,
                    "UPDATE users SET role=?, is_active=?, password_hash=?, updated_at=? WHERE id=?",
                    (next_role, next_active, password_hash, now, user_id),
                )
            else:
                _execute(
                    connection,
                    "UPDATE users SET role=?, is_active=?, updated_at=? WHERE id=?",
                    (next_role, next_active, now, user_id),
                )
            return {
                "id": row["id"],
                "username": row["username"],
                "role": next_role,
                "is_active": next_active,
                "created_at": row["created_at"],
                "updated_at": now,
            }

    def delete_user(self, user_id: str) -> bool:
        """Delete a user account by ID and revoke its refresh tokens in the same transaction."""
        with self.session() as connection:
            _execute(connection,
                "UPDATE auth_refresh_tokens SET revoked=TRUE WHERE revoked=FALSE "
                "AND username=(SELECT username FROM users WHERE id=?)",
                (user_id,),
            )
            cur = _execute(connection, "DELETE FROM users WHERE id=?", (user_id,))
            return cur.rowcount > 0

    def revoke_user_refresh_tokens(self, username: str) -> int:
        """Revoke every live refresh token of one account, ending its sessions at next refresh.

        Returns:
            int: Number of tokens revoked.
        """
        with self.session() as connection:
            cur = _execute(connection,
                "UPDATE auth_refresh_tokens SET revoked=TRUE WHERE username=? AND revoked=FALSE",
                (username,),
            )
            return cur.rowcount or 0

    def get_user_project_role(self, project_id: str, user_id: str) -> str | None:
        """Return a user's ACL role ('owner', 'editor', 'viewer') on a project, or None."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT role FROM project_members WHERE project_id=? AND user_id=?",
                (project_id, user_id),
            ).fetchone()
            return str(row["role"]) if row else None

    def list_projects_for_user(self, user_id: str, is_super_admin: bool) -> list[dict]:
        """List projects accessible to the given user."""
        all_projects = self.list_projects()
        if is_super_admin:
            return all_projects
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT project_id, role FROM project_members WHERE user_id=?",
                (user_id,),
            ).fetchall()
            role_by_project = {str(r["project_id"]): str(r["role"]) for r in rows}
        return [
            {**p, "member_role": role_by_project[p["id"]]}
            for p in all_projects
            if p["id"] in role_by_project
        ]

    def list_project_members(self, project_id: str) -> list[dict] | None:
        """List all ACL members for a project."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT pm.project_id, pm.user_id, u.username, u.role AS global_role, pm.role, pm.created_at "
                "FROM project_members pm JOIN users u ON u.id=pm.user_id "
                "WHERE pm.project_id=? ORDER BY LOWER(u.username)",
                (project_id,),
            ).fetchall()
            return [dict(row) for row in rows]

    def set_project_member(self, project_id: str, user_id: str, role: str) -> dict | None:
        """Grant or update a user's project membership role."""
        clean_role = role if role in {"owner", "editor", "viewer"} else "editor"
        now = _now()
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            user = _execute(connection, "SELECT id,username,role FROM users WHERE id=?", (user_id,)).fetchone()
            if not user:
                return None
            _execute(
                connection,
                "INSERT INTO project_members(project_id,user_id,role,created_at) VALUES(?,?,?,?) "
                "ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role",
                (project_id, user_id, clean_role, now),
            )
            return {
                "project_id": project_id,
                "user_id": user_id,
                "username": user["username"],
                "global_role": user["role"],
                "role": clean_role,
                "created_at": now,
            }

    def remove_project_member(self, project_id: str, user_id: str) -> bool:
        """Remove a user's access to a project."""
        with self.session() as connection:
            cur = _execute(
                connection,
                "DELETE FROM project_members WHERE project_id=? AND user_id=?",
                (project_id, user_id),
            )
            return cur.rowcount > 0

    # --- Collection Variables & Project Environments ---

    def update_collection_variables(
        self, project_id: str, collection_id: str, variables: list[dict],
    ) -> dict | None:
        """Replace a collection's variables list."""
        now = _now()
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT id,name FROM collections WHERE id=? AND project_id=?",
                (collection_id, project_id),
            ).fetchone()
            if not row:
                return None
            _execute(
                connection,
                "UPDATE collections SET variables_json=?, updated_at=? WHERE id=?",
                (self._encode(variables), now, collection_id),
            )
            return {"id": collection_id, "project_id": project_id, "variables": variables, "updated_at": now}

    def list_environments(self, project_id: str) -> list[dict] | None:
        """List all environments for a project."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT * FROM project_environments WHERE project_id=? ORDER BY LOWER(name),id",
                (project_id,),
            ).fetchall()
            return [
                {
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "name": row["name"],
                    "is_active": bool(row["is_active"]),
                    "variables": self._decode_list(row["variables_json"]),
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                }
                for row in rows
            ]

    def create_environment(self, project_id: str, name: str, variables: list[dict] | None = None) -> dict | None:
        """Create a new environment inside a project."""
        now = _now()
        env_id = str(uuid.uuid4())
        vars_list = variables or []
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            _execute(
                connection,
                "INSERT INTO project_environments(id,project_id,name,variables_json,is_active,created_at,updated_at) "
                "VALUES(?,?,?,?,FALSE,?,?)",
                (env_id, project_id, name.strip(), self._encode(vars_list), now, now),
            )
            return {
                "id": env_id,
                "project_id": project_id,
                "name": name.strip(),
                "is_active": False,
                "variables": vars_list,
                "created_at": now,
                "updated_at": now,
            }

    def update_environment(
        self, project_id: str, env_id: str, name: str | None = None, variables: list[dict] | None = None,
    ) -> dict | None:
        """Update an environment's name and/or variables."""
        now = _now()
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT * FROM project_environments WHERE id=? AND project_id=?",
                (env_id, project_id),
            ).fetchone()
            if not row:
                return None
            next_name = name.strip() if name is not None and name.strip() else row["name"]
            next_vars = variables if variables is not None else self._decode_list(row["variables_json"])
            _execute(
                connection,
                "UPDATE project_environments SET name=?, variables_json=?, updated_at=? WHERE id=?",
                (next_name, self._encode(next_vars), now, env_id),
            )
            return {
                "id": env_id,
                "project_id": project_id,
                "name": next_name,
                "is_active": bool(row["is_active"]),
                "variables": next_vars,
                "created_at": row["created_at"],
                "updated_at": now,
            }

    def delete_environment(self, project_id: str, env_id: str) -> bool:
        """Delete an environment from a project."""
        with self.session() as connection:
            cur = _execute(
                connection,
                "DELETE FROM project_environments WHERE id=? AND project_id=?",
                (env_id, project_id),
            )
            return cur.rowcount > 0

    def activate_environment(self, project_id: str, env_id: str | None) -> bool:
        """Set one environment active (or deactivate all when env_id is None)."""
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return False
            _execute(connection, "UPDATE project_environments SET is_active=FALSE WHERE project_id=?", (project_id,))
            if env_id:
                cur = _execute(
                    connection,
                    "UPDATE project_environments SET is_active=TRUE WHERE id=? AND project_id=?",
                    (env_id, project_id),
                )
                return cur.rowcount > 0
            return True

    def get_project_variables(self, project_id: str, collection_id: str | None = None) -> dict[str, object]:
        """Load merged collection and active environment variables without loading full project data."""
        merged: dict[str, object] = {}
        with self.session() as connection:
            if collection_id:
                col = _execute(
                    connection,
                    "SELECT variables_json FROM collections WHERE id=? AND project_id=?",
                    (collection_id, project_id),
                ).fetchone()
                if col:
                    for row in self._decode_list(col["variables_json"]):
                        if isinstance(row, dict) and row.get("enabled", True) and str(row.get("key") or "").strip():
                            merged[str(row["key"]).strip()] = _coerce_variable_value(row.get("value"), row.get("type"))
            env = _execute(
                connection,
                "SELECT variables_json FROM project_environments WHERE project_id=? AND is_active=TRUE LIMIT 1",
                (project_id,),
            ).fetchone()
            if env:
                for row in self._decode_list(env["variables_json"]):
                    if isinstance(row, dict) and row.get("enabled", True) and str(row.get("key") or "").strip():
                        merged[str(row["key"]).strip()] = _coerce_variable_value(row.get("value"), row.get("type"))
        return merged

    # --- Collection Folders & Endpoint Move ---

    def create_folder(self, project_id: str, collection_id: str, name: str) -> dict | None:
        """Create a folder inside a collection."""
        now = _now()
        folder_id = str(uuid.uuid4())
        with self.session() as connection:
            if not _execute(
                connection,
                "SELECT 1 FROM collections WHERE id=? AND project_id=?",
                (collection_id, project_id),
            ).fetchone():
                return None
            ordinal = _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal)+1,0) AS ordinal FROM collection_folders WHERE collection_id=?",
                (collection_id,),
            ).fetchone()["ordinal"]
            _execute(
                connection,
                "INSERT INTO collection_folders(id,project_id,collection_id,name,ordinal,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (folder_id, project_id, collection_id, name.strip(), ordinal, now, now),
            )
            return {
                "id": folder_id,
                "project_id": project_id,
                "collection_id": collection_id,
                "name": name.strip(),
                "ordinal": ordinal,
                "created_at": now,
                "updated_at": now,
            }

    def update_folder(self, project_id: str, collection_id: str, folder_id: str, name: str) -> dict | None:
        """Rename a folder inside a collection."""
        now = _now()
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT * FROM collection_folders WHERE id=? AND collection_id=? AND project_id=?",
                (folder_id, collection_id, project_id),
            ).fetchone()
            if not row:
                return None
            _execute(
                connection,
                "UPDATE collection_folders SET name=?, updated_at=? WHERE id=?",
                (name.strip(), now, folder_id),
            )
            return {**dict(row), "name": name.strip(), "updated_at": now}

    def delete_folder(self, project_id: str, collection_id: str, folder_id: str) -> bool:
        """Delete a folder and all endpoints contained in it."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT 1 FROM collection_folders WHERE id=? AND collection_id=? AND project_id=?",
                (folder_id, collection_id, project_id),
            ).fetchone()
            if not row:
                return False
            _execute(
                connection,
                "DELETE FROM endpoints WHERE folder_id=? AND collection_id=? AND project_id=?",
                (folder_id, collection_id, project_id),
            )
            _execute(connection, "DELETE FROM collection_folders WHERE id=?", (folder_id,))
            remaining = _execute(
                connection,
                "SELECT id,payload_json FROM endpoints WHERE collection_id=? ORDER BY ordinal,id",
                (collection_id,),
            ).fetchall()
            for ordinal, endpoint in enumerate(remaining):
                payload = self._decode(endpoint["payload_json"])
                payload["order"] = ordinal
                _execute(
                    connection,
                    "UPDATE endpoints SET ordinal=?,payload_json=? WHERE id=?",
                    (ordinal, self._encode(payload), endpoint["id"]),
                )
            _execute(connection, "UPDATE projects SET updated_at=? WHERE id=?", (_now(), project_id))
            return True

    def move_endpoint(
        self, project_id: str, collection_id: str, endpoint_id: str, folder_id: str | None,
    ) -> dict | None:
        """Move an endpoint between collection root and folders within a collection."""
        return self.update_request(project_id, endpoint_id, {"folder_id": folder_id})

    # --- Endpoint Saved Responses ---

    def list_endpoint_responses(self, project_id: str, endpoint_id: str) -> list[dict] | None:
        """List saved responses for a specific endpoint."""
        with self.session() as connection:
            if not _execute(
                connection,
                "SELECT 1 FROM endpoints WHERE id=? AND project_id=?",
                (endpoint_id, project_id),
            ).fetchone():
                return None
            rows = _execute(
                connection,
                "SELECT * FROM endpoint_responses WHERE endpoint_id=? AND project_id=? ORDER BY created_at DESC",
                (endpoint_id, project_id),
            ).fetchall()
            result = []
            for row in rows:
                try:
                    headers = _json_value(row["headers_json"], {})
                except (TypeError, json.JSONDecodeError):
                    headers = {}
                result.append({
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "endpoint_id": row["endpoint_id"],
                    "name": row["name"],
                    "status_code": row["status_code"],
                    "headers": headers,
                    "body": row["body"],
                    "elapsed_ms": row["elapsed_ms"],
                    "created_at": row["created_at"],
                })
            return result

    def save_endpoint_response(self, project_id: str, endpoint_id: str, response_data: dict) -> dict | None:
        """Save an HTTP response example linked to a saved endpoint."""
        now = _now()
        resp_id = str(uuid.uuid4())
        with self.session() as connection:
            if not _execute(
                connection,
                "SELECT 1 FROM endpoints WHERE id=? AND project_id=?",
                (endpoint_id, project_id),
            ).fetchone():
                return None
            headers = response_data.get("headers") or {}
            body = response_data.get("body")
            body_text = body if isinstance(body, str) else self._encode(body) if body is not None else ""
            name = str(response_data.get("name") or f"Response {response_data.get('status_code', 200)}").strip()
            status_code = int(response_data.get("status_code") or 0)
            elapsed_ms = float(response_data.get("elapsed_ms") or 0)
            _execute(
                connection,
                "INSERT INTO endpoint_responses(id,project_id,endpoint_id,name,status_code,headers_json,body,elapsed_ms,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (resp_id, project_id, endpoint_id, name, status_code, self._encode(headers), body_text, elapsed_ms, now),
            )
            return {
                "id": resp_id,
                "project_id": project_id,
                "endpoint_id": endpoint_id,
                "name": name,
                "status_code": status_code,
                "headers": headers,
                "body": body_text,
                "elapsed_ms": elapsed_ms,
                "created_at": now,
            }

    def delete_endpoint_response(self, project_id: str, endpoint_id: str, response_id: str) -> bool:
        """Delete one saved response for an endpoint."""
        with self.session() as connection:
            cur = _execute(
                connection,
                "DELETE FROM endpoint_responses WHERE id=? AND endpoint_id=? AND project_id=?",
                (response_id, endpoint_id, project_id),
            )
            return cur.rowcount > 0

    # --- Collection runner history ---

    COLLECTION_RUNS_KEPT = 200
    _COLLECTION_RUN_LIST_COLUMNS = (
        "id,project_id,ordinal,collection_id,folder_id,name,status,message,started_at,finished_at,"
        "duration_ms,summary_json,created_by,created_at"
    )

    def _decode_collection_run(self, row, full: bool) -> dict:
        """Return a collection_runs row as API data.

        Args:
            row: The database row.
            full: Include ``config`` and ``results``.

        Returns:
            dict: The run; list rows leave out config and results.
        """
        run = {
            "id": row["id"],
            "project_id": row["project_id"],
            "collection_id": row["collection_id"],
            "folder_id": row["folder_id"],
            "name": row["name"],
            "status": row["status"],
            "message": row["message"] or "",
            "started_at": row["started_at"],
            "finished_at": row["finished_at"],
            "duration_ms": row["duration_ms"],
            "summary": _json_value(row["summary_json"], {}),
            "created_by": row["created_by"],
            "created_at": row["created_at"],
        }
        if full:
            run["config"] = _json_value(row["config_json"], {})
            run["results"] = _json_value(row["results_json"], [])
        return run

    def save_collection_run(self, project_id: str, run: dict, created_by: str | None = None) -> dict | None:
        """Store a finished collection run and keep only the newest runs of the project.

        Args:
            project_id (str): Owning project.
            run (dict): Validated run: name, status, message, timestamps,
                duration, summary, config, results, and the collection and folder ids.
            created_by (str | None): User who ran it.

        Returns:
            dict | None: The stored run without config and results, or None
            when the project does not exist.
        """
        run_id = str(uuid.uuid4())
        now = _now()
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            ordinal = _execute(
                connection,
                "SELECT COALESCE(MAX(ordinal),0)+1 AS next FROM collection_runs WHERE project_id=?",
                (project_id,),
            ).fetchone()["next"]
            _execute(
                connection,
                "INSERT INTO collection_runs(id,project_id,ordinal,collection_id,folder_id,name,status,message,"
                "started_at,finished_at,duration_ms,summary_json,config_json,results_json,created_by,created_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    run_id, project_id, int(ordinal), run.get("collection_id"), run.get("folder_id"),
                    str(run.get("name") or "Collection run"), run["status"], str(run.get("message") or ""),
                    run["started_at"], run["finished_at"], float(run.get("duration_ms") or 0),
                    self._encode(run.get("summary") or {}), self._encode(run.get("config") or {}),
                    self._encode(run.get("results") or []), created_by, now,
                ),
            )
            _execute(
                connection,
                "DELETE FROM collection_runs WHERE project_id=? AND id NOT IN ("
                "SELECT id FROM collection_runs WHERE project_id=? ORDER BY ordinal DESC, id DESC LIMIT ?)",
                (project_id, project_id, self.COLLECTION_RUNS_KEPT),
            )
            row = _execute(
                connection,
                f"SELECT {self._COLLECTION_RUN_LIST_COLUMNS} FROM collection_runs WHERE id=?",
                (run_id,),
            ).fetchone()
        return self._decode_collection_run(row, full=False)

    def list_collection_runs(self, project_id: str, limit: int = 50, cursor: str | None = None) -> dict | None:
        """Return one page of a project's collection runs, newest first, without results.

        Args:
            project_id (str): Owning project.
            limit (int): Page size, 1 to 200.
            cursor (str | None): ``next_cursor`` of the previous page.

        Returns:
            dict | None: ``runs`` and ``next_cursor``, or None for an unknown project.

        Raises:
            InvalidCursorError: When ``cursor`` is malformed.
        """
        limit = max(1, min(int(limit), self.COLLECTION_RUNS_KEPT))
        after = decode_list_cursor(cursor) if cursor else None
        with self.session() as connection:
            if not _execute(connection, "SELECT 1 FROM projects WHERE id=?", (project_id,)).fetchone():
                return None
            where = "project_id=?"
            params: list[object] = [project_id]
            if after:
                where += " AND (ordinal,id) < (?,?)"
                params.extend(after)
            rows = _execute(
                connection,
                f"SELECT {self._COLLECTION_RUN_LIST_COLUMNS} FROM collection_runs WHERE {where} "
                "ORDER BY ordinal DESC, id DESC LIMIT ?",
                [*params, limit + 1],
            ).fetchall()
        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            next_cursor = encode_list_cursor(rows[-1]["ordinal"], rows[-1]["id"])
        return {"runs": [self._decode_collection_run(row, full=False) for row in rows], "next_cursor": next_cursor}

    def get_collection_run(self, project_id: str, run_id: str) -> dict | None:
        """Return one collection run with its config and results, or None."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT * FROM collection_runs WHERE id=? AND project_id=?",
                (run_id, project_id),
            ).fetchone()
        return self._decode_collection_run(row, full=True) if row else None

    def delete_collection_run(self, project_id: str, run_id: str) -> bool:
        """Delete one collection run; return whether it existed."""
        with self.session() as connection:
            cur = _execute(
                connection,
                "DELETE FROM collection_runs WHERE id=? AND project_id=?",
                (run_id, project_id),
            )
            return cur.rowcount > 0

    # --- Normalized Business Requirements ---

    def upsert_business_requirement(
        self,
        project_id: str,
        content: str = "",
        run_requirements: str = "",
        effective_context: str = "",
    ) -> str:
        """Store or reuse a deduplicated business requirement snapshot and return its ID."""
        with self.session() as connection:
            return self._upsert_business_requirement(
                connection, project_id, content, run_requirements, effective_context,
            )

    @staticmethod
    def _upsert_business_requirement(
        connection, project_id: str, content: str, run_requirements: str, effective_context: str,
    ) -> str:
        """Find or insert one requirement snapshot inside the caller's transaction.

        Args:
            connection: Open connection whose transaction the write joins.
            project_id: Owning project.
            content: Business requirements text.
            run_requirements: Run-specific requirements or release notes.
            effective_context: Full context the model generated from.

        Returns:
            str: ID of the existing or new snapshot.
        """
        content, run_requirements, effective_context = (
            content or "", run_requirements or "", effective_context or "",
        )
        raw = json.dumps(
            {
                "content": content,
                "run_requirements": run_requirements,
                "effective_context": effective_context,
            },
            sort_keys=True,
        )
        content_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
        existing = _execute(
            connection,
            "SELECT id FROM business_requirements WHERE project_id=? AND content_hash=?",
            (project_id, content_hash),
        ).fetchone()
        if existing:
            return str(existing["id"])
        req_id = str(uuid.uuid4())
        _execute(
            connection,
            "INSERT INTO business_requirements(id,project_id,content,run_requirements,effective_context,content_hash,created_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (req_id, project_id, content, run_requirements, effective_context, content_hash, _now()),
        )
        return req_id

    def get_business_requirements_map(self, project_id: str) -> dict[str, dict]:
        """Return all business requirement snapshots for a project keyed by ID."""
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT id,content,run_requirements,effective_context,created_at FROM business_requirements WHERE project_id=?",
                (project_id,),
            ).fetchall()
            return {str(row["id"]): dict(row) for row in rows}

    def migrate_inline_business_requirements(self) -> None:
        """Move inline business_requirements from test_cases.payload_json into business_requirements table.

        Runs on every start, so the "needs work" test is done in SQL: a migrated
        database returns no rows instead of every case's full payload.
        """
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT id,project_id,payload_json FROM test_cases "
                "WHERE jsonb_typeof(payload_json::jsonb)='object' "
                "AND COALESCE(payload_json::jsonb->>'business_requirement_id','')='' "
                "AND (COALESCE(payload_json::jsonb->>'business_requirements','')<>'' "
                "OR COALESCE(payload_json::jsonb->>'run_business_requirements','')<>'' "
                "OR COALESCE(payload_json::jsonb->>'effective_generation_context','')<>'')",
            ).fetchall()
            for row in rows:
                payload = self._decode(row["payload_json"])
                if not isinstance(payload, dict):
                    continue
                if payload.get("business_requirement_id"):
                    continue
                content = str(payload.get("business_requirements") or "")
                run_req = str(payload.get("run_business_requirements") or "")
                eff_ctx = str(payload.get("effective_generation_context") or "")
                if not (content or run_req or eff_ctx):
                    continue
                req_id = self._upsert_business_requirement(
                    connection, row["project_id"], content, run_req, eff_ctx,
                )
                payload["business_requirement_id"] = req_id
                payload.pop("business_requirements", None)
                payload.pop("run_business_requirements", None)
                payload.pop("effective_generation_context", None)
                _execute(
                    connection,
                    "UPDATE test_cases SET payload_json=? WHERE id=?",
                    (self._encode(payload), row["id"]),
                )

    def migrate_inline_generation_requirements(self) -> int:
        """Replace the per-case copy of the generation context with a stored snapshot.

        Revision and refine runs used to write the full effective generation
        context into every case they produced. The copy is moved into
        ``business_requirements`` (deduplicated) and the case keeps only its
        ``business_requirement_id``. Grouping happens in SQL, so only one copy
        of each distinct text crosses the network. A database with no inline
        copies left returns no rows, so this is cheap on every start.

        Returns:
            int: Number of cases relinked.
        """
        moved = 0
        with self.session() as connection:
            groups = _execute(
                connection,
                "SELECT t.project_id, "
                "COALESCE(t.payload_json::jsonb->>'business_requirements', br.content, '') AS content, "
                "COALESCE(t.payload_json::jsonb->>'run_business_requirements', br.run_requirements, '') AS run_requirements, "
                "COALESCE(t.payload_json::jsonb->>'generation_requirements', '') AS effective_context, "
                "array_agg(t.id ORDER BY t.id) AS ids "
                "FROM test_cases t LEFT JOIN business_requirements br "
                "ON br.project_id=t.project_id AND br.id=t.payload_json::jsonb->>'business_requirement_id' "
                "WHERE jsonb_typeof(t.payload_json::jsonb)='object' "
                "AND jsonb_exists(t.payload_json::jsonb,'generation_requirements') "
                "GROUP BY 1,2,3,4",
            ).fetchall()
            for group in groups:
                req_id = None
                if group["content"] or group["run_requirements"] or group["effective_context"]:
                    req_id = self._upsert_business_requirement(
                        connection, group["project_id"], group["content"],
                        group["run_requirements"], group["effective_context"],
                    )
                if req_id:
                    _execute(
                        connection,
                        "UPDATE test_cases SET payload_json=("
                        "(payload_json::jsonb - 'generation_requirements' - 'business_requirements' "
                        "- 'run_business_requirements') || jsonb_build_object('business_requirement_id', ?::text)"
                        ") WHERE project_id=? AND id=ANY(?)",
                        (req_id, group["project_id"], list(group["ids"])),
                    )
                else:
                    # Nothing to keep: the inline value is an empty string.
                    _execute(
                        connection,
                        "UPDATE test_cases SET payload_json=(payload_json::jsonb - 'generation_requirements') "
                        "WHERE project_id=? AND id=ANY(?)",
                        (group["project_id"], list(group["ids"])),
                    )
                moved += len(group["ids"])
        if moved:
            logger.info("Moved the inline generation context of %s test cases into stored snapshots.", moved)
        return moved

    # --- DB-Backed Static HTML Sidebar Pages ---

    def _decode_static_page(self, row: dict, include_html: bool = False) -> dict:
        """Convert a static_html_pages DB row into an API dict."""
        item = {
            "id": row["id"],
            "slug": row["slug"],
            "title": row["title"],
            "hint": row["hint"],
            "icon": row["icon"] or "file",
            "serial_order": int(row["serial_order"]),
            "project_ids": [str(p) for p in self._decode_list(row["project_ids_json"])],
            "enabled": bool(row["enabled"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        if include_html:
            item["html_content"] = row["html_content"]
        return item

    def list_static_html_pages(
        self,
        project_id: str | None = None,
        include_disabled: bool = False,
        include_html: bool = False,
    ) -> list[dict]:
        """List DB-backed static HTML pages ordered by serial_order and title."""
        with self.session() as connection:
            rows = _execute(
                connection,
                "SELECT * FROM static_html_pages ORDER BY serial_order ASC, LOWER(title) ASC, id ASC",
            ).fetchall()
        pages = []
        for row in rows:
            page = self._decode_static_page(row, include_html=include_html)
            if not include_disabled and not page["enabled"]:
                continue
            if project_id and page["project_ids"] and project_id not in page["project_ids"]:
                continue
            pages.append(page)
        return pages

    def get_static_html_page(self, slug: str) -> dict | None:
        """Fetch one DB-backed static HTML page (with html_content) by slug."""
        with self.session() as connection:
            row = _execute(
                connection,
                "SELECT * FROM static_html_pages WHERE slug=?",
                (slug,),
            ).fetchone()
            return self._decode_static_page(row, include_html=True) if row else None

    def save_static_html_page(
        self,
        slug: str,
        title: str,
        html_content: str,
        hint: str = "",
        icon: str = "file",
        serial_order: int = 100,
        project_ids: list[str] | None = None,
        enabled: bool = True,
        page_id: str | None = None,
    ) -> dict:
        """Create or update a DB-backed static HTML page."""
        now = _now()
        clean_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", slug.strip()).strip("-").lower()
        if not clean_slug:
            raise ValueError("A valid slug or name is required.")
        if not html_content.strip():
            raise ValueError("HTML content cannot be empty.")
        pids = [str(p) for p in (project_ids or []) if str(p).strip()]
        with self.session() as connection:
            if page_id:
                existing = _execute(
                    connection,
                    "SELECT id,created_at FROM static_html_pages WHERE id=?",
                    (page_id,),
                ).fetchone()
                if not existing:
                    raise KeyError("Static page not found.")
                conflict = _execute(
                    connection,
                    "SELECT 1 FROM static_html_pages WHERE slug=? AND id<>?",
                    (clean_slug, page_id),
                ).fetchone()
                if conflict:
                    raise ValueError(f"Slug '{clean_slug}' is already in use.")
                _execute(
                    connection,
                    "UPDATE static_html_pages SET slug=?, title=?, hint=?, icon=?, serial_order=?, "
                    "html_content=?, project_ids_json=?, enabled=?, updated_at=? WHERE id=?",
                    (
                        clean_slug, title.strip(), hint.strip(), icon.strip() or "file",
                        int(serial_order), html_content, self._encode(pids), bool(enabled), now, page_id,
                    ),
                )
                row = _execute(connection, "SELECT * FROM static_html_pages WHERE id=?", (page_id,)).fetchone()
                return self._decode_static_page(row, include_html=True)
            if _execute(connection, "SELECT 1 FROM static_html_pages WHERE slug=?", (clean_slug,)).fetchone():
                raise ValueError(f"Slug '{clean_slug}' is already in use.")
            new_id = str(uuid.uuid4())
            _execute(
                connection,
                "INSERT INTO static_html_pages(id,slug,title,hint,icon,serial_order,html_content,project_ids_json,enabled,created_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (
                    new_id, clean_slug, title.strip(), hint.strip(), icon.strip() or "file",
                    int(serial_order), html_content, self._encode(pids), bool(enabled), now, now,
                ),
            )
            row = _execute(connection, "SELECT * FROM static_html_pages WHERE id=?", (new_id,)).fetchone()
            return self._decode_static_page(row, include_html=True)

    def delete_static_html_page(self, page_id: str) -> bool:
        """Delete a DB-backed static HTML page."""
        with self.session() as connection:
            cur = _execute(connection, "DELETE FROM static_html_pages WHERE id=?", (page_id,))
            return cur.rowcount > 0
