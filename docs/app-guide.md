# MyTake App Guide (for AI verification)

Lightweight reference for running MyTake locally with zero secrets, exploring the app like a real user, and recording short proof clips for visible screen changes. Treat this as a boot, gotchas, and clip reference — **not** a rigid feature-by-feature clicking checklist; keep exploratory clicking free.

## 1. Start the offline test server

Never test against production or real user data. Use the built-in offline server (`tools/test-app.mjs`), which runs `next start` against an in-memory PGlite database and a local fake TMDB catalogue (`tools/test-catalogue.mjs`).

```bash
# Requires Node 24.x; no .env file is needed
npm ci
npm run build
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tools/test-app.mjs --port 3310 --control-port 3311
```

Wait for `Ready http://127.0.0.1:3310 control http://127.0.0.1:3311`.

### Create a test account or demo

- **Regular user:**
  ```bash
  curl -sS -X POST http://127.0.0.1:3311/accounts \
    -H 'Content-Type: application/json' \
    -d '{"entries":[{"mediaType":"tv","tmdbId":980003,"status":"watching"}]}'
  ```
  Returns `{ email, password, cookie }`. Either sign in at `/sign-in` with `email`/`password`, or set the `better-auth.session_token` cookie directly.
- **Demo user:**
  ```bash
  curl -sS -X POST http://127.0.0.1:3311/demos -H 'Content-Type: application/json' -d '{}'
  ```
  Returns `{ cookie }` with a pre-seeded demo library.
- **Signed up, email not confirmed yet:**
  ```bash
  curl -sS -X POST http://127.0.0.1:3311/unconfirmed-accounts -H 'Content-Type: application/json' -d '{}'
  ```
  Returns `{ email, password, link }`; open `link` on the app's origin to confirm.
- **Check for hidden server errors at the end of a run:**
  ```bash
  curl -sS http://127.0.0.1:3311/problems
  ```
  Both `unexpectedHosts` and `relayErrors` must be empty (`[]`).

### Offline catalogue titles

| Title | Medium | `mediaType` | `tmdbId` | Seasons / Episodes |
|---|---|---|---|---|
| Cobalt Ferry | Film | `movie` | `980001` | — |
| A Pocket of Thunder | Film | `movie` | `980002` | — |
| Lantern Bureau | TV | `tv` | `980003` | 2 seasons, 3 eps each |
| Paper Comet Club | Anime | `tv` | `980004` | 1 season, 4 eps |

## 2. How to explore and key gotchas

- Find controls by role and visible label, not CSS classes; wait for visible state changes rather than fixed sleeps.
- For visible screen changes, check both desktop (`1440x900`) and phone (`375x812`) viewports.
- **Cross-screen flows (Back before reload):** when a change touches shared data or navigation between screens, test **Screen A -> Screen B (change data) -> browser Back to Screen A (without reloading Screen B first, so Next.js's client router cache is tested) -> interact/save -> Reload**. Reloading Screen B first wipes client-cached state and can hide stale-state bugs.
- **Status confirm delay (400 ms):** `Move to Watchlist` and `Mark Watched` confirmation buttons ignore clicks for the first 400 ms after opening; retry if the first click is ignored.
- **Hold to Delete:** a quick click does nothing; hold the pointer down for ~1 second (keyboard activation asks `Yes, Delete`).
- **Offline catalogue limit:** only 4 titles exist offline, so pagination (>24 items) is not exercised on `tools/test-app.mjs`.

## 3. Recording short proof clips (visible screen PRs)

For PRs that change a visible screen, record a short `.webm` clip (about 5–20 seconds) while clicking through the changed flow on `tools/test-app.mjs` so the reviewer can see it work.

- Save clips **outside the git repo** in a dedicated temp or job folder (never committed to git).
- Start recording **after signing in** so no credentials appear in the video.
- Use `agent-browser`'s `find label` / `find role` commands (and `scroll down` before ticking off-screen checkboxes).
- Before sharing, verify the `.webm` file is non-empty, plays cleanly, and shows no credentials or real user data.
- Example with `agent-browser`:
  ```bash
  SESSION="proof-$(openssl rand -hex 4)"
  CLIP="${CLIP_DIR:-${TMPDIR:-/tmp}}/${SESSION}.webm"
  agent-browser --session "$SESSION" set viewport 1440 900
  # Sign in or set the session cookie from POST /accounts first, then:
  agent-browser --session "$SESSION" open http://127.0.0.1:3310/library
  agent-browser --session "$SESSION" record start "$CLIP"
  # Click through the changed flow and reload to prove persistence
  agent-browser --session "$SESSION" record stop
  agent-browser --session "$SESSION" close
  ```

## 4. Keeping this guide current

Update this guide only when offline boot/login steps, test fixtures, key gotchas, or clip commands change — never add a rigid per-screen feature checklist. Keep this file under 8 KB (move superseded details out via git history).
