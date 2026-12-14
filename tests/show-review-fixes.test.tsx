// The show page's review and dogfood fixes (F5b UI PR, slice U5): the click guard at dispatch (M2), inline editors that
// keep their text (M3), Watched's pop and fill only with motion allowed (M4), range actions from each season's aired
// count (M5), one freshest list per season (M6), Untick from Here recording what the server deleted (M7), the rating's
// tappable Save, comma decimals and Escape anywhere in the take (M8), and the low and dogfood items.
import { readFileSync } from "node:fs";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, saveEntryFieldAction, setShowStatusAction, tickEpisodeAction, tickUpToHereAction,
  tickUpToSeasonAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonOne, seasonTwo, SHOW_ID, specialsList, tmdbDown, watching, watchlist } from "./show-fixtures";

vi.mock("@/app/actions/entries", () => ({
  tickEpisodeAction: vi.fn(), untickEpisodeAction: vi.fn(), tickUpToHereAction: vi.fn(), untickFromHereAction: vi.fn(),
  tickUpToSeasonAction: vi.fn(), markSeasonWatchedAction: vi.fn(), rateSeasonAction: vi.fn(), updateEntryAction: vi.fn(),
  setShowStatusAction: vi.fn(), loadShowSeasonAction: vi.fn(), saveEntryFieldAction: vi.fn(), addEntryAction: vi.fn(),
  deleteEntryAction: vi.fn(),
}));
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
const saveField = vi.mocked(saveEntryFieldAction);

const entry = (status: "watchlist" | "watching" | "watched" = "watching", progressRevision = 2) => ({
  id: SHOW_ID, userId: "u1", mediaType: "tv" as const, tmdbId: 98124002, status, rating: 91,
  take: "Office satire that turns into a thriller.", progressRevision, createdAt: new Date(), updatedAt: new Date(),
});
const held = <T,>() => {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { settle = resolve; });
  return { promise, settle };
};

beforeEach(() => {
  for (const action of [tickOne, untick, upTo, untickFrom, upToSeason, setStatus, loadSeason, saveField]) action.mockReset();
});

async function renderShow(show: ShowView) {
  const user = userEvent.setup();
  const view = await act(async () => render(<ShowScreen show={show} />));
  return { user, ...view };
}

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
  upToSeason.mockResolvedValue({ ok: true, entry: entry("watching", 2) });
  untick.mockResolvedValue({ ok: true, entry: entry("watching", 3) });
  const show: ShowView = { ...watchlist, openSeason: { seasonNumber: 2, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) } };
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
  upTo.mockResolvedValue({ ok: true, entry: entry() });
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
  const save = held<Awaited<ReturnType<typeof saveEntryFieldAction>>>();
  saveField.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(watching);

  await user.click(takeButton());
  await user.type(takeBox(), " More.");
  await user.click(button("Save"));
  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "7");
  await act(async () => save.settle({ ok: true, entry: { ...entry(), take: "x" } }));

  expect(ratingBox().value).toBe("7");
  expect(document.activeElement).toBe(ratingBox());
});

test("M3: choosing Watchlist with a take draft, then Cancel in the confirm, keeps the draft", async () => {
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, progressRevision: 1 });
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

test("M5: an unknown aired count keeps today's reading (episodes listed)", async () => {
  await renderShow({
    ...futureInSeasonOne,
    seasons: futureInSeasonOne.seasons.map((season) => (season.seasonNumber === 1 ? { ...season, airedCount: null } : season)),
  });
  expect(button("Tick Up to Season 2")).toBeTruthy();
});

// ---------- M6: one freshest list per season ----------

test("M6: a fresh page's list wins over a season read earlier, for Watched and after the open season moves again", async () => {
  // Season 2 read while S2E3 hadn't aired.
  const unaired = seasonTwo.map((one) => ({ ...one, ticked: false, aired: one.episodeNumber < 3 }));
  loadSeason.mockResolvedValue({ seasonNumber: 2, episodes: unaired, progressRevision: 1, unavailable: false });
  const status = held<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(status.promise);
  const start: ShowView = { ...watching, ticks: seasonOne.map(tick), openSeason: { seasonNumber: 1, unavailable: false, episodes: seasonOne } };
  const { user, rerender } = await renderShow(start);
  await user.click(button("Season 2"));
  expect((await screen.findByRole("checkbox", { name: "S2E3 · Attic Window" }) as HTMLInputElement).disabled).toBe(true);

  // A fresh page (same progress) opens Season 2, where S2E3 has aired now.
  const fresh: ShowView = { ...start, openSeason: { seasonNumber: 2, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) } };
  await act(async () => rerender(<ShowScreen show={fresh} />));
  expect(box("S2E3 · Attic Window").disabled).toBe(false);
  await user.click(statusButton("Watched"));
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  await act(async () => status.settle({ ok: false, error: "title-unavailable" }));

  // The next page opens Season 1 again: Season 2, still expanded, keeps the fresh list.
  await act(async () => rerender(<ShowScreen show={{ ...fresh, openSeason: start.openSeason }} />));
  expect(box("S2E3 · Attic Window").disabled).toBe(false);
});

// ---------- M7: Untick from Here records what the server deleted ----------

test("M7: Untick from Here keeps a tick the server kept", async () => {
  untickFrom.mockResolvedValue({ ok: true, entry: entry("watching", 2), deletedTmdbEpisodeIds: [seasonTwo[0].id] });
  const { user } = await renderShow(watching);

  await user.click(button("Untick from Here, S2E1"));
  await waitFor(() => expect(untickFrom).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(box("S2E2 · Crease").checked).toBe(true));
  expect(box("S2E1 · Second Draft").checked).toBe(false);
});

test("M7: a save whose revision the page already has is retired, so the page's state shows", async () => {
  const save = held<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tickOne.mockReturnValueOnce(save.promise);
  const { user, rerender } = await renderShow(watching);

  await user.click(box("S2E3 · Attic Window"));
  // The refreshed page arrives first, at a later revision where S2E3 is unticked again (another tab).
  await act(async () => rerender(<ShowScreen show={{ ...watching, header: { ...watching.header, progressRevision: 3 } }} />));
  await act(async () => save.settle({ ok: true, entry: entry("watching", 2) }));

  expect(box("S2E3 · Attic Window").checked).toBe(false);
});

// ---------- M8: the rating's tappable Save, comma decimals, Escape anywhere in the take ----------

test("M8: the rating box has a tappable Save and reads a comma decimal", async () => {
  saveField.mockResolvedValueOnce({ ok: true, entry: { ...entry(), rating: 85 } });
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
  loadSeason.mockResolvedValue({ seasonNumber: 0, episodes: [special], progressRevision: 1, unavailable: false });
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
