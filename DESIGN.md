# MyTake design

From the library contract (feature plan `sign-in-and-tracking.md`, "Contract", Dec 2, 2026) and its approved sketch (`accent-takes-r4.html`), plus the landing contract ("Contract (landing)", Dec 3, 2026) and its approved sketch (`soft-rise.html`). Every screen (library, Account, landing, sign-up, sign-in, forgot password, set a new password, About) follows this file. Tokens live in `app/tokens.css`; shadcn's theme variables in `app/globals.css` point at them. Styles are plain CSS with prefixed classes, because this repo's Turbopack rule loads every `.css` file (CSS modules included) as global CSS: the library's `app/library/library.css` (`lib-`, the signed-in top bar included), the landing's `app/_landing/landing.css` (`land-`), and the signed-out top bar, footer, forms, notices, About and Account in `app/_site/site.css` (`site-`, `auth-`, `about-`, `acct-`). Dark only, always (Q44).

## Mode

Operate: the visitor completes a task (log a title in under 15 seconds, Q15). The landing page is Persuade but wears this system: its idea is "your take on what you watch, shown on a real library before you sign up", and its signature is the hero (the big Fredoka headline over a collage of tilted TMDB stills with one sample card, Mad Max: Fury Road with its orange 10.0 ring and teal take, laid over the main still); everything else on it stays quiet.

## Idea

Your library as big posters, each wearing your score and your take.

## Signature

The orange score rings beside the posters (Alvaro: "Give the rating a bigger role", round 2; "Ratings look good", round 3). Everything around them stays quiet: neutral cards, grey meta, teal only on takes.

## Layout

