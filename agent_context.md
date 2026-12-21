# Agent Context - Api-Agent

## Project status

Api-Agent is a local API testing workspace. FastAPI and PostgreSQL provide the backend; the only frontend is the Next.js App Router application under `web/`.

## Architecture and tooling

- `app/main.py` defines the FastAPI API and workflow orchestration.
- `app/storage.py` owns PostgreSQL schema initialization, migrations, and persistence.
- `app/generator.py` handles prompts, provider selection, generation, and output validation.
- `app/contracts.py` parses API definitions and finds response-to-request dependency paths.
- `app/executor.py` runs requests, flow mappings, assertions, and execution snapshots.
- `web/` contains the Next.js, TypeScript, and Tailwind frontend. FastAPI is accessed through authenticated same-origin Next.js Route Handlers.
- `web/src/lib/` contains checked-in TypeScript API, theme, and workflow modules. The root Python `.gitignore` has a narrow exception so its generic `lib/` build-artifact rule does not hide these frontend sources from fresh clones.
- `design/tokens.py` is the canonical theme token source; `scripts/gen_tokens.py` generates `web/src/app/tokens.css`.
- `scripts/gen_types.py` generates the OpenAPI snapshot and TypeScript request-body contracts.
- Docker Compose runs PostgreSQL, FastAPI, and Next.js. There is no Python frontend runtime.

## Product behavior

### API Workspace

- The workspace has temporary request tabs (reorderable horizontally via drag-and-drop), an **Add requests** empty state when no tab is open, an upper-right playground active-environment selector and **Envs** manager, Request Name and Collection aligned on one row, Request Settings (`Direct (Browser)` / `Backend Proxy`) separated from primary actions, interactive `{{variable}}` placeholder chips with hover/focus anchored editors (defaulting edits to the active winning source where environment overrides collection), cURL parsing (including Postman `--location`, headers, JSON, `--data-urlencode`, `--form`, `--form-string`, escaped URL formatting, and repeated backslashes in line continuations). Clipboard cURL is sent from its original text so the single-line URL input cannot flatten multiline commands; typed cURL still parses after a quiet period. **Copy as cURL** (playground & endpoint menu), direct browser `fetch()` execution (with client-side `{{variable}}` interpolation, client-side assertion evaluation, and automatic backend proxy fallback on CORS blocks), saved collections with nested folders (`project > collection > folder > endpoints`) and drag-and-drop moves, saved endpoint responses, JSON/XML collapsible breakpoint inspection (**Pretty** with **Expand all / Collapse all** beside Pretty/Raw and top-right **Copy** icon) plus beautified **Raw** output, and repeatable assertions.
- Body supports JSON, text, XML, `application/x-www-form-urlencoded`, and `multipart/form-data`. Form modes use ordered, repeatable key/value rows with enabled state and variable substitution. Multipart fields can be text or files; files are selected for each playground send or saved-case run and their contents are never persisted. Browser requests use `FormData` without setting the multipart boundary manually; backend proxy and case execution pass uploads transiently. Saved requests and cases retain body mode and field definitions, and cURL/OpenAPI/Postman imports populate form fields when available.
- Pasting cURL into an open saved request replaces its editor fields and marks it dirty; the changes are persisted only after the user saves the request.
- Deleting a request, folder, or collection requires explicit confirmation. A folder deletion permanently deletes every saved request in that folder; the dialog names the folder and reports the affected request count. Deletion closes editor tabs for removed requests.
- Request send mode is in the request settings menu. Variable placeholders in request fields expose their resolved values for editing; environment values override collection defaults, and edits default to the source currently providing the value.
- Copying a request as cURL resolves enabled collection variables and then active environment overrides; unresolved `{{variable}}` placeholders remain literal. The generated command is shell-escaped before copying.
- Collections and requests are searchable and collections collapse independently. Request and collection generation eligibility is stored in browser `localStorage` per project, so checkbox changes are immediate and do not call the backend.
- When generation starts, the frontend sends selected saved endpoint IDs. The backend validates project ownership and loads the latest saved endpoint definitions in selection order. Existing database eligibility seeds a browser's initial selection; newly discovered endpoints follow their saved eligibility default.
- Import supports OpenAPI/Swagger, Postman, Markdown, TXT, PDF, DOCX, and public documentation URLs. Relative URLs require a base URL during review. New imports start excluded from generation, and collection imports are logged in Generation Activity.
- **Discover dependencies** analyzes saved imported contract groups, shows response-to-request evidence and candidate paths, and can generate flows from selected paths.

### Test Cases

