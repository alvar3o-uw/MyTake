// The show page's review and dogfood fixes (F5b UI PR, slice U5): the click guard at dispatch (M2), inline editors that
// keep their text (M3), Watched's pop and fill only with motion allowed (M4), range actions from each season's aired
// count (M5), one freshest list per season (M6), Untick from Here recording what the server deleted (M7), the rating's
// tappable Save, comma decimals and Escape anywhere in the take (M8), and the low and dogfood items.
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, markSeasonWatchedAction, saveEntryFieldAction, setShowStatusAction, tickEpisodeAction, tickUpToHereAction,
  tickUpToSeasonAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import { markWatched } from "./mark-watched";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonOne, seasonTwo, SHOW_ID, specialsList, tmdbDown, watching, watchlist, seasonFetchedAt, seasonReadFields, tickCoverage, allAired, untickCoverage, readCoverage, pageCoverage } from "./show-fixtures";
import { renderShow } from "./render-show";

vi.mock("@/app/actions/entries", async () => (await import("./show-action-mocks")).mockShowActions());
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const tickOne = vi.mocked(tickEpisodeAction);
const untick = vi.mocked(untickEpisodeAction);
const upTo = vi.mocked(tickUpToHereAction);
const untickFrom = vi.mocked(untickFromHereAction);
const upToSeason = vi.mocked(tickUpToSeasonAction);
const setStatus = vi.mocked(setShowStatusAction);
const loadSeason = vi.mocked(loadShowSeasonAction);
const markSeason = vi.mocked(markSeasonWatchedAction);
const saveField = vi.mocked(saveEntryFieldAction);

const entry = (status: "watchlist" | "watching" | "watched" = "watching", progressRevision = 2) => ({
  id: SHOW_ID, userId: "u1", headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, mediaType: "tv" as const, tmdbId: 98124002, status, rating: 91,
  take: "Office satire that turns into a thriller.", progressRevision, createdAt: new Date(), updatedAt: new Date(),
});

beforeEach(() => {
  for (const action of [tickOne, untick, upTo, untickFrom, upToSeason, setStatus, loadSeason, markSeason, saveField]) action.mockReset();
});

const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const tick = ({ id, seasonNumber, episodeNumber }: { id: number; seasonNumber: number; episodeNumber: number }) =>
  ({ tmdbEpisodeId: id, seasonNumber, episodeNumber });
const statusButton = (name: string) =>
  within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name });
const ring = () => button("Your Rating, 9.1. Edit Rating");
const ratingBox = () => screen.getByRole("textbox", { name: "Your Rating" }) as HTMLInputElement;
const takeBox = () => screen.getByRole("textbox", { name: "Your Take" }) as HTMLTextAreaElement;
const takeButton = () => button("Your Take: Office satire that turns into a thriller. Edit Take");

/** Only these media queries match. */
function media(...matching: string[]) {
  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: matching.some((one) => query.includes(one)) });
  onTestFinished(() => { window.matchMedia = matchMedia; });
}

/** jsdom lays nothing out: a description longer than 80 characters reads as cut, unless `fits` says it fits now. */
function cutLongDescriptions() {
  const layout = { fits: false };
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) { return !layout.fits && (this.textContent?.length ?? 0) > 80 ? 60 : 40; },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 40 });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  });
  return layout;
}

const LONG = "Mark returns to work under different circumstances. Secrets from the world outside come to light at last.";

// ---------- M2: the click guard stops mutations where they're dispatched ----------

test("M2: after Tick Up to Season, a pointer click on the tick under it within 400 ms sends nothing; the keyboard does", async () => {
  upToSeason.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry("watching", 2) });
  untick.mockResolvedValue({ coverage: untickCoverage([seasonTwo[0].id]), ok: true, entry: entry("watching", 3) });
  const show: ShowView = { ...watchlist, openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) } };
  const { user } = await renderShow(show);

  await user.click(button("Tick Up to Season 2"));
  await waitFor(() => expect(box("S2E1 · Second Draft").checked).toBe(true));
  await user.click(box("S2E1 · Second Draft"));
  expect(untick).not.toHaveBeenCalled();
  expect(box("S2E1 · Second Draft").checked).toBe(true);

  box("S2E1 · Second Draft").focus();
  await user.keyboard(" ");
  await waitFor(() => expect(untick).toHaveBeenCalledTimes(1));
});

test("M2: after Next, the touch menu's items ignore a pointer press within 400 ms", async () => {
  media("hover: none", "min-width");
  upTo.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry() });
  const { user } = await renderShow(watching);

  await user.click(button("Next: S2E3 Attic Window"));
  await user.click(button("S2E3 Actions"));
  await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Tick Up to Here" }));
  expect(upTo).not.toHaveBeenCalled();
  expect(box("S2E3 · Attic Window").checked).toBe(false);
});

test("M2: after Next, a pointer click on a tick within 400 ms sends nothing", async () => {
  const { user } = await renderShow(watching);

  await user.click(button("Next: S2E3 Attic Window"));
  await user.click(box("S2E3 · Attic Window"));
  expect(tickOne).not.toHaveBeenCalled();
  expect(box("S2E3 · Attic Window").checked).toBe(false);
});

// ---------- M3: inline editors keep their text ----------

