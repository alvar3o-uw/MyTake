// ui-check recipes (DESIGN.md "States"). The library's run against tools/ui-session.mjs's signed-in proxy:
// the sample library for most states, `--seed none` for library-empty, and an app on a wrong TMDB key for
// title-unavailable. Search replies are mocked with made-up titles; the logged one reuses a sample entry's id.
// The first card. Selectors must match one element; scoping to <main> skips the hidden copy React streams in.
const card = 'main li:first-child > [data-slot="entry-card"]';
const addField = "#add-q";
const search = "**/api/search?q=*";
const json = (body, status = 200) => ({ url: search, status, body: JSON.stringify(body), contentType: "application/json" });
const title = (mediaType, id, name, year, medium, extra = {}) => ({
  mediaType, id, name, isRomaji: false, year, medium, posterUrl: null, stillUrl: null, logged: false, entryId: null, ...extra,
});
const results = json({
  results: [
    title("movie", 98124011, "Frost Garden", 2021, "Film"),
    title("tv", 209867, "Lantern Journey", 2023, "Anime", { logged: true }),
    title("tv", 98124013, "Shizuka Minato", 2019, "Anime", { isRomaji: true }),
    title("tv", 98124012, "Paper Maze", 2025, "TV"),
  ],
});
// The edit panel's server action posts to the page URL, which holds the open entry.
const saveAction = "**/library?entry=*";
// The count appears after the library's client-side read resolves.
const libraryReady = { waitFor: "main .lib-count" };
const panel = '[data-slot="drawer-popup"]';
const panelReady = { waitFor: `${panel}[data-open]:not([data-starting-style])` };
const openFirst = [libraryReady, { click: card }, panelReady];

// Slice 5's helpers. Better Auth's client posts to /api/auth/<sign-up|sign-in>/email; its refusals are mocked.
// Page down through the landing so each row and poster plays its entrance, then back to the top for the capture.
// The 150 ms steps pace the scroll; the two 1000 ms pauses let the reveal and return scroll animations finish.
const scrollThrough = [
  ...Array.from({ length: 12 }, () => [{ press: "PageDown" }, { wait: 150 }]).flat(),
  { wait: 1000 }, { press: "Home" }, { wait: 1000 },
];
// Next's AppRouterAnnouncer appends its host in a client effect, giving the static pages a hydration signal.
const appReady = { waitFor: "body:has(> next-route-announcer)" };
const submitButton = 'main button[type="submit"]';
const submit = { click: submitButton };
const spinner = { wait: 400 }; // capture the deliberately delayed busy cue (appears after 200 ms)
const fillIn = (email, password) => [{ fill: ['input[name="email"]', email] }, { fill: ['input[name="password"]', password] }];
const auth = (form, status, body) => ({
  url: `**/api/auth/${form}/email`, status, body: JSON.stringify(body), contentType: "application/json",
});

// F3 slice 4's helpers: any auth path's reply, and the forgot, reset and delete forms' fields.
const authAt = (path, status, body) => ({
  url: `**/api/auth/${path}`, status, body: JSON.stringify(body), contentType: "application/json",
});
const resetLink = "/reset-password#token=uiCheckMadeUpToken000000";
const fillEmail = { fill: ['input[name="email"]', "someone@example.test"] };
const fillNew = (password, confirm) => [
  { fill: ['input[name="new-password"]', password] }, { fill: ['input[name="confirm-password"]', confirm] },
];
const fillPassword = { fill: ['input[name="password"]', "not the password"] };
// F7 slice 3's helpers: Account has two forms, so each submit is named by its section; the switch's Film tab (a
// plain CSS selector: the feedback probe runs it in the page too); Change Password's three fields.
const deleteSubmit = { click: 'main .acct-delete button[type="submit"]' };
// Email, stats and form availability stream independently on Account.
const accountReady = [
  { waitFor: "main dd.acct-value:not([aria-busy])" },
  { waitFor: "main .acct-stats > :is(.acct-card:not([aria-busy]), .acct-line)" },
  { waitGone: "main .acct-locked" },
];
const changeSubmit = { click: 'main .acct-password button[type="submit"]' };
const filmTab = 'main .acct-switch [role="tab"]:nth-child(2)';
const fillChange = (current, password, confirm) => [
  { fill: ['input[name="currentPassword"]', current] },
  { fill: ['input[name="newPassword"]', password] },
  { fill: ['input[name="confirmPassword"]', confirm] },
];

// F3b slice 5's helpers: a made-up confirm token shaped like Better Auth's (base64url header and public payload for
// new@example.test, then a signature no secret made), and the confirm POST, which every recipe that can click
// "Confirm Email" mocks: a real one never reaches the app.
const madeUpToken = [
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "eyJlbWFpbCI6Im5ld0BleGFtcGxlLnRlc3QiLCJ1c2VySWQiOiJ1aS11c2VyIiwiZXhwIjo0MTAyNDQ0ODAwfQ",
  "uiCheckMadeUpSignature",
].join(".");
const confirmLink = `/confirm-email#token=${madeUpToken}`;
const confirmPost = "**/api/auth/confirm-email";
const holdConfirm = { url: confirmPost, hold: true };
// The form appears only after the fragment has been read and the session check resolves.
const confirmReady = { waitFor: submitButton };
const fillSignUpPassword = { fill: ['input[name="password"]', "the sign-up password"] };