- Single cases are independent by default. Distinct boundary values and expected outcomes remain separate cases. Flow cases are reserved for real request dependencies or user journeys.
- Generation supports Single, Flow, General, contract-discovered Flow, and release revisions. General cases contain manual steps and no HTTP request/assertion/mapping payload; they are grouped into named General collections.
- Newly generated cases and flows receive UUIDs and abbreviated project case numbers (e.g., `HD_TC_001` for Hybrid Dispatch); existing/manual IDs remain stable.
- Run-specific business requirements are deduplicated into the `business_requirements` table and referenced by `business_requirement_id` on test cases.
- Workspace generation, release revisions, and clarification follow-ups (`Revision`, `FollowUp`) are submitted as persisted project jobs (`test_case_generation_jobs`), then the UI polls short status requests until the saved result is ready. Single mode sends the entire selected endpoint batch in one generation action. General cases are grouped by their named General collection, and the existing Collections filter exposes each group.
- Clarification questions and requirement coverage (with gap details) are displayed in collapsible sections after generation and revision, and test case cards display `technique_tags` and `requirement_refs` badges.
- Clarification follow-ups create linked generation activities. Successful non-revision follow-ups supersede the previous active cases while retaining their records and execution history. Revision outputs remain separate revisions.
- Generation traces capture the prompt before provider calls and retain raw model output or provider error bodies plus provider-attempt details on failure. Failed actions are saved to Generation Activity and logged with project/activity IDs and status.
- Release revisions use current saved endpoints and cases, retain prior requirement context, accept new requirement changes, and let users mark selected cases **Keep unchanged**. The source-action selector loads the full paginated activity history and labels each option with its source kind, General collection or release name, currently saved case count, and local timestamp. Selecting a revision uses its exact membership; selecting a General collection action includes that action's cases plus active, unversioned manual General cases from the same collection. A new revision saves a complete snapshot with new case IDs and source links; it does not change earlier revision cases. New General cases without a source retain the selected destination collection, and clarification follow-ups carry that destination forward.
- Collections are stable product/feature groupings, not release containers. Test Cases groups **All revisions** by snapshot, shows the newest snapshot plus a separate **Unversioned** group by default, and keeps older snapshots read-only. Manual cases added after a revision remain unversioned until included in a later revision. A multi-collection General baseline requires an explicit destination for newly generated General cases.
- Execution stores the exact case/flow snapshot. Flaky status uses the latest ten outcomes and requires at least three with both passes and non-passes. General outcomes are recorded manually; a failed mark can include an optional failure reason.
- CSV export contains one row per case and serializes flow/manual steps in ordered JSON cells.

### Project Chat and Knowledge Hub

- Project Chat stores multiple project-scoped threads. Chat turns save messages and do not trigger extraction automatically.
- Knowledge Hub pages have project, feature, or microservice scope and immutable versions. Features may link multiple shared microservice pages.
- The project-wide page is a reviewed consolidated roll-up from current feature/service pages, their links, and a compact saved API inventory. Source changes mark it stale; **Refresh roll-up** creates a draft and never saves automatically. A missing project page is recreated empty, without fabricated knowledge.
- Users explicitly prepare a Hub update from a conversation. Every version is a consolidated page: the drafting prompt requires carrying forward settled details, and the backend retains the complete previous page if a model returns an addendum-like or materially incomplete draft. The review UI flags this fallback so users can merge updates and remove superseded details before saving. Restoring a version creates a new version.
- Hub draft preparation is submitted as a persisted background job. The API returns a job ID immediately; the UI checks its project-scoped status route every 30 seconds and can resume polling that same job after reauthentication. A **Draft ready** activity means the proposal, prompt, and raw model response were recorded; the Hub page itself changes only after the user reviews and saves it.
- Protected API calls refresh an expired access token and retry once. If Knowledge Hub draft preparation still receives 401, it stops the preparing state, preserves the selected thread/pages through sign-in, and requires the user to explicitly retry after returning to the draft dialog.
- Hub context is opt-in for generation. Explicitly selected pages are used; selected feature pages automatically include linked microservices. The project-wide roll-up is optional. Run-specific Business requirements remain distinct and do not modify Hub content.
- Saved roll-up versions retain the source snapshot of feature/service version IDs, feature-service links, and collection/endpoint inventory used to draft them. Generation activity and cases retain the exact selected Hub versions.
- Generation does not fail when an older or partially migrated project lacks its project overview page; it proceeds with run-specific requirements and any available selected Hub context. A genuinely missing project remains a 404.
- Activity records retain the Hub version snapshots, requirements, prompt, response, provider/model metadata, and source links used by generation.

### Activity Logs

- Activity Logs has Generation and Knowledge activity streams with pagination and a detail view.
- Details separate summary, evidence, LLM prompt, raw LLM response, and raw JSON. Large payloads load from project-scoped detail endpoints.

### Project QA planning and tracking

