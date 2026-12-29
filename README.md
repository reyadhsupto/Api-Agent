# Api-Agent

Api-Agent is a QA workbench for API projects. It covers a release from the first saved request to sign-off: build or import requests, generate test cases with an LLM, run them with automated checks and manual verdicts, track bugs against requirements, and write the UAT report and release mail.

The workspace is grouped the way the work happens:

- **Build:** compose requests or import them from OpenAPI, Swagger, Postman, documents, or a docs URL in **API Workspace**. Then generate or write single-request, multi-step flow, and manual cases in **Test Cases**, and group them into ordered **Test Suites**.
- **Execute:** combine requirements and cases into **Test Plans**, then start **Test Runs**. Automated cases run in the background. Testers record Pass, Fail, Blocked, or Skip for manual cases and can override an automated result.
- **Track:** log **Bug Reports** linked to runs and cases, map requirements to cases in **Traceability**, and produce the UAT report, sign-off mail, and release mail from project data in **Release Sign-off**.
- **Insight:** discuss the project in **Project Chat** and turn agreed decisions into reviewed, versioned **Knowledge Hub** pages that feed generation. **Activity Logs** keep every prompt, model response, and knowledge change.

Several people can share a project: a Super Admin adds accounts and gives each user an owner, editor, or viewer role per project. Test generation uses Anthropic Claude by default and can fall back to other configured LLM providers. Api-Agent runs locally or in Docker Compose as a Next.js web app, a FastAPI backend, and PostgreSQL.