test("M3: a take save finishing doesn't take focus from the rating box opened meanwhile", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof saveEntryFieldAction>>>();
  saveField.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(watching);

  await user.click(takeButton());
  await user.type(takeBox(), " More.");
  await user.click(button("Save"));
  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "7");
  await act(async () => save.resolve({ ok: true, entry: { ...entry(), headerRevision: 1, take: "x" } }));

  expect(ratingBox().value).toBe("7");
  expect(document.activeElement).toBe(ratingBox());
});

test("M3: choosing Watchlist with a take draft, then Cancel in the confirm, keeps the draft", async () => {
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 1, headerRevision: 0 });
  const { user } = await renderShow(watching);

  await user.click(takeButton());
  await user.type(takeBox(), " Draft.");
  await user.click(statusButton("Watchlist"));
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  expect(takeBox().value).toBe("Office satire that turns into a thriller. Draft.");
});

// ---------- M4: no pop and no fill easing under reduced motion ----------

test("M4: the pop and the tick's fill easing are declared only where motion is allowed", () => {
  const css = readFileSync("app/shows/[id]/show.css", "utf8");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  onTestFinished(() => style.remove());

  // Every style rule with the media conditions it sits in.
  const walk = (rules: CSSRuleList, conditions: string[]): { rule: CSSStyleRule; conditions: string[] }[] =>
    [...rules].flatMap((rule) => {
      if (rule instanceof CSSMediaRule) return walk(rule.cssRules, [...conditions, rule.conditionText]);
      return rule instanceof CSSStyleRule ? [{ rule, conditions }] : [];
    });
  const rules = walk(style.sheet!.cssRules, []);
  const motionAllowed = (conditions: string[]) => conditions.some((one) => one.includes("prefers-reduced-motion: no-preference"));

  const pops = rules.filter(({ rule }) => /show-pop/.test(rule.style.animation || rule.style.animationName));
  expect(pops.length).toBeGreaterThan(0);
  for (const { conditions } of pops) expect(motionAllowed(conditions)).toBe(true);

  const fills = rules.filter(({ rule }) => /\.show-tick(?![-\w])/.test(rule.selectorText)
    && /background-color/.test(rule.style.transition));
  expect(fills.length).toBeGreaterThan(0);
  for (const { conditions } of fills) expect(motionAllowed(conditions)).toBe(true);
});

// ---------- M5: range actions from each season's aired count ----------

const futureInSeasonOne: ShowView = {
  ...watching,
  seasons: watching.seasons.map((season) => (season.seasonNumber === 1 ? { ...season, episodeCount: 4 } : season)),
};

test("M5: a closed season with every aired episode ticked offers no range action that would do nothing", async () => {
  await renderShow(futureInSeasonOne); // Season 1: 4 listed, 3 aired, 3 ticked, not loaded

  expect(noButton(/Tick Up to Season 2/)).toBeNull();
  expect(noButton("Tick Up to Here, S2E2")).toBeNull();
  expect(screen.getByText("All Watched")).toBeTruthy();
});

test("an unknown aired count doesn't say Not aired yet during a partial outage", async () => {
  await renderShow({
    ...futureInSeasonOne,
    airedCount: null,
    seasons: futureInSeasonOne.seasons.map((season) => (
      season.seasonNumber === 1 ? { ...season, airedCount: null, aired: false } : season
    )),
  });
  const unknown = within(screen.getByRole("region", { name: "Season 1" }));
  const unaired = within(screen.getByRole("region", { name: "Season 3" }));
  expect(unknown.getByText("4 episodes listed")).toBeTruthy();
  expect(unknown.queryByText(/Not aired yet|Nothing to tick yet/i)).toBeNull();
  expect(unaired.getByText(/Not aired yet/)).toBeTruthy();
});

// ---------- M6: one freshest list per season ----------

test("M6: a fresh page's list wins over a season read earlier, for Watched and after the open season moves again", async () => {
  // Season 2 read while S2E3 hadn't aired.
  const unaired = seasonTwo.map((one) => ({ ...one, ticked: false, aired: one.episodeNumber < 3 }));
  loadSeason.mockResolvedValue({ coverage: readCoverage(unaired, seasonFetchedAt), ...seasonReadFields, seasonNumber: 2, fetchedAt: seasonFetchedAt, episodes: unaired, progressRevision: 1, unavailable: false });
  const status = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(status.promise);
  const start: ShowView = { ...watching, coverage: pageCoverage(seasonOne.map(tick)), ticks: seasonOne.map(tick), openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne } };
  const { user, rerender } = await renderShow(start);
  await user.click(button("Season 2"));
  expect((await screen.findByRole("checkbox", { name: "S2E3 · Attic Window" }) as HTMLInputElement).disabled).toBe(true);

  // A fresh page (same progress) opens Season 2, where S2E3 has aired now.
  const fresh: ShowView = { ...start, openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) } };
  await act(async () => rerender(<ShowScreen show={fresh} />));
  expect(box("S2E3 · Attic Window").disabled).toBe(false);
  await user.click(statusButton("Watched"));
  await markWatched(user);
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  await act(async () => status.resolve({ ok: false, error: "title-unavailable" }));

  // The next page opens Season 1 again: Season 2, still expanded, keeps the fresh list.
  await act(async () => rerender(<ShowScreen show={{ ...fresh, openSeason: start.openSeason }} />));
  expect(box("S2E3 · Attic Window").disabled).toBe(false);
});

// ---------- M7: Untick from Here records what the server deleted ----------

