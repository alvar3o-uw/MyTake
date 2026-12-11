// ui-check recipes (DESIGN.md "States"). The library's run against tools/ui-session.mjs's signed-in proxy:
// the sample library for most states, `--seed none` for library-empty, and an app on a wrong TMDB key for
// title-unavailable. Search replies are mocked with made-up titles; the logged one reuses a sample entry's id.
// The first card. Selectors must match one element; scoping to <main> skips the hidden copy React streams in.
const card = 'main li:first-child > [data-slot="entry-card"]';
const addField = "#add-q";
const sortTrigger = "main .lib-sort-trigger";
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
const openFirst = [{ click: card }];
// The panel slides (or, with reduced motion, fades) in over --mt-state; capture it once it has finished opening.
// The main state waits too, so the streamed list has settled before the probe locates its card.
const settle = { wait: 600 };

// Slice 5's helpers. Better Auth's client posts to /api/auth/<sign-up|sign-in>/email; its refusals are mocked.
// Page down through the landing so each row and poster plays its entrance, then back to the top for the capture.
const scrollThrough = [
  ...Array.from({ length: 12 }, () => [{ press: "PageDown" }, { wait: 150 }]).flat(),
  { wait: 1000 }, { press: "Home" }, { wait: 1000 },
];
const submitButton = 'main button[type="submit"]';
const submit = { click: submitButton };
const spinner = { wait: 400 }; // the spinner shows after 200 ms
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

// F3b slice 5's helpers: a made-up confirm token shaped like Better Auth's (base64url header and public payload for
// new@example.test, then a signature no secret made), and the confirm POST, which every recipe that can click
// "Confirm email" mocks: a real one never reaches the app.
const madeUpToken = [
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
  "eyJlbWFpbCI6Im5ld0BleGFtcGxlLnRlc3QiLCJ1c2VySWQiOiJ1aS11c2VyIiwiZXhwIjo0MTAyNDQ0ODAwfQ",
  "uiCheckMadeUpSignature",
].join(".");
const confirmLink = `/confirm-email#token=${madeUpToken}`;
const confirmPost = "**/api/auth/confirm-email";
const holdConfirm = { url: confirmPost, hold: true };

// F4 slice 4's helper: search, pick and add a title (Enter in the rating field submits; at 375 next dev's badge sits
// over the sheet's "Add to library"), then wait out the save and the panel's exit. The add clears the Add field, so
// its results stay closed when focus returns to it.
const addAndWait = (name) => [
  settle, { fill: [addField, name.toLowerCase()] }, { click: `[role=option]:has-text("${name}")` }, settle,
  { click: 'role=textbox[name="Rating"]' }, { press: "Enter" }, { wait: 3000 },
];