- Project-scoped workspace records cover requirements, test-case collections, Test Plans, Bug Reports, QA Release Mail drafts, and Test Runs.
- RTM coverage means one or more cases are linked to the requirement; latest execution outcomes are displayed separately and do not determine requirement coverage.
- Test Plans select cases and requirements across project collections and revisions. Runs persist ordered progress and outcomes, link to a plan when started from one, and pause for a tester's Passed/Failed decision at General cases. A run passes only when every result passes; any failure or execution error makes it failed.
- Manual Single, Flow, and General cases can be added to test-case collections; suite membership is managed separately in the **Test Suites** page. Adding a manual case to a revision creates a new revision with copied membership; earlier revisions remain unchanged.
- **Test Suites** composes ordered membership from all active saved cases or selected cases from API collections, test-case collections, General collections, exact revision snapshots, and existing suites. Source memberships are unchanged until the suite is explicitly saved.
- **Test Runs** starts one or more suites and may add a Test Plan. Suite order is preserved, plan cases follow suite cases, and duplicate case IDs run once. The backend snapshots the selected case configurations and records progress/outcomes after each HTTP case. General cases pause for a manual Passed/Failed result and resume afterward. Optional upload bytes stay in API-process memory only. Runs continue across browser navigation/reload while the API process is alive; process-restart recovery is not implemented.
- Bug Reports capture reproduction steps, expected and actual results, environment, priority, severity, status, and related cases. QA Release Mail has a separate **Release Mail** sidebar page. The generated email follows the user's greeting, scope, validated areas, known issues, clarifications, metrics, and reference-link order as editable plain text that can be copied into Gmail.
- Browser access and refresh tokens remain HttpOnly cookies. The Next.js server proxy sends only the access token as Bearer to FastAPI; it sends the refresh token only to the refresh route.

## Local development

- Use `make setup` to install backend and web dependencies. Activate the Python environment of choice before local backend commands.
- `make docker-db-up` starts PostgreSQL only; `make run-local-backend` and `make run-local-web` run the apps locally.
- Docker defaults the backend to the Compose `postgres` service. To use a remote Neon database from Docker, set `DATABASE_URL_DOCKER` to Neon's pooled URL with `sslmode=require`; local backend runs continue to use `DATABASE_URL`.
- `make docker-up-remote-db` starts a separate Compose project containing only FastAPI and Next.js, requires `DATABASE_URL_DOCKER`, and does not start Postgres. Its backend health check allows a two-minute startup grace period for app initialization and Neon wake-up; rerun the command if a failed initial attempt later leaves the backend healthy and the web container unstarted. Stop it with `make docker-down-remote-db`; stop the standard local stack before switching to avoid host-port conflicts.
- `make docker-up-build` builds and starts the full stack; `make docker-up` starts existing images.
- `make docker-db-reset` removes the local Compose database only after the user types `RESET`.
- `make check-web`, `make build-web`, `make check-types`, and `make check-tokens` cover the main frontend and generated-contract checks.

## Authentication, RBAC, and providers

- `AUTH_USERNAME`, `AUTH_PASSWORD`, and `AUTH_JWT_SECRET` bootstrap the initial `super_admin` user in PostgreSQL (`users` table with scrypt-hashed passwords). Super Admins can manage users and assign project-level ACL roles (`owner`, `editor`, `viewer` in `project_members`) from `/workspace/admin` (visible in the sidebar for `super_admin`). All authenticated users have a top-right header **User Avatar** menu (open on hover or click) with **Profile & Permissions** (`/workspace/profile`), **Change Password** (`/workspace/change-password`), and **Sign out**. Access tokens include `uid` and `role` claims and last 6 hours; opaque refresh credentials rotate and are stored hashed in PostgreSQL.
- Super Admins can also upload or paste standalone HTML pages into PostgreSQL (`static_html_pages`) with serial ordering, title, sidebar icon, and multi-project ACL association; users see and can open only the tools associated with projects they have access to.
- PostgreSQL connection pooling is configurable via `DATABASE_POOLING=true/false` (`DATABASE_POOL_MIN_SIZE`, `DATABASE_POOL_MAX_SIZE`, `DATABASE_POOL_MAX_IDLE_SECONDS`). Pooled connections are checked on checkout and stale sockets are discarded; rollback failures do not mask the original database error. Set the minimum to `0` to let psycopg close every idle connection after the max-idle timeout; the example uses 60 seconds for Neon scale-to-zero. Direct connections close after each operation when pooling is disabled. All backend and DB timestamps are stored in UTC ISO-8601 (`Z`) and rendered in local browser time in the UI.
- Next.js keeps its current access and refresh credentials in HttpOnly cookies. On any proxied API `401`, it rotates the refresh credential and retries once; a rejected refresh or second `401` clears both cookies and routes the browser to sign-in. Backend/network failures return a retryable `503` without clearing the session. Session checks and logout expire legacy cookies whose names start with Streamlit's cookie prefix; LLM provider API keys remain server-side in environment configuration.
- The workspace session gate checks identity once, shares it with the shell and protected routes, and offers Retry when the backend is unavailable. Authenticated users see a designed session-check state; invalid credentials redirect to sign-in. Restricted admin/tool pages render the branded 404 presentation while backend authorization remains enforced.
- Model calls use `LLM_PROVIDER_ORDER`, defaulting to AMD Token Lab, OpenRouter, Groq, Cohere, then Hugging Face. Providers without keys are skipped. API failures advance to the next provider; malformed generated content is returned as an application error without another provider call.
- AMD uses `AMD_API_KEY` and `AMD_MODEL`; provider/model metadata is retained in chats and activities. Ordinary frontend API requests use a 60-second timeout. Project test generation uses persisted background jobs so model latency does not hold an HTTP request open; the frontend polls for status and retrieves the saved response when complete.