// F4 slice 4's helper: search, pick and add a title (Enter in the rating field submits; at 375 next dev's badge sits
// over the sheet's "Add to Library"), then wait out the save and the panel's exit. The add clears the Add field, so
// its results stay closed when focus returns to it.
const addAndWait = (name) => [
  libraryReady, { fill: [addField, name.toLowerCase()] }, { click: `[role=option]:has-text("${name}")` }, panelReady,
  { click: 'role=textbox[name="Rating"]' }, { press: "Enter" },
  { waitFor: `main .lib-notice:has-text("Added ${name}")` }, { waitGone: panel },
];

// F5 slice 5's helpers: the show page, reached the way a person does: a show's card, its panel, then the "Open Show"
// handle (the page slides in). Run through tools/ui-session.mjs started with --seed shows (seven real TMDB shows with
// ticks: Severance Watching up to S2E5 with S1 rated, Arcane Watching with only S1 ticked (the nightly job moved it
// back from Watched when S2 aired: New Season), Mushi-Shi on the Watchlist,
// Breaking Bad fully watched, Chernobyl Watching up to E3, Stranger Things Watching up to S1E8, Hunter x Hunter Watching up to S1E40 with a 62-episode first season). The page's writes post
// to /shows/<entry id> (no query), its route loads with a query (?_rsc=…), so a pattern on the bare path catches only
// the writes.
const showCard = (name) => `main li > [data-slot="entry-card"]:has-text("${name}")`;
const openShowPanel = (name) => [libraryReady, { click: showCard(name) }, panelReady];
const openShow = (name) => [
  ...openShowPanel(name), { click: "a.lib-handle" },
  { waitFor: "main .show-page:not([aria-busy]) .show-head" }, { waitGone: ".show-arriving" },
];
const showWrites = /\/shows\/[0-9a-f-]{36}$/;
const showRoute = /\/shows\/[0-9a-f-]{36}\?/;
const nextTick = "main li.show-ep-next input.show-tick";
// A server action's reply as next dev streams it: the move to Watchlist answered with "confirm-needed".
const staleConfirm = [
  '0:{"a":"$@1","q":"","i":true,"b":"development"}',
  '1:{"ok":false,"error":"confirm-needed","tickCount":15,"seasonRatingCount":1,"progressRevision":1}',
  "",
].join("\n");
const statusPick = (label) => `main .show-status [role="group"] button:has-text("${label}")`;
// F5b slice U2's helpers: a server action's reply streamed as next dev does (as staleConfirm): the rating saved alone,
// and Watching refused on a caught-up show. Mocked, so the seeded shows stay as they are.
const actionReply = (body) => ['0:{"a":"$@1","q":"","i":true,"b":"development"}', `1:${JSON.stringify(body)}`, ""].join("\n");
const showEntryReply = {
  id: "00000000-0000-4000-8000-000000000000", userId: "00000000-0000-4000-8000-000000000001",
  mediaType: "tv", tmdbId: 1, status: "watching", rating: null, take: null,
  progressRevision: 1, headerRevision: 0, sweepNewSeason: null,
  createdAt: "$D2026-12-12T00:00:00.000Z", updatedAt: "$D2026-12-12T00:00:00.000Z",
  favouriteEpisodeTmdbId: null, favouriteEpisodeSeason: null, favouriteEpisodeNumber: null,
  favouriteEpisodeName: null, favouriteEpisodeVerifiedAt: null, favouriteEpisodeObservedAt: null, favouriteEpisodeMissing: null,
  favouriteSeasonTmdbId: null, favouriteSeasonNumber: null, favouriteSeasonVerifiedAt: null,
  favouriteSeasonObservedAt: null, favouriteSeasonMissing: null,
};
// The Chernobyl seed starts at revision 0 for both progress and header. Clearing only
// its rating changes the header revision, with its existing null take and favourites.
const fieldSaved = actionReply({ ok: true, entry: { ...showEntryReply, tmdbId: 87108, progressRevision: 0, headerRevision: 1 } });
const caughtUp = actionReply({ ok: false, error: "caught-up" });
const ring = "main button.show-ring";
// F6 slice 4's helpers: the Ratings tab, Severance's first rated cell (S1E1, 8.2 in the seed), S2E4's tick (rated 9.6),
// and the server's replies the prompts need, mocked so the seeded shows stay as they are: an untick of a rated
// episode answered "confirm-needed", and a season rating that ties the top one.
const ratingsTab = 'main [role="tablist"] [role="tab"]:has-text("Ratings")';
const openRatings = (name) => [
  ...openShow(name), { click: ratingsTab }, { waitFor: `${ratingsTab}[aria-selected="true"]` },
];
const firstRatedCell = "main .show-rt tbody tr:first-child td:nth-child(2) button.show-cell[data-band]";
const ratedTick = 'main .show-eps li:has(.show-ep-code:text-is("S2E4")) input.show-tick';
const untickConfirm = actionReply({
  ok: false, error: "confirm-needed", episodeLabel: "S2E4", rating: 96,
  confirmation: { id: "00000000-0000-4000-8000-000000000000", seasonNumber: 2, tmdbEpisodeId: 1, operation: "untick", progressRevision: 1, tickIds: ["t"] },
});
const seasonTie = actionReply({
  ok: true,
  entry: { ...showEntryReply, rating: 91 },
  seasonRating: { id: 2, rating: 88, observedAt: "$D2026-12-12T00:00:00.000Z" },
  seasonTie: { progressRevision: 1, seasons: [{ seasonNumber: 1, tmdbSeasonId: 1 }, { seasonNumber: 2, tmdbSeasonId: 2 }] },
});

