# Project Chat and Knowledge Hub

Api-Agent keeps project conversations and approved product knowledge in PostgreSQL. LLM requests use the shared provider order configured by `LLM_PROVIDER_ORDER` (Anthropic first by default, skipped when `ANTHROPIC_API_KEY` is unset), rather than provider-owned conversation threads. The backend stores the transcript, summarizes older turns, and assembles bounded context for each chat request. A chat message is only a conversation turn. It does not run knowledge extraction or change saved Hub pages.

## User workflow

1. Select a project and open **Project Chat**. Start or reopen a conversation and discuss product behavior, workflows, integrations, and open questions. Ask the assistant to summarize the current understanding or clarify uncertainties as part of the discussion.
2. Open **Knowledge Hub** to create or select pages. The project-wide page stores shared rules. Feature pages hold product capabilities and journeys. Microservice pages hold reusable service behavior and integration details.
3. Link each feature to its microservices. A feature can link to several microservices, and one microservice can be reused by several features.
4. Return to the conversation, select one or more destination pages, and choose **Prepare knowledge update**. The model is asked for a complete consolidated page that carries forward every still-valid detail, incorporates answered questions into the relevant sections, and keeps only unresolved items under **Open questions**. It receives the current page plus bounded conversation context.
5. Review and edit every draft. Preparation is submitted as a persisted background job, so the API returns a job ID immediately and the browser polls a short status endpoint every 30 seconds while the model works. If the browser session expires, sign in and resume polling the same job rather than submitting duplicate work. A **Draft ready** activity means the proposal, prompt, and raw response were recorded; it is not a saved Hub version. Added and removed lines appear in a GitHub-style diff; use the **Edit** and **Preview** tabs to update the Markdown and inspect its rendered form. If a draft appears materially shorter or omits multiple existing sections, the backend retains the exact saved page and adds the model response under **Latest discussion update**. The review UI flags this fallback so you can remove duplication or edit superseded information before saving. If a page is too large for the model context, the full saved content is still retained, with a warning to review changes to details omitted from the model prompt. Confirmed rules may be saved while uncertainties remain in a clearly labeled **Open questions** section. Select which drafted pages to include, then save them together as new immutable versions. Drafting alone does not change the Hub. The current page preview and proposed changes use separate scroll areas.
6. Inspect each page's version history to read prior contents and compare each version with the preceding version. Restoring old content creates a new version; earlier versions remain unchanged.
7. In Test Cases, select only the Hub pages relevant to that generation. The project-wide page is optional; selecting a feature automatically adds its linked microservice pages. Enter **Business requirements for this generation** for action-specific guidance. That field is saved with the generation and cases but never updates Hub pages.
8. Use **Refresh roll-up** on the project-wide page when a consolidated view is useful. The app drafts a complete page from current feature/service versions, feature-to-service links, and a compact inventory of saved collections and endpoints (name, method, URL). Review and edit the proposal, then save it as a new immutable project-page version. Changes to any of those inputs mark the roll-up stale; refresh never runs or saves automatically.

## Data and provenance

| Information | Durable storage and behavior |
| --- | --- |
| Chat threads and ordered messages | `project_chat_threads` and `project_chat_messages`; full transcripts and rolling summaries remain in PostgreSQL. |
| Hub pages | Existing `project_brief_scopes` rows represent project, feature, and microservice pages. Legacy scopes remain preserved but are hidden from current Hub selection. |
| Page history | `project_brief_versions` stores immutable version content, version number, current marker, source thread, timestamp, and (for roll-ups) the source snapshot used. A multi-page save appends every selected version in one database transaction. |
| Feature/service relationships | `knowledge_hub_feature_services` stores project-scoped many-to-many links between feature and microservice pages. |
| Old extraction history | `project_knowledge_submissions`, `project_knowledge_facts`, `project_knowledge_questions`, and `project_knowledge_events` remain available. Existing extraction events are history; chat turns no longer create new submissions or extraction events. |
| Generation provenance | Generation Activity and generated case payloads retain the exact version IDs, numbers, names, and content used, alongside run-specific requirements, selected endpoints, prompt, and LLM response. |