## UI decisions

- UI copy should describe the control, data, or next action directly. Avoid generic release slogans, vague claims, and repeated helper text; keep the visual treatment restrained and tied to API testing work. Prefer action-specific icons over decorative sparkle motifs.
- Dark is the first-visit theme; light/dark preference and collapsed sidebar state persist across reloads.
- Keep project navigation collapsible, collection/request lists compact, and long outputs in independent scroll areas.
- Request editors use hover/focus variable popovers for URL, headers, query parameters, body, and auth values. Environment variables override collection variables. An undefined placeholder defaults to a new collection variable; successful saves update the loaded project cache immediately, so Collection Variables shows the row without a page refresh. New variables use Postman-style string storage with automatic inference for exact JSON body placeholders; URL, header, and query values remain text, while legacy explicit type metadata remains compatible. The popover uses a memory icon to save without a resolved-value panel. Header and query rows expose editable remarks, with paired delimiters, two-space Tab indentation, and Cmd/Ctrl+Enter request sending in the body editor.
- Request Auth supports `Inherit from collection`, `No auth`, Bearer, Basic, and API key. Collection parent auth is configured from the collection menu and resolved at send time with environment-over-collection variable precedence; an explicit same-named request header wins.
- Keep manual case creation collapsed behind a compact, clearly labeled action at the top of Test Cases; manage suites on their own sidebar page. Show success toasts after creating cases/suites and saving case details. Dismiss Test Cases status messages with an accessible close button. **Delete selected** and **Delete All** use confirmation modals with Delete and Cancel actions and show case, revision, and collection impacts with names. Delete selected also reports the current selection count; historical revision cases remain read-only.
- The Home workspace overview links to every core module; maintain its cards, desktop sidebar, and mobile navigation from `web/src/lib/navigation.ts` so they stay aligned.
- The sidebar **Project flow** information action explains each workspace page and the usual request-to-generation-to-review workflow; keep it usable in both expanded and collapsed navigation modes.
- Success and error notices use a shared top-right toast with a three-second lifetime; hovering, focusing, or pressing pauses its timer, and users can dismiss it directly. Knowledge Hub page editing and rendered Markdown preview share one tabbed panel.
- Long generation, revision, chat, Hub-draft, and import tasks use dismissible progress dialogs with a reopenable status chip on the current page. Initial data loads use shimmer skeletons; task progress does not claim to survive navigation.
- Data-backed workspace pages use immediate, page-shaped shimmer skeletons for initial project and page-data loading. Keep skeletons visible until required slices arrive; show empty states only after loading completes, and preserve explicit error states. Static forms without an initial data request do not need loading skeletons.
- When switching Project Chat threads, replace the previous transcript with a conversation-shaped shimmer skeleton until the newly selected thread response arrives; do not flash the old thread's messages under the new selection.
- On a full page refresh, show the Project Chat thread rail and conversation skeletons from the first render while project and thread data load. Keep the empty composer one line tall; let it grow with content up to six lines, then scroll internally.
- In long Project Chat transcripts, show a floating **Go to latest message** arrow when the reader scrolls away from the bottom. Clicking it smoothly returns to the newest conversation message.
- Profile and admin access management use responsive tables with compact account and role summaries.
- Keep run-specific inputs distinct from durable project knowledge. Do not save knowledge without explicit review and user action.
- Use concise tables and drill-down activity detail rather than putting full prompts and responses in list rows.
- Project data reads are split into a lightweight `/projects/{project_id}/summary` plus independent collections, endpoints, environments, test cases, revisions, suites, and execution routes. The Next.js context publishes the API Workspace slices first and does not request test-case/revision/suite payloads on API Workspace; those slices load only on quality-management pages, which show a loading skeleton until the test-case slice arrives. It never requests the full aggregate project payload or all executions during initialization. Keep the legacy aggregate route only for compatibility.
