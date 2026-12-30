# MyTake App Guide (for AI verification)

Use this guide to run MyTake locally with zero secrets, click through the app like a real user, verify changes, and record short proof clips for screen changes.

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

## 2. How to click like a user

- Find controls by role and visible label, not CSS classes.
- Wait for visible state changes (dialogs closing, text updating, network responses finishing) rather than fixed sleeps.
- After any save or delete, **reload the page** and confirm the new state persisted — **except** during cross-screen browser Back journeys (Section 4), where you press Back *before* reloading so client-cached state is tested.
- For screen changes, check both desktop (`1440x900`) and phone (`375x812`) viewports.

## 3. Feature map

### Landing (`/`) and About (`/about`)
- **Reach:** Visit `/` while signed out (signed-in users redirect to `/library`).
- **Proof:** Sample library cards render; links to Sign In, Sign Up, and `/about` work; `/about` shows TMDB attribution.

### Sign in and sign out (`/sign-in`, `/library`)
- **Reach:** Visit `/sign-in` (heading `Sign In to MyTake`).
- **Click:** Fill `Email` and `Password`, click `Sign In`. Later click `Sign Out`.
- **Proof:** Sign In lands on `/library` showing `Your library`. Sign Out returns to `/`, and revisiting `/library` redirects to `/sign-in`.

### Search, add, rate, edit, and reload (`/library`)
- **Reach:** Signed in at `/library`.
- **Click:** Type a catalogue title (e.g. `Cobalt Ferry`) into combobox `Add a title: search films, shows and anime`, pick the option in listbox `Matching titles`. In the dialog, choose `Watched` in group `Status`, fill `Rating` (`0.0`–`10.0`) and `Your Take`, and click `Add to Library`. Reopen the card, edit rating and take, click `Save Changes`. (Separately verify that choosing `Watchlist` hides both `Rating` and `Your Take`.)
- **Proof:** Dialog closes, card shows updated rating/status, and after reloading `/library` and reopening the card, the updated rating, status, and take all persist.

### Filters and sort (`/library`)
- **Reach:** `/library` seeded with entries across at least two mediums (e.g. Film `980001` and Anime `980004`). Note: the offline catalogue has 4 titles, so pagination (>24 items) is not exercised here.
- **Click:** Toggle buttons in groups `Medium` (`All`, `Film`, `TV`, `Anime`), `Status`, `Unrated`, or change `Sort` (`Your Rating`, `Title A–Z`, `Recently Added`).
- **Proof:** URL query parameters update (e.g. `medium=anime`), only matching cards show, and count line updates.

### Show page: episodes, ratings, and favourites (`/shows/<id>`)
- **Reach:** Click a TV/Anime card in `/library`, then click link `Open Show`.
- **Click:**
  - **Episodes:** Tick episode checkboxes (`S1E1 · Dispatch 1.1`, etc.) and wait for the save response.
  - **Episode rating & favourite:** Open an episode's rating popover, enter `0.0`–`10.0`, click `Save` (once rated, `Clear` appears), and toggle `Favourite Episode`.
  - **Season rating:** Click `Rate season` to open the inline season rating editor (`Save` / `Cancel`), enter a rating, and click `Save`.
- **Proof:** Watched count updates (e.g. `2 of 3 watched`), and after a full page reload the ticked episodes, episode rating, pressed favourite star, and season rating all persist; `/library` shows the matching status and progress (e.g. `Watched Up to S1E2`).

### Status confirmations (Watchlist and Mark as Watched)
- **Reach:** Open an entry panel in `/library` for a rated/watched title.
- **Click:** Switch status to `Watchlist` and click `Save Changes` (opens alertdialog `Move to Watchlist?`, button `Move to Watchlist`), or mark an incomplete show `Watched` (opens `Mark as Watched?`, button `Mark Watched`).
- **Gotcha:** Both confirmation buttons ignore clicks for the first **400 ms** after opening. Retry clicking if the first click is ignored.
- **Proof:** After confirming and reloading, status updates and Watchlist clears any rating.

### Hold to Delete (`/library`)
- **Reach:** Open an entry panel in `/library`.
- **Click:** A quick click on `Hold to Delete` must **not** delete the entry (confirm it survives a reload). Holding the pointer down on `Hold to Delete` for ~1 second deletes it (keyboard activation asks `Yes, Delete`).
- **Proof:** Dialog closes, card disappears, and stays gone after reload.

### Account and stats (`/account`)
- **Reach:** Click `Account` in the top bar while signed in.
- **Proof:** Shows heading `Account`, `Stats` section, your `Email`, and the `Change Password` and `Delete Account` forms.

### Demo mode (`/library`, `/account`)
- **Reach:** Sign in with a cookie from `POST /demos` and visit `/library`.
- **Proof:** Region `Demo account` shows remaining adds (e.g. `… of 30 adds left`). Adding a title decrements the count after reload. On `/account`, email reads `Demo account` and both forms show `Not available in the demo` and are disabled.

## 4. Cross-screen journeys

When a change touches shared data or navigation between screens, always test **Screen A -> Screen B (change data) -> browser Back to Screen A (without reloading Screen B first, so client-cached state is tested) -> interact/save -> Reload**:

1. **Panel -> Show page -> Back -> Save:** Open a `Watching` show's panel in `/library`, click `Open Show`, tick all remaining episodes so the show becomes `Watched` (do **not** reload the show page), press browser **Back** to `/library`, confirm the edit panel reopens with its status, click `Save Changes`, then reload `/library`. The show must stay `Watched` (never overwritten back to `Watching`).
2. **Filter -> Show page -> Back:** With an Anime entry (`980004`) and another medium seeded, apply a filter on `/library` (e.g. `Medium: Anime`), open the show via its panel, press browser **Back**, and close the panel. The URL query and active filter button must stay selected.

## 5. Recording short proof clips (screen changes only)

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

## 6. Keeping this guide current

Whenever a PR adds, removes, or changes a user-facing screen, label, or flow, update the matching section in `docs/app-guide.md` in the same PR.
