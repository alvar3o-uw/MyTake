# MyTake design

From the library contract (feature plan `sign-in-and-tracking.md`, "Contract", Dec 2, 2026) and its approved sketch (`accent-takes-r4.html`). Every later screen (landing, sign-up, sign-in, About) follows this file. Tokens live in `app/tokens.css`; shadcn's theme variables in `app/globals.css` point at them. The library's own styles are `app/library/library.css`: plain CSS with `lib-` prefixed classes, because this repo's Turbopack rule loads every `.css` file (CSS modules included) as global CSS. Dark only, always (Q44).

## Mode

Operate: the visitor completes a task (log a title in under 15 seconds, Q15). The landing page is Persuade but wears this system.

## Idea

Your library as big posters, each wearing your score and your take.

## Signature

The orange score rings beside the posters (Alvaro: "Give the rating a bigger role", round 2; "Ratings look good", round 3). Everything around them stays quiet: neutral cards, grey meta, teal only on takes.

## Layout

- Sticky top bar, content max 1280px, 72px tall from 861px: wordmark "MyTake." left ("Take." orange), the Add field centred (max 560px, a 46px pill with "+ Add", the input and a "/" key hint; placeholder "Search films, shows and anime", "Films, shows and anime" below 768px so it fits), Sign out right. At 860px and below: two rows (wordmark + Sign out, then the Add field full width). Bar background: `--mt-bg` at 96%, no blur.
- Page head: "Library" + "<n> titles · A–Z". Primary axis: left, A–Z.
- Below 768px a poster wall (auto-fill columns min 140px, gaps 28px/16px): 2:3 poster (radius 16), title (2 lines, ellipsis), year · medium, then the status chip and score ring along the bottom; takes hidden.
- 768–1023px one card per row, 1024px+ two: card = surface fill, radius 28, padding 16, no outline; poster 132x198 (radius 18); title 20px (2 lines), meta, status chip, the take bubble (teal tint, teal quote mark, 3 lines); score ring absolute top right (70x48, 25px figure).
- Entry panel: one panel for add and edit, a Base UI Drawer from the right at 768px+ (440px wide) and a bottom sheet below 768px. Poster and full title at its head, year · medium, then status (three segments: Watchlist / Watching / Watched; Watched picked when adding, Q40), rating (a typed box, `inputmode="decimal"`, "9.4", Q41; hidden and cleared on Watchlist), take (teal-tinted textarea with the quote mark, "<n>/500" counter), then "Add to library" or "Save changes", and on an existing entry "Delete" with the in-place confirm (Q42). The open entry lives in the URL (`?entry=<id>`). While it's open the page behind is inert, Tab wraps inside it, "/" is off, and its body scrolls (reachable at 200% zoom); on close, focus returns to the card that opened it (the Add field after an add or a delete), and card clicks are ignored for 400ms so a double click can't open the card now under the pointer.
- Widths: side padding 40px (16px at 860 and below); hit targets 44px minimum (Sign out is 36px tall with a 44px hit area).

## Fonts

- Fredoka 500/600 for display only: the wordmark, "Library", titles, score figures, the Add label, the "/" hint.
- Nunito 600/700/800 for everything else (body, meta, chips, buttons, inputs).
- Self-hosted woff2 through `next/font/google`, `font-display: swap`, subsets latin and latin-ext ("Shōgun"), `font-synthesis: none`, `tabular-nums` on scores and the take counter.

## Colour roles

| Role | Token | Value |
|---|---|---|
| bg | `--mt-bg` | #131313 |
| surface (cards, panel, Add field, dropdown) | `--mt-surface` | #1b1b1b |
| surface-2 (highlight, blank posters) | `--mt-surface-2` | #232323 |
| line / line-strong | `--mt-line`, `--mt-line-strong` | white 7% / 12% |
| field edge (text fields: 3:1 or more on the panel) | `--mt-line-field` | #75706a |
| text / text-2 / text-3 | `--mt-text`, `--mt-text-2`, `--mt-text-3` | #f3efe9 / #b6b0a8 / #8c867f |
| accent (orange) | `--mt-accent` | #ff8a3d |
| on-accent | `--mt-on-accent` | #1c1006 |
| accent-soft / accent-line | `--mt-accent-soft`, `--mt-accent-line` | orange 14% / 50% |
| accent-2 (teal, takes only) | `--mt-accent-2` | #2ec4b6 |
| teal tint (take bubbles and the take field) | `--mt-accent-2-tint` | #243130 |
| on-accent-2 | `--mt-on-accent-2` | #04201d |
| destructive (Delete and its confirm only) | `--mt-destructive` | #ff6b6b |
| on-destructive | `--mt-on-destructive` | #1f0606 |

Orange marks: score rings, the Watched chip (solid), Watching (tinted), the wordmark's "Take.", the Add field's focus, hover titles, primary buttons, focus rings. Focus: 2px solid accent outline, offset 3px; text fields show an orange border with the soft 4px ring. Posture: restrained (neutrals carry the shell). Accent footprint: above 5% (a ring and a chip on every entry), earned by Alvaro's round 2 words. In shadcn's variables the orange is `--primary`; shadcn's `--accent` is its hover fill.

## Scales

- Type (px): wordmark 21, "Library" 36 (31 at 860 and below), panel title 25, card title 20, wall title 15, card score 25, wall score 19, takes and every input 16, meta, count and Sign out 14, chips 13, the "/" hint 12. Titles `text-wrap: balance`; takes `pretty`.
- Spacing (px): 4 8 12 16 20 24 28 40 72 (`--mt-space-1` to `--mt-space-9`); the sketch's values snapped to these where within 2px (36 top padding and 48 bottom padding at 860 kept).
- Radii (px): hint 8, wall poster 16, card poster 18, take bubble 18 18 18 6, field 14, card and panel 28, pills 999.

## Motion

Feedback only: no effect was kept in the rounds, so the sketch's springy overshoot is not built.
- Hover 200ms ease-out (card: translateY(-3px) and the title to orange; wall: poster translateY(-4px) with a 1.5px orange ring and the title to orange; buttons: colour). Hover only under `(hover: hover) and (pointer: fine)` (Tailwind's `hover:` is redefined that way in `globals.css`).
- Press 120ms: scale .98 on buttons, cards and segments, for pointer presses only (`:active:not(:focus-visible)`).
- State 250ms: the panel opens with transform + opacity; exits 170ms. A panel opened from the keyboard (Enter on a card or a result) or by the URL appears without the slide or fade. The dropdown fades in 250ms without moving (it opens from typing, and keyboard-started actions get no motion); it renders inline under the field, so the rest of the page stays reachable.
- Easing `cubic-bezier(.2, 0, 0, 1)`. Only transform, opacity and colours animate; never `transition: all`.
- Reduced motion: no movement (the panel fades instead of sliding, the spinner stops), colour and opacity kept. No scroll motion. Skeletons don't pulse.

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
- Sign out: busy with its label kept, then `/`.

## Refusals

UD/references/craft.md "Refusals" (read it there), plus: teal nowhere but takes; no outline on cards; no backdrop blur.

Allowed: (1) near-black with one vivid accent (a generated look): Alvaro's round 1 words "a dark dark grey (close to black) for the main colour with a complementary orange shade for the accents", made this product's own by the score rings, teal takes and Fredoka; (2) middle-dot meta ("2021 · TV", "10 titles · A–Z", the tab title): the approved sketch; (3) the score ring's 4px tinted halo (a solid spread ring, not a blur): "Ratings look good", round 3; (4) the accent above 5% of a viewport: "Give the rating a bigger role" and "More emphasis when status is watched", round 2.
