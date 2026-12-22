# Technical Documentation - Api-Agent

## 1. Tech Stack

| Layer | Technology | Reason |
|-------|------------|--------|
| Backend | Python 3.11+, FastAPI, Pydantic | Typed HTTP API and automatic OpenAPI schema |
| Web frontend | Next.js App Router, TypeScript, React, Tailwind CSS | Single full-featured browser interface |
| HTTP clients | Python `requests`; typed browser `fetch` client | Backend provider/API calls and same-origin web calls |
| LLM providers | Anthropic Messages API, AMD Token Lab, OpenRouter, Groq, Cohere, Hugging Face | Environment-configured fallback order |
| Contract parsing | PyYAML and standard JSON parsing | OpenAPI/Swagger and Postman inputs |
| Persistence | PostgreSQL and psycopg | Project-owned data, histories, and activity |
| Local orchestration | Docker Compose and Make | Repeatable local database and full-stack startup |

## 2. Architecture

```text
Browser
  │ same-origin authenticated requests
  ▼
Next.js web (port 3000) ── server-side API proxy ── FastAPI (port 8000)
                                                      ├── PostgreSQL (port 5432)
                                                      ├── LLM provider dispatcher
                                                      └── target APIs
```

Next.js stores access and refresh credentials in HttpOnly cookies. Its Route Handlers attach only the access token as `Authorization: Bearer <access>` to requests sent to FastAPI. The refresh token is sent only in the refresh request body, never in an API authorization header. On a `401`, the proxy rotates the refresh credential and retries the original request once. A rejected refresh or a second `401` expires both cookies, and the frontend routes the user to sign-in. Backend/network failures return a retryable `503` and preserve the cookies. The browser never receives bearer tokens in JavaScript and does not call the backend origin directly. Session checks and logout expire legacy cookies whose names use Streamlit's prefix; provider API keys remain server-side in environment configuration. FastAPI is the authorization boundary for persisted project data.

## 3. Module Responsibilities

### Backend

- `app/main.py`: FastAPI routes, API authentication middleware, provider-backed workflows, and orchestration.
- `app/auth.py`: single-local-account password validation, JWT signing, refresh-token rotation, and token hashing.
- `app/storage.py`: PostgreSQL schema initialization and project, collection, request, case, execution, chat, Knowledge Hub, and activity persistence.
- `app/parser.py`: cURL parsing into method, URL, headers, query parameters, and body.
- `app/contracts.py`: OpenAPI/Swagger/Postman/document parsing and response-to-request dependency graph discovery.
- `app/generator.py`: prompts, provider dispatch, output parsing, case generation, and validation.
- `app/executor.py`: HTTP and flow execution, variable mapping, assertion evaluation, and result snapshots.
- `app/schemas.py`: Pydantic request schemas for the API boundary.

### Next.js frontend

- `web/src/app/`: login, authenticated API proxy routes, workspace shell, and API, Test Cases, Chat, and Activity pages.
- `web/src/components/`: shared controls and feature components for request editing, cases, chat, the Knowledge Hub, and activity details.
- `web/src/context/`: selected-project and theme state.
- `web/src/lib/`: typed same-origin API client, authentication helpers, and domain actions.
- `web/src/types/api.ts`: hand-maintained response contracts; `api.generated.ts` contains generated request types.
- `design/tokens.py`: canonical light/dark design tokens; `scripts/gen_tokens.py` emits `web/src/app/tokens.css`.

### Shared development tools

- `scripts/gen_types.py`: exports FastAPI's OpenAPI document and regenerates TypeScript request types.
- `scripts/reset_local_database.sh`: explicitly confirmed local Compose volume reset.
- `tests/`: backend, API-contract, persistence, and design-token checks.

## 4. API Endpoints

### GET /health
Returns {"status": "ok"}.

### POST /api/v1/curl/parse
Body: {"curl": "..."}
Returns parsed request components (method, url, headers, body).
Frontend allows user to edit these components before generating test cases.

### POST /api/v1/test-cases/generate
Body: {"parsed_curl": {...}, "business_requirements": "...", "project_id": "...", "source_endpoint_id": "...", "example_test_case_ids": ["..."], "mode": "Single", "case_collection_id": "...", "case_collection_name": "..."}
Returns {"test_cases": [...], "clarification_questions": [...], "coverage_summary": {...}, "activity": {...}}. Accepts the (optionally edited) parsed_curl from the frontend. `mode: General` instead requires business requirements and generates manual-only cases with `case_kind: general` and ordered `manual_steps`; endpoint and example inputs are not used. General requests may include a project-scoped `case_collection_id` and `case_collection_name`; cases retain these fields through follow-up and revision generation.
`example_test_case_ids` is optional. Selected cases are loaded from the project and used as scenario-style and coverage context; the endpoint request and business requirements remain the generation target. The cases are not copied or modified. Generated cases receive new IDs and are saved alongside the existing cases.

Generation traces are initialized with the complete prompt before the first provider call. Activities retain the raw model response or provider error bodies, provider attempt status and errors, and the final failure message even when generation returns no cases. Generation failures are logged with the project, activity ID, mode, and status; prompt and response content stay in the activity detail rather than application logs.

Generated cases are independent scenarios by default; distinct boundary values or expected outcomes are separate cases. `technique_tags` (for example, BVA) and `requirement_refs` (explicit IDs or stable `REQ-001` labels) are separate editable case fields. The `coverage_summary` envelope and activity snapshot map requirements to case IDs/names, state covered/partial/uncovered/ambiguous status, and list unsupported coverage claims. Branch or statement coverage is not asserted without supplied implementation logic or source. Release revision and clarification prompts preserve baseline tags/references when the model omits them; revision summaries describe the complete output suite, including cases copied unchanged.

Generation output is normalized from an envelope containing `test_cases`, optional `clarification_questions`, and optional `coverage_summary`, or from a legacy bare array (treated as no questions or coverage summary). Clarification questions may be strings or objects with `question` and optional `context`; the API normalizes them to displayable strings. General cases contain no request, mapping, or generated assertion data. The frontend renders their manual steps and records Passed/Failed marks through the project-scoped manual-result endpoint; each mark is appended to execution history and contributes to flaky classification. A Failed mark can include an optional `failure_reason`, shown on the card as its assertion result and retained on the execution entry. HTTP batch runs skip general cases.

General scenario collection groups are separate from endpoint collections. `GET /api/v1/projects/{project_id}/general-case-collections` lists them and `POST` with `{"name":"..."}` creates one before generation. Existing groups are migrated from saved General case metadata at startup, and saving a General case keeps its group metadata synchronized.

### POST /api/v1/projects/{project_id}/generation-activity/follow-up
Body: {"source_activity_id": "...", "answers": {"1": "..."}}
Creates a linked generation activity and a new refined case set. On successful non-revision refinement, source cases receive `superseded_by_activity_id` and leave active case lists, examples, revision baselines, suites, and execution; their records, execution history, and activity remain available. The refinement and supersede markers are written atomically. Failed refinement does not supersede the source cases. The response includes `archived_case_ids` and `coverage_summary`; activity records include `supersedes_activity_id`, archived IDs, questions, answers, and requirement-to-case coverage mappings. Release revision follow-ups instead create a new revision and preserve all prior revision cases.

Revision requests may include `keep_unchanged_case_ids`, a subset of `baseline_case_ids`. The backend copies those cases with new IDs and source links without including them in the model input. Revision clarification follow-ups carry this protection forward and record source and copied IDs in activity details.

