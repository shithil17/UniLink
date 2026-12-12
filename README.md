# UniLink

An unofficial, student-run companion PWA for NSU students, whatever their program. It brings course planning, CGPA tracking, class routines, resource sharing, faculty research profiles, rides, lost and found, and a marketplace into one installable app.

## Features

- **Course map**: curriculum with prerequisite checks
- **CGPA & attempts**: graded attempts, retakes and credits
- **Class routine**: weekly schedule with overlap checks
- **Resource sharing**: course notes and links
- **Faculty profiles**: research data from OpenAlex and ORCID, plus an AI supervisor finder
- **Rides, lost and found, marketplace**: community posts that expire on their own
- **Notification inbox** and **moderation**: reports, review queue, audit log

## Tech stack

| Layer     | Tools                                                               |
| --------- | ------------------------------------------------------------------- |
| Toolchain | [Vite+](https://viteplus.dev) (`vp`), pnpm, TypeScript              |
| Client    | React, Tailwind CSS v4, shadcn/ui, TanStack Router + Query          |
| Forms     | React Hook Form + Zod                                               |
| PWA       | `vite-plugin-pwa` (app shell only, data is always fetched live)     |
| API       | Hono on Cloudflare Workers                                          |
| Database  | Cloudflare D1 (SQLite) + Drizzle ORM                                |
| Auth      | Own sessions table, HttpOnly cookie, WebCrypto PBKDF2               |
| AI        | Workers AI (Clef) for screening, DeepSeek for the supervisor finder |
| Jobs      | Cloudflare Cron Triggers                                            |
| CI/CD     | GitHub Actions + Wrangler                                           |

## Architecture

One Cloudflare Worker serves both the API (`/api/*`) and the built PWA through Static Assets, so everything lives on one origin with no CORS. Each environment (local, staging, production) has its own D1 database.

```mermaid
flowchart LR
  subgraph Device
    UI[React PWA]
    SW[Service worker<br/>app shell cache]
  end

  subgraph Worker[Cloudflare Worker]
    Assets[Static Assets]
    API[Hono /api]
    Cron[scheduled]
  end

  UI --> SW
  SW -- "/*" --> Assets
  UI -- "/api/*" --> API
  API --> D1[(D1)]
  Cron --> D1
  API --> AI[Workers AI]
  API --> Ext[OpenAlex · ORCID<br/>Crossref · DeepSeek]
```

Inside the server, a request flows through fixed layers:

```mermaid
flowchart LR
  R[Request] --> M[Middleware<br/>session · role · rate limit]
  M --> V[Zod validator]
  V --> H[Feature route]
  H --> Repo[repos/]
  H --> Ad[adapters/]
  Repo --> D1[(D1)]
  Ad --> Ext[External services]
```

- **Shared schemas** (`src/shared/schemas/`) are used by both client forms and Hono validators, so each shape is defined once.
- **Repositories** (`src/server/repos/`) hold all SQL. Route handlers never build queries.
- **Adapters** (`src/server/adapters/`) wrap every external service behind an interface with a fake, so tests never hit the network.
- **Limits** (caps, cooldowns, expiries, thresholds) all live in `src/server/limits.ts`.

### Layout

```
src/
├── shared/    # Zod schemas and helpers used by client and server
├── server/    # Hono app: features/, middleware/, repos/, db/, limits.ts
└── client/    # React app: routes/, components/, lib/
drizzle/       # generated SQL migrations
scripts/       # seed and admin scripts
docs/          # API contracts
```

### Delivery

```mermaid
flowchart LR
  PR[Pull request] --> CI[vp check · test · build]
  CI -- merge to main --> Stg[Migrate + deploy staging]
  CI -- "v* tag" --> Prod[Deploy production]
```

## Getting started

### Run the app locally

```bash
vp install
cp .dev.vars.example .dev.vars
vp run db:migrate:local
vp run seed
vp dev
```

`vp run seed` loads the local curriculum, faculty directory, and two demo student accounts. Without it, the app can start but course-related screens have little or no data, which can make a signed-in home screen look empty. The local demo accounts are `dev_cse` and `dev_bba`; both use the password `unilink-dev-2026`. These credentials are only for your local database. On Windows, the current seed script may fail to launch Wrangler because it invokes the POSIX command shim directly; the migration and dev server commands are separate from this issue.

`vp dev` starts the app and Worker for development with hot reload. Open the local URL printed in the terminal. A signed-out visitor should see the login screen; sign in with a demo account or create a local account.

### Preview and install the PWA

The development server is for editing and does not enable this project's service worker. To check the production-built PWA locally, build and preview it:

```bash
vp build
vp preview
```

Open the preview URL printed by the command. Use your browser's **Install app** action (or its equivalent) to install UniLink. The preview serves the built app through the local Cloudflare Worker runtime, so its API uses local bindings and local D1; it does not deploy to Cloudflare.

Run `vp check && vp test && vp build` before opening a pull request. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full setup, commands and git workflow, and [docs/api-contracts.md](docs/api-contracts.md) for the API.