- Sticky top bar, content max 1280px, 72px tall from 861px: wordmark "MyTake." left ("Take." orange, linking to `/library`), the Add field centred where the bar has room (max 560px, a 46px pill with "+ Add", the input and a "/" key hint; placeholder "Search films, shows and anime", "Films, shows and anime" below 768px so it fits; between 861 and about 1150px it fills the space between the wordmark and the buttons), then Account (outline pill with a person icon, to `/account`) and Sign out on the right. At 860px and below: two rows (wordmark + Account + Sign out, then the Add field full width). Bar background: `--mt-bg` at 96%, no blur.
- Page head: "Library" + "<n> titles · A–Z". Primary axis: left, A–Z.
- Below 768px a poster wall (auto-fill columns min 140px, gaps 28px/16px): 2:3 poster (radius 16), title (2 lines, ellipsis), year · medium, then the status chip and score ring along the bottom; takes hidden.
- 768–1023px one card per row, 1024px+ two: card = surface fill, radius 28, padding 16, no outline; poster 132x198 (radius 18); title 20px (2 lines), meta, status chip, the take bubble (teal tint, teal quote mark, 3 lines); score ring absolute top right (70x48, 25px figure).
- Entry panel: one panel for add and edit, a Base UI Drawer from the right at 768px+ (440px wide) and a bottom sheet below 768px. Poster and full title at its head, year · medium, then status (three segments: Watchlist / Watching / Watched; Watched picked when adding, Q40), rating (a typed box, `inputmode="decimal"`, "9.4", Q41; hidden and cleared on Watchlist), take (teal-tinted textarea with the quote mark, "<n>/500" counter), then "Add to library" or "Save changes", and on an existing entry "Delete" with the in-place confirm (Q42). The open entry lives in the URL (`?entry=<id>`). While it's open the page behind is inert, Tab wraps inside it, "/" is off, and its body scrolls (reachable at 200% zoom); on close, focus returns to the card that opened it (the Add field after an add or a delete), and card clicks are ignored for 400ms so a double click can't open the card now under the pointer.
- Widths: side padding 40px (16px at 860 and below); hit targets 44px minimum (Account, Library and Sign out are 36px tall with a 44px hit area).
- Footer on every page, at the bottom of the window on short pages: a 1px rule, "MyTake." and About (TMDB's logo and notice live there); the signed-out pages (landing, sign-up, sign-in, forgot password, set a new password, About) add Sign in and Sign up. The page says which it is; nothing reads the session for it. Links 14px, 44px tall.

Signed in, beside the library:
- Account (`/account`): the library's top bar without the Add field, one row at every width (72px, 64px below 768px): wordmark to `/library`, then Library (outline pill with a library icon, where the library shows Account) and Sign out. A reading column (40rem, like About): "Account" (36, 31 at 860 and below), the email ("Email" as a 14px label, the address in 16px text colour, wrapping anywhere; a one-line surface-2 skeleton until the session check answers), then under a 1px rule "Delete account" (Fredoka 25), "Deletes your account and all your entries. This can't be undone." in text-2, and a surface panel (420px wide, radius 28, padding 24) with Password and a full-width "Delete account" button in the destructive fill (`--mt-destructive`, `--mt-on-destructive` text, 44px tall like every submit). The password is the confirmation (grilling Q7): no dialog.

Signed out (landing, sign-up, sign-in, forgot password, set a new password, About):
- Top bar: sticky, one row at every width (72px, 64px below 768px), `--mt-bg` at 96%, no blur: "MyTake." links to `/`, then Sign in (outline pill) and Sign up (orange pill), both 36px tall with a 44px hit area, minus the page you're on.
- Landing (`/`), as its approved sketch: with `?account=deleted` the notice "Your account was deleted." first (24px under the bar, 16 below 768; the hero copy's top space drops to 40, 28 below 768); hero copy centred (h1 "Your take on what you watch.", the line "One place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.", a 56px Sign up + "Have an account? Sign in"); then the stage: the main still Mad Max (76341), left Spirited Away (129), top right Arcane (94605), bottom right Frieren (209867), tilted, overlapping, with soft shadows, and the Mad Max sample card over them; all four from 1100px, three (no Arcane) at 768–1099px, below 768px the main still with two peeking behind its top corners and the card overlapping its bottom. Then four feature rows, copy and piece alternating sides from 1024px, stacked below: Search (the Add field showing "sh" and two "In library" results, Shōgun and Mushi-Shi, over Shōgun's still), Status (Attack on Titan, Frieren, Perfect Days as wall entries, over Perfect Days' still), Rating (the Past Lives card over its still), Take (the Severance card in its compact form, its take across the card, over its still). Then "Library · Sample entries · A–Z", all 12 sample entries as the wall (six across from 1100px, four from 768px, two below), takes hidden. Then "Start your own library." + Sign up + "Have an account? Sign in", then the footer. Every sample entry wears a "Sample" tag on its poster and is the library's own part drawn read-only (no link, button or field; nothing lifts on hover). On the landing the sample's titles, takes and result names wrap in full and their cards grow (no clamps: a read-only card has nothing to open to read the rest, WCAG 1.4.4); the library keeps its clamps. Below 768px every sample card takes the compact form (80x120 poster, the take across the card). The sample comes from `fixtures/sample-library.json` through `listSampleEntries()`, so names, years, posters and stills are TMDB's.
- Sign-up and sign-in: a centred column (420px), the heading ("Sign up for MyTake", "Sign in to MyTake"), then the form on a surface panel (radius 28, padding 24): Email, Password (sign-up: "At least 8 characters" under it, replaced by the password's error while it has one; sign-in: "Forgot password?" on the Password label's row, right-aligned, 14px with the inline link's underline, its 44px hit area reaching into the gap above, to `/forgot-password`), the error box when there is one (the email-taken box puts its Sign in link on its own line, 44px tall), a full-width orange submit; under the panel "Have an account? Sign in" / "New to MyTake? Sign up". Sign-in with `?reset=done` shows the notice "Password changed. Sign in with your new password." between the heading and the panel.
- Forgot password (`/forgot-password`, open signed in or out): the same column and panel; "Reset your password", one text-2 line ("Enter your account's email and we'll send you a link to set a new password."), Email, a full-width orange "Send reset link"; under the panel "Remembered it? Sign in". Once sent, the panel holds "Check your email" (Fredoka 25) and "If an account uses <email>, we've sent a link to set a new password. It works for 1 hour. Check your spam folder too." (the address as typed, trimmed, in the text colour), for every address alike.
- Set a new password (`/reset-password#token=…`, no TMDB or other outside images, scripts or links): the same column; "Set a new password", then the panel with "New password" ("At least 8 characters" under it, replaced by its error while it has one), "Confirm new password" and a full-width orange "Save new password". Until the link's fragment is read only the heading shows. A missing, used or expired link: the panel holds "This link is broken or has expired" (Fredoka 25) and a full-width orange "Get a new link" to `/forgot-password`. After a reset with another account still signed in here: "Password changed. Sign out to sign in with the new password." and Sign out (outline pill, then `/sign-in?reset=done`); if the session can't be read: "Password changed. Sign in with your new password." and a Sign in outline pill.
- Notices ("Password changed…", "Your account was deleted."): a surface-2 well (radius 16, padding 12/16) with a 20px check icon in text-2 and 16px text, announced as a status; never the destructive colour. The landing's sits centred under the top bar, above the hero copy, outside its load effect.
- About: a reading column (40rem): "About MyTake", one line on what MyTake is, then under a 1px rule "Titles, posters and stills come from TMDB.", TMDB's logo (11px tall, smaller and quieter than the wordmark, as TMDB's terms §3 ask; it links to themoviedb.org) and TMDB's notice word for word.

## Fonts

- Fredoka 500/600 for display only: the wordmark, "Library", titles, score figures, the Add label, the "/" hint.
- Nunito 600/700/800 for everything else (body, meta, chips, buttons, inputs).
- Self-hosted woff2 through `next/font/google`, `font-display: swap`, subsets latin and latin-ext ("Shōgun"), `font-synthesis: none`, `tabular-nums` on scores and the take counter.

## Colour roles

| Role | Token | Value |
|---|---|---|
| bg | `--mt-bg` | #131313 |
| surface (cards, panel, Add field, dropdown) | `--mt-surface` | #1b1b1b |
| surface-2 (highlight, blank posters, notices) | `--mt-surface-2` | #232323 |
| line / line-strong | `--mt-line`, `--mt-line-strong` | white 7% / 12% |
| field edge (text fields: 3:1 or more on the panel) | `--mt-line-field` | #75706a |
| text / text-2 / text-3 | `--mt-text`, `--mt-text-2`, `--mt-text-3` | #f3efe9 / #b6b0a8 / #8c867f |
| accent (orange) | `--mt-accent` | #ff8a3d |
| on-accent | `--mt-on-accent` | #1c1006 |
| accent-soft / accent-line | `--mt-accent-soft`, `--mt-accent-line` | orange 14% / 50% |
| accent-2 (teal, takes only) | `--mt-accent-2` | #2ec4b6 |
| teal tint (take bubbles and the take field) | `--mt-accent-2-tint` | #243130 |
| on-accent-2 | `--mt-on-accent-2` | #04201d |
| destructive (Delete, its confirm, Delete account, and error text) | `--mt-destructive` | #ff6b6b |
| on-destructive | `--mt-on-destructive` | #1f0606 |

Orange marks: score rings, the Watched chip (solid), Watching (tinted), the wordmark's "Take.", the Add field's focus, hover titles, primary buttons, focus rings. Focus: 2px solid accent outline, offset 3px; text fields show an orange border with the soft 4px ring. Posture: restrained (neutrals carry the shell). Accent footprint: above 5% (a ring and a chip on every entry), earned by Alvaro's round 2 words. In shadcn's variables the orange is `--primary`; shadcn's `--accent` is its hover fill.

## Scales

- Type (px): wordmark 21, "Library" 36 (31 at 860 and below), panel title 25, card title 20, wall title 15, card score 25, wall score 19, takes and every input 16, meta, count and Sign out 14, chips 13, the "/" hint 12. Titles `text-wrap: balance`; takes `pretty`.
- Landing type (px): h1 `clamp(42px, 7.2vw, 104px)`/0.98 Fredoka 600, tracking -0.025em; the line and row copy 20 (17 below 768); row headings 44 from 1024px, 36 at 768–1023px, 31 below 768; closing heading `clamp(36px, 4.6vw, 64px)`; the big Sign up 17; "Have an account? Sign in" 16; the "Sample" tag 13 (12 on compact cards and the status trio below 768); compact card titles 18 and scores 22 below 768. Sign-up, sign-in, forgot password, set a new password, About and Account headings 36 (31 at 860 and below); the panel heads ("Check your email", the broken link) and Account's "Delete account" 25; the forms' hints, field errors, lines and notices 16; About's line 20 (17 below 768).
- Landing spacing (px), the sketch's, kept where no scale step is within 2px: hero top 76 (52 below 768), stage 64 above (88 below 768), rows 176 apart (128 below 1024, 104 below 768), the wall 176 above (112 below 768), closing 152 above and 128 below (112 and 96 below 768). Stills radius 22 (main 28, 20 below 768), feature stills 24.
- Spacing (px): 4 8 12 16 20 24 28 40 72 (`--mt-space-1` to `--mt-space-9`); the sketch's values snapped to these where within 2px (36 top padding and 48 bottom padding at 860 kept).
- Radii (px): hint 8, wall poster 16, card poster 18, take bubble 18 18 18 6, field 14, card and panel 28, pills 999.

## Motion

Feedback only on the library, Account, sign-up, sign-in, forgot password, set a new password and About: no effect was kept in the library's rounds, so its sketch's springy overshoot is not built. The landing adds the four soft-rise effects below, and only there.
- Hover 200ms ease-out (card: translateY(-3px) and the title to orange; wall: poster translateY(-4px) with a 1.5px orange ring and the title to orange; buttons: colour). Hover only under `(hover: hover) and (pointer: fine)` (Tailwind's `hover:` is redefined that way in `globals.css`).
- Press 120ms: scale .98 on buttons, cards and segments, for pointer presses only (`:active:not(:focus-visible)`).
- State 250ms: the panel opens with transform + opacity; exits 170ms. A panel opened from the keyboard (Enter on a card or a result) or by the URL appears without the slide or fade. The dropdown fades in 250ms without moving (it opens from typing, and keyboard-started actions get no motion); it renders inline under the field, so the rest of the page stays reachable.
- Easing `cubic-bezier(.2, 0, 0, 1)`. Only transform, opacity and colours animate; never `transition: all`.
- Reduced motion: no movement (the panel fades instead of sliding, the spinner stops), colour and opacity kept. No scroll motion. Skeletons don't pulse.
- Signed-out feedback (hover 200ms, fine pointer only): Sign up lightens; Sign in turns to the text colour with an orange border; the "Sign in" link's underline turns orange; footer links turn to the text colour. Press 120ms: buttons scale to .98 (a `transform`, so it transitions).

Effects, each on the landing (/, signed out) only, round 3, Alvaro: "lock in soft rise. Very well done". They run only with JavaScript on and reduced motion off (a head script puts `mt-motion` on `<html>`); without JavaScript, with reduced motion, or if the page's scripts never start (a 4s fallback), everything shows in place. Only opacity and transform move; nothing loops or replays; native scroll (no Lenis).
1. Load, once: the headline, line and buttons fade up 16px (500ms; 0, 60, 120ms) as soon as the page paints, never waiting on TMDB or the stills. Landing (/, signed out); round 3, Alvaro: "lock in soft rise. Very well done".
2. Stage, once, when the stills have streamed in and decoded (at most 1.2s after they arrive, then it plays anyway): the four stills fade up 24px and settle from extra tilt into their resting tilt (main +3° at 100ms, left −5° at 160ms, top right +5° at 220ms, bottom right −4° at 280ms; 450–500ms each); the sample card rises 32px last (from 380ms, 420ms). Landing (/, signed out); round 3, Alvaro: "lock in soft rise. Very well done".
3. Scroll, once per feature row when a quarter of it is in view: its copy fades up 28px (opacity 500ms, rise 600ms), then its piece 40px, 120ms later. Landing (/, signed out); round 3, Alvaro: "lock in soft rise. Very well done".
4. Scroll, the wall: each poster fades up 20px when 15% of it is in view (400–450ms); posters arriving together follow each other 45ms apart. Landing (/, signed out); round 3, Alvaro: "lock in soft rise. Very well done".

## States

Each has a recipe in `ui-states.mjs` unless noted.
- library full (main; the probe is on the first card: hover 150–250, press 100–150, state 200–300).
- library empty: "Your library is empty", one line, and one button ("Add a title") that focuses the Add field (a `ui-session --seed none` pass).
- list loading: skeleton cards shaped like the layout (view test and the live pass, no recipe: it's gone before ui-check looks, Q50).
- searching: a spinner in the Add field after 200ms, kept at least 300ms (the same timing for the Save/Add, Delete and Sign out spinners; their busy state is immediate). While new text waits for its reply, the older results stay in view, dimmed and not pickable.
- search results: matches with poster, name, year · medium; logged ones read "In library" with their status chip.
- search empty: "No titles match “<text>”". Search down: "Search is down, try again" + Try again.
- add panel open, edit panel open, saving ("Add to library" / "Save changes" busy with the label kept; status, rating, take and Delete locked until it ends), save failed ("Couldn't save. Check your connection and try again.", the panel stays open with the input kept), delete confirm ("Delete this entry?" with Cancel in Delete's spot and "Yes, delete" ignoring clicks for its first 400ms).
- title unavailable: "Title unavailable right now", a blank poster tile, status, rating and take kept (a pass with a wrong TMDB key, Q50).
- Field errors: rating "Use 0.0 to 10.0 with one decimal"; take "Keep it under 500 characters"; title unavailable "TMDB isn't answering, so this title can't be checked. Try again in a minute."; title not found "TMDB no longer has this title."; entry not found "This entry was deleted. Close the panel to refresh."
- Sign out: busy with its label kept, then `/`. Sign out failed: "Couldn't sign out. Try again." under Account and Sign out, right-aligned, in the destructive colour at 14px (`role="alert"`), cleared on the next try; the bar grows to fit it where it needs the room (the two-row bar at 860 and below).

Account (signed in, through `ui-session`):
- account (main): the email in, the delete section empty.
- account loading: the email's skeleton line (view test and the live pass, no recipe: it's gone before ui-check looks).
- Field errors: "Enter your password" when it's empty, nothing sent (view test, no recipe); wrong password (400 `INVALID_PASSWORD`) "Password is wrong" on the field, the input kept and focused (account-wrong-password). Too many attempts (429), as sign-up (view test); any other failure or no network "Couldn't delete your account. Check your connection and try again." (view test).
- account-deleting: "Delete account" busy with its label kept, the field locked, a second submit ignored, the spinner after 200ms. Success: a full page load of `/?account=deleted` (view test).

Signed out:
- landing (main; everything streamed in, rows and wall shown: the recipe pages down through it first).
- landing loading: the top bar, hero copy, Sign up, row copy and closing render at once; the stage, the pieces and the wall are blank surface-2 tiles of the same shapes and tilts until the sample streams in (view test and the live pass, no recipe, Q50).
- landing with TMDB down: hero copy and Sign up as normal; sample entries read "Title unavailable right now" with blank posters and keep status, rating and take; blank stills (a pass with a wrong TMDB key).
- sign-up: empty; field errors (email "Enter an email like name@example.com", password under 8 "Use at least 8 characters", checked before sending); email taken (422) "An account with this email already exists." with a Sign in link; too many attempts (429) "Too many attempts. Wait a few seconds and try again."; can't reach (any other failure or no network) "Couldn't sign you up. Check your connection and try again."; submitting ("Sign up" busy with its label kept, the fields locked, the spinner after 200ms).
- sign-in: empty (the probe is on its submit: hover 150–250, press 100–150, state 200–300); wrong password or unknown email (401) "Email or password is wrong", the same text for both (AC3); too many attempts (429), as sign-up; any other failure "Couldn't sign you in. Check your connection and try again." (view test, no recipe); field errors (the email check, and "Enter your password" when it's empty; view test, no recipe); submitting, as sign-up.
- sign-in-reset-done: `?reset=done`, the notice above the panel.
- Both forms: the submit stays enabled until the request starts; on an error the input is kept, focus moves to the field to fix or to the error box, and the error is announced (`role="alert"`); a flagged field clears its error and `aria-invalid` as soon as it's corrected (a new problem waits for the next submit); success goes to `/library`. The forgot-password, set-a-new-password and delete forms follow the same rules.
- forgot-password: empty; field error (the email check, view test); forgot-password-sent ("Check your email", focus on the panel); forgot-password-too-many (429, as sign-up); forgot-password-unavailable (503) "Reset is unavailable right now. Try again later."; can't reach (any other failure or no network) "Couldn't send the link. Check your connection and try again." (view test); forgot-password-submitting ("Send reset link" busy with its label kept, the field locked, the spinner after 200ms).
- reset-password: the form from a link (the probe is on its submit: hover 150–250, press 100–150, state 200–300); before the fragment is read, the heading alone (view test); reset-password-field-errors ("Use at least 8 characters" on New password, "Passwords don't match" on Confirm new password, checked before sending, focus on the first); reset-password-broken (no token, or 400 `INVALID_TOKEN` after sending, with focus on its message); too many attempts (429), as sign-up, and any other failure "Couldn't set your password. Check your connection and try again." (view tests); submitting, as sign-up (view test); success with nobody signed in goes to `/sign-in?reset=done`, busy until it lands (view test); reset-password-signed-in (another account still signed in); the session read failing (view test).
- landing-account-deleted: `?account=deleted`, the notice under the top bar (the recipe pages down through the landing like the main state).
- about: "About MyTake", what MyTake is, the TMDB credit, logo (alt "TMDB", linking to themoviedb.org) and notice.

## Refusals

UD/references/craft.md "Refusals" (read it there), plus: teal nowhere but takes; no outline on cards; no backdrop blur.

Allowed: (1) near-black with one vivid accent (a generated look): Alvaro's round 1 words "a dark dark grey (close to black) for the main colour with a complementary orange shade for the accents", made this product's own by the score rings, teal takes and Fredoka; (2) middle-dot meta ("2021 · TV", "10 titles · A–Z", the tab title): the approved sketch; (3) the score ring's 4px tinted halo (a solid spread ring, not a blur): "Ratings look good", round 3; (4) the accent above 5% of a viewport: "Give the rating a bigger role" and "More emphasis when status is watched", round 2; (5) tilted, overlapping stills with soft shadows (a collage), on the landing: Alvaro's references (Sidejob, Melius: "the kind of look I want", *Alvaro said* Dec 3) and the approved sketch (`soft-rise.html`); (6) load and scroll entrances on the landing (the four effects in Motion): landing round 3, "lock in soft rise".