test("M7: Untick from Here keeps a tick the server kept", async () => {
  untickFrom.mockResolvedValue({ coverage: untickCoverage([seasonTwo[0].id]), ok: true, entry: entry("watching", 2), deletedTmdbEpisodeIds: [seasonTwo[0].id] });
  const { user } = await renderShow(watching);

  await user.click(button("Untick from Here, S2E1"));
  await waitFor(() => expect(untickFrom).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(box("S2E2 · Crease").checked).toBe(true));
  expect(box("S2E1 · Second Draft").checked).toBe(false);
});

test("M7: a save whose revision the page already has is retired, so the page's state shows", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tickOne.mockReturnValueOnce(save.promise);
  const { user, rerender } = await renderShow(watching);

  await user.click(box("S2E3 · Attic Window"));
  // The refreshed page arrives first, at a later revision where S2E3 is unticked again (another tab).
  await act(async () => rerender(<ShowScreen show={{ ...watching, header: { ...watching.header, progressRevision: 3 } }} />));
  await act(async () => save.resolve({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry("watching", 2) }));

  expect(box("S2E3 · Attic Window").checked).toBe(false);
});

// ---------- M8: the rating's tappable Save, comma decimals, Escape anywhere in the take ----------

test("M8: the rating box has a tappable Save and reads a comma decimal", async () => {
  saveField.mockResolvedValueOnce({ ok: true, entry: { ...entry(), headerRevision: 1, rating: 85 } });
  const { user } = await renderShow(watching);

  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "8,5");
  await user.click(button("Save Rating"));

  expect(saveField.mock.calls).toEqual([[SHOW_ID, "rating", "8.5"]]);
  expect(await screen.findByRole("button", { name: "Your Rating, 8.5. Edit Rating" })).toBeTruthy();
});

test("M8: Escape cancels the take with Save or Cancel focused", async () => {
  const { user } = await renderShow(watching);

  for (const name of ["Save", "Cancel"]) {
    await user.click(takeButton());
    await user.type(takeBox(), " Changed.");
    button(name).focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Your Take" })).toBeNull();
  }
  expect(saveField).not.toHaveBeenCalled();
});

// ---------- Low ----------

test("a catalogue outage still shows the server's progress label", async () => {
  await renderShow({ ...tmdbDown, progressLabel: "New episode" });
  expect(screen.getByText("New Episode")).toBeTruthy();
});

test("Specials rows show their still and description (with More), and no tick or actions", async () => {
  cutLongDescriptions();
  const special = { ...specialsList[0], stillUrl: "https://image.tmdb.org/t/p/w300/special.jpg", overview: LONG };
  loadSeason.mockResolvedValue({ coverage: readCoverage([special], seasonFetchedAt), ...seasonReadFields, seasonNumber: 0, fetchedAt: seasonFetchedAt, episodes: [special], progressRevision: 1, unavailable: false });
  const { user } = await renderShow(watching);

  await user.click(button("Specials"));
  const row = (await screen.findByText(LONG)).closest("li")!;
  expect(row.querySelector("img.show-still")!.getAttribute("src")).toBe("https://image.tmdb.org/t/p/w300/special.jpg");
  expect(within(row).getByRole("button", { name: "More, S0E1" })).toBeTruthy();
  expect(within(row).queryByRole("checkbox")).toBeNull();
  expect(within(row).queryByRole("button", { name: /Here|Actions/ })).toBeNull();
});

test("a description folded once it fits loses its stale More", async () => {
  const layout = cutLongDescriptions();
  const show: ShowView = { ...watching, openSeason: { ...watching.openSeason!, episodes: seasonTwo.map((one, i) => ({ ...one, overview: i === 0 ? LONG : null })) } };
  const { user } = await renderShow(show);

  await user.click(button("More, S2E1"));
  layout.fits = true; // widened while open: the text fits 2 lines now
  await user.click(button("Less, S2E1"));
  expect(noButton(/^(More|Less), S2E1$/)).toBeNull();
});

// ---------- Dogfood ----------

test("ISSUE-001: the take editor opens with the caret at the end", async () => {
  const { user } = await renderShow(watching);
  await user.click(takeButton());
  const end = takeBox().value.length;
  expect([takeBox().selectionStart, takeBox().selectionEnd]).toEqual([end, end]);
  await user.keyboard(" Typed.");
  expect(takeBox().value).toBe("Office satire that turns into a thriller. Typed.");
});

test("ISSUE-002: below the narrow breakpoint, a fine pointer gets the \"⋯\" menu, not the hover column", async () => {
  media("max-width: 767px");
  await renderShow(watching);

  expect(button("S2E3 Actions")).toBeTruthy();
  expect(noButton("Tick Up to Here, S2E3")).toBeNull();
  expect(document.querySelector(".show-ep-actions:not([data-touch])")).toBeNull();
});

test("ISSUE-003: row buttons read \"More, S2E1\" and \"Tick Up to Here, S2E3\", with nothing between the label and the comma", async () => {
  cutLongDescriptions();
  const show: ShowView = { ...watching, openSeason: { ...watching.openSeason!, episodes: seasonTwo.map((one, i) => ({ ...one, overview: i === 0 ? LONG : null })) } };
  await renderShow(show);

  for (const [name, visible] of [["More, S2E1", "More"], ["Tick Up to Here, S2E3", "Tick Up to Here"], ["Untick from Here, S2E1", "Untick from Here"]]) {
    const one = button(name);
    expect(one.textContent).toBe(visible);
    expect(one.getAttribute("aria-label")).toBe(name);
  }
});

