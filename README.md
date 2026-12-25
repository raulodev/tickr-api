# Tickr API

Tickr is a NestJS REST API for managing users, organizations, projects, issues,
comments, agile boards, sprints, and project metrics. It uses PostgreSQL through
Prisma and supports GitHub OAuth verification, JWT access tokens, rotating
refresh sessions, role-based authorization, tenant isolation, and localized
validation messages.

Interactive API documentation is served by Swagger at `/api`.

## Technology

- Node.js 24
- NestJS 12
- TypeScript
- Prisma 7
- PostgreSQL
- pnpm
- Vitest
- Swagger/OpenAPI

## Requirements

- Node.js 24
- pnpm 12
- PostgreSQL 14 or newer

## Quick start

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Create the environment file:

   ```bash
   cp .env.example .env
   ```

3. Configure at least `DATABASE_URL` and `JWT_SECRET`:

   ```dotenv
   DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/tickr?schema=public"
   JWT_SECRET="replace-with-a-long-random-secret"
   JWT_EXPIRES_IN="15m"
   APP_URL="http://localhost:3000"
   CORS_ORIGINS="http://localhost:5173"
   ```

4. Generate the Prisma client and apply migrations:

   ```bash
   pnpm exec prisma generate --config prisma7.config.ts
   pnpm exec prisma migrate dev --config prisma7.config.ts
   ```

5. Start the API:

   ```bash
   pnpm start:dev
   ```

The API listens on port `3000` by default. Set `PORT` to use another port.
Open `http://localhost:3000/api` for the Swagger UI.

## Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | - | PostgreSQL connection string used by Prisma. |
| `JWT_SECRET` | Yes | - | Secret used to sign and verify JWT access tokens. |
| `JWT_EXPIRES_IN` | No | `15m` | Access-token lifetime, for example `15m`, `1h`, or `7d`. |
| `APP_URL` | No | `http://localhost:3000` | Public base URL of the application. |
| `MCP_RESOURCE` | No | `http://localhost:${PORT}/mcp` | Public URL of the MCP endpoint and audience of its tokens. |
| `MCP_AUTHORIZATION_SERVERS` | No | Origin of `MCP_RESOURCE` | Comma-separated issuer URLs announced in the MCP protected resource metadata. |
| `OAUTH_ISSUER` | No | Origin of `MCP_RESOURCE` | Issuer URL of the OAuth 2.1 authorization server. |
| `OAUTH_CONSENT_URL` | No | `${APP_URL}/oauth/consent` | Public page where users sign in and approve an MCP client. |
| `OAUTH_ACCESS_TOKEN_TTL_SECONDS` | No | `3600` | Lifetime of OAuth access tokens in seconds. |
| `OAUTH_REFRESH_TOKEN_TTL_DAYS` | No | `30` | Lifetime of OAuth refresh tokens in days. |
| `PORT` | No | `3000` | HTTP port used by the application. |
| `CORS_ORIGINS` | No | Empty | Comma-separated exact browser origins allowed by CORS. |
| `THROTTLE_LIMIT` | No | `100` | Maximum requests in the global throttle window. |
| `THROTTLE_TTL_MS` | No | `60000` | Global throttle window in milliseconds. |
| `THROTTLE_DISABLED` | No | `false` | Set to `true` only to disable rate limiting. |
| `TRUST_PROXY` | No | Disabled | Express proxy hop count; set only behind a trusted reverse proxy. |
| `DATABASE_URL_TEST` | For E2E tests | Local test database | Disposable PostgreSQL database used by the E2E suite. |

Do not commit `.env` or real database credentials. CORS remains disabled when
`CORS_ORIGINS` is empty.

## Features

- GitHub sign-in that verifies the supplied email against the verified emails
  returned by GitHub.
- JWT access tokens, rotating refresh tokens, session logout, organization
  switching, and account anonymization/deletion.
- Multi-tenant organizations with administrator and member roles.
- Project-level access: administrators see every project, while members only
  access the projects assigned to them.