// Demo account (slice 4) helpers: the hero's Try the Demo, sign-in's, and the demo start's POST.
const heroDemo = "main .land-hero-copy .demo-start";
const signInDemo = "main .demo-start";
const demoPost = "**/api/auth/demo";
// BotID's client loads its challenge script before it lets the protected POST go; only Vercel serves it, so locally
// a stand-in answers with a made-up challenge (the POST itself is mocked or held, so no server check runs).
const botIdChallenge = { url: "**/a-4-a/c.js*", status: 200, body: "window.V_C.push({ b: 1 });", contentType: "text/javascript" };

const states = [
  {
    name: "library",
    route: "/library",
    steps: [libraryReady],
    ready: { selector: card },
    probe: { selector: card, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  { name: "library-empty", route: "/library", ready: { text: "Your library is empty" } },
  {
    name: "searching",
    route: "/library",
    mock: [{ url: search, hold: true }],
    steps: [{ fill: [addField, "frost"] }],
    ready: { selector: '[data-slot="spinner"]' },
  },
  {
    name: "search-results",
    route: "/library",
    mock: [results],
    steps: [{ fill: [addField, "frost"] }],
    ready: { text: "In Library" },
  },
  {
    name: "search-empty",
    route: "/library",
    mock: [json({ results: [] })],
    steps: [{ fill: [addField, "zzyzx"] }],
    ready: { text: "No titles match" },
  },
  {
    name: "search-down",
    route: "/library",
    mock: [json({ error: "Search is down, try again" }, 503)],
    steps: [{ fill: [addField, "frost"] }],
    ready: { text: "Search is down, try again" },
  },
  {
    name: "search-limited",
    route: "/library",
    mock: [json({ error: "Too many searches, try again later" }, 429)],
    steps: [{ fill: [addField, "frost"] }],
    ready: { text: "Too many searches, try again later" },
  },
  {
    name: "add-panel",
    route: "/library",
    mock: [results],
    steps: [{ fill: [addField, "frost"] }, { click: '[role=option]:has-text("Frost Garden")' }, panelReady],
    ready: { text: "Add to Library" },
  },
  { name: "edit-panel", route: "/library", steps: openFirst, ready: { text: "Save Changes" } },
  // F5b AC15: Watchlist picked in the edit panel hides the rating and the take box (nothing saved).
  {
    name: "edit-panel-watchlist",
    route: "/library",
    steps: [...openFirst, { click: 'role=button[name="Watchlist"]' }],
    ready: { text: "Save Changes" },
  },
  {
    name: "saving",
    route: "/library",
    mock: [{ url: saveAction, hold: true }],
    steps: [...openFirst, { click: 'role=button[name="Save Changes"]' }],
    ready: { selector: 'button[aria-busy="true"]' },
  },
  {
    name: "save-failed",
    route: "/library",
    mock: [{ url: saveAction, status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [...openFirst, { click: 'role=button[name="Save Changes"]' }],
    ready: { text: "Couldn't save. Check your connection and try again." },
  },
  {
    name: "delete-confirm", // the keyboard's way: the click only puts focus on the button
    route: "/library",
    steps: [...openFirst, { click: 'role=button[name="Hold to Delete"]' }, { press: "Enter" }],
    ready: { text: "Delete this entry?" },
  },
  { name: "title-unavailable", route: "/library", ready: { text: "Title unavailable right now" } },
  {
    name: "sign-out-failed",
    route: "/library",
    mock: [{ url: "**/api/auth/sign-out", status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [libraryReady, { click: 'role=button[name="Sign Out"]' }],
    ready: { text: "Couldn't sign out. Try again." },
  },

  // ---- Signed out, straight on the app's port: the landing, sign-up, sign-in and About (slice 5) ----
  // The landing's rows and wall rise as they scroll into view, so its recipes page down through it first and capture
  // them shown. landing-tmdb-down runs against an app started with a wrong TMDB key.
  { name: "landing", route: "/", steps: scrollThrough, ready: { selector: "ol.land-wall > li:last-child" } },
  { name: "landing-tmdb-down", route: "/", steps: scrollThrough, ready: { text: "Title unavailable right now" } },
  // The static pages wait for the router's client effect before ui-check touches the fields and images.
  { name: "sign-up", route: "/sign-up", steps: [appReady], ready: { text: "Sign Up for MyTake" } },
  {
    name: "sign-up-field-errors",
    route: "/sign-up",
    steps: [...fillIn("name@", "short"), submit],
    ready: { text: "Use at least 8 characters" },
  },
  {
    name: "sign-up-too-many",
    route: "/sign-up",
    mock: [auth("sign-up", 429, { message: "Too many requests" })],
    steps: [...fillIn("new@example.test", "long enough"), submit],
    ready: { text: "Too many attempts. Wait a few seconds and try again." },
  },
  {
    name: "sign-up-cant-reach",
    route: "/sign-up",
    mock: [{ url: "**/api/auth/sign-up/email", status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [...fillIn("new@example.test", "long enough"), submit],
    ready: { text: "Couldn't sign you up. Check your connection and try again." },
  },
  {
    name: "sign-up-submitting",
    route: "/sign-up",
    mock: [{ url: "**/api/auth/sign-up/email", hold: true }],
    steps: [...fillIn("new@example.test", "long enough"), submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },
  {
    name: "sign-in",
    route: "/sign-in",
    steps: [appReady],
    ready: { text: "Sign In to MyTake" },
    probe: { selector: submitButton, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "sign-in-wrong-password",
    route: "/sign-in",
    mock: [auth("sign-in", 401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" })],
    steps: [...fillIn("someone@example.test", "not the password"), submit],
    ready: { text: "Email or password is wrong" },
  },
  {
    name: "sign-in-too-many",
    route: "/sign-in",
    mock: [auth("sign-in", 429, { message: "Too many requests" })],
    steps: [...fillIn("someone@example.test", "not the password"), submit],
    ready: { text: "Too many attempts. Wait a few seconds and try again." },
  },
  {
    name: "sign-in-submitting",
    route: "/sign-in",
    mock: [{ url: "**/api/auth/sign-in/email", hold: true }],
    steps: [...fillIn("someone@example.test", "a password"), submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },
  { name: "about", route: "/about", steps: [appReady], ready: { text: "About MyTake" } },
  { name: "not-found", route: "/no-such-page", steps: [appReady], ready: { text: "Page Not Found" } },

  // ---- F3 slice 4, signed out, straight on the app's port (http://127.0.0.1:3000): forgot password, set a new
  // password, sign-in after a reset, the landing after a delete. Better Auth's client posts to
  // /api/auth/request-password-reset and /api/auth/reset-password and reads /api/auth/get-session; those are mocked,
  // and the token in the reset link is made up. ----
  { name: "forgot-password", route: "/forgot-password", steps: [appReady], ready: { text: "Reset Your Password" } },
  {
    name: "forgot-password-sent",
    route: "/forgot-password",
    mock: [authAt("request-password-reset", 200, { status: true, message: "If this email exists in our system, check your email for the reset link" })],
    steps: [fillEmail, submit],
    ready: { text: "Check Your Email" },
  },
  {
    name: "forgot-password-too-many",
    route: "/forgot-password",
    mock: [authAt("request-password-reset", 429, { message: "Too many requests" })],
    steps: [fillEmail, submit],
    ready: { text: "Too many attempts. Wait a few seconds and try again." },
  },
  {
    name: "forgot-password-unavailable",
    route: "/forgot-password",
    mock: [{ url: "**/api/auth/request-password-reset", status: 503, body: "Service Unavailable", contentType: "text/plain" }],
    steps: [fillEmail, submit],
    ready: { text: "Reset is unavailable right now. Try again later." },
  },
  {
    name: "forgot-password-submitting",
    route: "/forgot-password",
    mock: [{ url: "**/api/auth/request-password-reset", hold: true }],
    steps: [fillEmail, submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },
  {
    name: "reset-password",
    route: resetLink,
    steps: [{ waitFor: submitButton }], // the form appears after the fragment is read
    ready: { text: "Save New Password" },
    probe: { selector: submitButton, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "reset-password-field-errors",
    route: resetLink,
    steps: [...fillNew("short", "different"), submit],
    ready: { text: "Use at least 8 characters" },
  },
  { name: "reset-password-broken", route: "/reset-password", ready: { text: "This link is broken or has expired" } },
  {
    name: "reset-password-signed-in",
    route: resetLink,
    mock: [
      authAt("reset-password", 200, { status: true }),
      authAt("get-session*", 200, {
        session: { id: "ui-session", userId: "ui-user", expiresAt: "2030-01-01T00:00:00.000Z" },
        user: { id: "ui-user", email: "someone-else@example.test", name: "someone-else" },
      }),
    ],
    steps: [...fillNew("long enough", "long enough"), submit],
    ready: { text: "Password changed. Sign out to sign in with the new password." },
  },
  { name: "sign-in-reset-done", route: "/sign-in?reset=done", steps: [appReady], ready: { text: "Password changed. Sign in with your new password." } },
  { name: "landing-account-deleted", route: "/?account=deleted", steps: scrollThrough, ready: { text: "Your account was deleted." } },

  // ---- F3b slice 5, signed out, straight on the app's port (http://127.0.0.1:3000): sign-up's "Check Your Email"
  // and 503, sign-in's unconfirmed 403 and its notice, and /confirm-email. Every auth reply is mocked; the confirm
  // link's token is made up. ----
  {
    name: "sign-up-sent",
    route: "/sign-up",
    mock: [auth("sign-up", 200, { status: true })],
    steps: [...fillIn("new@example.test", "long enough"), submit],
    ready: { text: "Check Your Email" },
  },
  {
    name: "sign-up-unavailable",
    route: "/sign-up",
    mock: [{ url: "**/api/auth/sign-up/email", status: 503, body: "Service Unavailable", contentType: "text/plain" }],
    steps: [...fillIn("new@example.test", "long enough"), submit],
    ready: { text: "Sign-up is unavailable right now. Try again later." },
  },
  {
    name: "sign-in-unconfirmed",
    route: "/sign-in",
    mock: [auth("sign-in", 403, { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" })],
    steps: [...fillIn("new@example.test", "a password"), submit],
    ready: { text: "Confirm your email first." },
  },
  {
    name: "sign-in-verified",
    route: "/sign-in?verified=1",
    steps: [appReady],
    ready: { text: "Email confirmed. Sign in." },
  },
  {
    name: "confirm-email",
    route: confirmLink,
    mock: [holdConfirm], // the probe's click
    steps: [confirmReady, fillSignUpPassword],
    ready: { text: "Enter the password you signed up with to confirm" },
    probe: { selector: submitButton, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "confirm-email-confirming",
    route: confirmLink,
    mock: [holdConfirm],
    steps: [confirmReady, fillSignUpPassword, submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },
  { name: "confirm-email-broken", route: "/confirm-email", ready: { text: "This link is broken or has expired" } },
  {
    name: "confirm-email-expired",
    route: confirmLink,
    mock: [authAt("confirm-email", 401, { code: "TOKEN_EXPIRED", message: "Token expired" })],
    steps: [confirmReady, fillSignUpPassword, submit],
    ready: { text: "This link is broken or has expired" },
  },
  {
    name: "confirm-email-failed",
    route: confirmLink,
    mock: [{ url: confirmPost, status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [confirmReady, fillSignUpPassword, submit],
    ready: { text: "Couldn't confirm your email. Check your connection and try again." },
  },
  {
    name: "confirm-email-wrong-password",
    route: confirmLink,
    mock: [authAt("confirm-email", 400, { code: "INVALID_PASSWORD", message: "Invalid password" })],
    steps: [confirmReady, fillPassword, submit],
    ready: { text: "That's not the password you signed up with." },
  },

  // ---- F3 slice 4, signed in, through tools/ui-session.mjs's proxy (http://127.0.0.1:3100, like the library's):
  // the Account page. Delete is always mocked, and its password is never the session account's (a real delete
  // would be refused). ----
  { name: "account", route: "/account", steps: accountReady, ready: { selector: "main dd.acct-value:not([aria-busy])" } },
  {
    name: "account-wrong-password",
    route: "/account",
    mock: [authAt("delete-user", 400, { code: "INVALID_PASSWORD", message: "Invalid password" })],
    steps: [...accountReady, fillPassword, deleteSubmit],
    ready: { text: "Password is wrong" },
  },
  {
    name: "account-deleting",
    route: "/account",
    mock: [{ url: "**/api/auth/delete-user", hold: true }],
    steps: [...accountReady, fillPassword, deleteSubmit, spinner],
    ready: { selector: 'main .acct-delete button[aria-busy="true"]' },
  },

  // ---- F7 slice 3, signed in, through tools/ui-session.mjs's proxy: Account's stats and Change Password. Seeds:
  // `--seed stats` (the shows' rated episodes plus the sample's films, TV and anime) for account-stats, account-film,
  // and the password states; `--seed none` for account-empty; `--seed unrated` for account-no-ratings; and
  // `--seed stats` on an app with a wrong TMDB key for account-names-missing. Change Password is always mocked: the
  // session account's password never changes. ----
  {
    name: "account-stats",
    route: "/account",
    steps: [...accountReady, { waitFor: 'main .acct-top-eps li:first-child .acct-sub-line:has-text("·")' }],
    ready: { selector: "main .acct-top-eps li:first-child .acct-name a" }, // a show row: the whole row is its link
    probe: { selector: filmTab, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "account-film",
    route: "/account",
    steps: [...accountReady, { click: filmTab }],
    ready: { selector: `${filmTab}[aria-selected="true"]` },
  },
  { name: "account-empty", route: "/account", steps: accountReady, ready: { selector: 'main .acct-stats .acct-line a[href="/library"]' } },
  { name: "account-no-ratings", route: "/account", steps: accountReady, ready: { text: "No rated episodes yet." } },
  // account-stats-error (a failed stats read: "Couldn't load your stats…" and Try Again) has no recipe: the read
  // happens on the server, and no browser mock reaches it (as library-load-failed); view test only.
  {
    name: "account-names-missing",
    route: "/account",
    steps: accountReady,
    ready: { selector: "main .acct-top-eps li:first-child span.acct-still" },
  },
  {
    name: "account-password-success",
    route: "/account",
    mock: [authAt("change-password", 200, { token: null, user: { id: "ui-user" } })],
    steps: [...accountReady, ...fillChange("the current one", "a new password", "a new password"), changeSubmit],
    ready: { text: "Password changed. Other devices are signed out." },
  },
  {
    name: "account-password-wrong",
    route: "/account",
    mock: [authAt("change-password", 400, { code: "INVALID_PASSWORD", message: "Invalid password" })],
    steps: [...accountReady, ...fillChange("not the password", "a new password", "a new password"), changeSubmit],
    ready: { text: "That's not your current password." },
  },
  {
    name: "account-password-mismatch",
    route: "/account",
    mock: [{ url: "**/api/auth/change-password", hold: true }], // refused before sending; never sent
    steps: [...accountReady, ...fillChange("the current one", "a new password", "another password"), changeSubmit],
    ready: { text: "Passwords don't match" },
  },
  {
    name: "account-password-too-many",
    route: "/account",
    mock: [authAt("change-password", 429, { message: "Too many requests. Please try again later." })],
    steps: [...accountReady, ...fillChange("the current one", "a new password", "a new password"), changeSubmit],
    ready: { text: "Too many attempts. Wait a few seconds and try again." },
  },
  {
    name: "account-password-busy",
    route: "/account",
    mock: [{ url: "**/api/auth/change-password", hold: true }],
    steps: [...accountReady, ...fillChange("the current one", "a new password", "a new password"), changeSubmit, spinner],
    ready: { selector: 'main .acct-password button[aria-busy="true"] [data-slot="spinner"]' },
  },

  // ---- F3b slice 5, signed in, through tools/ui-session.mjs's proxy (http://127.0.0.1:3100): the confirm page with
  // another account signed in (the token's new@example.test isn't the session's ui-…@example.test), and the library
  // after a confirm. The confirm POST is held, never sent. ----
  {
    name: "confirm-email-switch",
    route: confirmLink,
    mock: [holdConfirm],
    steps: [confirmReady],
    ready: { text: "You're signed in as" },
  },
  { name: "library-verified", route: "/library?verified=1", steps: [libraryReady], ready: { text: "Email confirmed." } },

  // ---- F4 slice 4, signed in through tools/ui-session.mjs's proxy started with --seed many (60 entries; port 3100):
  // the controls row, the filtered-empty state, the pager and the after-add notices. The add recipes really add a
  // title the seed doesn't hold to the session's throwaway account (a real TMDB id, so the server's check passes);
  // a second run finds it there and answers the same. Its search reply is mocked. ----
  { name: "library-filtered", route: "/library?medium=film&status=watched&sort=title", steps: [libraryReady], ready: { selector: card } },
  { name: "library-filtered-empty", route: "/library?status=watchlist&unrated=1", steps: [libraryReady], ready: { text: "No titles match these filters" } },
  { name: "library-paged", route: "/library?page=2", steps: [libraryReady], ready: { selector: 'main nav[aria-label="Pages"] a[aria-current="page"]' } },
  {
    name: "library-added",
    route: "/library",
    mock: [json({ results: [title("movie", 11, "Star Wars", 1977, "Film")] })],
    steps: addAndWait("Star Wars"),
    ready: { text: "Added Star Wars · page" },
  },
  {
    name: "library-added-hidden",
    route: "/library?medium=tv",
    mock: [json({ results: [title("movie", 597, "Titanic", 1997, "Film")] })],
    steps: addAndWait("Titanic"),
    ready: { text: "of all titles" },
  },

  // ---- F5 slice 5, signed in through tools/ui-session.mjs --seed shows (port 3100): the show page's states, its way
  // in from the edit panel, and the library cards' progress lines. show-tmdb-down runs against an app started with a
  // wrong TMDB key (the seed still reads TMDB with the right one). ----
  {
    name: "show",
    route: "/library",
    steps: openShow("Severance"),
    ready: { selector: nextTick },
    probe: { selector: nextTick, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "show-loading",
    route: "/library",
    mock: [{ url: showRoute, hold: true }], // the page never arrives: its loading state stays in place
    // The arrow, not the bar's middle: on a phone Next's dev "Cache disabled" badge (from the held route) covers that.
    steps: [...openShowPanel("Severance"), { click: "a.lib-handle svg:visible >> nth=-1" }],
    ready: { selector: ".show-arriving .show-skeleton-row:first-child" },
  },
  {
    name: "show-season-loading",
    route: "/library",
    mock: [{ url: showWrites, hold: true }],
    steps: [...openShow("Severance"), { click: 'main button.show-season-toggle[aria-expanded="false"]:has-text("Season 1")' }],
    ready: { selector: 'main section[aria-busy="true"] .show-skeleton-row:first-child' },
  },
  {
    name: "show-new-season",
    route: "/library",
    steps: openShow("Arcane"),
    ready: { selector: 'main .show-progress .show-label:has-text("New Season")' },
  },
  // Nothing to edit on the Watchlist: no ring, no take (AC11d).
  {
    name: "show-watchlist",
    route: "/library",
    steps: openShow("Mushi-Shi"),
    ready: { selector: 'main .show-head:not(:has(.show-ring, .show-take)) .show-segments' },
  },
  { name: "show-finished", route: "/library", steps: openShow("Breaking Bad"), ready: { text: "62 of 62 aired episodes" } },
  {
    name: "show-one-season",
    route: "/library",
    steps: openShow("Chernobyl"),
    ready: { selector: 'main .show-progress-title:has-text("Ep 3")' },
  },
  {
    name: "show-no-specials",
    route: "/library",
    steps: openShow("Stranger Things"),
    ready: { selector: 'main .show-progress-title:has-text("S1E8")' },
  },
  { name: "show-tmdb-down", route: "/library", steps: openShow("Severance"), ready: { text: "Episode list unavailable right now" } },
  // F5b slice U2: the rating and take edited in place (AC11d) and Watching refused on a caught-up show (AC11j).
  {
    name: "show-rating-editing",
    route: "/library",
    steps: [...openShow("Severance"), { click: ring }],
    ready: { selector: "main input.show-ring-input:focus" },
  },
  {
    name: "show-take-editing",
    route: "/library",
    steps: [...openShow("Severance"), { click: "main button.show-take-btn" }],
    ready: { selector: "main .show-take-form textarea:focus" },
  },
  {
    // Chernobyl has no take; its rating is cleared through a mocked save, so "Rate" and "Add Your Take" both show.
    name: "show-empty-rating-take",
    route: "/library",
    mock: [{ url: showWrites, status: 200, body: fieldSaved, contentType: "text/x-component" }],
    steps: [...openShow("Chernobyl"), { click: ring }, { fill: ["main input.show-ring-input", ""] }, { press: "Enter" }, { waitGone: "main input.show-ring-input" }],
    ready: { selector: "main .show-head:has(button.show-take-empty) button.show-ring-empty" },
  },
  {
    name: "show-refusal",
    route: "/library",
    mock: [{ url: showWrites, status: 200, body: caughtUp, contentType: "text/x-component" }],
    steps: [...openShow("Breaking Bad"), { click: statusPick("Watching") }],
    ready: { selector: 'main .show-refusal:has-text("Untick an episode to move back to Watching")' },
  },
  {
    name: "show-tick-failed",
    route: "/library",
    mock: [{ url: showWrites, status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [...openShow("Severance"), { click: nextTick }],
    ready: { text: "Couldn't save S2E6. Check your connection and try again." },
  },
  {
    name: "show-confirm",
    route: "/library",
    steps: [...openShow("Severance"), { click: statusPick("Watchlist") }], // the server answers with the counts
    // Focus starts on Cancel, ringed.
    ready: { selector: '[role="alertdialog"] [data-slot="alert-dialog-cancel"]:focus' },
  },
  {
    name: "show-confirm-stale",
    route: "/library",
    // Every move to Watchlist answers "confirm-needed" (as when a second tab ticked meanwhile), so OK asks again.
    mock: [{ url: showWrites, status: 200, body: staleConfirm, contentType: "text/x-component" }],
    steps: [...openShow("Severance"), { click: statusPick("Watchlist") }, { waitFor: '[role="alertdialog"] button:has-text("Move to Watchlist")' },
      { click: '[role="alertdialog"] button:has-text("Move to Watchlist")' }],
    ready: { text: "Your progress changed. Check the numbers and confirm again." },
  },
  {
    // The editor in its own row under Season 2's head: "Season Rating", "0.0–10.0", the box and its error.
    name: "show-rating-error",
    route: "/library",
    steps: [...openShow("Severance"), { click: 'role=button[name="Rate Season 2"]' },
      { fill: ['role=textbox[name="Season 2 Rating"]', "11"] }, { press: "Enter" }],
    ready: { selector: 'main form.show-rate-form [role="alert"]:has-text("Use 0.0 to 10.0 with one decimal")' },
  },
  {
    // "Mark season watched" on a folded season (Stranger Things' Season 3), the save held: pending, label kept.
    name: "show-marking",
    route: "/library",
    mock: [{ url: showWrites, hold: true }],
    steps: [...openShow("Stranger Things"), { click: 'role=button[name="Mark Season 3 Watched"]' }, spinner],
    ready: { selector: 'main button.show-mark[aria-busy="true"] [data-slot="spinner"]' },
  },
  // ---- F5b slice U1, the same session: the episode rows' stills, descriptions and row actions. ----
  {
    // TMDB's image server answers 404 for every still (w300), so each row shows its numbered tile, as an episode
    // TMDB has no still for does.
    name: "show-no-stills",
    route: "/library",
    mock: [{ url: "https://image.tmdb.org/t/p/w300/**", status: 404, body: "Not Found", contentType: "text/plain" }],
    steps: openShow("Severance"),
    ready: { selector: "main li.show-ep-next .show-still-tile" },
  },
  {
    // Mushi-Shi's long descriptions: the first cut one opened with "More" ("Less" now).
    name: "show-description-open",
    route: "/library",
    steps: [...openShow("Mushi-Shi"), { click: "main .show-eps button.show-desc-toggle >> nth=0" }],
    ready: { selector: 'main .show-eps button.show-desc-toggle[aria-expanded="true"]' },
  },
  {
    // Touch (375 and 768, no hover): the next row's "⋯" menu open over its button (the menu is portalled out of
    // <main>). At 1440 (a fine pointer, no "⋯") a click on the row's date leaves the pointer on the row, so its
    // Tick Up to Here shows.
    name: "show-row-menu",
    route: "/library",
    steps: [...openShow("Severance"),
      { click: "main li.show-ep-next button.show-ep-more, main li.show-ep-next:not(:has(.show-ep-more)) .show-ep-date" }],
    ready: { selector: '[role="menu"], main li.show-ep-next:hover .show-upto' },
  },
  // ---- F6 slice 4, the same session (--seed shows): Seasons | Ratings, the ratings table, the rating input, the untick
  // confirm, the tie prompt and the cards' favourite lines. show-ratings-tmdb-down runs with show-tmdb-down's wrong key. ----
  {
    name: "show-ratings",
    route: "/library",
    steps: openRatings("Severance"),
    ready: { selector: firstRatedCell },
    probe: { selector: firstRatedCell, hover: [100, 200], press: [80, 150], state: [150, 300] },
  },
  {
    name: "show-ratings-popover",
    route: "/library",
    // Its season is read for the episode's name as the input opens.
    steps: [...openRatings("Severance"), { click: firstRatedCell }, { waitFor: '.show-rate-pop-title:has-text("S1E1 ·")' }],
    ready: { selector: ".show-rate-pop input.show-rate-input:focus" },
  },
  {
    name: "show-ratings-watchlist",
    route: "/library",
    steps: openRatings("Mushi-Shi"),
    ready: { text: "Start Watching to rate episodes." },
  },
  {
    name: "show-ratings-tmdb-down",
    route: "/library",
    steps: openRatings("Severance"),
    ready: { text: "Ratings are read-only while the episode list is unavailable." },
  },
  {
    // Hunter x Hunter's 62-episode first season wraps into columns of 25.
    name: "show-ratings-wrap",
    route: "/library",
    steps: openRatings("Hunter x Hunter"),
    ready: { selector: 'main .show-rt-season:has-text("26–50")' },
  },
  {
    name: "show-untick-confirm",
    route: "/library",
    mock: [{ url: showWrites, status: 200, body: untickConfirm, contentType: "text/x-component" }],
    steps: [...openShow("Severance"), { click: ratedTick }],
    ready: { selector: '[role="alertdialog"]:has-text("Its rating 9.6 goes too.") [data-slot="alert-dialog-cancel"]:focus' },
  },
  {
    name: "show-tie-prompt",
    route: "/library",
    mock: [{ url: showWrites, status: 200, body: seasonTie, contentType: "text/x-component" }],
    steps: [...openShow("Severance"), { click: 'role=button[name="Rate Season 2"]' },
      { fill: ['role=textbox[name="Season 2 Rating"]', "8.8"] }, { press: "Enter" }],
    ready: { selector: '[role="alertdialog"]:has-text("share your top rating")' },
  },
  {
    // Severance (with a take): only its favourite episode; Hunter x Hunter (no take, no favourites): its top-rated
    // episode, then its top-rated season.
    name: "library-show-extras",
    route: "/library",
    steps: [libraryReady],
    ready: { selector: `${showCard("Hunter x Hunter")} .lib-extra:has-text("Season 1 · 9.1")` },
  },
  { name: "library-show-progress", route: "/library", steps: [libraryReady], ready: { text: "Watched Up to S2E5" } },
  { name: "library-show-one-season", route: "/library", steps: [libraryReady], ready: { text: "Watched Up to Ep 3" } },
  // F5b AC11i: Arcane's card (Watching, the seed's New Season flag) carries the New Season label under its progress.
  {
    name: "library-show-new-season",
    route: "/library",
    steps: [libraryReady],
    ready: { selector: `${showCard("Arcane")} .lib-details .lib-card-label-new:has-text("New Season")` },
  },
  // F5b AC11i, the contract's "library labels on cards" state: whichever cards carry a label (with --seed shows,
  // Arcane's New Season; Caught Up and New Episode need the nightly job, so view tests cover them).
  { name: "library-labels", route: "/library", steps: [libraryReady], ready: { selector: "main li:has(.lib-card-label) .lib-card-label" } },
  // F5b AC11a: a show's edit panel open, 40% wide from 768px (576px at 1440), with the thinner Open Show handle.
  {
    name: "library-panel-open",
    route: "/library",
    steps: openShowPanel("Severance"),
    ready: { selector: '[data-slot="drawer-popup"][data-open] a.lib-handle' },
  },
  {
    name: "edit-panel-show",
    route: "/library",
    steps: openShowPanel("Severance"),
    ready: { selector: "a.lib-handle" },
  },

  // ---- The themed Sort (fix/themed-sort-and-accents): the library with the Sort list open, its pick checked. ----
  {
    name: "sort-open",
    route: "/library",
    steps: [libraryReady, { click: "main .lib-sort-trigger" }],
    ready: { selector: '[data-slot="select-content"]' }, // no probe: the open list is modal (the library recipe's probes)
  },

  // ---- Demo account (demo-account slice 4): the app on DEMO_ENABLED=true. landing-demo, demo-busy and demo-error run
  // signed out; demo-library and demo-account need a signed-in demo session (a demo minted once, its cookie added by a
  // local proxy, as ui-session's). The demo POST is always mocked or held here: a real start never runs. ----
  {
    name: "landing-demo",
    route: "/",
    steps: scrollThrough, // the rows and wall play their entrance, then back to the hero for the probe
    ready: { selector: heroDemo },
    probe: { selector: heroDemo, hover: [150, 250], press: [80, 160] },
  },
  {
    // On sign-in, so the held start shows the form locked beside it.
    name: "demo-busy",
    route: "/sign-in",
    mock: [botIdChallenge, { url: demoPost, hold: true }],
    steps: [appReady, { waitFor: signInDemo }, { click: signInDemo }, spinner],
    ready: { selector: `${signInDemo}[aria-busy="true"]` },
  },
  {
    name: "demo-error",
    route: "/sign-in",
    mock: [botIdChallenge, { url: demoPost, status: 503, body: JSON.stringify({ message: "Demo is busy, try again later" }), contentType: "application/json" }],
    steps: [appReady, { waitFor: signInDemo }, { click: signInDemo }],
    ready: { selector: 'main .demo-alert:has-text("Demo is busy, try again later")' },
  },
  { name: "demo-library", route: "/library", steps: [libraryReady], ready: { selector: '.demo-bar:has-text("adds left")' } },
  { name: "demo-account", route: "/account", steps: accountReady, ready: { selector: "main .acct-delete .acct-unavailable" } },
];

export default states;
