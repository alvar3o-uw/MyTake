// The show page's episode rows and season tools (F5b UI PR, slice U1): stills and descriptions (AC11c), the row
// actions on a fine pointer and in the touch "⋯" menu (AC11b), Tick Up to Season (AC11l), and an open season's list
// staying on screen when the refreshed page moves its open season (AC13).
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, setShowStatusAction, tickUpToHereAction, tickUpToSeasonAction, untickEpisodeAction,
  untickFromHereAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonOne, seasonTwo, SHOW_ID, specialsList, watching, watchlist, seasonFetchedAt, seasonReadFields, tickCoverage, allAired, readCoverage, untickCoverage, pageCoverage } from "./show-fixtures";
import { renderShow } from "./render-show";

vi.mock("@/app/actions/entries", async () => (await import("./show-action-mocks")).mockShowActions());
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const untick = vi.mocked(untickEpisodeAction);
const upTo = vi.mocked(tickUpToHereAction);
const untickFrom = vi.mocked(untickFromHereAction);
const upToSeason = vi.mocked(tickUpToSeasonAction);
const setStatus = vi.mocked(setShowStatusAction);
const loadSeason = vi.mocked(loadShowSeasonAction);

const entry = (status: "watchlist" | "watching" | "watched" = "watching", progressRevision = 2) => ({
  id: SHOW_ID, userId: "u1", headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, mediaType: "tv" as const, tmdbId: 98124002, status, rating: 91, take: null,
  progressRevision, createdAt: new Date(), updatedAt: new Date(),
});

beforeEach(() => {
  for (const action of [untick, upTo, untickFrom, upToSeason, setStatus, loadSeason]) action.mockReset();
});

const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const row = (name: string) => box(name).closest("li")!;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const tick = ({ id, seasonNumber, episodeNumber }: { id: number; seasonNumber: number; episodeNumber: number }) =>
  ({ tmdbEpisodeId: id, seasonNumber, episodeNumber });

/** A touch screen: `(hover: none)` matches. */
function touchScreen() {
  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query.includes("hover: none") || query.includes("min-width") });
  onTestFinished(() => { window.matchMedia = matchMedia; });
}

/** jsdom lays nothing out: a description longer than 80 characters reads as cut at 2 lines. */
function cutLongDescriptions() {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) { return (this.textContent?.length ?? 0) > 80 ? 60 : 40; },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 40 });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  });
}

// ---------- AC11c: stills and descriptions ----------

const LONG = "Mark returns to work under different circumstances. Secrets from the world outside come to light at last.";
const withMedia: ShowView = {
  ...watching,
  openSeason: {
    seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false,
    episodes: seasonTwo.map((one, index) => ({
      ...one,
      stillUrl: index === 1 ? null : `https://image.tmdb.org/t/p/w300/still-${one.episodeNumber}.jpg`,
      overview: index === 0 ? LONG : index === 1 ? "A short one." : index === 2 ? null : "Not out yet.",
    })),
  },
};

test("AC11c: each row shows its still, or a tile with the episode number when there is none", async () => {
  await renderShow(withMedia);

  const still = row("S2E1 · Second Draft").querySelector("img.show-still")!;
  expect(still.getAttribute("src")).toBe("https://image.tmdb.org/t/p/w300/still-1.jpg");
  expect(still.getAttribute("alt")).toBe(""); // decorative: the row's name says which episode
  const tile = row("S2E2 · Crease").querySelector(".show-still")!;
  expect(tile.tagName).toBe("SPAN");
  expect(tile.textContent).toBe("E2");
  expect(tile.getAttribute("aria-hidden")).toBe("true");
});

test("AC11c: a still that fails to load gives way to the numbered tile", async () => {
  await renderShow(withMedia);

  const still = row("S2E3 · Attic Window").querySelector("img.show-still")!;
  await act(async () => { still.dispatchEvent(new Event("error")); });
  expect(row("S2E3 · Attic Window").querySelector("img.show-still")).toBeNull();
  expect(row("S2E3 · Attic Window").querySelector(".show-still")!.textContent).toBe("E3");
});