Revisions and case collections can be deleted together with their cases. `GET /api/v1/projects/{project_id}/test-case-revisions/{revision_id}/delete-impact` and `GET .../case-collections/{kind}/{collection_id}/delete-impact` (`kind` is `general` for General collections or `test` for test-case collections) report the impact without deleting: case counts (current and older versions, saved results, up to 200 names), revisions deleted because every case in them goes, revisions, suites, Test Plans, requirements, and bugs that lose cases, which revision becomes the latest of each remaining scope, and how many test runs used the cases. `DELETE` on the same paths (without `/delete-impact`) runs `Database.cascade_delete_cases` in one transaction. A revision's cases are its `case_ids` plus every case whose `revision_id` points at it. A collection's cases include every revision and superseded version. Deleting a revision is allowed even when it is the latest; the previous revision then becomes the latest. Execution results are deleted. Deleted IDs are trimmed from suites, Test Plans, requirements, and other revisions, and a revision left empty is deleted. Bug reports stay: the deleted cases are unlinked and kept on the bug as `deleted_cases` (`id`, `name`, `deleted_at`). Test runs keep their case snapshots, and generation history stays. The generic `DELETE /workspace-records/test-case-collections/{id}` takes the same path. API collections are not cascaded: deleting one removes its requests and keeps cases generated from them.

### POST /api/v1/projects/{project_id}/test-cases/{test_case_id}/manual-result
Body: {"status": "passed"} or {"status": "failed", "failure_reason": "..."}
The failure reason is optional and limited to 2,000 characters. Each result appends an execution-history entry containing the saved case snapshot and assertion detail, then updates the case's current `manual_status` and `manual_failure_reason`. The earlier `note` field remains accepted for compatibility.

### POST /api/v1/test-cases/generate-flow
Body: {"endpoints": [...], "business_requirements": "...", "project_id": "...", "example_test_case_ids": ["..."]}
Generates a small set of concise flow scenarios, prioritizing complete output over volume. The model returns endpoint IDs and step details rather than repeating full endpoint definitions; the backend attaches canonical request data before validation and persistence. Prompt context includes parameter names and body shape, not header values, query values, or body values. The legacy `scenario_count` field is accepted but ignored. Malformed or truncated output is returned as a clear generation error. The scenarios cover:
- Full flow (all steps succeed in sequence)
- Step failure (one step fails, subsequent steps handle it)
- Data dependency (field mapping between steps using variable mappings)
- Edge cases (null/empty values propagated between steps)
- Race-oriented scenarios may be requested, but the current executor runs each scenario's steps sequentially and does not issue concurrent requests.
Each flow scenario contains: id, type, name, description, steps (ordered list with endpoint_id, assertions, variable_mappings), is_flow flag.

### POST /api/v1/projects/{project_id}/test-cases/generate-flow
Body: {"endpoints": [...], "business_requirements": "...", "example_test_case_ids": ["..."]}
Same as above but saves to project scope.

### POST /api/v1/test-cases/execute
Body: {"test_case_id": "...", "assertions": {"status": [...], "body_contains": [...], "jsonpath": [...]}}
Executes a single test case or flow test case.
- For single test cases: executes one HTTP request with assertions.
- For flow test cases (is_flow: true): executes all steps sequentially, applying variable mappings from previous step responses to subsequent requests.
Returns execution result with assertion detail including per-step results for flows.

### POST /api/v1/http/send
Accepts method, absolute URL, headers, query parameters, and optional body. Returns HTTP status, elapsed milliseconds, response headers, response body, and final URL. Ad hoc requests are not persisted.

### POST /api/v1/http/execute-assertions
Accepts `{"request": {"method": "GET", "url": "https://..."}, "assertions": [{"id": "...", "type": "status", "expected_status": 200}]}`. Sends one request and evaluates each assertion against that response. Supported types are `status`, `body_contains`, `jsonpath`, and `response_schema`; results include each assertion ID, type, pass/fail, detail, and aggregate `assertions_passed`. The frontend sends only enabled assertions for Run All, or one selected assertion for an individual run.

### POST /api/v1/contracts/preview
Accepts `source_type` (`text` or `url`), source `content`, optional `source_name`, `format_hint`, and `base_url`. Returns every parsed or LLM-proposed endpoint, source excerpt, contract metadata, dependency evidence, candidate flows, and whether a base URL is required. Structured inputs are OpenAPI 3.x, Swagger 2.0, and Postman Collection 2.1. Public URL fetches are anonymous, restricted to public HTTP(S) hosts, and limited to 5 MB.

### POST /api/v1/projects/{project_id}/contracts/import
Accepts a destination `collection_id` and reviewed `endpoints`. Persists the endpoint batch atomically, keeps generation eligibility disabled, and returns imported requests plus dependency evidence and candidate paths.

### POST /api/v1/projects/{project_id}/contracts/flow-candidates
Accepts `source_id` and rebuilds the dependency graph from saved operation metadata. Edges use normalized exact names between successful response fields and downstream path/body fields; generic `id` matches are ignored. Candidate paths are maximal source-to-leaf paths over non-cyclic edges, ranked by dependency count descending, then method and path ascending.

### POST /api/v1/projects/{project_id}/contracts/generate-flows
Accepts `source_id`, selected `candidate_ids`, and optional `business_requirements`. The LLM returns named flow test cases with ordered endpoint IDs, step assertions, and evidence-backed mappings. The backend attaches persisted requests, rejects endpoint sequences that do not match selected candidates, filters unsupported mappings, and saves the generated cases to the project.

### Project test runs
- `GET /api/v1/projects/{project_id}/test-runs` lists reusable run definitions.
- `POST /api/v1/projects/{project_id}/test-runs` creates a run from `{"name": "Smoke", "case_ids": ["tc_1"]}`.
- `PUT /api/v1/projects/{project_id}/test-runs/{run_id}` replaces its name and ordered case membership; names are unique without case sensitivity within a project.
- `DELETE /api/v1/projects/{project_id}/test-runs/{run_id}` removes the definition only.

Suite membership is an ordered list of stable test-case IDs. Saving validates that every case belongs to the project. The Test Suites page composes membership from all active saved cases, API collections, test-case collections, General collections, exact revision membership, and existing suites. Users can add all cases from a source or choose a subset, reorder the suite, and save without changing the source collection or revision.

Execution history is a separate project workspace record. `POST /api/v1/projects/{project_id}/test-execution-runs` accepts `suite_ids`, optional `plan_id`, and an optional `name`. It expands suites in the submitted order, appends Test Plan cases, removes duplicate IDs, snapshots the selected case payloads, and returns a queued run. A backend task executes HTTP cases sequentially and persists progress after each result. The backend task skips General cases, so automation never waits for a person.

Run endpoints (`/api/v1/projects/{project_id}/test-execution-runs`):