test.each(["older rows", "unavailable"] as const)("R2 a late %s reply leaves the fresher season rows in place", async (kind) => {
  const read = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValueOnce(read.promise);
  const first: ShowView = { ...watching, openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false } };
  const { user, rerender } = await renderShow(first);
  await user.click(button("Season 2"));
  expect(loadSeason).toHaveBeenCalledExactlyOnceWith(SHOW_ID, 2);

  await act(async () => rerender(<ShowScreen show={watching} />));
  expect(box(/Attic Window/).disabled).toBe(false);
  await act(async () => read.resolve({ coverage: readCoverage(kind === "unavailable" ? [] : seasonTwo.map((one) => ({ ...one, aired: one.episodeNumber < 3 })), kind === "unavailable" ? null : seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 2,
    fetchedAt: kind === "unavailable" ? null : seasonFetchedAt,
    progressRevision: watching.header.progressRevision,
    unavailable: kind === "unavailable",
    episodes: kind === "unavailable" ? [] : seasonTwo.map((one) => ({ ...one, aired: one.episodeNumber < 3 })),
  }));
  expect(box(/Attic Window/).disabled).toBe(false);
  expect(noButton("Try Again")).toBeNull();
});

test("R2 an unavailable post-save read keeps rows loaded while the save was pending", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof markSeasonWatchedAction>>>();
  markSeason.mockReturnValueOnce(save.promise);
  loadSeason.mockResolvedValueOnce({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false, progressRevision: 1,
  });
  loadSeason.mockResolvedValueOnce({ coverage: readCoverage([], null), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: null, episodes: [], unavailable: true, progressRevision: 2,
  });
  const { user } = await renderShow({
    ...watchlist, openSeason: { ...watching.openSeason!, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) },
  });
  await user.click(button("Mark Season 1 Watched"));
  await user.click(button("Season 1"));
  expect(await screen.findByRole("checkbox", { name: /Pilot Light/ })).toBeTruthy();

  await act(async () => save.resolve({ coverage: tickCoverage(seasonOne), ok: true, entry: entry("watching", 2) }));
  expect(loadSeason).toHaveBeenCalledTimes(2);
  expect(box(/Pilot Light/)).toBeTruthy();
  expect(noButton("Try Again")).toBeNull();
});

test("R2 an episode moved between open seasons appears only in the fresher list", async () => {
  const read = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValueOnce(read.promise);
  const { user, rerender } = await renderShow(watching);
  await user.click(button("Season 1"));
  const moved = { ...seasonTwo[2], seasonNumber: 1, episodeNumber: 4 };
  await act(async () => rerender(<ShowScreen show={{
    ...watching,
    openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: [...seasonOne, moved], unavailable: false },
  }} />));
  expect.soft(screen.getAllByRole("checkbox", { name: /Attic Window/ })).toHaveLength(1);
  // A late read of Season 1 from before the move can't displace either current list.
  await act(async () => read.resolve({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false, progressRevision: watching.header.progressRevision + 1,
  }));
  const rows = screen.getAllByRole("checkbox", { name: /Attic Window/ });
  expect(rows.map((row) => row.getAttribute("aria-label") ?? (row as HTMLInputElement).labels?.[0]?.textContent))
    .toEqual(["S1E4 · Attic Window"]);
  expect(document.querySelectorAll('#show-ep-' + moved.id)).toHaveLength(1);
});

test.each(["reply first", "page first"] as const)("R3 status-only change at the same progress revision, %s", async (order) => {
  const before = new Date("2026-12-14T19:00:00Z");
  const after = new Date("2026-12-14T19:00:01Z");
  const initial = { ...watchlist, header: { ...watchlist.header, updatedAt: before } };
  const refreshed = { ...initial, header: { ...initial.header, status: "watching" as const, updatedAt: after } };
  const save = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(save.promise);
  const { user, rerender } = await renderShow(initial);

  await user.click(statusButton("Watching"));
  const page = () => act(async () => rerender(<ShowScreen show={refreshed} />));
  const reply = () => act(async () => save.resolve({ coverage: [],
    ok: true, entry: { ...entry("watching", initial.header.progressRevision), updatedAt: after },
  }));
  const actions = order === "reply first" ? [reply, page] : [page, reply];
  for (const arrive of actions) {
    await arrive();
    expect(statusButton("Watching").getAttribute("aria-pressed")).toBe("true");
  }
  // A newer status at that same progress revision retires the Watching patch.
  const newer = { ...initial, header: { ...initial.header, updatedAt: new Date(+after + 1) } };
  await act(async () => rerender(<ShowScreen show={newer} />));
  expect(statusButton("Watchlist").getAttribute("aria-pressed")).toBe("true");
});