test("AC11c: descriptions are cut to 2 lines, with More / Less only when cut", async () => {
  cutLongDescriptions();
  const { user } = await renderShow(withMedia);

  const long = row("S2E1 · Second Draft");
  const text = within(long).getByText(LONG);
  expect(text.classList.contains("show-ep-desc")).toBe(true);
  const more = within(long).getByRole("button", { name: "More, S2E1" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.getAttribute("aria-controls")).toBe(text.id);
  expect(within(row("S2E2 · Crease")).getByText("A short one.")).toBeTruthy();
  expect(within(row("S2E2 · Crease")).queryByRole("button", { name: /^(More|Less)/ })).toBeNull(); // not cut
  expect(row("S2E3 · Attic Window").querySelector(".show-ep-desc")).toBeNull(); // no overview

  await user.click(more);
  const less = within(long).getByRole("button", { name: "Less, S2E1" });
  expect(less.getAttribute("aria-expanded")).toBe("true");
  expect(text.hasAttribute("data-open")).toBe(true);
  await user.click(less);
  expect(within(long).getByRole("button", { name: "More, S2E1" }).getAttribute("aria-expanded")).toBe("false");
  expect(text.hasAttribute("data-open")).toBe(false);
});

/** jsdom has no animations: records each height one, and `finish()` ends it. */
function recordGrowth() {
  const runs: { heights: unknown[]; cancel: ReturnType<typeof vi.fn>; finish: () => void }[] = [];
  HTMLElement.prototype.animate = vi.fn((keyframes: Keyframe[]) => {
    const animation = Object.assign(new EventTarget(), { cancel: vi.fn() });
    runs.push({
      heights: keyframes.map((frame) => frame.height), cancel: animation.cancel,
      finish: () => animation.dispatchEvent(new Event("finish")),
    });
    return animation as unknown as Animation;
  }) as unknown as typeof HTMLElement.prototype.animate;
  // Heights: 40px cut to 2 lines, 100px open.
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { height: this.hasAttribute("data-open") ? 100 : 40 } as DOMRect;
  });
  const style = window.getComputedStyle;
  const computed = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
    element.classList.contains("show-ep-desc") ? ({ lineHeight: "20px" } as CSSStyleDeclaration) : style(element, pseudo));
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    rect.mockRestore();
    computed.mockRestore();
  });
  return runs;
}

test("More grows the description open, and Less shrinks it before cutting the text", async () => {
  cutLongDescriptions();
  const runs = recordGrowth();
  const { user } = await renderShow(withMedia);
  const long = row("S2E1 · Second Draft");
  const text = within(long).getByText(LONG);

  await user.click(within(long).getByRole("button", { name: "More, S2E1" }));
  expect(runs.map((run) => run.heights)).toEqual([["40px", "100px"]]);

  await user.click(within(long).getByRole("button", { name: "Less, S2E1" }));
  expect(runs[0].cancel).toHaveBeenCalled();
  expect(runs[1].heights).toEqual(["100px", "40px"]);
  expect(within(long).getByRole("button", { name: "More, S2E1" }).getAttribute("aria-expanded")).toBe("false");
  expect(text.hasAttribute("data-open")).toBe(true); // the full text stays until it has shrunk
  await act(async () => { runs[1].finish(); });
  expect(text.hasAttribute("data-open")).toBe(false);
});

