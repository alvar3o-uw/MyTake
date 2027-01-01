# MyTake

[![check](https://github.com/alvar3o-uw/MyTake/actions/workflows/check.yml/badge.svg)](https://github.com/alvar3o-uw/MyTake/actions/workflows/check.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A public web tracker for films, TV shows, and anime with **0.0–10.0 (0.1 step)** ratings and short takes.

**Live:** [usemytake.vercel.app](https://usemytake.vercel.app)

![MyTake landing page](docs/screenshots/landing.png)

![A MyTake library sorted by rating, with filters for medium, status, unrated titles, and episode progress](docs/screenshots/library.png)

![The side panel for a library title, with its status, rating, and take](docs/screenshots/side-panel.png)

![A MyTake show page with the poster, season ratings, and the episode list with stills and descriptions](docs/screenshots/show.png)

![Colour-coded episode ratings grid on a MyTake show page](docs/screenshots/show-ratings.png)

![Account stats with status counts, per-medium averages, an 11-bar rating chart, and top titles and episodes](docs/screenshots/account-stats.png)

<img src="docs/screenshots/library-phone.png" width="375" alt="The MyTake library on a phone">

## Features

- **Live TMDB search:** Search films, TV shows, and anime (classified from TMDB animation + Japan metadata) from a debounced dropdown.
- **Personal library:** Log titles with a status, an optional 0.0–10.0 rating, and an optional short take (up to 500 characters); edit or delete entries anytime.
- **Filter, sort, and page:** Filter by medium (Film, TV, Anime), status, and unrated; sort by your rating, title A–Z, or recently added; 24 titles per page with numbered pages, with every choice kept in the URL so views survive reloads and the Back button.
- **Show pages & episode tracking:** Track individual episodes with TMDB stills and expandable descriptions, bulk-tick with "Mark Season Watched" or "Tick / Untick Up to Here", rate individual seasons, and spot "New Season" hints automatically when new episodes air.
- **Episode ratings & favourites:** Rate ticked episodes on the 0.0–10.0 scale in a colour-coded season-by-episode ratings table, and highlight a favourite episode and favourite season right on your library cards.
- **Account stats:** View live status totals, per-medium counts and averages, an 11-bar rating chart, Top 5 Titles, and Top 5 Episodes behind an All / Film / TV / Anime switch.
- **Full account lifecycle:** Email + password sign-up with email verification, signed-in password change (revokes other sessions and sends a notice email), password reset by email, and password-confirmed account deletion.
- **Public demo:** "Try the Demo" on the landing page opens a private, throwaway account for 24 hours with a sample library of 67 titles and 791 rated episodes, and up to 30 adds; no email needed.

## Engineering highlights

- **Defense-in-depth data access:** Every read and write checks the session in a server-side data access layer (`lib/dal`) backed by a least-privilege Neon Postgres runtime role, separate from the direct migration role.
- **Hardened email auth & atomic password changes:** Better Auth runs inside the app behind an explicit route allow-list. Verification and reset links carry one-time tokens in the URL fragment (`#token=…`) so tokens stay out of server logs and `Referer` headers; email confirmation requires an explicit button submit (`POST`) to defeat mail-scanner prefetching, and deferred `after()` mail sends keep replies uniform to prevent account enumeration. Signed-in password changes verify the current password, update the hash, revoke all other sessions, and issue a fresh session cookie inside one per-user Postgres advisory-locked transaction. Failed session lookups are redacted before logging, and a production-mode check in `./check` proves a session token never reaches server output.
- **Postgres-backed abuse controls:** Auth rate limits (including 5/min on password changes) and per-user `/api/search` limits (30/min, `429` + `Retry-After`, fail-closed `503`) persist in Postgres, alongside a rolling 24-hour global SMTP cap serialized with a Postgres advisory lock.
- **Shared title metadata & episode progress in Postgres:** The library filters, sorts, and pages in SQL over a shared display copy of each TMDB title (one row per title, not per user), and library cards read episode progress and favourites via lateral joins with zero TMDB calls. Missing title copies fill on read within a 2.5 s budget and the rest after the response (`after()`), with `FOR UPDATE SKIP LOCKED` claims and expiring leases. Account stats aggregate live in Postgres while Top 5 Episode names and stills stream in a separate `Suspense` boundary under a 2.5 s display budget. Daily Vercel crons refresh copies, update airing progress, and prune titles not refreshed for 150 days, inside TMDB's caching limits.
- **Exact ratings & DB invariants:** Title, season, and episode ratings are stored as integer tenths (`0`–`100`) to avoid floating-point drift, with Postgres constraints enforcing rating bounds, take length, no rating or take on Watchlist, and one entry per title per user, plus `progress_revision` checks for stale-confirm protection on bulk resets.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, shadcn/ui (Base UI) |
| Backend & Auth | Next.js Route Handlers & Server Actions, Better Auth, Nodemailer (Gmail SMTP) |
| Database | Neon PostgreSQL, Drizzle ORM |
| Testing & QA | Vitest, PGlite (in-process Postgres), Playwright, `@axe-core/playwright`, ESLint, Gitleaks |
| Hosting | Vercel |

## Project structure

```text
app/          Next.js App Router pages, server actions, and API routes
components/   Shared UI primitives (shadcn/ui on Base UI)
lib/          DAL, Better Auth config, Drizzle schema/DB, TMDB adapter, mail & rate limits
drizzle/      Versioned PostgreSQL migrations
tests/        Vitest unit, integration (PGlite), and screen-component tests
check         Local/CI quality gate (gitleaks, eslint, next build, session-log probe, vitest)
deploy        Migration-gated staged production deploy script for Vercel
tools/        Maintenance and local verification scripts
```

Use `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --conditions=react-server tools/reconcile-progress.ts --host <database-host> --preview <new-file-outside-repo>` with `DATABASE_URL` and `TMDB_READ_ACCESS_TOKEN` in the environment. After reviewing the preview, replace `--preview <file>` with `--apply <file> --only <comma-separated-entry-ids>`.

## Run locally

Requires **Node.js 24.x**.

```sh
npm ci
cp .env.example .env
```

Fill in `.env`:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL connection string for the app |
| `DATABASE_URL_UNPOOLED` | Optional direct Neon URL for Drizzle migrations |
| `TMDB_READ_ACCESS_TOKEN` | TMDB v4 Read Access Token (server-only) |
| `BETTER_AUTH_SECRET` | Random secret used by Better Auth to sign sessions |
| `BETTER_AUTH_URL` | App origin (e.g., `http://127.0.0.1:3000`) |
| `GMAIL_USER` | Gmail address for verification and password-reset emails |
| `GMAIL_APP_PASSWORD` | Google App Password for SMTP delivery |
| `CRON_SECRET` | Random secret Vercel Cron sends to `/api/cron/titles` and `/api/cron/progress` (production) |
| `SELF_TEST_EMAIL` | Email of the verified nightly test account with a watched title |
| `SELF_TEST_PASSWORD` | Password for the nightly test account |
| `HEALTHCHECKS_PING_KEY` | Secret Healthchecks.io ping key for nightly jobs. Leave unset to skip reports. |

Apply migrations and start the dev server:

```sh
npm run db:migrate
npm run dev
```

Open `http://127.0.0.1:3000`.

## Checks & deployment

- `./check` — runs the Gitleaks secret scan, ESLint, Next.js production build, a `next start` probe that injects a database failure and checks that no session token reaches server output, and the Vitest suite (against in-process PGlite), printing one `PASS` or `FAIL` line per gate.
- `./deploy` — validates a clean commit, applies Drizzle migrations to production, deploys a staged Vercel production build, and promotes it once verified.

### Purge TMDB data

1. Remove `TMDB_READ_ACCESS_TOKEN` and switch serving instances to the updated environment. Drain any instances and in-flight refreshes that still have the token before proceeding.
2. Send an authenticated `POST /api/cron/titles` with the existing `Authorization: Bearer <CRON_SECRET>` header. Wait for HTTP `204`, which confirms expiration of the TMDB tag in the catalog and season-summary caches.
3. Run `scripts/purge-tmdb.sql` against the intended database. It removes title copies and clears copied episode and season numbers while keeping user records and their TMDB IDs.

## How it was built

I led MyTake's product, technical and design decisions and directed AI coding agents to build it:

- **Stack and system design:** I chose the stack (one full-stack TypeScript app on Next.js, Neon Postgres with Drizzle, Better Auth running inside the app, hosted on Vercel) and the key system design choices, weighing the options and trade-offs. Examples:
  - a server-side data access layer that checks the session on every read and write
  - one shared copy of each TMDB title's details stored in Postgres, so filters and sorts stay exact and fast
  - a time budget that shows whatever is ready and finishes the rest in the background
  - request coalescing, so overlapping page loads don't fetch the same titles twice
- **Planning:** for each feature I set the goal and scope, worked on the plan with the agents in structured planning rounds, and approved it before any code was written.
- **Building:** Claude Code (Anthropic) and Codex (OpenAI), plus Antigravity (Google) for a short stretch, wrote the tests and code from those plans: Claude the screens, Codex the data and logic, test-first.
- **Quality and shipping:** an agent from the other provider challenged larger plans, each feature got a fresh review, and every change passes `./check` locally and in CI. I reviewed and merged every pull request and ran every production deploy.

## Next

Web v2 is live, with a public demo anyone can try from the landing page. From here, MyTake gets small features and fixes, such as hours watched, genres, and yearly stats. A mobile app *may* come later.

## Attribution & license

This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.

Licensed under the [MIT License](LICENSE).
