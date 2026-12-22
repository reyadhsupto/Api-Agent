# Api-Agent Web

The only frontend for Api-Agent. It uses Next.js App Router, TypeScript, and Tailwind CSS, and communicates with the FastAPI backend through authenticated same-origin Route Handlers.

## Run locally

From the repository root, start PostgreSQL and the backend, then start the web app:

```bash
make docker-db-up
make run-local-backend
make run-local-web
```

Open [http://localhost:3000](http://localhost:3000). The API proxy uses `BACKEND_URL`, defaulting to `http://localhost:8000`.

## Docker

```bash
make docker-up-build
```

Compose starts PostgreSQL, FastAPI, and this Next.js app. Use `make docker-up` to start existing images and `make docker-down` to stop the stack.

## Workspace routes

- `/` and `/workspace` - workspace home
- `/workspace/api` - request composer, collections, imports, and dependency discovery
- `/workspace/test-cases` - generation, revisions, saved cases, and execution
- `/workspace/test-suites` - ordered, reusable sets of saved cases
- `/workspace/test-plans` - planned scope from requirements and cases
- `/workspace/runs` - start suites or plans and see every run's progress and results
- `/workspace/runs/[runId]` - one run: metrics, every case with its result, tester verdicts (Pass, Fail, Blocked, Skip), bugs logged from the run, and activity
- `/workspace/bugs` - bug reports linked to cases
- `/workspace/rtm` - requirements traceability matrix
- `/workspace/release-signoff` - Release Sign-off: UAT report, sign-off mail, and release mail drafts (`/workspace/release-mail` redirects here)
- `/workspace/chat` - project conversations and Knowledge Hub
- `/workspace/activity` - generation and Knowledge activity logs
- `/workspace/admin` - users, project roles, and sidebar tools (`super_admin` only)
- `/workspace/profile` and `/workspace/change-password` - account pages
- `/workspace/tools/[slug]` - standalone HTML tools associated with the project
- `/login` - sign in

## Commands

From `web/`, `npm run dev`, `npm run build`, `npm run start`, and `npm run lint` provide the standard Next.js workflows. From the repository root, `make check-web` typechecks and lints, while `make build-web` creates the production build.

## Styling

Colours for all four themes (Light, Dark, Paper, Midnight), the `aa-scene` backdrop, radii, and the type scale come from `design/tokens.py`; run `make gen-tokens` from the repository root after changing it. Use the shared primitives in `src/components/ui/primitives.tsx` and the scale classes (`text-micro` to `text-display`) rather than literal colours or pixel sizes.