test("More and Less don't animate from the keyboard or under reduced motion", async () => {
  cutLongDescriptions();
  const runs = recordGrowth();
  const { user } = await renderShow(withMedia);
  const long = row("S2E1 · Second Draft");
  const text = within(long).getByText(LONG);

  within(long).getByRole("button", { name: "More, S2E1" }).focus();
  await user.keyboard("{Enter}");
  expect(text.hasAttribute("data-open")).toBe(true);
  await user.keyboard("{Enter}");
  expect(text.hasAttribute("data-open")).toBe(false);

  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query.includes("reduce") || query.includes("min-width") });
  onTestFinished(() => { window.matchMedia = matchMedia; });
  await user.click(within(long).getByRole("button", { name: "More, S2E1" }));
  expect(text.hasAttribute("data-open")).toBe(true);
  await user.click(within(long).getByRole("button", { name: "Less, S2E1" }));
  expect(text.hasAttribute("data-open")).toBe(false);
  expect(runs).toEqual([]);
});

test("an open description loses Less when a wider layout fits it in 2 lines, and gets it back when it doesn't", async () => {
  cutLongDescriptions();
  recordGrowth(); // line height 20px: 2 lines are 40px
  const resized = new Set<() => void>();
  const Observer = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(private readonly callback: () => void) {}
    observe() { resized.add(this.callback); }
    unobserve() {}
    disconnect() { resized.delete(this.callback); }
  } as unknown as typeof ResizeObserver;
  onTestFinished(() => { window.ResizeObserver = Observer; });
  const { user } = await renderShow(withMedia);
  const long = row("S2E1 · Second Draft");
  const text = within(long).getByText(LONG);
  const resizeTo = (height: number) => act(async () => {
    Object.defineProperty(text, "scrollHeight", { configurable: true, value: height });
    resized.forEach((callback) => callback());
  });

  await user.click(within(long).getByRole("button", { name: "More, S2E1" }));
  await resizeTo(40);
  expect(within(long).queryByRole("button", { name: /^(More|Less)/ })).toBeNull();
  await resizeTo(60);
  expect(within(long).getByRole("button", { name: "Less, S2E1" }).getAttribute("aria-expanded")).toBe("true");
});

// ---------- AC11b: row actions ----------

test("AC11b: each row offers only the actions that would change something (fine pointer)", async () => {
  await renderShow(watching); // S1 all ticked; S2E1–E2 ticked, E3 next, E4 not aired

  // Ticked rows: everything up to them is ticked, so only Untick from Here.
  expect(button("Untick from Here, S2E1")).toBeTruthy();
  expect(button("Untick from Here, S2E2")).toBeTruthy();
  expect(noButton("Tick Up to Here, S2E1")).toBeNull();
  expect(noButton("Tick Up to Here, S2E2")).toBeNull();
  // The next episode: nothing from it on is ticked, so only Tick Up to Here.
  expect(button("Tick Up to Here, S2E3")).toBeTruthy();
  expect(noButton("Untick from Here, S2E3")).toBeNull();
  // Not aired: neither.
  expect(noButton(/S2E4$/)).toBeNull();
  // A fine pointer gets the buttons themselves, no "⋯".
  expect(noButton(/Actions$/)).toBeNull();
});

test("AC11b: an unticked row before a ticked one offers both actions", async () => {
  const gap: ShowView = { ...watching, coverage: pageCoverage([...seasonOne, seasonTwo[1]].map(tick)), ticks: [...seasonOne, seasonTwo[1]].map(tick) }; // S2E1 unticked, S2E2 ticked
  await renderShow(gap);

  expect(button("Tick Up to Here, S2E1")).toBeTruthy();
  expect(button("Untick from Here, S2E1")).toBeTruthy();
});

test("AC11b: Untick from Here unticks the row and every later tick at once, and rolls back on failure", async () => {
  let settle: (value: Awaited<ReturnType<typeof untickFromHereAction>>) => void = () => {};
  untickFrom.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
  const { user } = await renderShow(watching);

  await user.click(button("Untick from Here, S2E1"));
  expect(Object.fromEntries(untickFrom.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbEpisodeId: "1201" });
  expect([box("S2E1 · Second Draft").checked, box("S2E2 · Crease").checked]).toEqual([false, false]);
  expect(screen.getByText("3 of 3 watched · 2022")).toBeTruthy(); // the earlier season keeps its ticks

  await act(async () => settle({ ok: false, error: "title-unavailable" }));
  expect([box("S2E1 · Second Draft").checked, box("S2E2 · Crease").checked]).toEqual([true, true]);
  expect(screen.getByRole("alert").textContent).toBe("Couldn't save S2E1. TMDB isn't answering, try again in a minute.");
});