- Tenant-scoped projects and sequential issue numbers in the form `KEY-N`.
- Issues with status, priority, labels, reporter, assignee, rich text/HTML
  descriptions, and paginated history.
- Issue labels: `BUG`, `FEATURE`, `DOCUMENTATION`, `ENHANCEMENT`, `QUESTION`,
  `DESIGN`, `PERFORMANCE`, `SECURITY`, and `CHORE`.
- Issue statuses: `OPEN`, `IN_PROGRESS`, `TO_VERIFY`, and `DONE`.
- Agile boards with active/completed sprints, card positions, backlog, WIP
  counts, and carry-over of unfinished cards.
- Metrics for issue status, project workload, assignee workload, throughput,
  cycle time, stalled issues, comments, and first response.
- Issue comments with author-only editing and author or administrator deletion.
- Issue subtasks with plain-text content, a completed flag, and creation and
  update timestamps.
- English and Spanish validation messages selected by `?lang=` or
  `Accept-Language`.
- Request throttling, security headers, tenant-aware database access, liveness,
  and readiness checks.
- Model Context Protocol server at `/mcp` with the Tickr access token and the
  read-only tools `list-projects`, `list-members`, `list-open-issues`,
  `get-issue`, `get-issue-history`, `list-comments`, `list-subtasks`,
  `search-issues` and `get-metrics`; the write tools `create-issue`,
  `add-comment` and `change-issue-status` ask the user to confirm and follow
  the role and project permissions of the token. It also exposes the resource
  template `tickr://projects/{id}` and the prompt `draft-issue-reply`. MCP clients
  can also connect with OAuth 2.1: dynamic client registration or a Client ID
  Metadata Document (CIMD), PKCE, resource indicators and rotating refresh
  tokens are served at `/.well-known/oauth-authorization-server`
  and `/oauth/*` (see `docs/mcp-server-plan.md`).

## Authentication

All protected routes require:

```http
Authorization: Bearer <access-token>
```

The login endpoint accepts a GitHub OAuth token and a verified email. A
successful login creates the user and an initial organization when needed.
Refresh tokens are rotated and can be revoked; use the logout endpoints to end
the current session or all sessions.

## API overview

The Swagger UI at `/api` contains the request and response schemas. Main route
groups:

| Route | Description |
| --- | --- |
| `POST /api/auth/login` | Verify GitHub credentials and start a session. |
| `GET /api/auth/me` | Get the current user and active organization. |
| `POST /api/auth/switch-tenant` | Switch the access token to another organization. |
| `DELETE /api/auth/me` | Anonymize/delete the account and remove memberships. |
| `POST /api/auth/refresh` | Rotate a refresh token. |
| `POST /api/auth/logout` | Revoke a refresh token. |
| `POST /api/auth/logout-all` | Revoke all sessions for the current user. |
| `GET/POST /api/tenants` | List (pinned organization first) or create organizations. |
| `PATCH /api/tenants/current` | Rename the current organization (admin). |
| `DELETE /api/tenants/current` | Delete the current organization (admin). Returns a token for the next organization or null. |
| `PUT /api/tenants/:tenantId/pinned` | Pin or unpin an organization of the user so it appears first. |
| `/api/tenants/current/members` | List, add, remove, or change organization members. |
| `/api/tenants/current/members/:userId/projects` | Get or replace the projects assigned to a member. |
| `/api/projects` | List, inspect, create, update, or delete projects. |
| `/api/issues` | List, inspect, create, update, or delete issues. |
| `/api/issues/:id/history` | Read paginated issue history. |
| `/api/projects/:projectId/board` | Read the project board. |
| `POST /api/projects/:projectId/board/sprints` | Start a sprint and optionally carry unfinished cards over. |
| `/api/projects/:projectId/board/issues` | Add, remove, or move board cards. |
| `/api/issues/:issueId/comments` | List or create issue comments. |
| `/api/comments/:id` | Update or delete a comment. |
| `/api/issues/:issueId/subtasks` | List or create issue subtasks. |
| `/api/subtasks/:id` | Update (content or completion) or delete a subtask. |
| `GET /api/metrics/summary` | Read organization metrics, optionally filtered by project or assignee. |
| `POST /mcp` | MCP server over Streamable HTTP (Bearer access token). |
| `GET /api/health/live` | Check process liveness. |
| `GET /api/health/ready` | Check database readiness. |

