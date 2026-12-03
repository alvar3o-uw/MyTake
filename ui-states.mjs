// ui-check recipes for the library screen (DESIGN.md "States"). Run against tools/ui-session.mjs's signed-in proxy:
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
];

export default states;