test("AC11b: after a pointer lands an action, the row's actions stay hidden until the pointer leaves", async () => {
  upTo.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry() });
  const { user } = await renderShow(watching);

  const next = row("S2E3 · Attic Window");
  await user.click(button("Tick Up to Here, S2E3"));
  await waitFor(() => expect(upTo).toHaveBeenCalledTimes(1));
  // Now ticked, its only action is Untick from Here, which must not appear under the pointer.
  expect(button("Untick from Here, S2E3")).toBeTruthy();
  expect(next.hasAttribute("data-quiet")).toBe(true);
  await user.hover(next); // the button went, so the pointer is over the row itself
  expect(next.hasAttribute("data-quiet")).toBe(true);
  await user.hover(screen.getByRole("heading", { level: 1 })); // then it moves off the row
  expect(next.hasAttribute("data-quiet")).toBe(false);
});

test("AC11b: from the keyboard, an action that goes away hands focus to the row's tick", async () => {
  upTo.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry() });
  const { user } = await renderShow(watching);

  button("Tick Up to Here, S2E3").focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(box("S2E3 · Attic Window")));
  expect(row("S2E3 · Attic Window").hasAttribute("data-quiet")).toBe(false);
});

test("AC11b: on touch, a \"⋯\" button opens the row's actions as a menu", async () => {
  touchScreen();
  upTo.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry() });
  const { user } = await renderShow(watching);

  expect(noButton("Tick Up to Here, S2E3")).toBeNull(); // no hover on touch: no inline buttons
  const more = button("S2E3 Actions");
  expect(more.getAttribute("aria-haspopup")).toBe("menu");
  expect(noButton(/S2E4 Actions/)).toBeNull(); // not aired: nothing to offer

  await user.click(more);
  const menu = await screen.findByRole("menu");
  // F6 slice 4: an unrated aired episode's menu offers Rate too (tests/show-ratings.test.tsx).
  expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Tick Up to Here", "Rate"]);
  await user.click(within(menu).getByRole("menuitem", { name: "Tick Up to Here" }));
  expect(Object.fromEntries(upTo.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbEpisodeId: "1203" });
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  await user.click(button("S2E1 Actions"));
  const ticked = await screen.findByRole("menu");
  expect(within(ticked).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Untick from Here", "Rate"]);
});

// ---------- AC11l: Tick Up to Season ----------

test("Season 2 offers only Tick Up to Season if an aired Season 1 episode is unticked", async () => {
  await renderShow({ ...watching, coverage: pageCoverage(watching.ticks.slice(1)), ticks: watching.ticks.slice(1) });

  expect(button("Tick Up to Season 2")).toBeTruthy();
  expect(noButton("Mark Season 2 Watched")).toBeNull();
  expect(button("Tick Up to Here, S2E3")).toBeTruthy();
});