test.each(["reply first", "page first"] as const)("R3 an Untick guess retires while another write is pending, %s", async (order) => {
  const undo = Promise.withResolvers<Awaited<ReturnType<typeof untickFromHereAction>>>();
  const nextWrite = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  untickFrom.mockReturnValueOnce(undo.promise);
  tickOne.mockReturnValueOnce(nextWrite.promise);
  const { user, rerender } = await renderShow(watching);

  await user.click(button("Untick from Here, S2E1"));
  expect(box(/Crease/).checked).toBe(false);
  await user.click(box(/Attic Window/));
  expect(box(/Attic Window/).checked).toBe(true);
  const page = () => act(async () => rerender(<ShowScreen show={{
    ...watching,
    header: { ...watching.header, progressRevision: 2 },
    coverage: pageCoverage(watching.ticks.filter(({ tmdbEpisodeId }) => tmdbEpisodeId !== seasonTwo[0].id)), ticks: watching.ticks.filter(({ tmdbEpisodeId }) => tmdbEpisodeId !== seasonTwo[0].id),
  }} />));
  const reply = () => act(async () => undo.resolve({ coverage: untickCoverage([seasonTwo[0].id]),
    ok: true, entry: entry("watching", 2), deletedTmdbEpisodeIds: [seasonTwo[0].id],
  }));
  const actions = order === "reply first" ? [reply, page] : [page, reply];
  await actions[0]();
  if (order === "reply first") expect.soft(box(/Crease/).checked).toBe(true);
  await actions[1]();

  expect.soft(box(/Second Draft/).checked).toBe(false);
  expect.soft(box(/Crease/).checked).toBe(true);
  expect.soft(box(/Attic Window/).checked).toBe(true);
  await act(async () => nextWrite.resolve({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry("watching", 3) }));
});

test("R4 after Next, the original pointer click on the episode label is cancelled", async () => {
  tickOne.mockResolvedValue({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry() });
  upTo.mockResolvedValueOnce({ coverage: tickCoverage(allAired), ok: true, entry: entry() });
  const { user } = await renderShow(watching);
  await user.click(button("Next: S2E3 Attic Window"));
  const label = box(/Attic Window/).labels![0];
  // WebKit can forward this to the checkbox with detail 0. Cancel the label's default activation first.
  expect.soft(fireEvent.click(label.firstElementChild!, { detail: 1 })).toBe(false);
  expect(tickOne).not.toHaveBeenCalled();
  button("Tick Up to Here, S2E3").focus();
  await user.keyboard("{Enter}");
  expect(upTo).toHaveBeenCalledOnce();
});

test("R4 Next renews the pointer guard when a slow season load puts its row on screen", async () => {
  const read = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValueOnce(read.promise);
  tickOne.mockResolvedValue({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry() });
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => { clock.mockRestore(); });
  const first: ShowView = { ...watching, openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false } };
  const { user } = await renderShow(first);
  await user.click(button("Next: S2E3 Attic Window"));

  clock.mockReturnValue(start + 500);
  await act(async () => read.resolve({ coverage: readCoverage(watching.openSeason!.episodes), ...seasonReadFields, ...watching.openSeason!, progressRevision: watching.header.progressRevision }));
  expect(document.activeElement).toBe(box(/Attic Window/));
  fireEvent.click(box(/Attic Window/), { detail: 1 });
  expect(tickOne).not.toHaveBeenCalled();
  clock.mockReturnValue(start + 900);
  await user.click(box(/Attic Window/));
  expect(tickOne).toHaveBeenCalledOnce();
});

test("R5 Tab to Save Rating then Escape cancels and restores focus", async () => {
  const { user } = await renderShow(watching);
  await user.click(ring());
  await user.tab();
  expect(document.activeElement).toBe(button("Save Rating"));
  await user.keyboard("{Escape}");
  expect(noButton("Save Rating")).toBeNull();
  expect(document.activeElement).toBe(ring());
  expect(saveField).not.toHaveBeenCalled();
});

test("R5 moving focus from Save Rating outside the editor closes it", async () => {
  const { user } = await renderShow(watching);
  await user.click(ring());
  await user.tab();
  expect(document.activeElement).toBe(button("Save Rating"));
  await user.tab();
  expect(noButton("Save Rating")).toBeNull();
  expect(document.activeElement).not.toBe(ring());
});

test("R5 a Watchlist snapshot closes the rating editor even with Save focused", async () => {
  const { user, rerender } = await renderShow(watching);
  await user.click(ring());
  await user.tab();
  expect(document.activeElement).toBe(button("Save Rating"));

  await act(async () => rerender(<ShowScreen show={watchlist} />));
  expect(noButton("Save Rating")).toBeNull();
  await act(async () => rerender(<ShowScreen show={watching} />));
  expect(ring()).toBeTruthy();
  expect(noButton("Save Rating")).toBeNull();
});

test.each(["rating", "take"] as const)("R6 untouched %s Save shows the refreshed value without a write", async (field) => {
  saveField.mockResolvedValue({ ok: true, entry: entry() });
  const { user, rerender } = await renderShow(watching);
  await user.click(field === "rating" ? ring() : takeButton());
  await act(async () => rerender(<ShowScreen show={{
    ...watching, header: { ...watching.header, headerRevision: 1, rating: 75, take: "Newer take" },
  }} />));
  await user.click(button(field === "rating" ? "Save Rating" : "Save"));

  expect.soft(saveField).not.toHaveBeenCalled();
  expect(button(field === "rating" ? "Your Rating, 7.5. Edit Rating" : "Your Take: Newer take Edit Take")).toBeTruthy();
});

test.each(["rating", "take"] as const)("R6 clearing %s still saves", async (field) => {
  saveField.mockResolvedValue({ ok: true, entry: { ...entry(), headerRevision: 1, [field]: null } });
  const { user } = await renderShow(watching);
  await user.click(field === "rating" ? ring() : takeButton());
  await user.clear(field === "rating" ? ratingBox() : takeBox());
  await user.click(button(field === "rating" ? "Save Rating" : "Save"));
  expect(saveField).toHaveBeenCalledExactlyOnceWith(SHOW_ID, field, field === "rating" ? null : "");
  expect(await screen.findByRole("button", { name: field === "rating" ? "Rate" : "Add Your Take" })).toBeTruthy();
});