The app does not use the full chat transcript as durable generation context. Chat uses relevant Hub page snapshots, saved endpoint matches, a rolling summary, recent turns, and the new message within its context budget. A knowledge update draft uses the selected thread's saved transcript and summary, the current destination page, and the configured drafting budget. Generation uses only selected Hub pages; a selected feature expands to its linked microservice pages. The project-wide roll-up is optional and does not substitute for selecting feature context. Open questions are text in selected pages and are presented to the model as unresolved context. Generated scenarios are independent by default: distinct boundary values and expected outcomes are separate cases, while flows are reserved for real dependencies or user journeys. Cases store technique tags such as BVA separately from requirement references such as HD-7 or generated REQ labels. A coverage summary maps requirement status and gaps to cases, and marks branch/statement coverage unsupported unless source logic was provided; it is retained with Generation Activity, revisions, and refinements.

### Project-wide knowledge roll-up

The project page is a user-reviewed consolidated view, not an implicit prompt prefix. A missing project page is repaired as an empty scope and does not receive fabricated content. **Refresh roll-up** drafts a full Markdown page from the current project-page content, every current feature and microservice page, feature-service links, and the saved collection/endpoint inventory. Endpoint inventory is deliberately compact: collection name plus endpoint name, method, and URL. The model must preserve precise facts and expose conflicts as open questions. The user reviews the draft and saves it explicitly.

Each saved roll-up version records a source snapshot containing feature/service version IDs, relationship links, and the API inventory. The project page is marked **Needs refresh** whenever the current source snapshot differs from the snapshot stored with its current version. New/edited pages, changed feature-service links, and collection/endpoint changes therefore make it stale. No background model request changes the page. Refresh preparation is a persisted job and its prompt, raw response, and captured snapshot are recorded in Knowledge activity. A source change made while a draft is being reviewed does not rewrite that draft; the saved version keeps the snapshot it was drafted from and will be marked stale on the next page load.

Project test generation is submitted as a PostgreSQL-backed job before model processing starts. The UI polls a short project-scoped status endpoint and receives the normal generation response when complete. This avoids keeping the browser and proxy request open while an LLM responds. Single mode submits the full selected endpoint set as one action.

## Migration and compatibility

Startup performs an additive, idempotent migration. Existing project, feature, and microservice brief versions remain in their original version history and become the corresponding Hub pages. Existing per-thread legacy briefs are retained and their current content is copied into the project-wide page with a source label. Active approved or assumed facts are appended to a new current page version with their fact ID and source submission ID. The original fact rows, submissions, and extraction events are not deleted or rewritten. Unapproved proposals and legacy mutable entries are not copied into active Hub context.

Old brief API routes remain for compatibility with existing stored activity and clients. The current interface uses Knowledge Hub routes and no longer offers a separate brief editor or automatic per-message extraction. **Activity Logs → Knowledge Extraction** combines historical extraction events with Hub page creation, feature-service link changes, draft successes/failures, page saves, and restores. Draft details retain the exact prompt, raw response, provider/model, source thread, and destination page. Save/restore details retain the version and content. The table loads paged summaries and fetches prompt/response bodies only when a user opens a record. Normal chat turns do not create extraction events.

## API surface

- `GET /api/v1/projects/{project_id}/knowledge-hub/pages` lists current project, feature, and microservice pages and feature links.
- `POST /api/v1/projects/{project_id}/knowledge-hub/pages` creates a feature or microservice page; the project page is created during initialization.
- `PUT /api/v1/projects/{project_id}/knowledge-hub/features/{feature_id}/microservices` replaces a feature's linked microservice IDs. All pages must belong to the same project and have the expected page type.
- `GET /api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/versions` returns page history.
- `POST /api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/compare` accepts `from_version_id` and `to_version_id` and returns Markdown section diffs.
- `POST /api/v1/projects/{project_id}/knowledge-hub/pages/{scope_id}/versions/{version_id}/restore` appends a new version using the selected historical content.
- `POST /api/v1/projects/{project_id}/chat/threads/{thread_id}/knowledge-draft-jobs` accepts `scope_ids`, persists a job, and returns its ID immediately. The worker records a `hub_draft_prepared` activity with prompt and raw model response when preparation succeeds; this does not save a Hub page version.
- `GET /api/v1/projects/{project_id}/knowledge-draft-jobs/{job_id}` returns the project-scoped job status and, on success, its draft content and section diffs. The frontend polls this short request every 30 seconds while preparation runs and can resume after authentication recovery.
- `POST /api/v1/projects/{project_id}/knowledge-hub/updates` accepts optional `source_thread_id` and reviewed `{scope_id, content, source_snapshot}` page entries; it appends all versions atomically.
- `POST /api/v1/projects/{project_id}/knowledge-hub/project-rollup-jobs` starts a persisted roll-up draft job; `GET /api/v1/projects/{project_id}/knowledge-hub/project-rollup-jobs/{job_id}` returns its status and reviewed-draft payload.
- `GET /api/v1/projects/{project_id}/knowledge/activity?limit=25&offset=0` returns paged summaries for historical extraction and Knowledge Hub events without prompt/response bodies.
- `GET /api/v1/projects/{project_id}/knowledge/activity/{event_id}` returns a project-scoped full event, including saved prompts/responses and the source submission for legacy extraction events.