[![Next.js](https://img.shields.io/badge/Next.js-16.4.6-black?logo=next.js)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-blue?logo=typescript)](https://www.typescriptlang.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.162.0-009688?logo=fastapi)](https://fastapi.tiangolo.com/)
[![Python](https://img.shields.io/badge/Python-3.11+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)

![A test run in Api-Agent: run metrics, every case with its result, and the selected manual case ready for a verdict](docs/screenshots/run.png)

## Tech stack

| Area | Technology | Role |
| --- | --- | --- |
| Web application | Next.js App Router, React, TypeScript | Workspace UI, server-rendered routes, and authenticated same-origin API handlers |
| Styling | Tailwind CSS 4 and shared design tokens | Responsive layouts and consistent light/dark themes |
| Backend API | Python 3.11+, FastAPI, Pydantic | Project APIs, validation, authentication, and workflow orchestration |
| Persistence | PostgreSQL 16, psycopg 3 | Projects, collections, requests, cases, knowledge, activity, and execution history |
| HTTP execution | Python Requests | Sends API test requests and captures responses |
| LLM providers | Anthropic (Claude), AMD Token Lab, OpenRouter, Groq, Cohere, Hugging Face | Configurable provider precedence and fallback for chat and test generation |
| Local runtime | Docker Compose and Make | Runs PostgreSQL, FastAPI, and the Next.js web app locally |

## Screenshots

The screenshots use demo data for a sample "Payments API" project.

| | |
| --- | --- |
| ![Sign-in page with a hand-drawn sketch of the workflow](docs/screenshots/login.png) | ![Home page with project counts and every workspace module](docs/screenshots/home.png) |
| **Sign in.** The sketch on the left shows the flow from importing an API to sending the release mail. | **Home.** Project counts and a short description of each module, grouped as Build, Execute, Track, and Insight. |
| ![Test Cases page listing generated cases with their type and technique tags](docs/screenshots/test-cases.png) | ![Test Runs page listing runs with progress bars, pass rates, and open bug counts](docs/screenshots/test-runs.png) |
| **Test Cases.** Generated and manual cases with type and technique tags, ready to run, export, or revise. | **Test Runs.** Every run with a bar of passed, failed, blocked, skipped, and waiting cases, its pass rate, and open bugs. |
| ![Run page in the Midnight theme with a manual case being marked Failed with a reason](docs/screenshots/run-verdict-midnight.png) | ![Release Sign-off page with release details on the left and a generated UAT report on the right](docs/screenshots/release-signoff.png) |
| **Recording a result** (Midnight theme). Press F to fail a case, give the reason, add remarks, then **Save and next**. | **Release Sign-off.** One set of release details produces the UAT report with its sign-off block, the sign-off mail, and the release mail. |
| ![Project flow guide in the Paper theme with the workflow sketch and the list of modules](docs/screenshots/project-flow.png) | |
| **Project flow** (Paper theme). A guide to where each step of the workflow happens. | |

## At a glance

- **Compose and send requests:** Create temporary request tabs, edit methods, URLs, query parameters, headers, and bodies, or paste cURL into the URL field. Postman cURL pastes preserve the original multiline clipboard text and support options such as `--location`, `--header`, and `--data-raw`; typed commands are parsed after three seconds without typing. Pasting into an open saved request marks it as edited; save to persist the imported values.
- **Check responses in the playground:** Add repeatable status, body text, JSONPath field-value, and JSON Schema assertions. Run all enabled checks with one request or run an individual check.
- **Import API definitions:** Review endpoints from OpenAPI 3.x, Swagger 2.0, Postman Collection 2.1, Markdown, prose, PDF, DOCX, or a public documentation URL. Select endpoints and a destination collection before saving.
- **Discover dependent flows:** For OpenAPI and Swagger contracts, find normalized response-field matches in downstream path or body fields, review the evidence, and ask the LLM to turn selected paths into named scenarios. Generic `id` matches are ignored.
- **Generate test cases:** Choose eligible saved requests, reorder them, and generate independent Single tests, sequential Flows, or requirements-only General scenarios. General scenarios can be assigned to a saved project collection or a newly created collection before generation. Single tests and Flows can be saved into a test case collection: under **Save to collection**, choose an existing one, or pick **New collection…**, type a name and press **Create**. **Discover flows** in API Workspace has the same choice. Cases generated without a collection stay ungrouped, and refining or revising cases keeps them in their collection. Mark a General scenario **Failed** with an optional failure reason; it appears as its assertion result and is retained in execution history. Newly generated cases and flows receive backend UUIDs; existing saved and manual case IDs remain unchanged.
- **Filter General scenarios:** Name the General collection when generating. The existing **Collections** filter lists each named General collection alongside API collections, so recently generated scenarios can be narrowed by their scope without adding another filter.
- **Wait safely for generation:** Project generation is stored as a background job. The browser submits the action once and polls its status, so a slow LLM response does not keep a long-running request open or lose cases that were already saved.
- **Edit and execute tests:** Update generated requests, flow steps, mappings, and assertions. Duplicate any saved case into a compatible collection or a new revision from its action menu; the copy receives fresh IDs and no run history. Run one case or a selected batch, inspect request and response details, and save changes to the project.
- **Create manual tests:** Start a single test from any saved request or assemble a flow from an ordered set of saved requests, then edit the case in the Test Cases workspace.
- **Create test suites:** The Test Suites page lists suites beside the selected suite. Rename it in place, see each case's latest outcome and the suite's pass rate, reorder by dragging or with Alt+Up/Down, and add cases from all current cases, a revision, an API, test-case, or General collection, another suite, or a past run. Edits collect until **Save** (Ctrl/Cmd+S); switching away with unsaved changes asks first. **Start run** opens Test Runs with the suite selected.
- **Plan and track QA work:** The Test Plans page lists plans with their status (Draft, Active, Completed) beside the selected plan. Each plan has an environment, a target date, a scope and strategy (Release Sign-off uses it as the in-scope text), exit criteria, ordered cases, linked requirements with their coverage inside the plan, and the runs started from it. Plans are edited in place and saved together; **Start run** opens Test Runs with the plan selected. Runs execute selected cases in order and keep durable progress/history. Manual (General) cases in a run never pause it; they wait for a tester on the run page.
- **Author manual cases anywhere:** Add manual Single, Flow, or General cases to a test-case collection or a new immutable revision. Add cases to suites separately from the Test Suites page. Revision additions copy the prior revision into a new revision so existing releases remain unchanged.
- **Track bugs and requirement coverage:** Use Bug Reports for reproducible issues with priority, severity, status, environment, expected/actual results, and linked cases. **Traceability** shows every requirement in one matrix with its key, linked-case count, latest results bar, and the plans that include it. A summary line gives the coverage percentage; filters show Uncovered, Failing, or Not run requirements, and columns sort. Clicking a row opens a side panel to edit the key, title, and details and to link cases from any source; changes are saved together. Coverage is the presence of linked cases; latest execution outcomes are shown separately.
- **Release Sign-off:** One sidebar page produces three documents from the same release details: a **UAT report** with a sign-off block, a **sign-off mail** that either requests or confirms sign-off, and the **release mail** in the established greeting, scope, validation, issue, clarification, metrics, and links order. **Fill from project data** takes execution counts, pass rate, open defects, requirement coverage, and scope from a saved test run and optional Test Plan, and only fills empty fields. Approvers (name, role, decision, date, comments) are entered by hand and recorded in the document; the app does not run an approval workflow, and the model never invents approvals. Each document is editable plain text that you copy into Gmail and save as a project draft. The page puts the release details and the document side by side, each scrolling on its own (below 1280px a Details / Document switch shares the space). A section index shows how complete each details section is and jumps to it; the approvers form a compact table; saved drafts open from the **Drafts** menu, and Ctrl/Cmd+S saves.
- **Run and review suites:** Launch one or more suites with an optional Test Plan from Test Runs. Automated cases run in the background without stopping; manual (General) cases wait as *Not executed* for any tester. Each run has its own page with execution, pass, and failure rates, blocked and skipped counts, and bugs recorded and still open. Testers mark each case Pass, Fail, Blocked, or Skip with a reason and remarks (one at a time or in bulk, with keyboard shortcuts), can override an automated result while keeping it visible, run an automated case again, and log a pre-filled bug linked to the run and case. An Activity tab lists every verdict and bug in time order.
- **Review activity logs:** Open **Activity Logs** and choose **Generation** to revisit requirements, included endpoints, the prompt, raw LLM response, clarification rounds, and generated cases. Choose **Knowledge Hub** to browse extraction attempts and Hub activity, including draft prompts/responses, saved page versions, restores, and feature-to-microservice link changes. Search and filter by status and type across the whole history.
- **Discuss and curate project knowledge:** Project Chat stores project-scoped conversations and current Knowledge Hub pages. Chat turns do not trigger extraction. After discussing and clarifying a topic, choose **Prepare knowledge update**, select project, feature, or microservice pages, review each consolidated draft and GitHub-style section diff, edit with a Markdown preview, then save selected page versions together. Draft preparation runs as a persisted background job: the API returns a job ID quickly and the UI polls every 30 seconds for the result, so a slow model response does not hold the initial API request open. A **Draft ready** activity means the proposal, prompt, and raw model response were recorded; the Hub page is unchanged until you review and save it. Drafts preserve the current page; if a model response appears incomplete, the saved content is carried forward and the UI flags it for review. The current page and draft review have independent scroll areas. One header row switches between **Conversation** and **Knowledge Hub** and holds the thread title (click to rename) and its **⋯** menu. Threads are grouped by date in a searchable rail with Active and Archived tabs; **New chat** (Alt+N) starts one. Your messages show as bubbles on the right; replies use the full reading width, with the endpoints and Hub pages they used listed underneath and time, model, and Copy on hover. An empty thread offers starter questions. While Claude answers, one placeholder shows the elapsed time; if sending fails, your message returns to the composer with **Retry**. Archived threads are read-only until restored, and delete asks for confirmation.
- **Handle clarification questions:** Answer them and choose **Refine generated cases** to request another version, or choose **Dismiss** to keep the current output and hide that question round. Dismissal is saved with the generation activity and remains effective after refresh.
- **Organize the Knowledge Hub:** Keep shared rules in the project-wide page, then create feature and microservice pages. Link multiple microservices to a feature; reuse a microservice across features. Each page has immutable versions, section-level change history, and restore-as-new-version. The project page can be refreshed as a reviewed roll-up of current feature/service pages and a compact API inventory. Source changes mark it stale; they never rewrite it automatically. Existing briefs and approved facts are retained and migrated into page history/content with source identifiers.
- **Generate from selected knowledge:** Project, feature, and microservice context is opt-in. Selecting feature pages includes their linked microservice pages automatically. **Business requirements for this generation** remains run-specific and is recorded with the exact Hub versions, endpoint snapshot, prompt, and response; it never changes saved knowledge by itself.
- **Revise a release suite:** Start from a prior generation action, carry forward existing generated or manual cases, keep prior requirements as read-only context, add new requirement changes, and optionally select current endpoints from every collection. Choose **Keep unchanged** for cases to copy into the complete new suite without AI edits. A saved baseline can be revised without endpoint selection; full endpoint snapshots show added or modified request definitions. Each revision is saved separately.
- **Track execution history:** Each case has a History view with the configuration snapshot used for every run. Flow history also groups outcomes by stable step ID. A case, flow, or step is marked flaky when at least three of its latest ten runs include both passes and failures or errors.
- **Keep project data:** Projects, collections, saved requests, test cases, named runs, execution history, and generation activity are stored in PostgreSQL. Temporary playground tabs and unsaved edits remain in the frontend session.
- **Frontend:** The sole UI is a Next.js App Router application in `web/`, built with TypeScript, Tailwind CSS, and shared design tokens.

The frontend is built with Next.js (App Router, TypeScript, Tailwind CSS), the API with FastAPI, and request execution uses Python `requests`. LLM providers include Anthropic (Claude), AMD Token Lab, OpenRouter, Groq, Cohere, and Hugging Face; the backend tries configured providers in `LLM_PROVIDER_ORDER` and records which provider/model answered.

FastAPI protects `/api/v1` routes with JWT access tokens that expire after 6 hours and rotating refresh tokens that expire after 30 days. Next.js stores both in HttpOnly cookies; its server proxy sends only the access token as a Bearer token to FastAPI and uses the refresh token only in the refresh request body. Legacy Streamlit-prefixed cookies are expired when the session is checked or the user signs out; provider API keys remain server-side in environment configuration. Configure `AUTH_USERNAME`, `AUTH_PASSWORD`, and a random `AUTH_JWT_SECRET` of at least 32 characters in `.env` before starting the app. That account is created as the first `super_admin`; Super Admins add further users and assign per-project `owner`, `editor`, or `viewer` roles from **Admin**.

## Typical workflow

For planning and release QA, create requirement records in **Traceability**, map them to saved cases, assemble a **Test Plan** from requirements and cases across collections/revisions/suites, then choose one or more suites and an optional plan in **Test Runs**. Automated cases run sequentially on the backend; General cases wait on the run page for a tester's verdict. Progress and case/flow-step history stay available when you navigate away or reload. Capture discovered issues in **Bug Reports** and write the UAT report, sign-off mail, and Gmail-ready release mail on the **Release Sign-off** page.

For the full lifecycle from project chat to reviewed, versioned Knowledge Hub pages and generation context, see the [Project Chat and Knowledge Hub guide](docs/persistent_context.md).

1. **Create or select a project** in the sidebar. Expand **New project** under the project selector, enter a project name, and choose **Create project**; the new project becomes active. Create a collection to organize saved requests.
2. **Add requests** in API Workspace. Compose them in a new tab (**+** or Alt+N), paste a cURL command into the URL field, or use **Import** in the page header. Save each request (Save or Cmd/Ctrl+S) into a collection and, optionally, a folder.
3. **Organize requests** in the compact, collapsible Collections browser. Click a request name to open it, hover or focus it to view its URL, use its three-dot menu to rename, duplicate, or delete it, and use a collection menu to rename, export, or delete that collection.
4. **Choose generation eligibility** in the Collections navigator: click **Select for tests**, tick requests, folders, or whole collections, then **Generate tests** (or **Done**). Outside selection mode a small accent dot marks selected requests. Selection is saved in this browser per project, so no API request is made for each change.
5. **Choose and order requests** in Test Cases. Check requests for this run and drag them into the desired order. The project order is saved and used by future flow generation.
6. **Generate tests.** Select **Single** for independent request cases or **Flow** for sequential scenarios. Add business requirements when useful.
7. **Review and run cases.** Expand a case to edit its request, assertions, or flow steps. Run it to open its result view. Save edits to persist them to the project.
8. **Discuss project context.** In Project Chat, use the thread rail to start a chat (Alt+N) or search and reopen one; each thread has rename, archive, and delete actions. Discuss product rules, workflows, integrations, and uncertainties. Chat uses the thread history and matching saved endpoints.
9. **Discuss and clarify.** In Project Chat, explain product rules, workflows, integrations, and uncertainties. Chat history is retained, and current Hub pages appear as grounded sources when relevant. There is no extraction call after each message.
10. **Prepare a Hub update.** Select **Knowledge Hub**, create or choose project-wide, feature, or microservice pages, and link the microservices used by each feature. Return to the conversation, ask for any missing information, then choose **Prepare knowledge update**. Review and edit each page draft and its section changes. Save the selected pages together; retain uncertain details in a labeled **Open questions** section. Nothing is durable until saved. Use **Refresh roll-up** on the project page to consolidate current feature/service pages and a compact API inventory; review and save it as a new version. Source changes mark it stale but do not trigger automatic updates.
11. **Generate with selected context.** In Test Cases, explicitly choose the project-wide page and/or feature pages; linked microservices are included automatically. Leave the project page unselected when generation should use only feature/service knowledge. Enter **Business requirements for this generation** for action-specific guidance. The model receives selected saved Hub pages and generation data, not the full chat transcript. Activity and cases retain the exact page versions used.
12. **Create a test suite.** Open **Test Suites** and choose **+**. Name the suite, choose **Add cases**, pick a source such as an API collection, case collection, General collection, revision, existing suite, or past run, select cases, then drag to set execution order and save. Existing suites remain unchanged until explicitly edited.
13. **Run and inspect a suite.** Open **Test Runs**, select one or more suites and optionally a Test Plan, then start the run. HTTP cases execute in order in the background. The run opens on its own page: record Pass, Fail, Blocked, or Skip for manual cases (and override automated results if needed), with a reason and remarks, and log bugs from failed cases. The run continues if you navigate away.

## Set up and run

### Requirements

- Python 3.11 or newer
- Node.js 20 or newer (unless using Docker for the web app)
- Docker Desktop with Docker Compose, for PostgreSQL or the full Docker run
- An API key for at least one supported LLM provider to generate test cases (Anthropic is optional and paid; the others offer free tiers)

### Install

```bash
make setup
cp .env.example .env
```

Edit `.env` and add at least one provider API key. Set the PostgreSQL values for local application processes. Keep `.env` private; it is excluded from Git.

```dotenv
GROQ_API_KEY=your_groq_free_tier_key
AMD_API_KEY=your_amd_token_lab_api_key
AMD_MODEL=Gemma-4-31B-IT
LLM_PROVIDER_ORDER=anthropic,amd,openrouter,groq,cohere,huggingface
# Optional paid provider; leave blank to skip it.
ANTHROPIC_API_KEY=your_anthropic_api_key
ANTHROPIC_MODEL=claude-opus-5-5
ANTHROPIC_EFFORT=high
ANTHROPIC_SERVER_FALLBACK=true
OPENROUTER_API_KEY=your_openrouter_api_key
OPENROUTER_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free
PROJECT_CHAT_RECENT_MESSAGES=12
PROJECT_CHAT_CONTEXT_CHAR_BUDGET=24000
PROJECT_BRIEF_DRAFT_CHAR_BUDGET=48000
PROJECT_ROLLUP_CHAR_BUDGET=200000
GENERATION_EXAMPLES_CHAR_BUDGET=24000
GENERATION_JOB_RESULT_RETENTION_DAYS=7
COHERE_API_KEY=your_cohere_free_tier_key
HUGGINGFACE_API_KEY=your_huggingface_free_tier_key
DATABASE_URL=postgresql://api_agent:change_this_local_password@localhost:5432/api_agent
# Optional: set to the Neon connection string to use Neon from the Docker backend.
# Leave blank to use the local Compose postgres service.
DATABASE_URL_DOCKER=
DATABASE_POOLING=true
DATABASE_POOL_MIN_SIZE=0
DATABASE_POOL_MAX_SIZE=10
# Close idle pooled connections after this many seconds. Requires pool min size 0
# if all idle connections should close (recommended for Neon scale-to-zero).
DATABASE_POOL_MAX_IDLE_SECONDS=60
STATIC_PAGES_DIR=static_pages
POSTGRES_DB=api_agent
POSTGRES_USER=api_agent
POSTGRES_PASSWORD=change_this_local_password
API_AGENT_LLM_MAX_OUTPUT_TOKENS=16000
POSTGRES_PORT=5432
BACKEND_PORT=8000
# Next.js server-side FastAPI proxy target.
BACKEND_URL=http://localhost:8000
# One local account used by the Next.js frontend.
AUTH_USERNAME=admin
AUTH_PASSWORD=change_this_local_password
# Generate with: python -c "import secrets; print(secrets.token_urlsafe(48))"
AUTH_JWT_SECRET=replace_with_a_random_secret_at_least_32_characters
```

Configure one or more provider keys. `LLM_PROVIDER_ORDER` controls precedence; its default tries Anthropic, AMD Token Lab, OpenRouter, Groq, Cohere, then Hugging Face, skipping providers without keys. Anthropic is called through the Messages API with `ANTHROPIC_API_KEY`; `ANTHROPIC_MODEL` defaults to `claude-opus-5-5`, `ANTHROPIC_EFFORT` (`low` to `max`, default `high`) sets reasoning depth, and `ANTHROPIC_SERVER_FALLBACK` lets a declined request be retried on a fallback Claude model inside the same call. If Claude still declines, the next configured provider is tried. Claude's reasoning tokens count toward `API_AGENT_LLM_MAX_OUTPUT_TOKENS`, so raise it to about `32000` when Anthropic is first. If your `.env` sets `LLM_PROVIDER_ORDER` explicitly, add `anthropic` to it. Set `AMD_MODEL` in `.env` to choose the AMD model (default `Gemma-4-31B-IT`); `OPENROUTER_MODEL` and `API_AGENT_LLM_MAX_OUTPUT_TOKENS` configure their respective provider/output limit. Generation, Project Chat, and Knowledge Hub model calls share this fallback. A provider/API failure advances to the next provider; malformed generated JSON is reported without another model call. Activity records and chat replies retain provider/model metadata. Ordinary frontend API calls time out after 60 seconds. Project test generation runs as a persisted backend job and the frontend polls short requests for status, avoiding a long browser/proxy request while the model works. Normal chat turns do not trigger a separate extraction call. `PROJECT_CHAT_RECENT_MESSAGES` controls recent messages sent with the rolling summary. `PROJECT_CHAT_CONTEXT_CHAR_BUDGET` bounds chat turns (6,000 to 100,000 characters, default 24,000); `PROJECT_BRIEF_DRAFT_CHAR_BUDGET` bounds Hub page drafting (12,000 to 120,000, default 48,000); `PROJECT_ROLLUP_CHAR_BUDGET` bounds the project-wide page refresh, which combines every Hub page and the API inventory (12,000 to 4,000,000, default 200,000). Unset, blank, or non-numeric values use the default, and out-of-range values are clamped with one warning in the backend log. Keep the roll-up budget within the context window of every provider in `LLM_PROVIDER_ORDER` that may answer; roughly four characters make one token. Full transcripts and page versions remain in PostgreSQL. A finished generation job keeps its stored result for `GENERATION_JOB_RESULT_RETENTION_DAYS` (default 7, range 1 to 3650); the cases it produced are saved separately. JSON data is stored as PostgreSQL `jsonb`, and the first start after upgrading converts older TEXT columns; `scripts/check_json_columns.py` reports, read-only, whether a database is ready (see the technical documentation). Compose sets the backend database host to `postgres`; local processes normally use `DATABASE_URL` with host `localhost`.

Long chats are compacted into a memory summary whose size follows `PROJECT_CHAT_CONTEXT_CHAR_BUDGET`: up to half the budget in characters, with budget/4 output tokens for the call. If every provider fails while summarizing, the chat still answers with the previous summary and retries on the next message. Provider errors in the API response and the backend log include the provider's own reason, without the API key.

Generate the signing key with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Keep all three authentication values private. The Next.js browser receives only HttpOnly cookies; the backend stores refresh-token hashes and rotates refresh tokens when a session renews.

### Run locally

Start PostgreSQL, activate your preferred Python environment, then start the services separately:

```bash
make docker-db-up
```

```bash
make run-local-backend
```

```bash
make run-local-web
```

Open [http://localhost:3000](http://localhost:3000). FastAPI's interactive API documentation is at [http://localhost:8000/docs](http://localhost:8000/docs).

The Next.js app proxies `/api/v1` through authenticated Route Handlers to FastAPI, so the browser only talks to one origin. Access and refresh credentials remain in HttpOnly cookies. When an API request returns `401`, the proxy rotates the refresh token and retries that request once; if refresh is expired or rejected, it clears the session and the UI returns to sign-in. Temporary backend failures return a retryable error and do not sign the user out. Set `BACKEND_URL` if the backend is not on `http://localhost:8000`.

### Run the full stack in Docker

```bash
make docker-up-build
make docker-logs
```

Use `make docker-up` for subsequent starts with the built images; it skips image builds. Run `make docker-up-build` after changing application code, dependencies, or frontend configuration. Docker caches pip and npm downloads across dependency rebuilds, and application source is copied after dependency installation so source-only edits reuse the installed dependency layers. Open [http://localhost:3000](http://localhost:3000) for the Next.js frontend. Stop services with `make docker-down`; PostgreSQL data remains in the `api_agent_pgdata` volume.

To permanently erase this Compose project's PostgreSQL data and start with the current schema, run `make docker-db-reset` in an interactive terminal and type `RESET` when prompted. This removes all saved projects and their requests, cases, run history, chat, Knowledge Hub pages, and generation activity. It rebuilds and starts the stack; backend initialization creates the tables and built-in Default Project with its project-wide page. It does not target a local process configured with `DATABASE_URL` or an external PostgreSQL volume. See the [full context and database guide](docs/persistent_context.md) for how context is stored and used.

If a host port is already in use, set `POSTGRES_PORT` or `BACKEND_PORT` in `.env`. For local app processes, keep the port in `DATABASE_URL` aligned with `POSTGRES_PORT`. Docker uses local Compose Postgres by default. To run only the frontend and backend containers against Neon, set `DATABASE_URL_DOCKER` in `.env` to Neon's full connection string (prefer the pooled hostname ending in `-pooler` and include `sslmode=require`), stop the local stack with `make docker-down`, then run:

```bash
make docker-up-remote-db
```

This uses `docker-compose.remote-db.yml`, which has no Postgres service and requires `DATABASE_URL_DOCKER`. Its backend health check allows a two-minute startup grace period for app initialization and a sleeping Neon database. If a previous attempt reports unhealthy but the backend later becomes healthy, rerun `make docker-up-remote-db` to start the web container. The host-run backend continues using `DATABASE_URL`; never put the Neon URL in frontend environment variables. Stop this stack with `make docker-down-remote-db`. The remote stack uses `WEB_PORT` (default 3000) and `BACKEND_PORT` (default 8000); choose unused ports if another stack is running.

For Neon, application-side PostgreSQL pooling can discard idle connections: set `DATABASE_POOLING=true`, `DATABASE_POOL_MIN_SIZE=0`, and `DATABASE_POOL_MAX_IDLE_SECONDS=60` in `.env`. Pooled connections are checked when checked out and stale sockets are discarded. The timeout is configurable in seconds, and `DATABASE_POOL_MAX_SIZE` limits concurrent connections. A positive minimum keeps that many connections alive, so use zero if all idle connections should be eligible for closure. Neon controls when its compute suspends; closing the app's idle sockets allows its scale-to-zero policy to take effect, but does not override active queries or other connected clients. Recreate the backend container after changing these values.

## How to use the workspace

### Projects, collections, and requests

Select or create a project in the sidebar. API Workspace is a full-height workbench: the Collections navigator on the left, open request tabs on the right, and the request editor above its response with a draggable divider. The page header holds **Import**, **Discover flows**, **Generate tests (N)**, a keyboard-shortcut list, and a ⋯ menu with **Manage environments** and **Delete project**. The navigator can be dragged between 14 and 28rem or folded to a narrow rail; below 1280px it opens as a drawer from the **Collections** button in the tab strip. Pane sizes are remembered in this browser. Collections and their folders start collapsed; click one, or press the Right arrow, to open it. Search (press `/`) matches request names, URLs, and methods, and the method filter narrows the tree; while either is active, every matching collection and folder is shown open. The tree is one tab stop: arrow keys move and expand or collapse, Enter opens a request. Drag a request onto a folder, a collection, or another request in the same collection to move it. Each row's ⋯ menu offers New request, New folder, **Variables, auth and scripts** (one dialog with three tabs), Rename, Postman export, and Delete for collections; New request here, Rename, and Delete for folders; and Open, Copy as cURL, Duplicate, Move to collection root, and Delete for requests. Deletes ask for confirmation and state what is removed. Above the editor, a breadcrumb row picks the collection and folder, edits the name inline, and shows whether the tab is saved; the request bar holds Method, URL, **Send** (its caret chooses Direct browser sending or the backend proxy), and **Save**. The Params, Headers, Body, Auth, Checks, and Scripts tabs show their state in their labels, and **Run checks** lives in the Checks tab. The response pane shows status, time, size, saved examples, and Body (Pretty, Raw, or Preview for HTML), Headers, Checks, Tests, and Console tabs, and can be expanded to the full height. Open tabs are restored after a reload in the same browser tab, without tokens, passwords, API keys, selected files, or responses; a notice asks you to re-enter credentials that were typed but not saved. Shortcuts: Cmd/Ctrl+Enter sends, Cmd/Ctrl+S saves, Alt+N opens and Alt+W closes a tab, Alt+] and Alt+[ switch tabs, `/` searches, and `?` lists them. Request URLs, headers, query parameters, auth values, and bodies support Postman-style `{{variable}}` placeholders, highlighted green when set and amber when not. Resting the pointer on a placeholder, or moving the text cursor into one, opens a card with its current value, where it comes from (environment or collection), the collection value it overrides, and a form to change it; values whose names look like credentials (token, secret, password, API key and similar) are masked until you reveal them. Under the request bar, the resolved URL shows what Send will call with values filled in and unset placeholders marked. The **Variables** tab lists every variable the request uses, including inherited collection auth, with its current value, source, and where it is used, and lets you set or change each one in the active environment or the collection. New variables are stored as text and infer booleans, numbers, or null only for exact JSON body placeholders; URL, header, and query values remain text, and legacy typed variables remain compatible. Header and query rows include Remark fields when the editor is wide enough.

The playground supports manual request editing or cURL import. Body modes include JSON, text, XML, `application/x-www-form-urlencoded`, and `multipart/form-data`. Form bodies use ordered key/value rows, allow repeated field names, and support `{{variable}}` values. Multipart rows can be text or files; choose files for each send or test run because file contents are not stored with the request. Pasting cURL parses `--data-urlencode`, `--form`, and `--form-string`; local file paths in cURL become file fields and require selecting the file in the browser. Pasting a command beginning with `curl` sends the original clipboard text directly to the parser; typing a command parses it after three seconds without changes. Regular URLs are not parsed as cURL. Review the method, URL, query parameters, headers, and body before sending or saving. Contract imports preserve URL-encoded and multipart body fields when the source describes them. Contract imports omit payloads from GET and DELETE requests.

Use **Send** for request-only execution. To check a response, open **Assertions** and add any number of checks:

- **Status:** expected HTTP status code.
- **Body contains:** text that must appear in the response body.
- **Field value:** JSONPath plus the expected value.
- **Body contains fields:** every listed JSON field path must exist, including nested paths such as `user.email` and array paths such as `items.0.id`.
- **Response schema:** a JSON Schema document used to validate a JSON response.

An **Auth** tab holds Bearer token, Basic auth, or API key credentials. A request can also **Inherit from collection**, which applies the containing collection's saved authentication at send time. Configure the parent auth from the collection menu; explicit request headers still win. Credentials and placeholders stay unresolved until the request is sent. Saving a value from a placeholder card or the Variables tab stores it in the active environment or the request's collection, updates the local project cache immediately, and makes it available without a page refresh. **Body** offers No body or Raw and reports the effective Content-Type plus whether the text parses as JSON. A request tab prefixed with an asterisk has unsaved edits, and the editor shows a matching caption.

Each check has an enabled checkbox. **Run checks** in the Checks tab sends one fresh request and evaluates every enabled check. The response pane then opens its Checks tab with a pass or fail row per check and a **Run again** button, next to the status, latency, payload size, Pretty or Raw body, and headers.

### Pre-request and post-response scripts

Requests and collections can carry Postman-style scripts. They are saved with the request or collection and run only in your browser: when you press **Send** in API Workspace, in the collection runner, and for requests a script runs with `ai.runRequest`. Test runs from Test Cases do not run them. Edit request scripts in the request's **Scripts** tab and collection scripts in the collection menu under **Variables, auth and scripts**. Each editor has Pre-request and Post-response parts and a list of snippets to insert.

On Send, the collection's pre-request script runs, then the request's. If one fails, the request is not sent and the response pane shows the error and the console. Then the request is sent, and the collection's post-response script runs, then the request's. `pm` and `ai` are the same object, so Postman scripts work as they are:

```js
const response = pm.response.json();
ai.collectionVariables.set("token", response.access_token);
pm.test("Status code is 200", () => pm.response.to.have.status(200));
```

Scripts can use `pm.variables` (this send only), `pm.collectionVariables` and `pm.environment` (saved at once; with no active environment, environment values go to the collection), all with `get`, `set`, `unset`, `clear`, `has` and `toObject`; `pm.request` (URL, method, headers, query, and body in pre-request scripts); `pm.response` (`code`, `status`, `responseTime`, `headers`, `json()`, `text()`); `pm.test`; `pm.expect` (a common subset of chai); `pm.sendRequest`; `pm.runRequest`; `pm.wait`; `pm.execution`; `pm.iterationData`; and `console`. Results appear in the response pane's **Tests** and **Console** tabs. Scripts have no network access except `pm.sendRequest` and `pm.runRequest`, which go through the app. A script that runs for 10 seconds without finishing, or without waiting on a request or `wait`, is stopped. `pm.globals` and `require` are not supported, and each script can be up to 100,000 characters.

#### Chaining requests

`{{variables}}` in `sendRequest` and `runRequest` use the script's current values, including ones set a line earlier:

```js
ai.collectionVariables.set("orderId", "42");
const order = await ai.sendRequest("{{baseUrl}}/orders/{{orderId}}");
```

`await ai.runRequest(name, options)` runs any saved request in the project, from any collection, with its own scripts, and returns its response. Name it by request name, by `"Collection/Name"`, by full path `"Collection/Folder/Name"`, or by id. Options change the copy that is sent, never the saved request:

```js
const login = await ai.runRequest("Auth API/Login", {
  body: { username: ai.iterationData.get("user"), password: "{{password}}" },
  headers: { "X-Trace": "run-{{user}}" },
  query: { verbose: "true" },
  removeHeaders: ["X-Debug"],
  auth: { type: "none" },
  variables: { tenant: "acme" },   // {{tenant}} for this call only
  scripts: true,                   // run Login's own scripts (default)
});
ai.collectionVariables.set("token", login.json().access_token);
```

Other options: `method`, `url`, `removeQuery`, `bodyFields` (form bodies), `timeout`, and auth types `bearer` (`token`), `basic` (`username`, `password`), `apikey` (`key`, `value`) and `inherit`. Variables the called request sets are visible to the caller straight after the call. Calls nest up to 3 levels, a script can make 50 `sendRequest` and `runRequest` calls, and a request that would end up running itself is refused with the chain in the error. Every failure is an `Error` you can catch with `try`/`catch`.

`await ai.wait(2000)` pauses for that many milliseconds (0 to 60,000). In the runner, `ai.execution.setNextRequest("Finish")` jumps to another request and `ai.execution.setNextRequest(null)` ends the iteration; `ai.execution.skipRequest()` in a pre-request script skips the request. `ai.info.iteration` and `ai.info.iterationCount` give the iteration.

### Collection runner and run history

Open the runner with **Run collection** or **Run folder** in a collection or folder menu, or with **Runner** in the API Workspace header. It opens as a Runner tab next to your request tabs and keeps running while you work in other tabs.

1. Choose the collection or folder, tick the requests to run, and order them with the arrows. The runner uses the saved version of each request.
2. Set **Iterations** (up to 1000), or choose a **data file**: CSV with a header row, or JSON as an array of objects, up to 1 MB and 1000 rows. Each row is one iteration; use its values as `{{column}}` or `ai.iterationData.get("column")`.
3. Set a **Delay** between requests, choose Browser or Backend proxy, and choose whether to save variable changes and whether to stop on the first failure.
4. Press **Run**. **Stop** ends the run at once.

Results show each iteration's requests with status, time, size, and tests; open a row to see the response, the request as sent, tests, and console. Every finished run is saved in **Run history** (the newest 200 per project), with bodies trimmed and passwords, tokens, and other credentials masked. Open a saved run to see its results, **Run again** with the same settings, or **Delete** it. If saving fails, the results stay on screen with a **Retry** button.

### Import contracts and discover flows

Use **Import** in the collection navigator. Provide pasted text, upload a file, or enter a public documentation URL. Structured formats include OpenAPI 3.x, Swagger 2.0, and Postman Collection 2.1; prose extraction is an LLM-generated proposal. Review the discovered endpoint list, edit methods and request data, choose a destination collection, provide a base URL if needed, and confirm import. Use **Discover** beside it to analyze imported OpenAPI/Swagger dependencies and generate scenarios from selected candidate paths.

The review step shows an **API base URL** you can change before importing; it does not read the source again. For OpenAPI and prose sources each request URL is rebuilt from the new base and its documented path (when a source documents more than one base, the change applies to all of them). For a Postman collection whose URLs start with a variable such as `{{baseUrl}}`, the URLs keep the placeholder and the base URL becomes that variable's value. Prose extraction also reads how each request body is sent: an `application/x-www-form-urlencoded` or "form fields" body becomes a Form body, `multipart/form-data` or a file upload becomes Multipart with file fields marked, XML and plain text stay strings, and anything else is JSON. Each reviewed row shows the body type.

Imported requests are excluded from generation until enabled. Open **Discover flows from imported contracts** to analyze OpenAPI/Swagger field dependencies. The graph shows matching response and request fields as evidence; cycles remain visible but are omitted from executable paths. Select candidate paths and generate named flow cases with optional business context.

Saved scripts also count as evidence. When a request's post-response script saves a value from its response, for example `pm.collectionVariables.set("token", response.access_token)`, and another request uses `{{token}}` in its URL, headers, query, or body, the two are linked. This works for Postman imports too, which have no schema fields to match. Flow generation then adds the mapping itself: the later step gets `{{token}}` from the earlier step's response when the flow runs, without relying on the AI to notice. Script tests (expected status codes, fields they check, and test names) are passed to the AI as hints for assertions. Scripts are only read, never run, and no variable values are sent. A value only used in request or collection auth does not create a link, because test runs do not send auth.

A Postman collection keeps its structure. Each Postman folder becomes a folder in the destination collection, named by its full path (a request in `Payments > Refunds` lands in the folder `Payments / Refunds`), and a folder with the same name is reused. Requests keep their `{{variable}}` placeholders. The collection's variables are added as collection variables, except for keys the destination already has, which keep their current value; the review lists each one as **New** or **Kept: already set**. Collection auth (bearer, basic, or API key in a header) is set on the destination only when it has none. Request auth is kept on each request, and folder auth is copied onto the requests in that folder. Other auth types, such as OAuth 2.0 or an API key in the query string, are listed as warnings and fall back to the inherited auth. When the request URLs start with a variable that has no value, such as `{{baseUrl}}`, the review asks for that value and saves it as the variable.

Test case, flow and run execution fill in the same variables as **Send**: the variables of the request's collection, then the active environment. Each flow step uses its own request's collection. Run history keeps the saved placeholder (for example `Bearer {{token}}`) in request headers and query parameters, not the resolved value.

Anonymous URL imports are limited to public HTTP(S) hosts and documents up to 5 MB. Authenticated documentation must be pasted or uploaded. Postman environments are not imported. Request and collection scripts are imported; folder scripts are added to the start of each request script in that folder.

### Generate and organize test cases

Use **Select for tests** in the API Workspace navigator to set browser-local generation eligibility for requests, folders, or whole collections. Selection is stored in `localStorage` per project and survives reloads in the same browser; it is not synchronized across browsers or users. In Test Cases, use the integrated draggable request list to choose requests for the current run and set their order. Selected request IDs are sent when generation starts, and the backend validates them against the project and loads the latest saved request definitions. The project request order persists across reloads.

Each test case row has **Run** on the right and a three-dot menu holding **Delete test case**. Delete
is kept apart from **Save changes** on purpose: the two are a single click apart at the end of a card
otherwise, and Save is the safe one.

- **Single** sends all selected endpoints in one generation request and creates independent cases for each endpoint. Cases are grouped by endpoint; each generated scenario retains its own title.
- **Flow** asks the LLM for sequential scenarios only when steps represent a real dependency or user journey. Flows execute one step at a time, pass values from earlier responses to later requests, and stop at the first failed or errored step.
- **General** generates requirements-only manual scenarios without endpoint or example selection.

Cases are independent by default. Different boundary values and expected outcomes (below, exactly at, and above a threshold) become separate cases, even when they share setup. The generator maps atomic requirements to cases before adding dependency-driven flows or supplementary edge cases. Each case stores **Technique tags** (such as BVA or equivalence partitioning) separately from **Requirement references** (such as HD-7); unnumbered requirements receive stable `REQ-001` style references. Edit these comma-separated fields in a case’s Coverage metadata and save them with the case. The latest generation coverage expander and Activity Logs → Generation details show requirement status, linked cases, gaps, ambiguities, and unsupported branch or statement coverage claims. Such code coverage claims remain unsupported unless source or logic was supplied.

General cases contain ordered human-readable steps and no request, mapping, or assertion configuration. Choose an existing project-scoped General scenario collection or create one, such as a product or business context; the existing **Collections** filter lists those groups without adding another filter. Mark each scenario **Passed** or **Failed** to append a manual result to its history; batch HTTP runs skip these cases.

**Business requirements for this generation** is run-specific guidance for Single, Flow, or General generation. For General scenarios, it can be left blank when selected feature/service knowledge supplies context. The text is combined only with explicitly selected Hub pages (plus linked services for selected features), then recorded with the activity and generated cases; it never updates the Hub automatically. Promote settled product rules by preparing and saving an explicit reviewed Hub update from Project Chat. Case-level **Generation requirements** shows the context used. Generated tests and each flow step include editable assertion groups for status, body text, JSONPath field value, and response schema.

The generated cases and Activity Logs → Generation retain the exact Knowledge Hub page versions used. Chat history is not sent wholesale to generation, and run-specific requirements do not update the Hub.

In Project Chat, use **Conversation** to explore the product and **Knowledge Hub** to maintain versioned pages. Drafting is a deliberate user action after discussion; it creates per-page drafts and diffs but does not save them. Saving selected pages appends versions atomically. Open questions remain visibly labeled. Feature pages link to reusable microservice pages, and selecting a feature for generation includes those linked pages automatically. The project-wide page is an optional consolidated roll-up; its saved source snapshot identifies page versions, feature-service links, and API inventory used, and changes mark it stale for reviewed refresh.

Generation responses may include clarification questions. Review the questions under the generation controls, enter answers, and choose **Refine generated cases**. The workspace shows a progress message while AI refines the cases. On success, the refined output replaces the source cases in active workflows: archived cases are hidden from Test Cases, generation examples, revision baselines, execution, and saved test suites. Their case records and execution history remain available from the source activity details. If refinement fails, the source output remains active. You can repeat this for another clarification round. Release revision clarifications create a separate revision and keep earlier revisions intact. Activity Logs → Generation details show the questions and answers, the replacement relationship, archived case summaries, and a way to load archived execution histories. APIs return `{ "test_cases": [...], "clarification_questions": [...] }`; legacy LLM array responses are treated as having no questions.

To prepare a release update, choose **Create release revision** in Test Cases. The workflow opens in a modal and loads the saved project and full paginated generation history when it opens, so browsing the panel costs no extra requests. Each source action identifies its type, General collection or release name, currently saved case count, and local date/time. Choose the prior generation action whose requirements should carry forward. Actions with no saved cases left, because their cases were deleted or replaced by a refinement, are not listed; a note under the list says how many were left out. The baseline selects only that action’s still-saved cases and flows by default; a General collection source also includes active manual cases in the same collection. Use **Select all** to include every currently saved, non-superseded case in the project, including manual cases and cases from other actions, or add/remove cases individually. Choose **Keep unchanged** for baseline cases that should be copied into the new complete suite exactly as saved; other selected cases are sent to AI for revision. Kept cases receive new revision IDs linked to their source cases, and their protection carries into revision clarification rounds. Hover the baseline selector's help icon for inclusion and save guidance. Use **View selected case details** to review provenance and references to deleted endpoints. Deleted cases are excluded, and selected edits must be saved before revision generation.

Collections group cases by feature or product area across releases; revisions are separate, complete snapshots. **Latest revision** shows the newest snapshot for the selected collection and keeps cases outside a revision in a separate **Unversioned** group. **All revisions** shows snapshots grouped by release; selecting an older revision makes its cases read-only. Manual cases added after a release stay unversioned until included in a later revision. When a baseline includes General cases from more than one collection, choose where newly generated General cases should go; cases revised from an existing source keep that source case’s collection. Revision clarification rounds reuse the selected destination.

Choose endpoints with **Choose endpoints** when current API definitions should inform the revision. The picker shows selected counts and keeps the collection tree inside a searchable popover; expand a collection to inspect requests and statuses, or use its checkbox to select or deselect all its requests. Every currently saved endpoint is available regardless of normal generation eligibility, and all start selected. You can deselect every endpoint and generate from the selected baseline alone, including a General scenarios baseline. Endpoint snapshots compare stable IDs and show added, unchanged, or modified status with changed request fields (method, URL, headers, query parameters, and body). Collection placement is displayed separately; moving a request between collections does not count as a request-definition change. Deleted endpoints are not selectable. Older generation actions show **No comparison** on endpoint rows; hover the picker help icon for the explanation.

Prior business requirements and any release notes from the chosen action remain read-only context. Enter new changes in **New requirement changes**. The LLM receives those contexts separately with the selected saved cases and latest saved endpoint definitions, and must return a complete suite. Each revised case stores the cumulative requirements, including prior requirements, prior release changes not already included, and the new changes. Review or edit this combined text in the case or flow's **Generation requirements** section. Flow mappings can target request headers, query parameters, path placeholders, or body fields. Unsupported destinations are omitted with a warning because the flow runner cannot apply them. Each output gets new case IDs; revised cases link to their source case IDs, and earlier suites remain unchanged. The latest revision is editable. Older revisions are read-only; select **All revisions** to browse the full project history.

Open **Activity Logs → Generation** to browse generation records grouped by day, newest first, with **Load more** at the end. Search requirements and labels, and filter by status (Succeeded, Failed, Superseded) and mode; filters apply to the whole history on the server. A replaced source action is labeled **Superseded**. Selecting a record opens it beside the list: **Overview** shows its requirements, generated cases (linked to Test Cases), endpoints used, requirement coverage, and clarifications; **Prompt** and **Response** show the exact prompt and raw LLM response with copy and wrap controls; **Context** lists the Knowledge Hub page versions, effective context, and endpoint snapshot; **Raw JSON** shows the stored record. `j` and `k` move between records, `/` focuses search, and the stream, filters, and selected record stay in the URL. Records are retained in PostgreSQL for the lifetime of the project.

Open **Activity Logs → Knowledge Hub** to review legacy extraction attempts and current Knowledge Hub activity. Draft rows retain the prompt, provider/model, and raw response; save and restore rows retain the page content and version; page creation and feature-service link changes are also recorded. Filter by status (Completed, Draft ready, Failed) or event group (Drafts, Saves and restores, Pages and links, Extraction), or search source and page names. Chat turns themselves do not trigger extraction. Full prompt/response or version details load when you open a record.

To extend an existing set, open **Example cases** in the Generate drawer and choose cases whose scenario style or coverage you want repeated. Cases are grouped by **Collections** (test case collections, General collections, then cases in no collection; only the latest copy of each case) or by **Revisions** (newest first, then unversioned cases). Tick a group's box to use every case in it (a dash means part of it is chosen), or open the group to pick single cases; with a name filter, a group's box covers only its matching cases. Refined cases are not offered. Examples are sent in the order chosen until `GENERATION_EXAMPLES_CHAR_BUDGET` characters (default 24,000, range 2,000 to 200,000) are used; the rest are left out and the prompt says how many were shown. The picker is independent of **Run selected**. Keep the current Single or Flow mode, choose the target endpoints, and add business requirements; the generator uses the selected cases as context and creates additional cases for those endpoints. Existing cases stay unchanged, and new cases are added to the workspace. Example IDs are resolved from the active project before being sent to the configured LLM provider.

### Edit, save, and execute cases

Use **New case** in the Test Cases header to create a single test from one saved request, a flow from a selected, ordered set of saved requests, or a General scenario. The new case is saved to the project immediately. **Generate cases** opens the generation drawer, and a case in the list opens in the detail panel for editing and running. Suites are managed on the separate **Test Suites** page.

In the detail panel, a flow's **Steps** tab shows one card per step instead of raw JSON.

- **Cards:** each card shows the request, its checks (for example `Status 201`), the values it **uses** from earlier responses (for example `access_token from step 1 → token header`) and the fields it **gives** to later steps. Above the cards, **How data moves between steps** lists every link in the flow.
- **Editing a step:** open a card to edit:
  - the request copy: method, URL, params, headers and body, or **Edit as JSON**;
  - the step's checks;
  - **Use earlier responses:** each value has three choices.
    - **Take** a field from an earlier step's response, picked from a list with sample values. The list comes from the last run, else a saved response example, else the imported API description.
    - **Use it for** a `{{placeholder}}`, header, query parameter, URL `{id}` or body field of this request, or somewhere new.
    - **Send it as** the value, `Bearer` plus the value, or a custom format.

    A preview shows what the step will send. Matching names are offered as suggestions, for example `access_token` for `{{token}}`.
- **Step menu:** each step's menu moves it up or down, refreshes it from its saved request (after showing what would change), or removes it. Moving or removing keeps every value pointing at the step it came from, and flags any value that is left without an earlier source.
- **Add step** copies a saved request in as the last step.
- **Checks run per step:** a flow checks each step's response and stops at the first failing step, so flows have no case-level Assertions tab.
- **Variable values:** URLs show `{{variables}}` filled in with their current values: the active environment over the request's collection. Credentials are masked, unset variables are marked, and values taken from an earlier step say which step. The request form also lists each variable with its value. For a step-by-step guide with screenshots, see [Passing values between flow steps](docs/flow-variables.md).
- **Single cases** use the same request form, next to their Assertions tab.
- **Save and run:** with unsaved edits, Run becomes **Save and run**.
- **Result tab:** shows each step's checks with a pass or fail mark, what it sent and received, and which steps did not run.
- **Expand:** the panel header's expand button widens the panel for editing, and the choice is remembered.

**Delete selected** opens a confirmation modal listing the selected cases and affected revision/collection names before removing those cases and their execution history. Historical revision cases are read-only. **Delete All** opens a confirmation modal showing the total case count, affected revision and collection names, and their counts. If cases are selected, it also shows that count and clarifies that Delete All still covers the entire project. Revision and collection records remain after deletion.

Check the cases to export and use **Export CSV** in the bulk bar, or **Export all (CSV)** in the page's More menu. The export dialog chooses the columns and whether execution results are included, and remembers the choice per project in this browser.

- **Report** (the default) writes Case ID, Project, Feature, Case title, Case steps, Case overview, Test data, Expected outcome, Actual outcome, Execution status and Remarks. Feature is the Knowledge Hub feature the case was generated from, else its scenario collection (manual cases) or its request's collection. Steps, test data and expected outcome are written in plain words: manual cases use their steps and their **Expected outcome** and **Test data** fields; API cases list the request, its query and body data, and the enabled checks (for example `HTTP 201; body contains "id"`); flows write one line per step.
- **Execution results** come from each case's **latest result** (the newest automated run, manual pass or fail, or tester verdict in any test run) or from one chosen **test run** (its tester verdict, else its automated result; cases outside the run show "Not in run"). Executed by and Executed at are optional result columns. Turn results off to leave every result column out.
- **More details** adds Case type, Requirement refs, Technique tags and Source request. **Technical** holds the earlier export's columns (`request_headers_json`, `assertions_json`, `steps_json` and so on), off by default; **Full** selects everything.

The file is UTF-8 with a byte order mark so Excel reads it correctly, and cells that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) are prefixed with an apostrophe. CSV import is not available.

Manual (General) cases have optional **Expected outcome** and **Test data** fields on the case Overview, in the new-case builder, and in generated scenarios. Test Runs show them for manual cases, and a bug filed from a manual case uses the expected outcome.

The Test Cases selection toolbar applies to single tests and flows. It shows **Deselect all** when every case is selected and **Select all** otherwise. Manage reusable suites on the **Test Suites** sidebar page: add all or part of a source, reorder membership, and save. Suite sources include API collections, test-case collections, General collections, revisions, and existing suites. Suite membership stores case IDs and remains independent from its sources.

Use the revision filter (**Latest revision**, **All revisions**, or **Unversioned cases**), the **Collections** filter (General, test-case, and API collections), and the result filter together to narrow the list. Single tests stay grouped by endpoint. Flows appear once in **Flow scenarios** when at least one step matches a selected endpoint or collection, with their participating endpoints and collections shown on each flow.

Expand a single test to edit its method, URL, query parameters, headers, body, assertions, and scenario name. Expand a flow to edit each step, change its request and assertions, manage variable mappings, or add, remove, and reorder steps. Added steps use saved project requests.

Edits stay in the current session until **Save changes** is selected on the case. Saving updates the existing case by its stable ID. Running a case uses the current in-session values; it does not save them. Every run, including runs of unsaved edits, is retained with an immutable snapshot of the configuration that executed.

Use **Run** on one case or select cases and choose **Run selected** for an immediate Test Cases batch. For a durable managed run, open **Test Runs**, select one or more suites and optionally a Test Plan, then choose **Start run**. Cases execute sequentially in the backend and progress remains available when the browser navigates away or reloads. General cases do not pause the run; they wait for a tester on the run page, and **Run selected** on Test Cases links to its run when manual cases remain. Flow step outcomes are shown under the parent case. A run snapshots the case configurations when it starts; the current background worker continues while the API process remains alive and does not recover an interrupted task after an API restart.

Open a case's **History** tab to browse timestamped outcomes and the exact executed configuration and response details. Flow history includes each step's outcomes grouped by stable step ID. Flakiness is calculated dynamically from the latest ten outcomes: fewer than three runs or all-pass/all-non-pass results are not flaky; a mix of passes and failures or execution errors is.

### Pass values between flow steps

Variable mappings are scoped to one flow scenario. They pass a value from a previous response into a later request; they are not project-wide or Postman environment variables. For example, put a login request first, then map its access token into the `Authorization` header of a later step:

```json
{
  "from": "1:$.access_token",
  "to": "headers.Authorization",
  "transform": "Bearer {value}"
}
```

`1:` identifies the first step's response, and `$.access_token` selects the field. The transform adds the Bearer prefix. The first step cannot map a previous response. If a source omits the step number, it reads the immediately preceding response. Supported destinations include headers, query parameters, path parameters, and body fields. Add a mapping to every later step that needs the token.

## Data and defaults

- New requests and imported requests are excluded from test generation by default.
- Query and header row **Send** toggles control outgoing request fields; these are separate from generation eligibility.
- Projects, collections, folders, collection/environment variables, saved requests, saved endpoint responses, test cases, normalized `business_requirements`, release revisions, execution history, generation activity, users/ACLs, and DB-backed static HTML sidebar pages persist in PostgreSQL. Optional pooling supports configurable sizing and idle-connection retirement through `DATABASE_POOLING`, `DATABASE_POOL_MIN_SIZE`, `DATABASE_POOL_MAX_SIZE`, and `DATABASE_POOL_MAX_IDLE_SECONDS`. All backend/DB timestamps are stored in UTC and displayed in browser local time.
- Knowledge Hub drafts expose the exact LLM prompt and raw response in the draft review modal.
- Super Admins have an **Admin** menu in the sidebar (`/workspace/admin`) to manage RBAC users, project-level ACLs (`owner`, `editor`, `viewer`), and DB-backed static HTML sidebar tools (upload/paste HTML, serial order, name, icon, and project associations).
- Successful clarification refinements retain archived case payloads and histories while marking them inactive; their IDs are removed from saved test suites and they cannot be edited, used as generation examples, revised, or executed.
- Playground drafts and unsaved responses remain in the browser session.
- Saved request assertions are stored with the request. Generated case and flow-step assertions are stored with their test cases.
- Existing endpoint records are migrated at startup into each project's **Imported Endpoints** collection. Existing SQLite data is not automatically migrated.
- Three-second success and error toasts use green and red accents and pause while hovered, focused, or pressed; API failures also retain detailed inline errors.
- The app supports light and dark themes, defaults to dark, and persists the selected theme across reloads.
- Project Chat scrolls to each new assistant reply; when you have scrolled up, a **Latest** button returns to the end.

## API overview

The backend is FastAPI. Visit `/docs` on the backend host for the interactive schema and request models.

| Area | Routes |
|---|---|
| Health and request tools | `GET /health`; `POST /api/v1/curl/parse`; `POST /api/v1/http/send`; `POST /api/v1/http/execute-assertions` |
| Projects | `GET, POST /api/v1/projects`; `GET /api/v1/projects/current`; `GET, PUT, DELETE /api/v1/projects/{project_id}`; `GET /api/v1/projects/{project_id}/summary`; `PUT /api/v1/projects/{project_id}/generation-order` |
| Collections, endpoints, variables, auth, and responses | `GET, POST /api/v1/projects/{project_id}/collections?include_requests=false`; `GET /api/v1/projects/{project_id}/endpoints`; `PUT, DELETE /api/v1/projects/{project_id}/collections/{collection_id}`; `PUT .../collections/{collection_id}/variables`; `PUT .../collections/{collection_id}/auth`; `PUT .../collections/{collection_id}/scripts`; `GET, POST /api/v1/projects/{project_id}/collection-runs`; `GET, DELETE .../collection-runs/{run_id}`; `POST, PUT, DELETE .../collections/{collection_id}/folders`; `PUT .../collections/{collection_id}/endpoints/{endpoint_id}/move`; `GET, POST, DELETE /api/v1/projects/{project_id}/endpoints/{endpoint_id}/responses`; `GET, POST, PUT, DELETE /api/v1/projects/{project_id}/environments`; `POST .../environments/{env_id}/activate`; `GET /api/v1/projects/{project_id}/collections/{collection_id}/export` |
| Admin, RBAC, and static tools | `GET, POST /api/v1/admin/users`; `PUT, DELETE /api/v1/admin/users/{user_id}`; `GET, PUT, DELETE /api/v1/admin/projects/{project_id}/members`; `GET, POST /api/v1/admin/static-pages`; `PUT, DELETE /api/v1/admin/static-pages/{page_id}`; `GET /api/v1/static-pages`; `GET /api/v1/static-pages/{slug}` |
| Profile and password | `GET /api/v1/auth/me`; `GET /api/v1/auth/profile`; `POST /api/v1/auth/change-password` |
| Contract import and discovery | `POST /api/v1/contracts/preview`; `POST /api/v1/projects/{project_id}/contracts/import`; `POST /api/v1/projects/{project_id}/contracts/flow-candidates`; `POST /api/v1/projects/{project_id}/contracts/generate-flows` |
| Test cases, revisions, suites, and executions | `POST /api/v1/test-cases/generate` (Single or General); `POST /api/v1/test-cases/generate-flow` (standalone); `POST /api/v1/projects/{project_id}/test-cases/generate-flow`; `POST /api/v1/projects/{project_id}/test-case-revisions`; `GET /api/v1/projects/{project_id}/test-case-revisions`; `POST /api/v1/projects/{project_id}/generation-activity/follow-up`; `POST /api/v1/projects/{project_id}/generation-activity/{activity_id}/dismiss-clarifications`; `GET /api/v1/projects/{project_id}/generation-activity` (filters `status`, `mode`, `q`); `POST /api/v1/projects/{project_id}/test-cases/save`; `GET, DELETE /api/v1/projects/{project_id}/test-cases`; `GET /api/v1/projects/{project_id}/test-cases/export`; `PUT, DELETE /api/v1/projects/{project_id}/test-cases/{test_case_id}`; `POST /api/v1/projects/{project_id}/test-cases/{test_case_id}/manual-result`; `GET /api/v1/projects/{project_id}/test-cases/{test_case_id}/history`; `GET /api/v1/projects/{project_id}/executions`; `POST /api/v1/test-cases/execute`; `GET, POST /api/v1/projects/{project_id}/test-runs`; `PUT, DELETE /api/v1/projects/{project_id}/test-runs/{run_id}` |
| General scenario collections | `GET, POST /api/v1/projects/{project_id}/general-case-collections`; collections are persisted separately from API request collections and may exist before they contain cases |
| Project chat, Knowledge Hub, and activity | Chat thread routes under `/api/v1/projects/{project_id}/chat/threads`; pages at `/api/v1/projects/{project_id}/knowledge-hub/pages`; feature-service links at `/api/v1/projects/{project_id}/knowledge-hub/features/{feature_id}/microservices`; history at `/knowledge-hub/pages/{scope_id}/versions`, compare at `/knowledge-hub/pages/{scope_id}/compare`, restore under `/knowledge-hub/pages/{scope_id}/versions/{version_id}/restore`; draft jobs at `/chat/threads/{thread_id}/knowledge-draft-jobs` with status/results at `/knowledge-draft-jobs/{job_id}`; atomic reviewed saves at `/knowledge-hub/updates`; paged Knowledge Extraction activity at `/api/v1/projects/{project_id}/knowledge/activity` (filters `group`, `status`, `q`) and full event details at `/api/v1/projects/{project_id}/knowledge/activity/{event_id}` |
| Compatibility and app state | `POST, PUT /api/v1/projects/{project_id}/endpoints`; `PUT, DELETE /api/v1/projects/{project_id}/endpoints/{endpoint_id}` (legacy endpoint routes); `GET /api/v1/memory/state` |

## Development

### Useful Make commands

| Command | Purpose |
|---|---|
| `make setup` | Create `.venv`, install backend dependencies, and install Next.js dependencies |
| `make run-local-backend` | Run FastAPI locally on port 8000 |
| `make run-local-web` | Run Next.js locally on port 3000 |
| `make docker-db-up` | Start PostgreSQL for local app processes |
| `make docker-db-reset` | Delete this Compose project's PostgreSQL data after typing `RESET`, then rebuild and start the stack |
| `make docker-up` | Start the full Compose stack without rebuilding images |
| `make docker-up-build` | Build images and start the full Compose stack |
| `make docker-up-remote-db` | Build and start only Next.js and FastAPI, using required `DATABASE_URL_DOCKER` |
| `make docker-down` | Stop services while preserving PostgreSQL data |
| `make docker-down-remote-db` | Stop the remote-Neon Docker stack without changing Neon data |
| `make docker-logs` | Follow Compose logs |
| `make test` | Run the pytest suite; start PostgreSQL first with `make docker-db-up` |
| `make clean-cache` | Remove Python and tool caches without deleting `.venv` |

### Project structure

```text
app/                         FastAPI application, auth, generation, execution, and PostgreSQL storage
  main.py                    API routes, background jobs, and orchestration
  generator.py               LLM providers, prompts, and response validation
  executor.py                HTTP and flow execution
  storage.py                 PostgreSQL schema, migrations, and repositories
web/                         Next.js 16, React, TypeScript, and Tailwind frontend
  src/app/                   Login, workspace pages, and same-origin API routes
    api/                     Auth/session and authenticated FastAPI proxy handlers
    workspace/               Home, API, test cases, chat, activity, profile, and admin
  src/components/            Layout, workspace features, and shared UI primitives
  src/context/               Auth and project state
  src/lib/                   Typed API, auth, cURL, and domain helpers
  src/types/                 Frontend API contracts
design/tokens.py              Canonical theme tokens for generated frontend styles
docs/                         Product workflow and technical documentation
scripts/                      Token/type generation and database utilities
tests/                         Backend, API, persistence, and contract checks
Dockerfile.backend             FastAPI container image
docker-compose.yml             Local PostgreSQL, FastAPI, and Next.js stack
docker-compose.remote-db.yml   FastAPI and Next.js stack using external PostgreSQL
web/Dockerfile                 Next.js standalone container image
Makefile                       Local development and Docker workflows
```

See [technical_documentation.md](technical_documentation.md) for architecture and API details, [docs/persistent_context.md](docs/persistent_context.md) for chat and knowledge workflows, and [agent_rules.md](agent_rules.md) for repository conventions.

## Appearance

The Next.js workspace starts in the Light theme on a first visit. Pick another theme from the **Appearance** swatches at the bottom of the sidebar (or the sun/moon button in the header, which steps through them); the choice persists across reloads. All four palettes are generated from `design/tokens.py` into `web/src/app/tokens.css`:

- **Themes:** **Light** (grey and white), **Dark** (pure black), **Paper** (warm notebook), and **Midnight** (blue-black). All four carry the orange accent (`#ff6c37`). Primary buttons use the orange fill with dark text everywhere; on light backgrounds, orange text and icons use a darker burnt orange so they stay readable, and Midnight uses a lighter orange ink.
- **Theme backdrop:** each theme has its own texture (a dot grid for Light and Dark, ruled notebook lines for Paper, a blueprint grid for Midnight). It appears only on the sign-in panel, the Project flow sketch, the Home header, empty states, and the not-found and session screens; working surfaces stay plain.
- **Restraint:** orange marks the primary action, the active navigation item, focus, and links. Everything else is neutral: no gradients, glows, or per-module colours. Icons are monochrome.
- **Status colours:** passed is green, failed is red, execution errors and blocked cases are amber, and running work is blue. Every status chip uses one shared mapping (`outcomeTone` in `web/src/lib/testcases.ts`).
- **Type scale:** six steps (`text-micro` 11px, `text-caption` 12px, `text-body-sm` 13px, `text-body` 14px, `text-title` 18px, `text-display` 24px) plus `tracking-label` and `tracking-eyebrow` replace hand-picked sizes. Corners stay tight (4 to 10px).
- **Contrast:** `tests/test_theme_tokens.py` checks WCAG AA contrast for text and accent on canvas, panels, and the theme backdrop, plus the button fill and status fills, in all four themes.

```bash
make gen-tokens      # regenerate tokens.css
make check-tokens    # fail when it is stale
```

## Workspace behaviour

- API Workspace provides request editing, collection management, contract import, dependency discovery, and flow generation.
- Test Cases supports independent Single cases, sequential Flows, requirements-only General scenarios, release revisions, execution history, flaky status, and CSV export.
- Project Chat supports persistent threads and a versioned Knowledge Hub for project, feature, and microservice context. Switching threads shows a conversation-shaped shimmer skeleton until that thread's history loads.
- Activity Logs show generation and Knowledge Hub activity, with prompts and raw model responses in detail views.
- The sidebar is collapsible and includes persistent project selection and theme controls.

## Next.js development

The UI talks to FastAPI through authenticated same-origin Route Handlers. Browser code does not handle bearer credentials or call the backend origin directly.

```bash
make install-web
make docker-db-up
make run-local-backend     # port 8000; use your active Python environment
make run-local-web         # port 3000, separate terminal
```

Open `http://localhost:3000` and sign in with `AUTH_USERNAME` and `AUTH_PASSWORD`. The Next.js API proxy forwards to `BACKEND_URL` (default `http://localhost:8000`).

```bash
make gen-types       # refresh web/openapi.json and request interfaces
make check-types     # fail on OpenAPI/type drift
make check-web       # typecheck and lint
make build-web       # production build
make serve-web       # build and serve the standalone production app
```

FastAPI returns plain dictionaries for most endpoints, so response types are maintained in `web/src/types/api.ts`; API contract checks live in `tests/test_api_contract.py`.