test("the take editor preserves the caret when focus returns", async () => {
  const { user } = await renderShow(watching);
  await user.click(takeButton());
  takeBox().setSelectionRange(4, 7);
  await user.tab();
  expect(document.activeElement).toBe(button("Save"));
  // Native focus preserves a textarea's selection. userEvent.tab selects its text.
  takeBox().focus();
  expect(document.activeElement).toBe(takeBox());
  expect([takeBox().selectionStart, takeBox().selectionEnd]).toEqual([4, 7]);
});

test("the Specials title has the secondary text colour and default cursor", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync("app/tokens.css", "utf8") + "\n" + readFileSync("app/shows/[id]/show.css", "utf8");
  document.head.append(style);
  onTestFinished(() => style.remove());

  loadSeason.mockResolvedValue({ coverage: readCoverage(specialsList, seasonFetchedAt), ...seasonReadFields, seasonNumber: 0, fetchedAt: seasonFetchedAt, episodes: specialsList, progressRevision: 1, unavailable: false });
  const { user } = await renderShow(watching);
  await user.click(button("Specials"));
  const title = await screen.findByText("S0E1 · Behind the Folds");
  const expected = document.createElement("span");
  expected.style.color = getComputedStyle(document.documentElement).getPropertyValue("--mt-text-2");
  expect(expected.style.color).not.toBe("");
  expect(getComputedStyle(title).color).toBe(expected.style.color);
  expect(getComputedStyle(title).cursor).toBe("default");
});

test("N1 a cached page must preserve a fresher moved episode", async () => {
  const cached = { ...watching, openSeason: { ...watching.openSeason!, fetchedAt: new Date("2026-12-12") } };
  const moved = { ...seasonTwo[2], seasonNumber: 1, episodeNumber: 4 };
  const fresh = { ...seasonReadFields,
    seasonNumber: 1, episodes: [...seasonOne, moved], coverage: readCoverage([...seasonOne, moved], new Date("2026-12-13")), unavailable: false,
    progressRevision: watching.header.progressRevision, fetchedAt: new Date("2026-12-13"),
  };
  loadSeason.mockResolvedValueOnce(fresh);
  const { user, rerender } = await renderShow(cached);
  await user.click(button("Season 1"));
  expect(screen.getAllByRole("checkbox", { name: /S1E4.*Attic Window/ })).toHaveLength(1);
  await act(async () => rerender(<ShowScreen show={{
    ...cached, header: { ...watching.header, take: "A field-only update" },
  }} />));
  const names = screen.getAllByRole("checkbox", { name: /Attic Window/ }).map(
    (row) => (row as HTMLInputElement).labels?.[0]?.textContent,
  );
  expect(names).toEqual(["S1E4 · Attic Window"]);
});

test("N1 an older page must not erase a higher-revision season read's ticks", async () => {
  const freshTicks = { ...seasonReadFields, ...watching.openSeason!, progressRevision: 3, fetchedAt: new Date("2026-12-12"),
    episodes: seasonTwo.map((episode) => ({ ...episode, ticked: episode.aired })), coverage: readCoverage(seasonTwo.map(episode => ({ ...episode, ticked: episode.aired })), new Date("2026-12-12")),
  };
  loadSeason.mockResolvedValueOnce(freshTicks);
  const { user, rerender } = await renderShow({ ...watchlist, header: { ...watching.header } });
  await user.click(button("Season 2"));
  expect(box(/Attic Window/).checked).toBe(true);
  const refreshed = {
    ...watching, header: { ...watching.header, progressRevision: 2 },
    coverage: pageCoverage(seasonOne.map(tick)), ticks: seasonOne.map(tick), progress: "S1E3", tickedCount: 3,
    nextEpisode: seasonTwo[0], openSeason: { ...watching.openSeason!, fetchedAt: new Date("2026-12-13"),
      episodes: seasonTwo.map((episode) => ({ ...episode, ticked: false, aired: true })),
    },
  };
  await act(async () => rerender(<ShowScreen show={refreshed} />));
  expect.soft(box(/Margins/).disabled).toBe(false);
  expect(box(/Attic Window/).checked).toBe(true);
});

test("N1 Next cannot send the user to the cached location of an episode that moved", async () => {
  const { user, rerender } = await renderShow(watching);
  expect(button("Next: S2E3 Attic Window")).toBeTruthy();
  const fresh = { ...seasonReadFields,
    seasonNumber: 1, unavailable: false, fetchedAt: new Date("2026-12-13"),
    episodes: [...seasonOne, { ...seasonTwo[2], seasonNumber: 1, episodeNumber: 4 }], coverage: readCoverage([...seasonOne, { ...seasonTwo[2], seasonNumber: 1, episodeNumber: 4 }], new Date("2026-12-13")),
    progressRevision: watching.header.progressRevision,
  };
  loadSeason.mockResolvedValueOnce(fresh);
  await user.click(button("Season 1"));
  await act(async () => rerender(<ShowScreen show={{ ...watching }} />));
  expect(noButton("Next: S2E3 Attic Window")).toBeNull();
});