All operations validate project ownership. Chat messages continue to use `POST /api/v1/projects/{project_id}/chat/threads/{thread_id}/messages`; this route stores the exchange and returns without extracting facts.

## Process diagram

```mermaid
flowchart TD
    U[User discusses and clarifies] --> UI[Project Chat]
    UI --> API[FastAPI chat endpoint]
    API --> DB[(PostgreSQL transcript and summaries)]
    API --> CTX[Bounded context assembly: Hub pages, matching endpoints, recent turns]
    CTX --> OR[Configured LLM provider]
    OR --> API
    API --> DB
    U -->|Prepare knowledge update| HUBUI[Knowledge Hub review]
    HUBUI --> DRAFT[Draft selected page versions and section diffs]
    DRAFT --> OR
    OR --> DRAFT
    DRAFT -->|User edits and confirms| SAVE[Atomic multi-page save]
    SAVE --> DB
    DB --> GEN[Test generation selects Hub pages explicitly]
    GEN --> LINK[Resolve linked microservice pages]
    LINK --> GCTX[Selected page versions + run requirements]
    GCTX --> OR
    OR --> GEN
    GEN --> ACT[(Generation Activity and case provenance)]
    SRC[Current feature/service versions, links, API inventory] -->|Refresh roll-up| ROLL[Project roll-up draft job]
    ROLL --> REVIEW[Review draft and source snapshot]
    REVIEW -->|Explicit save| DB
```

## Tradeoffs and limits

- Storing full chat and immutable page versions improves continuity and auditability, while adding PostgreSQL storage and migration complexity.
- Page retrieval reduces unrelated prompt content, but a page can be omitted from chat context if its wording does not match the request. Users choose feature pages explicitly for generation, and linked services are included automatically.
- Configurable provider fallback improves availability, but model behavior and context limits differ by provider. Requests send selected project content to the external provider that answers.
- A model draft is a proposal, not a verified source of truth. The user reviews and saves every page update; unclear facts stay in **Open questions** instead of being silently decided.
- Historical extraction logs can show prompt/response metadata only when those snapshots were recorded. Hub draft logs retain prompt and model response; Hub save and restore logs retain page version content. Normal chat does not create extraction attempts.

## Local database reset

`make docker-db-reset` deletes the current local Docker Compose project's PostgreSQL volume after the user types `RESET`, then starts the stack so backend initialization creates the schema and built-in Default Project. This is a destructive local development command; it does not target an arbitrary `DATABASE_URL`. `make docker-down` stops local services without deleting database data. To use Neon from Docker without starting local PostgreSQL, set `DATABASE_URL_DOCKER` and run `make docker-up-remote-db`; stop those containers with `make docker-down-remote-db`. That separate stack never includes or resets a database service.

For Neon, the backend's optional psycopg pool can retire idle client connections. Set `DATABASE_POOLING=true`, `DATABASE_POOL_MIN_SIZE=0`, and `DATABASE_POOL_MAX_IDLE_SECONDS=60` in `.env` (the timeout is configurable in seconds), then recreate the backend container. A minimum size above zero intentionally keeps that many connections open. Neon controls compute suspension; the app timeout only closes its own idle pool connections and cannot suspend compute while other clients or active work remain.
