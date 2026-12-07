# MyTake

[![check](https://github.com/alvar3o-uw/MyTake/actions/workflows/check.yml/badge.svg)](https://github.com/alvar3o-uw/MyTake/actions/workflows/check.yml)

A public web tracker for films, TV shows, and anime with **0.0–10.0 (0.1 step)** ratings and short takes.

**Live:** [usemytake.vercel.app](https://usemytake.vercel.app)

## Features

- **Live TMDB search:** Search films, TV shows, and anime (classified from TMDB animation + Japan metadata) from a debounced dropdown.
- **Personal library:** Log titles with a status, an optional 0.0–10.0 rating, and an optional short take (up to 500 characters); edit or delete entries anytime.
- **Full account lifecycle:** Email + password sign-up with email verification, password reset by email, and password-confirmed account deletion.

## Engineering highlights

- **Defense-in-depth data access:** Every read and write checks the session in a server-side data access layer (`lib/dal`) backed by a least-privilege Neon Postgres runtime role, separate from the direct migration role.
- **Hardened email auth:** Better Auth runs inside the app behind an explicit route allow-list. Verification and reset links carry one-time tokens in the URL fragment (`#token=…`) so tokens stay out of server logs and `Referer` headers; email confirmation requires an explicit button submit (`POST`) to defeat mail-scanner prefetching, and deferred `after()` mail sends keep replies uniform to prevent account enumeration.
- **Postgres-backed abuse controls:** Auth rate limits and per-user `/api/search` limits (30/min, `429` + `Retry-After`, fail-closed `503`) persist in Postgres, alongside a rolling 24-hour global SMTP cap serialized with a Postgres advisory lock.
- **No stored catalog copies:** The database stores only user entries and TMDB IDs. Title metadata is fetched through a server-only adapter wrapped in Next.js `'use cache: remote'` (1-day revalidate, 30-day expire) with a 2.5 s library display budget and graceful fallback when TMDB is unavailable.
- **Exact ratings & DB invariants:** Ratings are stored as integer tenths (`0`–`100`) to avoid floating-point drift, with Postgres constraints enforcing rating bounds, take length, no rating on Watchlist, and one entry per title per user.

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
check         Local/CI quality gate (gitleaks, eslint, next build, vitest)
deploy        Migration-gated staged production deploy script for Vercel
```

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

Apply migrations and start the dev server:

```sh
npm run db:migrate
npm run dev
```

Open `http://127.0.0.1:3000`.

## Checks & deployment

- `./check` — runs the Gitleaks secret scan, ESLint, Next.js production build, and Vitest suite (against in-process PGlite), printing one `PASS` or `FAIL` line per gate.
- `./deploy` — validates a clean commit, applies Drizzle migrations to production, deploys a staged Vercel production build, and promotes it once verified.

## Next

Library filtering, sorting, and paging; season and arc ratings; and a mobile app after web v1.

## Attribution & license

This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.

Licensed under the [MIT License](LICENSE).