test("Season 2 offers Mark Season Watched when Season 1 is complete, regardless of Specials", async () => {
  loadSeason.mockResolvedValueOnce({ coverage: readCoverage(specialsList, seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 0, fetchedAt: seasonFetchedAt, episodes: specialsList, unavailable: false, progressRevision: 1,
  });
  const { user } = await renderShow(watching);

  await user.click(button("Specials"));
  const specials = screen.getByRole("region", { name: "Specials" });
  expect(await within(specials).findByText(/Behind the Folds/)).toBeTruthy();
  expect(within(specials).queryByRole("checkbox")).toBeNull();
  expect(within(specials).queryByRole("button", { name: /Mark.*Watched|Tick Up to Season/ })).toBeNull();
  expect(noButton("Tick Up to Season 2")).toBeNull();
  expect(button("Mark Season 2 Watched")).toBeTruthy();
  expect(screen.getByText("All Watched")).toBeTruthy();
});

test("AC11l: Tick Up to Season shows only when an earlier season has an unticked aired episode", async () => {
  await renderShow(watching); // Season 1 all ticked
  expect(noButton(/Tick Up to Season/)).toBeNull();
});

test("AC11l: on a later season, Tick Up to Season sits first in the tools and ticks seasons 1 to N", async () => {
  let settle: (value: Awaited<ReturnType<typeof tickUpToSeasonAction>>) => void = () => {};
  upToSeason.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
  const show: ShowView = { ...watchlist, openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) } };
  const { user } = await renderShow(show); // nothing ticked, Season 2 open, Season 1 not loaded

  expect(noButton("Tick Up to Season 1")).toBeNull(); // nothing before Season 1
  const tools = button("Tick Up to Season 2").closest(".show-season-tools")!;
  expect(tools.firstElementChild).toBe(button("Tick Up to Season 2"));
  expect(noButton(/Tick Up to Season 3/)).toBeNull(); // not aired: no tools

  await user.click(button("Tick Up to Season 2"));
  expect(Object.fromEntries(upToSeason.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702" });
  // The loaded season's aired episodes tick at once; the button stays, pending, until the reply.
  expect([box("S2E1 · Second Draft").checked, box("S2E3 · Attic Window").checked, box("S2E4 · Margins").checked])
    .toEqual([true, true, false]);
  expect(button("Tick Up to Season 2").getAttribute("aria-busy")).toBe("true");
  await user.click(button("Tick Up to Season 2"));
  expect(upToSeason).toHaveBeenCalledTimes(1); // one save for a double click

  await act(async () => settle({ ok: false, error: "title-unavailable" }));
  expect(box("S2E1 · Second Draft").checked).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Couldn't tick up to season 2. TMDB isn't answering, try again in a minute.");
});

// ---------- AC13: an open season's list stays on screen ----------

test("AC13: after unticking all of an open season, its list stays when the refreshed page opens another", async () => {
  untick.mockResolvedValueOnce({ coverage: untickCoverage([seasonTwo[0].id]), ok: true, entry: entry() })
    .mockResolvedValueOnce({ coverage: untickCoverage([seasonTwo[1].id]), ok: true, entry: entry() });
  // S1E1 ticked, S2E1–E2 ticked: Season 2 holds the next episode and is open.
  const before: ShowView = { ...watching, coverage: pageCoverage([seasonOne[0], ...seasonTwo.slice(0, 2)].map(tick)), ticks: [seasonOne[0], ...seasonTwo.slice(0, 2)].map(tick) };
  const { user, rerender } = await renderShow(before);

  await user.click(box("S2E1 · Second Draft"));
  await user.click(box("S2E2 · Crease"));
  await waitFor(() => expect(untick).toHaveBeenCalledTimes(2));
  // The server's next episode moved to S1E2, so the refreshed page's open season is Season 1.
  const after: ShowView = {
    ...before,
    header: { ...before.header, progressRevision: 3 },
    openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne.map((one, i) => ({ ...one, ticked: i === 0 })) },
    coverage: pageCoverage([tick(seasonOne[0])]), ticks: [tick(seasonOne[0])],
    progress: "S1E1",
    nextEpisode: { id: seasonOne[1].id, seasonNumber: 1, episodeNumber: 2, name: "Folded Corners" },
    tickedCount: 1,
  };
  await act(async () => rerender(<ShowScreen show={after} />));

  expect(screen.getByRole("button", { name: "Season 2" }).getAttribute("aria-expanded")).toBe("true");
  expect([box("S2E1 · Second Draft").checked, box("S2E2 · Crease").checked]).toEqual([false, false]);
  expect(screen.queryByRole("region", { name: "Season 2" })!.getAttribute("aria-busy")).toBeNull();
});

