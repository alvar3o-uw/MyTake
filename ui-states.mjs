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
  { name: "sign-up", route: "/sign-up", ready: { text: "Sign up for MyTake" } },
  {
    name: "sign-up-field-errors",
    route: "/sign-up",
    steps: [...fillIn("name@", "short"), submit],
    ready: { text: "Use at least 8 characters" },
  },
  {
    name: "sign-up-email-taken",
    route: "/sign-up",
    mock: [auth("sign-up", 422, { code: "USER_ALREADY_EXISTS", message: "User already exists" })],
    steps: [...fillIn("taken@example.test", "long enough"), submit],
    ready: { text: "An account with this email already exists." },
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
];

export default states;