const states = [
  {
    name: "library",
    route: "/library",
    steps: [settle],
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
    ready: { text: "In library" },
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
    name: "add-panel",
    route: "/library",
    mock: [results],
    steps: [{ fill: [addField, "frost"] }, { click: '[role=option]:has-text("Frost Garden")' }, settle],
    ready: { text: "Add to library" },
  },
  { name: "edit-panel", route: "/library", steps: [...openFirst, settle], ready: { text: "Save changes" } },
  {
    name: "saving",
    route: "/library",
    mock: [{ url: saveAction, hold: true }],
    steps: [...openFirst, { click: 'role=button[name="Save changes"]' }],
    ready: { selector: 'button[aria-busy="true"]' },
  },
  {
    name: "save-failed",
    route: "/library",
    mock: [{ url: saveAction, status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [...openFirst, { click: 'role=button[name="Save changes"]' }],
    ready: { text: "Couldn't save. Check your connection and try again." },
  },
  {
    name: "delete-confirm",
    route: "/library",
    steps: [...openFirst, { click: 'role=button[name="Delete"]' }],
    ready: { text: "Delete this entry?" },
  },
  { name: "title-unavailable", route: "/library", ready: { text: "Title unavailable right now" } },
  {
    name: "sign-out-failed",
    route: "/library",
    mock: [{ url: "**/api/auth/sign-out", status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [settle, { click: 'role=button[name="Sign out"]' }],
    ready: { text: "Couldn't sign out. Try again." },
  },

  // ---- Signed out, straight on the app's port: the landing, sign-up, sign-in and About (slice 5) ----
  // The landing's rows and wall rise as they scroll into view, so its recipes page down through it first and capture
  // them shown. landing-tmdb-down runs against an app started with a wrong TMDB key.
  { name: "landing", route: "/", steps: scrollThrough, ready: { selector: "ol.land-wall > li:last-child" } },
  { name: "landing-tmdb-down", route: "/", steps: scrollThrough, ready: { text: "Title unavailable right now" } },
  // settle: let hydration finish before the capture, whose caret hiding writes an inline style on the fields that a
  // hydration in progress reads as a mismatch.
  { name: "sign-up", route: "/sign-up", steps: [settle], ready: { text: "Sign up for MyTake" } },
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
    steps: [settle], // let hydration finish before the probe locates the submit
    ready: { text: "Sign in to MyTake" },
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
  { name: "about", route: "/about", ready: { text: "About MyTake" } },

  // ---- F3 slice 4, signed out, straight on the app's port (http://127.0.0.1:3000): forgot password, set a new
  // password, sign-in after a reset, the landing after a delete. Better Auth's client posts to
  // /api/auth/request-password-reset and /api/auth/reset-password and reads /api/auth/get-session; those are mocked,
  // and the token in the reset link is made up. ----
  { name: "forgot-password", route: "/forgot-password", ready: { text: "Reset your password" } },
  {
    name: "forgot-password-sent",
    route: "/forgot-password",
    mock: [authAt("request-password-reset", 200, { status: true, message: "If this email exists in our system, check your email for the reset link" })],
    steps: [fillEmail, submit],
    ready: { text: "Check your email" },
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
    steps: [settle], // let hydration read the fragment before the probe locates the submit
    ready: { text: "Save new password" },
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
  { name: "sign-in-reset-done", route: "/sign-in?reset=done", ready: { text: "Password changed. Sign in with your new password." } },
  { name: "landing-account-deleted", route: "/?account=deleted", steps: scrollThrough, ready: { text: "Your account was deleted." } },

  // ---- F3b slice 5, signed out, straight on the app's port (http://127.0.0.1:3000): sign-up's "Check your email"
  // and 503, sign-in's unconfirmed 403 and its notice, and /confirm-email. Every auth reply is mocked; the confirm
  // link's token is made up. ----
  {
    name: "sign-up-sent",
    route: "/sign-up",
    mock: [auth("sign-up", 200, { status: true })],
    steps: [...fillIn("new@example.test", "long enough"), submit],
    ready: { text: "Check your email" },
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
    steps: [settle], // as sign-up's
    ready: { text: "Email confirmed. Sign in." },
  },
  {
    name: "confirm-email",
    route: confirmLink,
    mock: [holdConfirm], // the probe's click
    steps: [settle], // let hydration read the fragment before the probe locates the button
    ready: { text: "to finish signing up." },
    probe: { selector: submitButton, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
  {
    name: "confirm-email-confirming",
    route: confirmLink,
    mock: [holdConfirm],
    steps: [settle, submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },
  { name: "confirm-email-broken", route: "/confirm-email", ready: { text: "This link is broken or has expired" } },
  {
    name: "confirm-email-expired",
    route: confirmLink,
    mock: [authAt("confirm-email", 401, { code: "TOKEN_EXPIRED", message: "Token expired" })],
    steps: [settle, submit],
    ready: { text: "This link is broken or has expired" },
  },
  {
    name: "confirm-email-failed",
    route: confirmLink,
    mock: [{ url: confirmPost, status: 500, body: "Internal Server Error", contentType: "text/plain" }],
    steps: [settle, submit],
    ready: { text: "Couldn't confirm your email. Check your connection and try again." },
  },

  // ---- F3 slice 4, signed in, through tools/ui-session.mjs's proxy (http://127.0.0.1:3100, like the library's):
  // the Account page. Delete is always mocked, and its password is never the session account's (a real delete
  // would be refused). ----
  { name: "account", route: "/account", ready: { selector: "main dd.acct-value:not([aria-busy])" } },
  {
    name: "account-wrong-password",
    route: "/account",
    mock: [authAt("delete-user", 400, { code: "INVALID_PASSWORD", message: "Invalid password" })],
    steps: [settle, fillPassword, submit], // settle: the email streams in after the session check
    ready: { text: "Password is wrong" },
  },
  {
    name: "account-deleting",
    route: "/account",
    mock: [{ url: "**/api/auth/delete-user", hold: true }],
    steps: [settle, fillPassword, submit, spinner],
    ready: { selector: 'main button[aria-busy="true"]' },
  },

  // ---- F3b slice 5, signed in, through tools/ui-session.mjs's proxy (http://127.0.0.1:3100): the confirm page with
  // another account signed in (the token's new@example.test isn't the session's ui-…@example.test), and the library
  // after a confirm. The confirm POST is held, never sent. ----
  {
    name: "confirm-email-switch",
    route: confirmLink,
    mock: [holdConfirm],
    steps: [settle],
    ready: { text: "You're signed in as" },
  },
  { name: "library-verified", route: "/library?verified=1", steps: [settle], ready: { text: "Email confirmed." } },

  // ---- F4 slice 4, signed in through tools/ui-session.mjs's proxy started with --seed many (60 entries; port 3100):
  // the controls row, the filtered-empty state, the pager and the after-add notices. The add recipes really add a
  // title the seed doesn't hold to the session's throwaway account (a real TMDB id, so the server's check passes);
  // a second run finds it there and answers the same. Its search reply is mocked. ----
  { name: "library-filtered", route: "/library?medium=film&status=watched&sort=title", steps: [settle], ready: { selector: card } },
  { name: "library-filtered-empty", route: "/library?status=watchlist&unrated=1", steps: [settle], ready: { text: "No titles match these filters" } },
  { name: "library-paged", route: "/library?page=2", steps: [settle], ready: { selector: 'main nav[aria-label="Pages"] a[aria-current="page"]' } },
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

  // ---- The themed Sort (fix/themed-sort-and-accents): the library with the Sort list open, its pick checked. ----
  {
    name: "sort-open",
    route: "/library",
    steps: [settle, { click: sortTrigger }],
    ready: { selector: '[data-slot="select-content"]' },
    probe: { selector: sortTrigger, hover: [150, 250], press: [100, 150], state: [200, 300] },
  },
];

export default states;