test("AC13: Tick Up to Here on S2E2 with Season 1 open keeps Season 1's list", async () => {
  upTo.mockResolvedValue({ coverage: tickCoverage([...seasonOne, ...seasonTwo.slice(0, 2)]), ok: true, entry: entry() });
  loadSeason.mockResolvedValue({ coverage: readCoverage(seasonTwo.map((one) => ({ ...one, ticked: false })), seasonFetchedAt), ...seasonReadFields, seasonNumber: 2, fetchedAt: seasonFetchedAt, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })), progressRevision: 1, unavailable: false });
  const { user, rerender } = await renderShow(watchlist); // Season 1 open (the next episode's)

  await user.click(screen.getByRole("button", { name: "Season 2" }));
  await user.click(await screen.findByRole("button", { name: "Tick Up to Here, S2E2" }));
  await waitFor(() => expect(upTo).toHaveBeenCalledTimes(1));
  const after: ShowView = {
    ...watchlist,
    header: { ...watchlist.header, status: "watching", progressRevision: 2 },
    openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo.map((one, i) => ({ ...one, ticked: i < 2 })) },
    coverage: pageCoverage([...seasonOne, ...seasonTwo.slice(0, 2)].map(tick)), ticks: [...seasonOne, ...seasonTwo.slice(0, 2)].map(tick),
    progress: "S2E2",
    nextEpisode: { id: seasonTwo[2].id, seasonNumber: 2, episodeNumber: 3, name: "Attic Window" },
    tickedCount: 5,
  };
  await act(async () => rerender(<ShowScreen show={after} />));

  expect(screen.getByRole("button", { name: "Season 1" }).getAttribute("aria-expanded")).toBe("true");
  expect([box("S1E1 · Pilot Light").checked, box("S1E3 · Paper Trail").checked]).toEqual([true, true]);
  expect(screen.queryByRole("region", { name: "Season 1" })!.getAttribute("aria-busy")).toBeNull();
});

test("AC13: Watchlist then Watching with a season open keeps its list", async () => {
  // The show has ticks, so Watchlist asks first; the confirm sends the move again with the counts' revision.
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 1, headerRevision: 0 });
  setStatus.mockResolvedValueOnce({ coverage: [], ok: true, entry: entry("watchlist", 2) });
  setStatus.mockResolvedValueOnce({ coverage: [], ok: true, entry: entry("watching", 3) });
  const { user, rerender } = await renderShow(watching); // Season 2 open
  const status = () => screen.getByRole("group", { name: "Status" });

  await user.click(within(status()).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog");
  await new Promise((resolve) => setTimeout(resolve, 450)); // the confirm ignores clicks for its first 400 ms
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(2));
  expect(setStatus.mock.calls[1]).toEqual([SHOW_ID, "watchlist", 1, 0]);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  const cleared: ShowView = { ...watchlist, header: { ...watchlist.header, progressRevision: 2 } }; // Season 1 is the open one now
  await act(async () => rerender(<ShowScreen show={cleared} />));
  await user.click(within(status()).getByRole("button", { name: "Watching" }));
  await waitFor(() => expect(setStatus).toHaveBeenCalledTimes(3));
  await act(async () => rerender(<ShowScreen show={{ ...cleared, header: { ...cleared.header, status: "watching", progressRevision: 3 } }} />));

  expect(screen.getByRole("button", { name: "Season 2" }).getAttribute("aria-expanded")).toBe("true");
  expect(box("S2E1 · Second Draft").checked).toBe(false);
  expect(box("S2E3 · Attic Window")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Season 2" })!.getAttribute("aria-busy")).toBeNull();
});

test("AC11c: a show with no stills shows tiles on every row", async () => {
  await renderShow(watching);
  const tiles = [...document.querySelectorAll(".show-eps .show-still")].map((one) => one.textContent);
  expect(tiles).toEqual(["E1", "E2", "E3", "E4"]);
});