- `GET` lists runs with a `summary` and without case snapshots. `GET /{run_id}` adds `rows` (one per case, in run order) and `bugs` (bug reports whose `run_id` is the run).
- `POST /{run_id}/results` takes `{case_ids, status, failure_reason, remarks}` with status `passed`, `failed`, `blocked`, or `skipped`, for one case or many. Every status except `passed` needs a reason (422); cases outside the run return 422. The verdict records `by` (the signed-in username) and `at`, and earlier verdicts stay in `history`. General cases marked passed or failed also update the case's own manual status and execution history.
- `DELETE /{run_id}/results/{case_id}` clears a verdict (a `cleared` entry stays in history).
- `POST /{run_id}/cases/{case_id}/rerun` executes an automated case snapshot again and appends the outcome. It returns 409 while automation is active or when the case needs upload files the API no longer holds, and 422 for manual cases.
- `POST /{run_id}/resume` and the older `POST /{run_id}/manual-result` exist for runs paused by the previous `waiting_manual` flow; recording any verdict on such a run also resumes it.
- `POST /{run_id}/lifecycle` takes `action` (`pause`, `resume`, `complete`, `reopen`), an optional `category`, and `reason`. Pause always needs a reason; complete needs one while any case has no result. Pause and complete set `hold` (`state`, `category`, `reason`, `by`, `at`; complete also stores `result`: `passed`, `failed`, or `incomplete`) and the run's `status` becomes `paused` or `completed`. While a hold is set, verdicts, clearing and re-runs return 409. Every action is appended to `lifecycle` for the run's Activity tab. A running automation task saves the case in flight and stops at its next progress save. Resume and reopen clear the hold; when a hold stopped automation, they restart it from `next_index` under a new `automation_token`, so an older task that is still finishing its case cannot write over the new one. Paused runs keep their in-memory upload files; completing a run drops them. Release Sign-off prefill puts the reason in Known issues for a paused run or one completed with cases not run.
- `POST /{run_id}/cases` (`RunAddCasesRequest`: `case_ids`, optional `source`) adds saved cases to a started run under its lock and returns the run view with `added` and `skipped`. Cases already in the run are skipped; each new case is copied as it is now into `case_snapshots`, and the change is kept in `case_changes` (`count`, up to 20 `names`, `source`, `by`, `at`) for the Activity tab. Automated cases run in the background: automation already working picks them up (it re-reads `case_ids` after each case and before finishing), and otherwise a new task starts at the first added case under a new `automation_token`. Earlier results are unchanged. Refused with 409 for a paused or completed run, or while a Test Cases run is still executing in the browser; 404 for an unknown case; 422 when nothing is new, or when a case uploads files the run no longer holds. The run page opens this from **Add cases** (`web/src/components/runs/AddCasesDialog.tsx`, using the bug tracker's `CasePicker`, with cases already in the run shown ticked and disabled).
- The generic `POST /workspace-records/test-execution-runs` only creates runs and updates runs that the Test Cases page drives in the browser. An existing server run (one with an `automation_token`, or case snapshots and `next_index`, which includes a browser run that had cases added) returns 409, and so does a run on hold, so a whole-record save cannot replace a run's cases or results.
- `DELETE /{run_id}` deletes a run under its lock, drops its in-memory upload files, and returns `bugs_updated`. Bugs logged from the run are kept and get `run_deleted_at`, keeping `run_id` and `run_name`; Bug Reports then shows the run name as plain text marked deleted. A running automation task stops at its next progress save without re-creating the record. The generic `DELETE /workspace-records/test-execution-runs/{id}` takes the same path. Suites (`DELETE /test-runs/{id}`) and plans (`DELETE /workspace-records/test-plans/{id}`) delete only their own lists: runs keep their case snapshots and source names, and plans keep the case IDs they copied.

A case row's status is the tester verdict if there is one, otherwise the latest automated outcome (`passed`, `failed`, or `error`), otherwise `not_executed`; `overridden` marks a verdict that replaced an automated result. Metrics: executed = passed + failed (automated errors count as failed); not executed = pending + blocked + skipped; execution rate = executed / total; pass and fail rates = passed / executed and failed / executed (null when nothing executed); bugs recorded and open bugs count bug reports with the run's `run_id`, open meaning not Closed, Won't fix, or Duplicate (Fixed and Ready for retest still count as open). Run status is `queued` or `running` while automation works, then `in_progress` while any case is not executed, then `failed` if any case failed or errored, else `passed`; blocked and skipped do not fail a run.

Run records are read-modify-write JSON documents written by both the automation task and testers, so each run has an in-process lock and the task re-reads the record and replaces only its own fields (`outcomes`, `next_index`, status) before each write. Whole-record saves through `workspace-records` (used by Test Cases **Run selected**) keep stored `results` and snapshots and recompute the status. Release Sign-off prefill uses the same summary. Each HTTP case still appends to the existing execution history with its exact configuration snapshot. Run and flow-step outcomes are retained in the run record. Optional multipart files are held in API-process memory for the run and are not stored in PostgreSQL. The background task survives browser navigation and reload while the API process remains running; the current implementation does not resume an interrupted task after an API restart.

### Projects, collections, and saved requests
- `POST/GET /api/v1/projects` and `GET/PUT/DELETE /api/v1/projects/{project_id}` manage projects.
- `GET/POST /api/v1/projects/{project_id}/collections` and `PUT/DELETE /api/v1/projects/{project_id}/collections/{collection_id}` manage collections.
- `POST /api/v1/projects/{project_id}/collections/{collection_id}/requests`, `PUT/DELETE .../requests/{request_id}` manage saved requests.
- `GET /api/v1/projects/{project_id}/collections/{collection_id}/export` exports a Postman Collection v2.1 document.
- `PUT /api/v1/projects/{project_id}/generation-order` persists `{"request_ids": ["..."]}` for flow generation. IDs must be unique and belong to the project; the response returns canonical `generation_order_ids`.
- Legacy `/api/v1/projects/{project_id}/endpoints` routes remain available over the Imported Endpoints collection.

## 5. API Workspace and Collections
The API Workspace combines request editing, quick sending, and saved request management. Each open tab is a temporary session draft with independent method, URL, query rows, header rows, payload, assertions, and response. Its request line groups Method, a compact multiline-capable URL field, and Send. A URL input beginning with `curl` triggers parsing after three seconds without input; ordinary URLs are not parsed. The browser component synchronizes parsed URLs back into its state so subsequent sends and assertions use the parsed value. Query values are moved out of the URL into query rows to avoid duplication. The editor uses Params, Headers, Body, and Assertions tabs. Params and headers use editable key/value/description tables with per-row send toggles. Body supports JSON, text, XML, URL-encoded form, and multipart form-data. Form modes retain ordered, repeatable fields and support variables. Multipart file bytes are selected per send/run and are not stored. The backend proxy and test executor forward those files transiently; browser requests let `FormData` set its own multipart boundary. cURL parsing/copy supports `--data-urlencode`, `--form`, and `--form-string`, and OpenAPI/Postman imports retain form fields where available. Assertions support multiple status, body-contains, JSONPath field-value, and JSON Schema checks. Run All evaluates enabled assertions after one fresh request; each assertion also has an individual Run action that sends a fresh request even if that assertion is disabled for Run All. After a run, the response panel gives a pass/fail or response-ready notice and displays status, elapsed time, per-assertion outcomes, headers, and body, with a control to format valid JSON. On desktop, the playground stays sticky in the workspace while the document scrolls; the playground itself has no internal scroll area. On narrow screens it returns to normal document flow.

Saved requests live in named collections scoped to a project. The API Workspace uses a searchable collection tree beside the playground, headed by the active project name. The desktop navigator is constrained to a compact width; at narrow widths it stacks above the playground. Search matches collection names, request names, and URLs. Collection rows expand to show indented request rows connected to their collection by a subtle tree guide. Collection and request eligibility checkboxes sit at the left edge of their rows, with action menus at the right. Request names truncate to fit and expose the URL on hover and keyboard focus; selecting a name opens its request in a tab. Request rows have no separate disclosure control. Request and collection menus use plain, unboxed three-dot triggers; request actions support rename, duplicate, and delete, while collection actions support rename, parent Auth, Variables, Postman export, and delete. Collection creation is available from the plus action beside search. Delete actions require explicit confirmation. Duplicating a request copies its request fields and assertions into a new stable ID, appends “Copy” to its name, and leaves it excluded from generation by default. Icon-only menu triggers retain explicit accessible labels; hover help is omitted so it cannot linger over an opened popover.

Request Auth supports `Inherit from collection`, `No auth`, Bearer, Basic, and API key. Collection auth is stored separately from collection variables and resolved at send time using the active environment before collection values. A request's explicit same-named header wins over inherited auth. Undefined variable placeholders opened from URL, headers, query parameters, body, or auth default to a collection-variable save; successful variable updates mutate the loaded project cache immediately rather than reloading the project.

New requests default to excluded from generation. Per-request and per-collection eligibility checkboxes update browser `localStorage` immediately, keyed by project, without calling an eligibility API. Existing saved flags seed the browser's first selection; endpoint IDs no longer present in the project are discarded, and newly seen endpoints use their saved default. This selection persists across reloads in that browser but is not synchronized across browsers or users. In Test Cases, one integrated draggable list shows every eligible request's name, URL, method, drag handle, and per-run checkbox. Pointer dragging and keyboard Alt+Up/Alt+Down reorder requests; the full project order is persisted in `generation_order_json`, restored after reloads, and remains independent of collection display order. Only checked requests run in that saved order. Generation submits endpoint IDs; project routes validate ownership and load the latest saved request configurations. Drafts cannot be selected until saved. Stable IDs distinguish collections and requests even when names match.

Single-endpoint generation sends `source_endpoint_id` with each request. The backend validates that it belongs to the selected project and stores its ID and display name with each generated test case. Optional `example_test_case_ids` are resolved from that same project and passed as prompt context; IDs outside the project or unknown IDs return 404. Examples are compacted to scenario/request/assertion/mapping fields without execution results or authorization headers. Newly generated cases get unique IDs, persist alongside prior cases, and the frontend merges them into its existing case list.

The Test Cases workspace provides a revision filter (latest revision, all revisions, unversioned cases), a collection filter covering General, test-case, and API collections, and an execution-result filter. General scenarios can be assigned to named, project-scoped case collections by entering a name in the General generation form; matching names reuse the existing group, otherwise the backend creates a distinct group. The existing **Collections** filter includes each named group without another filter control. Existing groups are seeded from saved General cases during startup. Filters combine across categories and use OR semantics within a category. A single case resolves to its source endpoint ID, with URL/method matching for legacy cases. A flow matches endpoint and collection filters when one of its steps matches all active endpoint/collection criteria; the complete scenario appears once in **Flow scenarios** and lists all participating endpoints and collections. General scenarios match their assigned collection and are excluded when an endpoint filter is active.

Project generation actions are queued in `test_case_generation_jobs` before model work starts. The UI polls a project-scoped status route; completed jobs return the normal generation envelope and failures return a stored message. Generated cases and activity remain persisted by the existing generation handlers. This avoids keeping browser, Next.js, and proxy HTTP requests open for the duration of provider calls. Single generation sends all selected endpoints together in one job and one model action. The Collections filter includes named General scenario groups, so users can isolate recent General cases by their generation scope.

Test cases are grouped by endpoint while each case keeps its own generated title; unnamed endpoints use their URL as the group heading. Users can create manual single cases from one saved request or manual flows from an ordered selection of saved requests; new cases receive stable IDs, are immediately upserted into the project, and open in the editor.

Test-case selection spans single cases and flows. The Test Cases top bar places an **Add manual case** action and a **Batch actions** menu (run selected, export CSV, save to project) beside the page title; reusable suites are managed on the separate **Test Suites** page. The toolbar shows **Deselect all** only when every case is selected and otherwise shows **Select all**. Batch execution preserves case-list order. Latency values display in milliseconds through 1000 ms and seconds above that threshold. Test Cases controls and cards reflow to available width when the sidebar is expanded. Request-order drag transitions animate neighboring rows and disable motion when the browser requests reduced motion.

The home header summarizes the selected project. The collapsed app sidebar groups project selection, project actions, counts, and a saved-test-case fetch action. In API Workspace, New, Import, and Discover actions appear in the navigator header; contract review and flow discovery render above the playground in the editor column. Discovery is disabled until an imported contract exists. The collection tree is collapsible and moves above the playground when the page narrows. Persistent eligibility remains separate from per-run request selection, while selection and flow ordering share one Test Cases panel.

Postman Collection v2.1 export includes methods, URLs, payloads, and disabled query/header rows. Import supports Postman Collection v2.1 requests; environments, scripts, and authentication configuration are not imported. Legacy endpoint routes map to Imported Endpoints. Existing endpoint rows migrate once at startup, retaining IDs, request fields, enabled state, inclusion choice, and order.

Contract import previews every discovered endpoint and allows a user to uncheck entries and edit method, headers, query parameters, and payload before saving to an existing or new collection. The source controls sit side by side, request headers and query editors share a row, and long editors/lists are bounded to keep review compact. GET and DELETE requests are saved without payloads, including when their method is changed during review. A missing or unresolved API server requires a base URL before import. LLM extraction from prose is advisory and includes supporting source excerpts. Newly imported requests are excluded from generation until explicitly enabled.

## 6. Project Management
Projects, collections, saved requests, test cases, named test runs, execution history, and each project's generation order are stored in PostgreSQL. Test runs use a dedicated project-scoped table with a case-insensitive unique name index and a jsonb array of ordered case IDs; startup creates it idempotently. `generation_order_json` is added through an idempotent startup migration; projects without a stored order use their eligible saved-request order as the initial order. Nested flow steps, request playground assertions, request fields, and contract operation metadata remain JSON payloads so API shapes stay compatible; contract import adds no database migration. Response schema assertions use JSON Schema Draft 2020-12 validation.

Project reads are split by responsibility. The summary route returns metadata and counts only; collections return collection metadata and can omit request payloads; endpoints, environments, test cases, revisions, suites, and executions have independent project-scoped reads. The Next.js project context publishes summary, collection, endpoint, and environment data first. API Workspace does not request the large test-case/revision/suite slices; those routes load only on Test Cases, Test Plans, Bugs, RTM, and Test Runs pages. Execution records are loaded only by history-oriented pages. The legacy aggregate project route remains available for compatibility, but new UI code should use the slice routes.
- Create project with name and description
- Select existing project from sidebar
- Delete project (cascades to collections, requests, and test data)
- Create, rename, delete, and export collections; create, update, and delete saved requests
- Fetch last generated test cases and assertions from project
- Save or update test cases by stable test-case ID without creating duplicates
- Delete a project and its dependent rows through foreign-key cascades

Set `DATABASE_URL` in `.env` for local app processes. The standard Docker Compose stack uses its `postgres` service and persists data in the named `api_agent_pgdata` volume. For an external database, set `DATABASE_URL_DOCKER` to Neon's full PostgreSQL URL (prefer its `-pooler` endpoint and include `sslmode=require`), stop the standard stack, and run `make docker-up-remote-db`. This starts only FastAPI and Next.js from `docker-compose.remote-db.yml`; startup fails with a clear Compose error if the remote URL is missing. The backend health check includes a two-minute startup grace period for slow app initialization or Neon compute wake-up. If a previous command reports unhealthy but the backend later becomes healthy, rerun the command to start the dependent web container. Stop it with `make docker-down-remote-db`. A default project is created automatically and receives standalone generated tests. The selected project is persisted and restored after restart. Collection/request changes and assertion edits are saved explicitly; generated cases and execution results are saved automatically. Existing SQLite files are not migrated automatically.

When `DATABASE_POOLING=true`, the backend uses `DATABASE_POOL_MIN_SIZE`, `DATABASE_POOL_MAX_SIZE`, and `DATABASE_POOL_MAX_IDLE_SECONDS`. Pooled sockets are validated on checkout so connections closed by Neon or a network interruption are replaced before use. If rollback also fails because a connection was lost, the unusable connection is closed without masking the original database error. The pool's max-idle timeout applies only to connections above its minimum size. For Neon scale-to-zero, configure `DATABASE_POOL_MIN_SIZE=0` and choose an idle timeout such as `DATABASE_POOL_MAX_IDLE_SECONDS=60`; otherwise a positive minimum will remain connected. With pooling disabled, each operation closes its direct connection when finished. Neon determines its own compute suspension behavior, and other clients or active work can keep compute running.

### JSON columns (jsonb)

Nested records (endpoints, test cases, workspace records, executions, generation activity, generation jobs, chat sources, Knowledge Hub events and submissions, environments, collection auth and variables, and the other `*_json` columns) are stored as PostgreSQL `jsonb`. `JSONB_COLUMNS` in `app/storage.py` lists all 22 columns and their defaults.

- **Migration.** Databases created before this change stored them as TEXT. `Database.migrate_json_columns_to_jsonb()` runs at startup before the data migrations. For each table that still has TEXT JSON columns it takes the schema advisory lock, checks every value with `pg_input_is_valid`, and converts all of that table's columns in one `ALTER TABLE ... TYPE jsonb USING ...::jsonb`, so each table is rewritten once in its own short transaction. Empty strings become the column default. A table with any value that is not valid JSON is left as TEXT and named in a warning; fix the rows and restart to convert it. On a converted database the check is one catalog query. On PostgreSQL before 16 values can't be checked up front, so the cast is tried inside a savepoint and a failure leaves the table as TEXT.
- **Repair.** Some chat messages written by an older insert have `provider_metadata_json` and `created_at` swapped. The migration swaps them back before converting that table (only rows where the metadata is not JSON and the timestamp column holds a JSON object).
- **Reads and writes.** psycopg returns jsonb already decoded; `_json_value(value, default)` and `Database._decode` accept decoded values and legacy JSON text alike, so a table left as TEXT, or a rollback, keeps working. `Database._encode` still sends compact JSON text, which PostgreSQL parses into either column type, and replaces NUL characters, which jsonb cannot store. SQL that reads into a payload writes `payload_json::jsonb`, a no-op on jsonb that also works on TEXT. `_execute` rewrites `?` to `%s`, so the jsonb `?`, `?|` and `?&` operators can't be used; use `jsonb_exists()` or `@>`, and never a literal `%`.
- **Projection in SQL.** Large payloads are cut down in PostgreSQL before they cross the network. The Activity Logs list and the Revision dialog use `GET .../generation-activity?view=summary`, and a row's full record comes from `GET .../generation-activity/{activity_id}`. The Knowledge activity list builds page names and counts in SQL and never sends drafted pages. The ledger returns events without `pages`, plus a `page_count`. Generation-job polling reads only status fields, and adds `result` once the job succeeded. Run bugs are filtered by `run_id` in SQL. `find_test_case` is a single primary-key lookup. Project 404 checks use `project_exists` rather than loading the project.
- **Requirements snapshots.** Generated, revised and refined cases store their requirements once in `business_requirements` (deduplicated by content hash) and keep only `business_requirement_id`. A startup step (`migrate_inline_generation_requirements`) moves any inline `generation_requirements` copy left on older cases into a snapshot; the "needs work" test for it, and for `migrate_inline_business_requirements`, runs in SQL, so a migrated database transfers no case payloads at startup.
- **Job results.** A finished generation job keeps its `result` for `GENERATION_JOB_RESULT_RETENTION_DAYS` (default 7, range 1 to 3650). After that the result is cleared at startup or when a job is created, and `result_cleared_at` is set; the cases and activity the job produced are stored separately. Polling an expired job returns `succeeded` with no result, and the web app reports that instead of waiting.
- **Checking a database.** `scripts/check_json_columns.py` is read-only and prints, per column, its type, row count, empty values and values that are not valid JSON, plus the swapped chat rows the migration will repair. Run it locally with `--dsn` or `DATABASE_URL`, or after rebuilding the backend image with `docker compose exec -T backend python - < scripts/check_json_columns.py`. It exits 1 if a column would stay TEXT. Before the first start on an existing Neon database, create a Neon branch as a rollback point; to return a column to TEXT, use `ALTER TABLE t ALTER COLUMN c TYPE text USING c::text`.
- **Tests.** `tests/test_jsonb_migration.py` reverts the columns to TEXT and runs the migration, so it runs only when `API_AGENT_TEST_DATABASE_URL` names a server on this machine. It never falls back to `DATABASE_URL`.

### Project Chat, Knowledge Hub, and generation context

The end-to-end data flow and user workflow are documented in [docs/persistent_context.md](docs/persistent_context.md). Chat loads a bounded thread summary and recent transcript plus relevant current Hub pages and saved endpoints. Each exchange is stored in PostgreSQL; a normal chat turn does not invoke a second extraction request. Users explicitly prepare an update from a discussion. Preparation is a persisted background job: `POST .../knowledge-draft-jobs` returns a job ID, and the frontend polls `GET .../knowledge-draft-jobs/{job_id}` every 30 seconds for completion. This keeps the model call out of the initial HTTP request. A completed draft is recorded in Knowledge Activity with its prompt and raw response; it does not modify Hub pages until the user reviews and saves selected versions atomically.

The Knowledge Hub uses the existing scoped immutable document-version store. Each project has a project-wide roll-up plus feature and microservice pages. A many-to-many link table associates features with reusable microservices. The additive startup migration retains old brief and fact records, appends source-labeled approved facts and legacy thread briefs to Hub page versions once, and leaves unapproved legacy rows out of active prompt context. A history restore appends a new version instead of mutating prior versions. Hub update prompts require a complete consolidated page and prioritize preserving the current version. If the model returns a materially shorter draft or drops multiple established sections, the backend carries the full prior page forward and appends the model response under **Latest discussion update**; the review UI warns the user to resolve duplication or superseded details. If the current page exceeds the model context budget, the backend still preserves the complete saved page in the proposed version and flags that omitted details need review. Activity Logs → Knowledge Extraction shows historical extraction attempts together with current Hub operations.

Test generation combines only explicitly selected Hub pages, selected features' linked microservice pages, run-specific Business requirements, and the selected endpoint or revision context. The project-wide page is optional, so feature-specific generation can omit it. It does not send the full chat transcript to generation or save run-specific requirements into the Hub. Unresolved details belong in a visibly labeled **Open questions** section. Activity Logs → Generation and generated cases preserve exact Hub version references and content snapshots, endpoint snapshot, prompt, response, and action requirements.

The project-wide page is a reviewed roll-up, not a default generation context. `POST /api/v1/projects/{project_id}/knowledge-hub/project-rollup-jobs` starts a background draft from current feature/service page versions, their many-to-many links, and a compact inventory of collection and endpoint names, methods, and URLs. The job captures a source snapshot; the UI shows **Needs refresh** when current sources no longer match the snapshot saved with the current project-page version. Refresh is explicit, and saving the reviewed proposal appends a new version. If a project scope was deleted, listing pages recreates an empty project scope only; it does not invent or restore content. The roll-up prompt, raw response, and snapshot are retained in Knowledge activity. The roll-up prompt is limited by `PROJECT_ROLLUP_CHAR_BUDGET` (characters; default 200,000 when unset, blank, or non-numeric; clamped to 12,000 to 4,000,000), read by `project_rollup_char_budget()` in `app/main.py` and independent of `PROJECT_BRIEF_DRAFT_CHAR_BUDGET`. A larger prompt returns 413 with its size, the limit, and the variable to raise.

Single creates independent endpoint cases; Flow uses the chosen endpoint order; General creates manual requirements-only scenarios; contract-discovered Flow starts from a selected contract dependency path. Release Revision additionally supplies selected saved baseline cases, previous requirements and release notes, new changes, and current selected endpoints. Users can mark baseline cases to carry unchanged. Clarification responses create linked follow-up actions; prior outputs remain available in history according to the active revision/refinement rules. The linked guide describes each mode, its context inputs, limitations, and provenance.

### Reset the local Docker database

`make docker-db-reset` is the destructive reset path for the current Compose project only. It requires an interactive terminal and the exact confirmation `RESET`, stops the Compose stack, resolves and removes only the `api_agent_pgdata` volume, then rebuilds and starts the stack. The backend's idempotent initialization creates the current tables and indexes and its startup bootstrap creates the built-in Default Project and overview scope. Other project-specific Compose volumes are not selected by the reset script. `make docker-down` stops services without deleting data. The reset target never reads or drops a database identified only by a local `DATABASE_URL`.

For the Docker stack, `make docker-up-build` builds images and starts all services; use `make docker-up` on later starts to skip builds and reuse existing images. Dependency installation is in a separate image layer, after requirements are copied and before application source, so source-only edits do not reinstall packages. BuildKit caches pip downloads for dependency rebuilds.

## 7. Flow Test Cases
Generate test cases for a sequence of endpoints. LLM creates flow test cases covering:
- Full flow (all steps succeed)
- Step failure (one step fails)
- Data dependency (field mapping between steps)
- Edge cases (null/empty propagated)
- Race-oriented scenarios may be requested, but the current executor runs each scenario's steps sequentially and does not issue concurrent requests.

### Flow Scenario Data Model
The model determines the number of scenarios; the API does not impose a requested count. The compact model response references supplied endpoint IDs, and the backend restores full endpoint data before saving. Each flow scenario contains:
- **id**: unique string (e.g., "flow_1")
- **name**: descriptive scenario name
- **type**: positive | negative | edge | race
- **description**: what this flow validates
- **steps**: ordered list of flow step objects

The UI renders each step as an editable test-case card. Single requests and flow steps expose method, URL, Params, Headers, and Body editors; query values in URLs are normalized into the Params editor. Flow steps can be added from saved project requests, reordered, and removed. Each step has repeatable editable variable mapping rows for response JSONPath, request destination, and optional transform. Assertion editing uses the same expandable type groups, enabled toggles, bordered rows, and add/remove controls as the request playground. Execution remains sequential so mappings can consume earlier responses. Results show the scenario outcome and individual step status, assertion details, latency, and response.

Each flow step contains:
- **step_order**: integer (1-based)
- **endpoint_id**: reference to endpoint in collection
- **endpoint**: full endpoint dict (method, url, headers, body)
- **assertions**: per-step assertion config (status, body_contains, jsonpath, response_schema; each accepts one config or a list)
- **variable_mappings**: list of {from, to, transform} for passing response fields to a later request; `from` supports simple paths, numeric array indexes, and array wildcards such as `$.items[*].id`, optionally prefixed with a 1-based response step number. Targets support headers, query parameters, path parameters, and body fields. Wildcard results mapped into request bodies remain JSON arrays; header and query values are compact JSON text.
- Discovered OpenAPI paths can also map a response JSONPath into `request.path.PARAM`; execution URL-encodes the value into a matching `{PARAM}` placeholder.

### Assertion Configuration

Each assertion type is stored as a list so a test case can contain multiple checks:

```json
{
  "status": [{"enabled": true, "expected_status": 200}],
  "body_contains": [{"enabled": true, "value": "success"}],
  "jsonpath": [{"enabled": true, "path": "$.token", "expected_value": "abc"}],
  "response_schema": [{"enabled": false, "schema": "{}"}]
}
```

The executor evaluates every enabled instance with AND semantics, including JSON Schema Draft 2020-12 response validation. Generated single tests and each generated flow step receive one disabled, blank schema assertion unless the model already supplied one. The user can edit, enable, add, or remove schema assertions after generation. Legacy single-dictionary assertion values are normalized to one-item lists, so existing generated and saved test cases remain compatible.

Generated case edits are staged in the frontend until **Save changes** calls `PUT /api/v1/projects/{project_id}/test-cases/{test_case_id}`. The existing storage upsert preserves the row's ordinal and replaces its JSON payload by stable case ID. Run sends the current in-session case to the execution route without saving it. Results are recorded in PostgreSQL when the executed HTTP request inputs match the saved case; editor-added assertion defaults and UI-only row identifiers do not block recording, while unsaved request or flow mapping changes remain session-only. Saving request or step changes clears prior execution records for that case. The execution route validates edited single requests, flow steps, and mapping sources and targets before using them. The first flow step cannot consume a previous response, so stale mappings on that step are discarded and the editor does not offer mapping controls there. Empty mapping placeholders on later steps are ignored; partially filled mappings remain validation errors.

### Flow Execution Logic
Flow execution runs all steps sequentially:
1. Apply variable mappings from previous step responses to current request headers, query parameters, path, or body
2. Send HTTP request for current step with enabled headers and query parameters
3. Capture response (status, headers, body)
4. Evaluate step assertions
5. If step fails and scenario requires all steps to pass, mark flow as failed
6. Aggregate results: pass if all enabled assertions pass across all steps


## 8. LLM Provider Routing and Fallback

Generation, Project Chat, and Knowledge Hub model calls use the shared provider dispatcher. `LLM_PROVIDER_ORDER` is a comma-separated precedence list; the default is `anthropic,amd,openrouter,groq,cohere,huggingface`. Providers without keys are skipped, and unknown provider names are a configuration error. API or provider response failures advance to the next configured provider. Once a provider returns a completion, application-level validation runs without another provider attempt; malformed JSON and malformed flow data are reported as generation errors.

Provider failures are logged by provider name and HTTP status (when available), without logging prompts or credentials, so silent fallback can be diagnosed. A successful AMD call reports the configured `AMD_MODEL` as its model metadata; the gateway-reported model alias is retained separately when it differs. Chat shows the provider alongside the latest model.

Anthropic uses the Messages API endpoint `https://api.anthropic.com/v1/messages` through Python `requests`, with the `x-api-key` header (`ANTHROPIC_API_KEY`) and `anthropic-version: 2026-10-21`. `ANTHROPIC_MODEL` defaults to `claude-opus-5-5`. System-role messages are joined into the top-level `system` field and user/assistant turns are sent as-is. No `temperature`, `top_p`, or `top_k` is sent, because that API version rejects them; Claude Opus 5.5 always uses adaptive thinking, so no `thinking` field is sent either. `ANTHROPIC_EFFORT` (`low`, `medium`, `high`, `xhigh`, `max`; default `high`, blank to omit) is sent as `output_config.effort`. For models that support it (`claude-opus-5-5`, `claude-opus-5`, `claude-fable-5-2`, `claude-fable-5-1`, `claude-sonnet-5-5`), `ANTHROPIC_SERVER_FALLBACK=true` (default) adds the `server-side-fallback-2026-07-01` beta header and `fallbacks: "default"`, so a declined request is re-run on a fallback Claude model inside the same call. The reply text is the concatenation of `text` content blocks; thinking blocks are ignored. A `stop_reason` of `refusal` raises a provider error naming the `stop_details` category, so the dispatcher moves on to the next configured provider. Metadata records the model, `stop_reason` as the finish reason, usage, and the `request-id` header. Thinking tokens count toward `max_tokens`, so keep `API_AGENT_LLM_MAX_OUTPUT_TOKENS` around `32000` when Anthropic is first.

AMD Token Lab uses the OpenAI-compatible chat-completions endpoint `https://api.tokenlab.amd.com/v1/chat/completions`, bearer authorization, and `AMD_MODEL` read at request time (default `Gemma-4-31B-IT`). `AMD_API_KEY` supplies its key. OpenRouter uses `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`; Groq uses its largest available active model; Cohere and Hugging Face retain their configured/default models. `API_AGENT_LLM_MAX_OUTPUT_TOKENS` bounds completion output; keep it at least `16000` when preparing consolidated Knowledge Hub drafts. The shared dispatcher preserves the existing text-only interface.

Every successful completion returns provider/model metadata. Generation activities and Knowledge Extraction events retain this metadata; assistant chat messages retain it in their message records and return it in the message API response. Chat threads retry the configured provider order on each call; their stored model is descriptive metadata, not a provider pin.

Generated test-case output is validated before storage. Malformed JSON or malformed flow steps are rejected with an HTTP 502 error explaining the invalid field; the system does not create synthetic fallback test cases or call another provider for that application-level validation failure.

### Groq Dynamic Model Selection
Before calling the chat completion API, the system calls `GET /v1/models` to list available models, then selects the one with the largest `context_window` (currently `llama-3.1-8b-instant` with 131072 tokens).

### Provider Configuration
Set one or more provider keys in `.env`, then arrange their precedence with `LLM_PROVIDER_ORDER`. To use Anthropic, set `ANTHROPIC_API_KEY` and include `anthropic` in `LLM_PROVIDER_ORDER` if you set it explicitly. To use AMD Token Lab, set `AMD_API_KEY` and optionally `AMD_MODEL`. Changing `AMD_MODEL` affects the next AMD request without restarting provider selection logic. OpenRouter remains available as a fallback through `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`.

## 9. Deployment and local development

- Local: start PostgreSQL with `make docker-db-up`, then run `make run-local-backend` and `make run-local-web` in separate terminals.
- Docker: `make docker-up-build` builds and starts PostgreSQL, FastAPI, and Next.js. Subsequent starts can use `make docker-up`; stop with `make docker-down`.
- Docker with Neon: `make docker-up-remote-db` builds and starts only FastAPI and Next.js and requires `DATABASE_URL_DOCKER`; stop with `make docker-down-remote-db`.
- A fresh local Compose database can be created with `make docker-db-reset`; the command requires typing `RESET` and does not target arbitrary `DATABASE_URL` values.
- The Next.js development server runs on port 3000. FastAPI runs on port 8000. Compose connects the backend to PostgreSQL on the internal `postgres` hostname.
- Ordinary frontend API requests time out after 60 seconds (`REQUEST_TIMEOUT_MS`). Long-running requests use a 20-minute timeout (`LLM_TIMEOUT_MS`): Project Chat messages, Release Sign-off document generation, contract import previews, backend-proxied request sends and assertion runs, and test-case execution. Backend provider calls use the same 20-minute limit; reverse proxies must allow at least that duration for those routes. Project test generation and Knowledge Hub drafts run as persisted jobs and are polled with short requests instead.
- `make clean-cache` removes Python and tool caches while preserving the active environment and installed web dependencies.

## 10. Authentication, RBAC, and Security

Set `AUTH_USERNAME`, `AUTH_PASSWORD`, and `AUTH_JWT_SECRET` in `.env` (minimum 32-character signing secret). On startup, FastAPI bootstraps the configured account as `super_admin` in the `users` table (using salted `scrypt` password hashes). FastAPI middleware validates HS256 JWTs (`sub`, `uid`, `role`), enforces `super_admin` access on `/api/v1/admin/*`, and enforces project-level ACLs (`viewer`, `editor`, `owner` in `project_members`) on `/api/v1/projects/{project_id}/*`. Access tokens expire after 6 hours; opaque refresh tokens are stored hashed in `auth_refresh_tokens`, expire after 30 days, and rotate on use. The middleware loads the account on every request, so a deleted, disabled or demoted user loses access at once; the role always comes from the database, never the token. Routes that take `project_id` in the body (`http/send`, `http/execute-assertions`, `test-cases/execute`, `test-cases/generate`, flow generation) check the caller's project role themselves (`_require_project_access`: viewer to send, editor to generate or execute). There is no shared "current project": `/api/v1/projects/current` was removed and `memory/state` lists only the caller's projects.

Sign-in: `AUTH_USERNAME`/`AUTH_PASSWORD` only create the first admin; afterwards the stored password applies (`AUTH_RESET_BOOTSTRAP_PASSWORD=true` for one restart resets it from the environment). The backend refuses to start with the `.env.example` secret or password. Failed sign-ins are throttled per account (`AUTH_MAX_LOGIN_FAILURES`, default 5 in 15 minutes) and per client address (4x), returning 429 with Retry-After; `X-Forwarded-For` is trusted only from loopback or private-network peers. Passwords need 8 characters. Changing a password, an admin password reset, deactivation, a role change and user deletion revoke the user's refresh tokens; the web app signs out after a password change.

Outbound requests from the request sender, the assertion playground and the executor go through `app/outbound.py`: http(s) only; every resolved address is checked, and link-local and cloud metadata addresses are always blocked (`OUTBOUND_BLOCK_PRIVATE` and `OUTBOUND_BLOCKED_NETWORKS` add more); redirects are followed by hand, at most `OUTBOUND_MAX_REDIRECTS`, re-checking each hop and dropping credentials when the host changes. Response bodies are kept up to `MAX_RESPONSE_BODY_BYTES` (results carry `body_truncated` / `response_body_truncated`); multipart uploads are capped by `MAX_UPLOAD_BYTES` (413). DNS rebinding remains possible between the check and the connection; block metadata addresses at the network layer as well. Contract URL imports keep their stricter public-only check.

LLM calls count against `LLM_CALLS_PER_USER_PER_HOUR` (default 200, `app/quota.py`, in-process per worker); over the limit, routes answer 429 with Retry-After. CORS is off unless `CORS_ALLOW_ORIGINS` is set. The web app sends a Content-Security-Policy, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` and `Permissions-Policy` (`web/next.config.ts`); static HTML tool pages are served with `Content-Security-Policy: sandbox ...`, so they run with an opaque origin even when opened directly. The backend container runs as a non-root user. PostgreSQL pooling and its idle timeout are configurable through `DATABASE_POOLING`, `DATABASE_POOL_MIN_SIZE`, `DATABASE_POOL_MAX_SIZE`, and `DATABASE_POOL_MAX_IDLE_SECONDS`; use a zero minimum to retire every idle connection.

### Performance notes

- **Case status badges** (Test Cases, Test Plans, Bug Reports) come from `GET /api/v1/projects/{id}/case-status`, which returns `{statuses: {case_id: status}}` from one `DISTINCT ON` query over `idx_executions_case (project_id, test_case_id, created_at DESC)`. Use `/executions` only for history views.
- **Runs:** a single run is read by primary key (`Database.get_workspace_record`). The runs list (`list_execution_run_summaries`) trims each record in PostgreSQL to what summaries need (snapshot name and kind, outcome status) and reads the project's bugs once for all runs. Starting a run or adding cases loads the cases with one `id = ANY(...)` query (`find_test_cases`).
- **Partial project loads:** `Database.get_project_parts(project_id, sections)` loads only the named sections (`endpoints`, `collections`, `collection_names`, `environments`, `test_cases`, `general_case_collections`, `test_runs`, `test_case_revisions`, `executions`); `main._load_project` wraps it. Only `GET /projects/{id}` still loads everything. Partial loads leave `generation_order_ids` empty unless endpoints are loaded.
- **Event loop:** async routes only read the request body; database work, PDF/DOCX parsing and outbound requests run in the thread pool (`THREADPOOL_SIZE`, default 100). The auth middleware caches account and role lookups for `AUTH_CACHE_SECONDS` (default 5) and clears the cache after any write under `/admin`, `/auth/change-password`, project create/delete or project members.
- **Single worker:** run locks, held run uploads (dropped after `RUN_UPLOAD_RETENTION_HOURS`, default 24), login throttling and the LLM quota live in process memory, so run one uvicorn worker. Scaling out needs database row locks and a job table.
- Endpoint search compares against `payload_json::text`, as the column is `jsonb`.

## 11. Next.js workspace behavior

The frontend includes Home, API Workspace, Test Cases, Project Chat, Activity Logs, Admin (for `super_admin`), Profile & Permissions (`/workspace/profile`), Change Password (`/workspace/change-password`), and project-scoped DB-backed Static HTML Tools (`/workspace/tools/[slug]`). The top-right header displays a User Avatar menu (hover or click) with Profile & Permissions, Change Password, and Sign out. The sidebar provides project selection, collapsible navigation, dynamic tool links sorted by `serial_order`, and a persistent theme toggle. All backend/DB timestamps are stored in UTC ISO-8601 (`Z`) and converted to browser local time in the UI.

API Workspace supports an **Add requests** empty state, horizontal tab drag-and-drop reordering, an upper-right playground environment selector and **Envs** manager, Request Name and Collection grouped on one row, Request Settings (`Direct (Browser)` / `Backend Proxy`) outside the primary action row, and interactive `{{variable}}` placeholder editors across URLs, headers, query parameters, bodies, and auth fields. Editors are rendered in a viewport-safe popover so fields near the right or bottom edge remain usable; environment values override collection values. Variable values follow Postman-style string storage and are inferred automatically only when an exact placeholder is used as a JSON body value (`true`, `false`, `null`, and numeric literals retain native JSON types). URLs, headers, and query values remain text; legacy explicit variable types remain supported. The variable popover uses a memory icon to save the value to the selected scope and does not show a duplicate resolved-value panel. Header and query rows expose editable Remark fields. In the body editor, `{`, `[`, `(`, and quote pairs auto-close, Tab inserts two spaces, and Cmd/Ctrl+Enter sends the request. Direct browser `fetch()` request sending and client-side assertion evaluation use automatic backend proxy fallback on CORS errors. The workspace also supports Postman cURL parsing (`--location`, headers, `--data-raw`, JSON bodies, and escaped pasted URL/continuation formatting); importing into an open saved request marks the editor dirty until saved. Request, folder, and collection deletion requires confirmation, and folder deletion removes its contained requests. It also supports **Copy as cURL**, collection folders (`project > collection > folder > endpoints`) with drag-and-drop moves, saved endpoint responses, JSON/XML collapsible breakpoint inspection (**Pretty** with **Expand all / Collapse all** beside Pretty/Raw and top-right **Copy** icon) plus beautified **Raw** output, and Postman export. Contract imports accept OpenAPI/Swagger JSON or YAML, Postman JSON, Markdown, TXT, PDF, DOCX, and public documentation URLs, and log `"Collection Import"` events to Generation Activity. Test case execution remains on the backend (`POST /api/v1/test-cases/execute`) to support multi-step Flow chaining, full JSON Schema validation, and durable PostgreSQL execution history.

Test Cases supports Single, Flow, General, release revisions, and clarification follow-ups—all executable as persisted background jobs (`test_case_generation_jobs`) with abbreviated project case numbers (e.g., `HD_TC_001`). Business requirements are deduplicated into the `business_requirements` table and linked by ID. Case cards display `technique_tags` and `requirement_refs` badges, and generation/revision outputs render collapsible **Requirement coverage** (with gap details) and **Clarifications** sections. **Delete selected** submits a project-scoped batch of case IDs after confirmation, removes those cases and execution history atomically, and rejects historical read-only revision cases. The modal previews selected case names and affected revision/collection names; **Delete All** confirms the full-project impact.

Project Chat persists multiple threads per project. Chat turns do not invoke knowledge extraction. Users can prepare an explicit Knowledge Hub update from a conversation. Draft preparation is queued as a persisted job and polled by the frontend, avoiding a long-lived proxy request; successful completion records the proposal and model trace, while Hub versions remain unchanged until user save. The Hub has project, feature, and microservice scopes; each feature can link multiple reusable microservice pages. Generation uses only selected Hub pages, automatically adding linked services for selected features, and keeps run-specific business requirements separate. The project-wide page is optional. A deleted or partially migrated project page is recreated empty, without adding content to generation unless selected. Only a genuinely missing project blocks generation. Activity records retain the exact Hub versions and generation prompt/response used.

Activity Logs provide paged Generation and Knowledge activity streams. Detail views separate summary, evidence, prompt, raw model response, and JSON payloads. The API list endpoints return summaries; detail endpoints load large prompt/response records on demand.

### Project QA planning and tracking

Project workflow records use `project_workspace_records`, keyed by project, record type, and UUID. The allowlisted API is `/api/v1/projects/{project_id}/workspace-records/{record_type}` for requirements, test-case collections, test plans, bug reports, QA release mail drafts, and execution runs. Every operation is project scoped by the authenticated project ACL.

Test Plans store a scope description, requirement IDs, and ordered case IDs. Cases can be selected across saved collections and revisions. The Test Runs backend snapshots membership and case definitions at start, executes each HTTP case sequentially, and persists progress after each outcome. Each HTTP execution is also saved through existing execution history. General cases do not pause a run; they stay not executed until a tester records a verdict on the run page. Run statuses are described under Project test runs.

Bug Reports are a bug tracker (`web/src/components/bugs/BugTracker.tsx`), with routes under `/api/v1/projects/{project_id}`:

- `GET /bugs` lists bugs, newest first, each with a `key` such as `BUG-12`. Bugs saved before numbering get numbers once, in creation order. Legacy `Resolved` reads as `Fixed`.
- `POST /bugs` (`BugCreateRequest`) creates a bug in `Open` with the next number under a lock, `reporter` set to the session user, and a `created` history entry (noting the run when `run_id` is given). Logging a bug from a run uses this route.
- `PATCH /bugs/{bug_id}` (`BugUpdateRequest`) changes fields, links, and status, adding a history entry for each: `edit` (text fields), `change` (severity, priority, assignee, with from and to), `links` (added and removed counts), and `status` (from, to, note). Closed, Won't fix, Duplicate, and Reopened need a `note` (422 otherwise); Duplicate also needs `duplicate_of`, another bug in the project, stored as `{id, key, title}`. Closing statuses set `resolution`, `closed_at`, and `closed_by`; Reopened clears them and increments `reopen_count`; Fixed sets `fixed_at`. A note with no status change becomes a comment. A request that changes nothing saves nothing.
- `POST /bugs/{bug_id}/comments` adds a `comment` history entry.
- `GET /members` returns `[{username, role}]` for the project, readable by any viewer, for the assignee lists.
- Deleting uses the generic `DELETE /workspace-records/bug-reports/{id}`. A generic save of an existing bug keeps its number, reporter, and history.

The workflow is Open, In Progress, Fixed, Ready for retest, then Closed or Reopened, plus Won't fix and Duplicate (`bugActions` in `web/src/lib/bugs.ts` offers the next steps). The page shows status chips with counts (Active, Open, In progress, Fixed to retest, Closed, All) and Assigned to me, search, severity, priority, and assignee filters, sorting, and a table whose rows open a side panel with workflow buttons, inline severity, priority, and assignee, the resolution, linked cases with their latest execution result, deleted cases, the source run, and the history with comments. `?bug=<id>` opens a bug directly; run pages link their bugs there. The Report bug and Manage links dialogs pick cases with `CasePicker`, from all current cases or one revision, General collection, test-case collection, API collection, suite, or test run. RTM requirement coverage means at least one linked saved case; the most recent case outcomes are displayed separately and do not determine requirement coverage. Release Sign-off (`/workspace/release-signoff`; `/workspace/release-mail` and `/workspace/chat/release-mail` redirect there) produces three document kinds from one shared set of release details:

- `POST /api/v1/projects/{project_id}/release-documents/generate` takes `kind` (`uat_report`, `signoff_mail`, or `release_mail`), `signoff_purpose` (`request` or `confirm`, sign-off mail only), the text fields, and `approvers` (`name`, `role`, `decision` of `Pending`, `Approved`, `Approved with conditions`, or `Rejected`, `date`, `comments`). Every kind shares one rules block (Gmail plain text, no Markdown, every listed issue included, `[Add ...]` placeholders for missing values, never invent approvals, dates, counts, or readiness) plus one structure block per kind. Unknown kinds or purposes return 422; a sign-off mail needs at least one named approver; the other kinds need in-scope details or a test strategy. Provider failures return 502. The response carries the details, `content`, `prompt_messages`, and `provider_metadata`.
- `POST /api/v1/projects/{project_id}/qa-release-mails/generate` remains as an alias for `kind=release_mail`.
- `GET /api/v1/projects/{project_id}/release-documents/prefill?run_id=&plan_id=` is deterministic (no LLM). From a saved test run it returns the run page's numbers: scenarios executed, passed, failed (including errors), tester verdicts as manual, not run (pending, blocked, and skipped), and pass rate; from bug reports, open defects (not Closed, Won't fix, or Duplicate) sorted by severity; from requirements, linked coverage (restricted to the plan's requirements and cases when a plan is given); and from the plan, scope text. At least one of `run_id` or `plan_id` is required (422); unknown IDs return 404. The frontend merges these values into empty fields only.

Drafts stay in the `qa-release-mails` workspace record type with a `kind` field. Saves reject an unknown kind and clean approver rows; records saved before this change have no kind and are listed as `release_mail`. Sign-off is recorded only inside the document text; there is no in-app approval state. Drafts and provider/prompt metadata are stored without adding chat history or project knowledge implicitly.

Manual Single, Flow, and General cases can be placed in a test-case collection. Suite membership is assembled separately in Test Suites. Appending a manual case to a revision creates a new revision and copies the prior revision membership to new case IDs; the source revision remains immutable. Access and refresh tokens remain HttpOnly cookies in the browser; the Next.js proxy sends only the access token as `Authorization: Bearer ...` to FastAPI and uses the refresh token only in the refresh request body.

## 12. Typed frontend/backend boundary

`scripts/gen_types.py` imports the FastAPI application and writes `web/openapi.json` plus `web/src/types/api.generated.ts`. Most routes return plain dictionaries without `response_model`, so response contracts are maintained in `web/src/types/api.ts` and checked through `tests/test_api_contract.py`. The database initializes lazily when the repository is first used; importing `app.main` does not require PostgreSQL.

Run the common frontend checks with `make check-web` and build the standalone production image with `make build-web` or `make docker-up-build`.