test("N2 Watched still covers an episode whose earlier tick fails", async () => {
  const a = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  const b = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  tickOne.mockReturnValueOnce(a.promise);
  setStatus.mockReturnValueOnce(b.promise);
  const { user } = await renderShow({
    ...watching, coverage: pageCoverage(watching.ticks.filter(({ tmdbEpisodeId }) => tmdbEpisodeId !== seasonTwo[1].id)), ticks: watching.ticks.filter(({ tmdbEpisodeId }) => tmdbEpisodeId !== seasonTwo[1].id),
  });
  await user.click(box(/Attic Window/));
  expect(box(/Attic Window/).checked).toBe(true);
  await user.click(statusButton("Watched"));
  await markWatched(user);
  expect(setStatus).toHaveBeenCalledExactlyOnceWith(SHOW_ID, "watched");
  expect(box(/Crease/).closest("li")?.hasAttribute("data-pop")).toBe(true);
  expect(box(/Attic Window/).closest("li")?.hasAttribute("data-pop")).toBe(false);
  expect(box(/Second Draft/).closest("li")?.hasAttribute("data-pop")).toBe(false);
  await act(async () => a.resolve({ ok: false, error: "title-unavailable" }));
  const whilePending = box(/Attic Window/).checked;
  await act(async () => b.resolve({ coverage: tickCoverage(allAired), ok: true, entry: entry("watched", 2) }));
  expect(statusButton("Watched").getAttribute("aria-pressed")).toBe("true");
  expect.soft(whilePending).toBe(true);
  expect(screen.getAllByRole("checkbox").map((row) => (row as HTMLInputElement).checked))
    .toEqual([true, true, true, false]);
});

test("Watched still asks when the last aired episode's tick has yet to save", async () => {
  const pendingTick = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tickOne.mockReturnValueOnce(pendingTick.promise);
  setStatus.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry("watched", 2) });
  const { user } = await renderShow(watching);

  await user.click(box(/Attic Window/));
  expect(box(/Attic Window/).checked).toBe(true);
  await user.click(statusButton("Watched"));
  await act(async () => pendingTick.resolve({ ok: false, error: "title-unavailable" }));

  expect(screen.getByRole("alertdialog", { name: "Mark as Watched?" })).toBeTruthy();
  expect(setStatus).not.toHaveBeenCalled();
});

test("N3 Watchlist followed by Watching must keep the cleared fields before refresh", async () => {
  const initial = { ...watchlist, header: watching.header };
  const time = +initial.header.updatedAt;
  const cleared = { ...entry("watchlist", 1), headerRevision: 1, rating: null, take: null, updatedAt: new Date(time + 1) };
  const restarted = { ...cleared, status: "watching" as const, updatedAt: new Date(time + 2) };
  setStatus.mockResolvedValueOnce({ coverage: [], ok: true, entry: cleared });
  setStatus.mockResolvedValueOnce({ coverage: [], ok: true, entry: restarted });
  const { user, rerender } = await renderShow(initial);
  await user.click(statusButton("Watchlist"));
  expect(noButton(/Your Rating/)).toBeNull();
  expect(noButton(/Your Take/)).toBeNull();
  await user.click(statusButton("Watching"));
  expect.soft(noButton("Rate")).toBeTruthy();
  expect.soft(noButton("Add Your Take")).toBeTruthy();

  await act(async () => rerender(<ShowScreen show={{ ...initial }} />));
  expect.soft(noButton("Rate")).toBeTruthy();
  expect.soft(noButton("Add Your Take")).toBeTruthy();
  await act(async () => rerender(<ShowScreen show={{ ...initial, header: { ...initial.header, ...restarted } }} />));
  expect(button("Rate")).toBeTruthy();
  expect(button("Add Your Take")).toBeTruthy();
  await act(async () => rerender(<ShowScreen show={{
    ...initial, header: { ...initial.header, headerRevision: 2, updatedAt: restarted.updatedAt, rating: 75, take: "New take" },
  }} />));
  expect(button("Your Rating, 7.5. Edit Rating")).toBeTruthy();
  expect(button("Your Take: New take Edit Take")).toBeTruthy();
});