Project and board operations are tenant-scoped. Project creation, updates,
deletion, project assignment, and organization member administration require
the `ADMIN` role. Organization members can create and update issues and only
access the projects assigned to them; other projects respond not found. Issue
deletion requires `ADMIN`.

## Data model

The database is centered around tenants and memberships:

- `Tenant` represents an organization.
- `Membership` connects a user to a tenant and stores `ADMIN` or `MEMBER`.
- `Project` belongs to one tenant and has a tenant-unique key.
- `ProjectMember` assigns a project to a member. Administrators do not need a
  row: they can access every project of the organization.
- `Issue` belongs to one project and has a project-local sequential number.
- `Comment` belongs to an issue and records its author.
- `Subtask` belongs to an issue and stores its text and completion state.
- `IssueEvent` stores creation and field-change history.
- `AgileBoard`, `Sprint`, and `SprintItem` represent board cards and sprints.

Prisma tenant extensions add a database scope to tenant-owned resources. API
routes and services still validate project and issue ownership explicitly.

## Commands

| Command | Description |
| --- | --- |
| `pnpm start` | Start the application once. |
| `pnpm start:dev` | Start in watch mode. |
| `pnpm start:debug` | Start in watch mode with the debugger. |
| `pnpm build` | Compile the application into `dist/`. |
| `pnpm start:prod` | Run the compiled application. |
| `pnpm format` | Format source and test TypeScript. |
| `pnpm lint` | Lint source and test TypeScript. |
| `pnpm test` | Run unit tests. |
| `pnpm test:watch` | Run unit tests in watch mode. |
| `pnpm test:cov` | Run unit tests with coverage. |
| `pnpm test:e2e` | Run end-to-end tests. |

## Tests

Unit tests use Vitest. End-to-end tests require a separate PostgreSQL database:

```dotenv
DATABASE_URL_TEST="postgresql://USER:PASSWORD@localhost:5432/tickr_test?schema=public"
```

Then run:

```bash
pnpm test:e2e
```

The E2E configuration applies migrations to `DATABASE_URL_TEST` through the test
environment setup.

## Docker

Build the production image:

```bash
docker build -t tickr .
```

Run it with the required environment variables:

```bash
docker run --rm \
  -p 3000:3000 \
  -e DATABASE_URL="postgresql://USER:PASSWORD@host.docker.internal:5432/tickr?schema=public" \
  -e JWT_SECRET="replace-with-a-long-random-secret" \
  tickr
```

The container entrypoint runs `prisma migrate deploy` before starting the API.
The database host in `DATABASE_URL` must be reachable from inside the container.

## Project structure

- `src/auth/` - login, tokens, refresh sessions, guards, and authorization.
- `src/tenant/` - organizations and tenant membership management.
- `src/project/` - project CRUD.
- `src/issue/` - issue CRUD, filtering, history, numbering, and labels.
- `src/board/` - boards, sprints, backlog, card positions, and WIP.
- `src/comment/` - issue comments.
- `src/subtask/` - issue subtasks.
- `src/metrics/` - tenant project and assignee metrics.
- `src/mcp/` - MCP server, token verifier, and tools.
- `src/health/` - liveness and database readiness endpoints.
- `src/prisma/` - Prisma setup and tenant-scoped database access.
- `src/i18n/` - English and Spanish validation messages.
- `prisma/` - Prisma schema and migrations.
- `test/` - unit, integration, security, and end-to-end tests.