test.each(["episode", "season"] as const)("N4 only the latest %s write can set its error", async (target) => {
  const first = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  const second = Promise.withResolvers<Awaited<ReturnType<typeof tickUpToHereAction>>>();
  (target === "episode" ? tickOne : markSeason).mockReturnValueOnce(first.promise);
  (target === "episode" ? upTo : upToSeason).mockReturnValueOnce(second.promise);
  const { user, rerender } = await renderShow(target === "season" ? watching
    : { ...watchlist, header: watching.header, openSeason: watching.openSeason });
  if (target === "episode") {
    await user.click(box(/Attic Window/));
    await user.click(button("Tick Up to Here, S2E3"));
  } else {
    await user.click(button("Mark Season 2 Watched"));
    // A refresh exposes an earlier gap while Mark Season Watched is in flight.
    await act(async () => rerender(<ShowScreen show={{
      ...watching, coverage: pageCoverage(watching.ticks.slice(1)), ticks: watching.ticks.slice(1), header: { ...watching.header, progressRevision: 2 },
    }} />));
    await user.click(button("Tick Up to Season 2"));
  }

  await act(async () => first.resolve({ ok: false, error: "title-unavailable" }));
  expect.soft(screen.queryByRole("alert")).toBeNull();
  await act(async () => second.resolve({ coverage: tickCoverage(allAired), ok: true, entry: entry("watching", target === "season" ? 3 : 2) }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(box(/Attic Window/).checked).toBe(true);
});

test("N5 when Watchlist removes a focused Save Rating there is a focus fallback", async () => {
  const { user, rerender } = await renderShow(watching);
  await user.click(ring());
  await user.tab();
  expect(document.activeElement).toBe(button("Save Rating"));
  await act(async () => rerender(<ShowScreen show={watchlist} />));
  expect(document.activeElement).toBe(statusButton("Watchlist"));
});

test("N5 a season rating editor stays closed after leaving Watchlist", async () => {
  const { user, rerender } = await renderShow(watching);
  await user.click(button("Rate Season 2"));
  expect(screen.getByRole("textbox", { name: "Season 2 Rating" })).toBeTruthy();
  await act(async () => rerender(<ShowScreen show={watchlist} />));
  expect(screen.queryByRole("textbox", { name: "Season 2 Rating" })).toBeNull();
  expect.soft(document.activeElement).toBe(statusButton("Watchlist"));
  await act(async () => rerender(<ShowScreen show={watching} />));
  expect(screen.queryByRole("textbox", { name: "Season 2 Rating" })).toBeNull();
});

test("N5 Escape from a season rating's Save cancels and returns focus", async () => {
  const { user } = await renderShow(watching);
  const rate = button("Rate Season 2");
  const section = within(screen.getByRole("region", { name: "Season 2" }));
  await user.click(rate);
  await user.type(section.getByRole("textbox", { name: "Season 2 Rating" }), "7.5");
  await user.tab();
  expect(document.activeElement).toBe(section.getByRole("button", { name: "Save" }));
  await user.keyboard("{Escape}");
  expect.soft(section.queryByRole("textbox", { name: "Season 2 Rating" })).toBeNull();
  expect(document.activeElement).toBe(rate);
});

test("N6 delayed Next does not take focus from an opened take draft", async () => {
  const read = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValueOnce(read.promise);
  const first: ShowView = { ...watching, openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false } };
  const { user } = await renderShow(first);
  await user.click(button("Next: S2E3 Attic Window"));
  await user.click(takeButton());
  await user.type(takeBox(), " Draft.");
  await act(async () => read.resolve({ coverage: readCoverage(watching.openSeason!.episodes), ...seasonReadFields, ...watching.openSeason!, progressRevision: watching.header.progressRevision }));
  expect(takeBox().value).toMatch(/Draft\.$/);
  expect(document.activeElement).toBe(takeBox());
});

test("N7 a kept take draft must preserve its selection across a hidden route", async () => {
  const user = userEvent.setup();
  const show = (mode: "visible" | "hidden") => <Activity mode={mode}><ShowScreen show={watching} /></Activity>;
  const { rerender } = await act(async () => render(show("visible")));
  await user.click(takeButton());
  const textarea = takeBox();
  expect(textarea.selectionStart).toBe(textarea.value.length);
  textarea.setSelectionRange(4, 7);
  await act(async () => rerender(show("hidden")));
  expect(textarea.isConnected).toBe(true);
  await act(async () => rerender(show("visible")));
  const after = [takeBox().selectionStart, takeBox().selectionEnd];
  expect(after).toEqual([4, 7]);
});

test("N8 a season recovered after a partial outage offers rating as well as marking", async () => {
  const initial = { ...watching, airedCount: null,
    seasons: watching.seasons.map((season) => season.seasonNumber === 1
      ? { ...season, aired: false, airedCount: null, rating: null, savedRating: null } : season),
  };
  loadSeason.mockResolvedValueOnce({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, unavailable: false, progressRevision: watching.header.progressRevision,
  });
  const { user } = await renderShow(initial);
  await user.click(button("Season 1"));
  expect(box(/Pilot Light/).checked).toBe(true);
  const season = within(screen.getByRole("region", { name: "Season 1" }));
  expect(season.getByText(/3 of 3 watched/)).toBeTruthy();
  await user.click(season.getByRole("button", { name: "Rate Season 1" }));
  expect(season.getByRole("textbox", { name: "Season 1 Rating" })).toBeTruthy();
});

test("N9 a failed tick's rendered alert keeps its grid row without flex sizing", async () => {
  tickOne.mockResolvedValueOnce({ ok: false, error: "title-unavailable" });
  const { user } = await renderShow(watching);
  await user.click(box(/Attic Window/));
  const alert = await screen.findByRole("alert");
  const style = document.createElement("style");
  style.textContent = readFileSync("app/shows/[id]/show.css", "utf8");
  document.head.append(style);
  onTestFinished(() => style.remove());

  const rules = [...style.sheet!.cssRules];
  const matching = (rules: CSSRule[]) => rules.filter((rule): rule is CSSStyleRule =>
    rule instanceof CSSStyleRule && alert.matches(rule.selectorText));
  const desktop = matching(rules);
  const mobile = rules.find((rule): rule is CSSMediaRule =>
    rule instanceof CSSMediaRule && rule.conditionText === "(max-width: 767px)");
  expect(desktop.map((rule) => [rule.style.getPropertyValue("grid-row"), rule.style.getPropertyValue("grid-column")]))
    .toContainEqual(["3", "3 / -1"]);
  expect(matching([...mobile!.cssRules]).map((rule) => rule.style.getPropertyValue("grid-column"))).toContain("2 / -1");
  expect(desktop.map((rule) => rule.style.getPropertyValue("flex-basis")).filter(Boolean)).toEqual([]);
});
