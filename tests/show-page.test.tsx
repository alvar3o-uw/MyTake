// The show page (F5 slice 5): every state in the contract's States list, the tick, untick and bulk writes (optimistic,
// rolled back with an error line), the season rating, the Watchlist confirm (AC7), keyboard reach, "Next" and the
// slide back to the library.
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, markSeasonWatchedAction, rateSeasonAction, setShowStatusAction, tickEpisodeAction,
  tickUpToHereAction, untickEpisodeAction, updateEntryAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import { carryShow } from "@/app/shows/carried";
import { ShowSkeleton } from "@/app/shows/[id]/show-skeleton";
import type { ShowView } from "@/app/shows/[id]/types";
import { markWatched } from "./mark-watched";
import {
  finished, oneSeason, seasonFetchedAt, seasonOne, seasonTwo, SHOW_ID, specialsList, tmdbDown, watchedNewSeason, watching, watchlist,
  seasonReadFields, tickCoverage, untickCoverage, readCoverage, allAired, pageCoverage, seasonRatingObservation } from "./show-fixtures";
import { renderShow } from "./render-show";

vi.mock("@/app/actions/entries", async () => (await import("./show-action-mocks")).mockShowActions());
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const tick = vi.mocked(tickEpisodeAction);
const untick = vi.mocked(untickEpisodeAction);
const upTo = vi.mocked(tickUpToHereAction);
const markSeason = vi.mocked(markSeasonWatchedAction);
const rate = vi.mocked(rateSeasonAction);
const update = vi.mocked(updateEntryAction);
const setStatus = vi.mocked(setShowStatusAction);
const loadSeason = vi.mocked(loadShowSeasonAction);

// A saved write moves the progress past the page's revision (1), as the server does.
const entry = (status: "watchlist" | "watching" | "watched" = "watching") => ({
  id: SHOW_ID, userId: "u1", headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, mediaType: "tv" as const, tmdbId: 98124002, status, rating: 91, take: null,
  progressRevision: 2, createdAt: new Date(), updatedAt: new Date(),
});

beforeEach(() => {
  for (const action of [tick, untick, upTo, markSeason, rate, update, setStatus, loadSeason]) action.mockReset();
  push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const seasonToggle = (name: string) => screen.getByRole("button", { name });

test("Watching, partly ticked: header, progress, the open season, folded seasons, unaired and specials", async () => {
  await renderShow(watching);

  expect(screen.getByRole("heading", { level: 1, name: "Paper Maze" })).toBeTruthy();
  expect(screen.getByText("2022 · TV · 3 seasons")).toBeTruthy();
  const status = screen.getByRole("group", { name: "Status" });
  expect(within(status).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("9.1")).toBeTruthy();
  expect(screen.getByText("Office satire that turns into a thriller.")).toBeTruthy();
  // The rating and take edit in place (AC11d, tests/show-header.test.tsx), so the old link to the panel is gone.
  expect(screen.queryByRole("link", { name: /Edit rating and take/i })).toBeNull();

  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S2E2" })).toBeTruthy();
  expect(screen.getByText("5 of 6 aired episodes · specials not counted")).toBeTruthy();
  const bar = screen.getByRole("progressbar", { name: "Episodes watched" });
  expect([bar.getAttribute("aria-valuenow"), bar.getAttribute("aria-valuemax")]).toEqual(["5", "6"]);
  expect(screen.getByRole("button", { name: "Next: S2E3 Attic Window" })).toBeTruthy();

  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("3 of 3 watched · 2022")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Season 1 Rating 8\.8/ })).toBeTruthy();
  expect(screen.getByText("All Watched")).toBeTruthy();
  expect(seasonToggle("Season 2").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("2 of 4 watched · 2025")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Rate Season 2" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Mark Season 2 Watched" })).toBeTruthy();
  expect(box("S2E1 · Second Draft").checked).toBe(true);
  expect(box("S2E3 · Attic Window").checked).toBe(false);
  expect(screen.getByText("Jan 30, 2025")).toBeTruthy();
  expect(screen.getByText("Next")).toBeTruthy(); // the next episode's tag
  const unaired = box("S2E4 · Margins");
  expect(unaired.disabled).toBe(true);
  expect(screen.getByText("Airs Feb 6, 2027")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tick Up to Here, S2E3" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /S2E4$/ })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /^S1E/ })).toBeNull(); // folded: not loaded yet

  expect(screen.getByRole("heading", { name: "Season 3" })).toBeTruthy();
  expect(screen.getByText("Not aired yet · no episodes listed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Rate Season 3" })).toBeNull();

  expect(screen.getByRole("heading", { level: 2, name: "Specials" })).toBeTruthy();
  expect(screen.getByText("Extras outside the seasons. They don't count toward your progress.")).toBeTruthy();
});

test("specials open as a list without ticks (R11)", async () => {
  loadSeason.mockResolvedValue({ coverage: readCoverage(specialsList, seasonFetchedAt), ...seasonReadFields, seasonNumber: 0, fetchedAt: seasonFetchedAt, episodes: specialsList, progressRevision: 0, unavailable: false });
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("button", { name: "Specials" }));
  expect(loadSeason).toHaveBeenCalledWith(SHOW_ID, 0);
  expect(await screen.findByText("S0E1 · Behind the Folds")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /S0E1/ })).toBeNull();
});

test("Watched with a new season still shows the next episode", async () => {
  await renderShow(watchedNewSeason);

  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S1E3" })).toBeTruthy();
  expect(screen.queryByText("New Season")).toBeNull();
  expect(screen.getByRole("button", { name: "Next: S2E1 Second Draft" })).toBeTruthy();
});

test("Watchlist: nothing ticked yet, no season ratings (R6)", async () => {
  await renderShow(watchlist);

  expect(screen.getByRole("heading", { level: 2, name: "Not Started Yet" })).toBeTruthy();
  expect(screen.getByText("0 of 6 aired episodes · specials not counted")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Rate Season|Rating/ })).toBeNull();
  expect(screen.queryByText("New Season")).toBeNull();
});

test("a fully watched ended show has no Next button", async () => {
  await renderShow(finished);

  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to Ep 3" })).toBeTruthy();
  expect(screen.getByText("3 of 3 aired episodes · specials not counted")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
});

test("a one-season show reads Ep 3, and a show with no specials has no Specials section", async () => {
  await renderShow(oneSeason);

  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to Ep 3" })).toBeTruthy();
  expect(screen.getByText("2022 · TV · 1 season")).toBeTruthy();
  expect(screen.getByText("3 of 4 aired episodes")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Specials" })).toBeNull();
});

test("TMDB down: the ticks with their copied numbers, the unavailable line, tick controls disabled (AC12)", async () => {
  await renderShow(tmdbDown);

  expect(screen.getByText("Episode list unavailable right now")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S2E2" })).toBeTruthy();
  expect(screen.getByText("5 episodes ticked")).toBeTruthy();
  const ticks = screen.getAllByRole("checkbox");
  expect(ticks).toEqual(["S1E1", "S1E2", "S1E3", "S2E1", "S2E2"].map((name) => screen.getByRole("checkbox", { name })));
  expect(ticks.every((one) => (one as HTMLInputElement).disabled && (one as HTMLInputElement).checked)).toBe(true);
  expect(screen.queryByRole("button", { name: /^Next:|Mark Season|Rate Season|Tick Up to/ })).toBeNull();
});

const lookupLimit = {
  ok: false as const, error: "rate-limited" as const, status: 429 as const, retryAfter: 60,
  message: "Too many title lookups, try again later",
};

test("no lookups left: the ticks stay and the line says to try again later", async () => {
  await renderShow({ ...tmdbDown, lookupLimit });

  expect(screen.getByText("Too many title lookups, try again later")).toBeTruthy();
  expect(screen.queryByText("Episode list unavailable right now")).toBeNull();
  expect(screen.getByText("5 episodes ticked")).toBeTruthy();
});

test("a season opened with no lookups left says to try again later, with Try Again", async () => {
  loadSeason.mockResolvedValue({ coverage: [], ...seasonReadFields, lookupLimit, seasonNumber: 1, fetchedAt: null, episodes: [], progressRevision: 1, unavailable: true });
  const { user } = await renderShow(watching);

  await user.click(seasonToggle("Season 1"));
  expect((await screen.findByRole("alert")).textContent).toBe("Too many title lookups, try again later");
  expect(screen.getByRole("button", { name: "Try Again" })).toBeTruthy();
});

test("loading: season skeleton rows that don't pulse", () => {
  const { container } = render(<ShowSkeleton />);

  expect(screen.getByText("Loading the show")).toBeTruthy();
  const skeletons = container.querySelectorAll('[data-slot="skeleton"]');
  expect(skeletons.length).toBeGreaterThan(4);
  expect(container.querySelectorAll(".show-skeleton-row").length).toBeGreaterThanOrEqual(3);
  expect(container.innerHTML).not.toMatch(/animate-pulse/);
});

test("opened from the library's panel, what came late fades in once; from a URL nothing does", async () => {
  const late = () => document.querySelector("[data-late]");
  const direct = await renderShow(watching);
  expect(late()).toBeNull();
  direct.unmount();

  const { header } = watching;
  carryShow(`/shows/${header.id}`, { ...header });
  await renderShow(watching);
  expect(late()).toBeTruthy();
  // jsdom has no AnimationEvent, so React listens for the prefixed name.
  const end = (animationName: string) => fireEvent(document.querySelector(".show-main")!,
    Object.assign(new Event("webkitAnimationEnd", { bubbles: true }), { animationName }));
  end("show-pop");
  expect(late()).toBeTruthy();
  end("show-late");
  expect(late()).toBeNull();
  expect(screen.getByText("2022 · TV · 3 seasons")).toBeTruthy();
});

test("a tick saves at once and rolls back with an error line when the save fails", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tick.mockReturnValue(save.promise);
  const { user } = await renderShow(watching);

  await user.click(box("S2E3 · Attic Window"));
  expect(Object.fromEntries(tick.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbEpisodeId: "1203" });
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S2E3" })).toBeTruthy();
  expect(screen.getByText("6 of 6 aired episodes · specials not counted")).toBeTruthy();

  await act(async () => save.resolve({ ok: false, error: "title-unavailable" }));
  expect(box("S2E3 · Attic Window").checked).toBe(false);
  expect(screen.getByRole("heading", { level: 2, name: "Watched Up to S2E2" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Couldn't save S2E3. TMDB isn't answering, try again in a minute.");
});

test("a tick that throws rolls back with the connection error", async () => {
  tick.mockRejectedValue(new Error("Failed to fetch"));
  const { user } = await renderShow(watching);

  await user.click(box("S2E3 · Attic Window"));
  await waitFor(() => expect(box("S2E3 · Attic Window").checked).toBe(false));
  expect(screen.getByRole("alert").textContent).toBe("Couldn't save S2E3. Check your connection and try again.");
});

test("ticking a Watchlist show moves it to Watching (R1); unticking a Watched show too (R10)", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tick.mockReturnValue(save.promise);
  const first = await renderShow(watchlist);
  await first.user.click(box("S1E1 · Pilot Light"));
  const status = () => screen.getByRole("group", { name: "Status" });
  expect(within(status()).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  await act(async () => save.resolve({ coverage: tickCoverage([seasonOne[0]]), ok: true, entry: entry("watching") }));
  first.unmount();

  const unsave = Promise.withResolvers<Awaited<ReturnType<typeof untickEpisodeAction>>>();
  untick.mockReturnValue(unsave.promise);
  const second = await renderShow(finished);
  await second.user.click(box("S1E2 · Folded Corners"));
  expect(Object.fromEntries(untick.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "1", tmdbEpisodeId: "1102" });
  expect(box("S1E2 · Folded Corners").checked).toBe(false);
  expect(within(status()).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  // Settle the held save: React keeps later transitions waiting on an action that never ends.
  await act(async () => unsave.resolve({ coverage: untickCoverage([seasonOne[1].id]), ok: true, entry: entry("watching") }));
});

test("a save that succeeds keeps the change until the refreshed page has it", async () => {
  tick.mockResolvedValue({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry() });
  const { user, rerender } = await renderShow(watching);

  await user.click(box("S2E3 · Attic Window"));
  await waitFor(() => expect(tick).toHaveBeenCalled());
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  const refreshed: ShowView = {
    ...watching,
    coverage: pageCoverage([...watching.ticks, { tmdbEpisodeId: 1203, seasonNumber: 2, episodeNumber: 3 }]), ticks: [...watching.ticks, { tmdbEpisodeId: 1203, seasonNumber: 2, episodeNumber: 3 }],
    progress: "S2E3", tickedCount: 6, nextEpisode: null,
  };
  await act(async () => rerender(<ShowScreen show={refreshed} />));
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Tick Up to Here ticks every aired episode before it, and rolls back on failure", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof tickUpToHereAction>>>();
  upTo.mockReturnValue(save.promise);
  const { user } = await renderShow(watchlist);

  await user.click(screen.getByRole("button", { name: "Tick Up to Here, S1E2" }));
  expect(Object.fromEntries(upTo.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "1", tmdbEpisodeId: "1102" });
  expect([box("S1E1 · Pilot Light").checked, box("S1E2 · Folded Corners").checked, box("S1E3 · Paper Trail").checked])
    .toEqual([true, true, false]);

  await act(async () => save.resolve({ ok: false, error: "entry-not-found" }));
  expect([box("S1E1 · Pilot Light").checked, box("S1E2 · Folded Corners").checked]).toEqual([false, false]);
  expect(screen.getByRole("alert").textContent).toBe("Couldn't save S1E2. This show is no longer in your library.");
});

test("Mark season watched ticks the season's aired episodes, and rolls back on failure", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof markSeasonWatchedAction>>>();
  markSeason.mockReturnValue(save.promise);
  const { user } = await renderShow(watching);

  const mark = screen.getByRole("button", { name: "Mark Season 2 Watched" });
  await user.click(mark);
  expect(Object.fromEntries(markSeason.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702" });
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  expect(box("S2E4 · Margins").checked).toBe(false); // unaired (R5)

  await act(async () => save.resolve({ ok: false, error: "title-unavailable" }));
  expect(box("S2E3 · Attic Window").checked).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Couldn't mark season 2 watched. TMDB isn't answering, try again in a minute.");
});

test("opening another season loads its episodes, with skeleton rows meanwhile", async () => {
  const load = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValue(load.promise);
  const { user } = await renderShow(watching);

  await user.click(seasonToggle("Season 1"));
  expect(loadSeason).toHaveBeenCalledWith(SHOW_ID, 1);
  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("true");
  const season = screen.getByRole("region", { name: "Season 1" });
  expect(season.getAttribute("aria-busy")).toBe("true");
  expect(season.querySelectorAll(".show-skeleton-row").length).toBeGreaterThan(0);

  await act(async () => load.resolve({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, progressRevision: 0, unavailable: false }));
  expect(box("S1E1 · Pilot Light").checked).toBe(true);
  expect(season.getAttribute("aria-busy")).toBeNull();

  await user.click(seasonToggle("Season 1"));
  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("false");
  await user.click(seasonToggle("Season 1"));
  expect(loadSeason).toHaveBeenCalledTimes(1); // kept once loaded
});

test("a season that can't load says so and offers Try again", async () => {
  loadSeason.mockRejectedValueOnce(new Error("Failed to fetch"));
  loadSeason.mockResolvedValueOnce({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, progressRevision: 0, unavailable: false });
  const { user } = await renderShow(watching);

  await user.click(seasonToggle("Season 1"));
  expect(await screen.findByText("Couldn't load this season. Check your connection and try again.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(await screen.findByRole("checkbox", { name: "S1E1 · Pilot Light" })).toBeTruthy();
});

test("rating a season: the 0.0–10.0 check, then pending, then saved", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof rateSeasonAction>>>();
  rate.mockReturnValue(save.promise);
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("button", { name: "Rate Season 2" }));
  const field = screen.getByRole("textbox", { name: "Season 2 Rating" }) as HTMLInputElement;
  expect(document.activeElement).toBe(field);
  expect(field.getAttribute("inputmode")).toBe("decimal");
  await user.type(field, "11{Enter}");
  expect(screen.getByText("Use 0.0 to 10.0 with one decimal")).toBeTruthy();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(rate).not.toHaveBeenCalled();

  await user.clear(field);
  await user.type(field, "8.7{Enter}");
  expect(Object.fromEntries(rate.mock.calls[0][0])).toEqual({
    id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702", rating: "8.7",
  });
  const saveButton = screen.getByRole("button", { name: "Save" });
  expect(saveButton.getAttribute("aria-busy")).toBe("true");

  await act(async () => save.resolve({ ok: true, entry: entry(), seasonRating: seasonRatingObservation(702, 87) }));
  expect(screen.getByRole("button", { name: /Season 2 Rating 8\.7/ })).toBeTruthy();
});

test("a season rating's save failure keeps the box open with the error", async () => {
  rate.mockResolvedValue({ ok: false, error: "invalid-input" });
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("button", { name: /Season 1 Rating 8\.8/ }));
  const field = screen.getByRole("textbox", { name: "Season 1 Rating" }) as HTMLInputElement;
  expect(field.value).toBe("8.8");
  await user.clear(field); // clearing removes the rating
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(Object.fromEntries(rate.mock.calls[0][0]).rating).toBe("");
  expect(await screen.findByText("Couldn't save the rating. Check your connection and try again.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Season 1 Rating" })).toBeTruthy();
});

test("the Watchlist confirm gives both counts; Cancel changes nothing; OK resubmits; a stale confirm asks again (AC7)", async () => {
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0 });
  const { user } = await renderShow(watching);
  const status = screen.getByRole("group", { name: "Status" });

  // A status-only change (C1): the page's rating and take are never sent, so a newer edit elsewhere is kept.
  await user.click(within(status).getByRole("button", { name: "Watchlist" }));
  expect(setStatus.mock.calls[0]).toEqual([SHOW_ID, "watchlist"]);
  expect(update).not.toHaveBeenCalled();
  let dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(within(dialog).getByText("This deletes 5 ticked episodes and 1 season rating.")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(setStatus).toHaveBeenCalledTimes(1);
  expect(within(status).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");

  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0 });
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 6, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 8, headerRevision: 0 });
  setStatus.mockResolvedValueOnce({ coverage: [], ok: true, entry: entry("watchlist") });
  await user.click(within(status).getByRole("button", { name: "Watchlist" }));
  dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await new Promise((resolve) => setTimeout(resolve, 450)); // the confirm ignores clicks for its first 400 ms
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  expect(setStatus.mock.calls[2]).toEqual([SHOW_ID, "watchlist", 7, 0]);
  expect(await within(dialog).findByText("Your progress changed. Check the numbers and confirm again.")).toBeTruthy();
  expect(within(dialog).getByText("This deletes 6 ticked episodes and 1 season rating.")).toBeTruthy();

  await new Promise((resolve) => setTimeout(resolve, 450));
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  expect(setStatus.mock.calls[3]).toEqual([SHOW_ID, "watchlist", 8, 0]);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(within(status).getByRole("button", { name: "Watchlist" }).getAttribute("aria-pressed")).toBe("true");
  expect(update).not.toHaveBeenCalled();
});

test("the confirm ignores a click in its first 400 ms (craft.md's double-click Ban)", async () => {
  setStatus.mockResolvedValue({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0 });
  const { user } = await renderShow(watching);

  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("This deletes 5 ticked episodes and no season ratings.")).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  expect(setStatus).toHaveBeenCalledTimes(1);
});

test.each([
  { scenario: "one unticked episode", show: watching, description: "This ticks the 1 remaining aired episode." },
  {
    scenario: "one unticked episode in a folded season and one in an open season",
    show: { ...watching, coverage: pageCoverage(watching.ticks.slice(1)), ticks: watching.ticks.slice(1) },
    description: "This ticks the 2 remaining aired episodes.",
  },
  {
    scenario: "an uncounted season",
    show: {
      ...watching, airedCount: null,
      seasons: watching.seasons.map((season) =>
        season.seasonNumber === 1 ? { ...season, aired: false, airedCount: null } : season),
    },
    description: "This ticks every remaining aired episode.",
  },
  { scenario: "a catalogue outage", show: tmdbDown, description: "This ticks every remaining aired episode." },
])("Watched describes the remaining aired episodes with $scenario", async ({ show, description }) => {
  setStatus.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry("watched") });
  const { user } = await renderShow(show);
  const status = screen.getByRole("group", { name: "Status" });
  await user.click(within(status).getByRole("button", { name: "Watched" }));

  const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  expect(dialog.getAttribute("aria-describedby")).toBe(within(dialog).getByText(description).id);
  expect(setStatus).not.toHaveBeenCalled();
});

test.each(["Cancel", "Escape"])("show Watched %s leaves progress as it was and returns focus to the status control", async (dismiss) => {
  setStatus.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry("watched") });
  const { user } = await renderShow(watching);
  const status = screen.getByRole("group", { name: "Status" });
  const watched = within(status).getByRole("button", { name: "Watched" });
  await user.click(watched);

  const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  if (dismiss === "Escape") await user.keyboard("{Escape}");
  else await user.click(cancel);

  await waitFor(() => expect(document.activeElement).toBe(watched));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(within(status).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  expect(box("S2E3 · Attic Window").checked).toBe(false);
  expect(setStatus).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test("Watched switches directly when all aired episodes are ticked", async () => {
  setStatus.mockResolvedValue({ coverage: tickCoverage(seasonOne), ok: true, entry: entry("watched") });
  const { user } = await renderShow({ ...finished, header: { ...finished.header, status: "watching" } });
  const watched = within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watched" });
  await user.click(watched);

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(setStatus).toHaveBeenCalledExactlyOnceWith(SHOW_ID, "watched");
  expect(watched.getAttribute("aria-pressed")).toBe("true");
});

test("a status change to Watched sends only the status and keeps the page's rating and take (C1)", async () => {
  setStatus.mockResolvedValue({ coverage: tickCoverage(allAired), ok: true, entry: entry("watched") });
  const { user } = await renderShow(watching);

  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watched" }));
  await markWatched(user);
  expect(setStatus.mock.calls).toEqual([[SHOW_ID, "watched"]]);
  expect(update).not.toHaveBeenCalled();
});

test("keyboard: Tab reaches the status, Next, a season, its tools and the ticks; Space ticks", async () => {
  tick.mockResolvedValue({ ok: false, error: "title-unavailable" });
  const { user } = await renderShow(watching);

  const reached = new Set<Element>();
  for (let i = 0; i < 40; i++) {
    await user.tab();
    if (document.activeElement) reached.add(document.activeElement);
  }
  for (const control of [
    within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watching" }),
    screen.getByRole("button", { name: "Next: S2E3 Attic Window" }),
    seasonToggle("Season 1"),
    screen.getByRole("button", { name: "Rate Season 2" }),
    screen.getByRole("button", { name: "Mark Season 2 Watched" }),
    box("S2E3 · Attic Window"),
    screen.getByRole("button", { name: "Tick Up to Here, S2E3" }),
  ]) {
    expect(reached.has(control), control.textContent ?? "").toBe(true);
  }

  box("S2E3 · Attic Window").focus();
  await user.keyboard(" ");
  expect(tick).toHaveBeenCalledTimes(1);
});

test("Next scrolls to its row and focuses its tick", async () => {
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("button", { name: "Next: S2E3 Attic Window" }));
  expect(document.activeElement).toBe(box("S2E3 · Attic Window"));
  expect(scroll.mock.contexts.at(-1)).toBe(box("S2E3 · Attic Window").closest("li"));
  scroll.mockRestore();
});

// Motion 2's way back: "← Library" slides the page out to the right (a pointer click only), never delaying the
// navigation; Enter on it, and reduced motion, get no slide.
test("Library slides the page back out on a pointer click, without delaying the navigation", async () => {
  const transition = vi.fn((update: () => void | Promise<void>) => {
    void update();
    return { finished: new Promise(() => {}), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  });
  vi.stubGlobal("document", Object.assign(document, { startViewTransition: transition }));
  const { user } = await renderShow(watching);

  const back = screen.getByRole("link", { name: "Library" });
  expect(back.getAttribute("href")).toBe("/library");
  await user.click(back);
  expect(transition).toHaveBeenCalledTimes(1);
  expect(push).toHaveBeenCalledWith("/library");
  expect(document.documentElement.dataset.showSlide).toBe("out");
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  delete document.documentElement.dataset.showSlide;
});

test("reduced motion: the way back fades instead of sliding", async () => {
  const transition = vi.fn((update: () => void | Promise<void>) => {
    void update();
    return { finished: new Promise(() => {}), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  });
  Object.assign(document, { startViewTransition: transition });
  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query.includes("reduce") || query.includes("min-width") });
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("link", { name: "Library" }));
  expect(document.documentElement.dataset.showSlide).toBe("fade-out");
  window.matchMedia = matchMedia;
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  delete document.documentElement.dataset.showSlide;
});

// ---- F5 screen review fixes (plan "## Review": S-2–S-7, C6, C7, C11, C13) ----

/** The show page's stylesheet with the tokens written in (jsdom can't resolve var(); as library-controls.test.tsx). */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
function addShowStyles() {
  const tokens = new Map([...read("../app/tokens.css").matchAll(/(--mt-[\w-]+):\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
  const style = document.createElement("style");
  style.textContent = read("../app/shows/[id]/show.css")
    .replace(/var\((--mt-[\w-]+)\)/g, (written, name) => tokens.get(name) ?? written);
  document.head.append(style);
  onTestFinished(() => style.remove());
  return style.sheet!;
}

test("the Watchlist confirm starts on Cancel and keeps Tab and Shift+Tab inside it (S-2)", async () => {
  setStatus.mockResolvedValue({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0 });
  const { user } = await renderShow(watching);

  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  const cancel = within(dialog).getByRole("button", { name: "Cancel" });
  const move = within(dialog).getByRole("button", { name: "Move to Watchlist" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));

  // Every Tab lands on one of the two actions at once (no frame for a fast second Tab to slip out on).
  const walk: (Element | null)[] = [];
  for (let i = 0; i < 4; i++) {
    await user.tab();
    walk.push(document.activeElement);
  }
  for (let i = 0; i < 4; i++) {
    await user.tab({ shift: true });
    walk.push(document.activeElement);
  }
  expect(walk).toEqual([move, cancel, move, cancel, move, cancel, move, cancel]);
});

test("after a stale reply the confirm puts focus back on Cancel, so Tab stays inside (S-2)", async () => {
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0 });
  setStatus.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 6, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 8, headerRevision: 0 });
  const { user } = await renderShow(watching);

  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await new Promise((resolve) => setTimeout(resolve, 450));
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" })); // busy, so it's disabled a moment
  expect(await within(dialog).findByText("Your progress changed. Check the numbers and confirm again.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" })));
});

test("Rate season opens its own row under the season head, with a visible label and the range (S-3)", async () => {
  const { user } = await renderShow(watching);

  await user.click(screen.getByRole("button", { name: "Rate Season 2" }));
  const field = screen.getByRole("textbox", { name: "Season 2 Rating" });
  const form = field.closest("form")!;
  expect(form.closest(".show-season-tools")).toBeNull(); // not squeezed beside the name and Mark season watched
  expect(form.closest(".show-season-head")).toBeNull();
  const label = form.querySelector("label")!;
  expect(label.htmlFor).toBe(field.id);
  expect(label.textContent).toBe("Season 2 Rating");
  expect(within(form).getByText("0.0–10.0")).toBeTruthy();
  expect(field.getAttribute("aria-describedby")).toContain(within(form).getByText("0.0–10.0").id);

  // The head keeps its name, count and Mark season watched while the editor is open.
  const season = screen.getByRole("region", { name: "Season 2" });
  expect(within(season).getByText("2 of 4 watched · 2025")).toBeTruthy();
  expect(within(season).getByRole("button", { name: "Mark Season 2 Watched" })).toBeTruthy();

  await user.type(field, "11{Enter}");
  expect(within(form).getByText("Use 0.0 to 10.0 with one decimal")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox", { name: "Season 2 Rating" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rate Season 2" })); // focus goes back
});

// F5b Q34 replaces F5's R4 (Tick up to here on every aired episode): each row action shows only when it would change
// something (tests/show-episode-rows.test.tsx); the row still keeps its place when ticked.
test("ticking a row changes nothing in its place: the action that would change something swaps in its column (S-4, Q34)", async () => {
  const { user } = await renderShow(watching);

  const save = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tick.mockReturnValue(save.promise);
  const row = box("S2E3 · Attic Window").closest("li")!;
  const parts = () => [...row.children].map((part) => part.className);
  const before = parts();
  expect(within(row).getByRole("button", { name: "Tick Up to Here, S2E3" })).toBeTruthy();
  await user.click(box("S2E3 · Attic Window"));
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  expect(parts()).toEqual(before); // tick, still, name and date, actions: the same parts in the same places
  expect(within(row).getByRole("button", { name: "Untick from Here, S2E3" })).toBeTruthy();
  expect(within(row).queryByRole("button", { name: "Tick Up to Here, S2E3" })).toBeNull();
  await act(async () => save.resolve({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: entry() }));
});

test("episode names wrap in full, the code and date readable; the Next tag sits on the date line (S-4)", async () => {
  addShowStyles();
  await renderShow(watching);

  const title = box("S2E3 · Attic Window").labels![0];
  const style = getComputedStyle(title);
  expect(style.whiteSpace).not.toBe("nowrap");
  expect(style.textOverflow).not.toBe("ellipsis");
  expect(getComputedStyle(title.querySelector(".show-ep-code")!).whiteSpace).toBe("nowrap");
  // The tag lives beside the date, so the name never rewraps when "Next" moves to another row.
  const tag = screen.getByText("Next");
  expect(tag.closest(".show-ep-date-line")).toBeTruthy();
  expect(tag.closest(".show-ep-date-line")!.textContent).toContain("Jan 30, 2025");
});

// Season 1 is complete, so the folded Season 2 offers Mark Season Watched.
const readyForSeasonTwo: ShowView = {
  ...watchedNewSeason, header: watching.header,
  openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne },
};

test("Mark season watched on a folded season: pending with its label, one save for a double click (S-5, C11)", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof markSeasonWatchedAction>>>();
  markSeason.mockReturnValue(save.promise);
  const list = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValue(list.promise);
  const { user } = await renderShow(readyForSeasonTwo);

  expect(seasonToggle("Season 2").getAttribute("aria-expanded")).toBe("false");
  const mark = screen.getByRole("button", { name: "Mark Season 2 Watched" });
  await user.dblClick(mark);
  await user.click(mark);
  expect(markSeason).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(markSeason.mock.calls[0][0])).toEqual({ id: SHOW_ID, seasonNumber: "2", tmdbSeasonId: "702" });
  expect(mark.getAttribute("aria-busy")).toBe("true");
  expect(mark.textContent).toBe("Mark Season 2 Watched");
  expect(document.activeElement).toBe(mark); // not disabled, so focus stays

  // Success: the season's fresh ticks come in and apply; the button gives way to "All Watched".
  await act(async () => save.resolve({ coverage: tickCoverage(seasonTwo.filter(one => one.aired)), ok: true, entry: { ...entry("watching"), progressRevision: 2 } }));
  expect(loadSeason).toHaveBeenCalledWith(SHOW_ID, 2);
  expect(screen.getByRole("button", { name: "Mark Season 2 Watched" }).getAttribute("aria-busy")).toBe("true");
  await act(async () => list.resolve({ coverage: readCoverage(seasonTwo.map((one) => ({ ...one, ticked: one.aired })), seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 2,
    episodes: seasonTwo.map((one) => ({ ...one, ticked: one.aired })),
  }));
  expect(screen.queryByRole("button", { name: "Mark Season 2 Watched" })).toBeNull();
  const season = screen.getByRole("region", { name: "Season 2" });
  expect(within(season).getByText("All Watched")).toBeTruthy();
  expect(within(season).getByText("3 of 4 watched · 2025")).toBeTruthy();
  expect(screen.getByText("6 of 6 aired episodes · specials not counted")).toBeTruthy();
  expect(markSeason).toHaveBeenCalledTimes(1);
});

test("Mark season watched on a folded season that fails: the inline error, and the button is back (S-5)", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof markSeasonWatchedAction>>>();
  markSeason.mockReturnValue(save.promise);
  const { user } = await renderShow(readyForSeasonTwo);

  await user.click(screen.getByRole("button", { name: "Mark Season 2 Watched" }));
  await act(async () => save.resolve({ ok: false, error: "title-unavailable" }));
  expect(screen.getByRole("alert").textContent).toBe("Couldn't mark season 2 watched. TMDB isn't answering, try again in a minute.");
  const mark = screen.getByRole("button", { name: "Mark Season 2 Watched" });
  expect(mark.getAttribute("aria-busy")).toBeNull();
  expect(loadSeason).not.toHaveBeenCalled();
  await user.click(mark);
  expect(markSeason).toHaveBeenCalledTimes(2);
  await act(async () => save.resolve({ ok: false, error: "title-unavailable" }));
});

// F5b's Q31 replaced S-6's jumping bar: the fill eases to its new width (250ms); a tick still doesn't scale when
// pressed (only Watched's one-off pop does, AC11k).
test("a single tick doesn't scale; the bar eases 250ms; the colour fill stays (S-6, Q31)", async () => {
  const sheet = addShowStyles();
  await renderShow(watching);

  const fill = screen.getByRole("progressbar", { name: "Episodes watched" }).querySelector("i")!;
  expect(getComputedStyle(fill).transitionProperty).toBe("transform");
  expect(getComputedStyle(fill).transitionDuration).toMatch(/^(0\.25s|250ms)$/);
  const tickRules = [...sheet.cssRules].filter((rule): rule is CSSStyleRule =>
    rule instanceof CSSStyleRule && /\.show-tick\b/.test(rule.selectorText) && !rule.selectorText.includes("[data-pop]"));
  expect(tickRules.some((rule) => (rule.style.transform && rule.style.transform !== "none") || rule.style.animation)).toBe(false);
  const tickStyle = getComputedStyle(box("S2E3 · Attic Window"));
  expect(tickStyle.transitionProperty).toContain("background-color");
  expect(tickStyle.transitionDuration).toMatch(/^(0\.2s|200ms)\b/); // the 200ms colour fill stays
});

test("a season's chevron turns only on a pointer click, never on a fold from the keyboard (S-6)", async () => {
  const sheet = addShowStyles();
  loadSeason.mockResolvedValue({ coverage: readCoverage(seasonOne, seasonFetchedAt), ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, episodes: seasonOne, progressRevision: 1, unavailable: false });
  const { user } = await renderShow(watching);
  const chevron = () => screen.getByRole("region", { name: "Season 1" }).querySelector(".show-chevron")!;
  const turns = () => getComputedStyle(chevron()).transitionProperty.includes("transform");

  seasonToggle("Season 1").focus();
  await user.keyboard("{Enter}");
  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("true");
  expect(turns()).toBe(false);
  await user.keyboard(" ");
  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("false");
  expect(turns()).toBe(false);

  await user.click(seasonToggle("Season 1"));
  expect(seasonToggle("Season 1").getAttribute("aria-expanded")).toBe("true");
  expect(turns()).toBe(true);
  expect(sheet.cssRules.length).toBeGreaterThan(0);
});

test("the specials note is at the body size and wraps (S-7)", async () => {
  addShowStyles();
  await renderShow(watching);

  const note = screen.getByText("Extras outside the seasons. They don't count toward your progress.");
  expect(getComputedStyle(note).fontSize).toBe("16px");
  expect(getComputedStyle(note).whiteSpace).not.toBe("nowrap");
});

test("a season that loads newer ticks (another tab) replaces the page's stale ones; the next click sends the right write (C6)", async () => {
  const list = Promise.withResolvers<Awaited<ReturnType<typeof loadShowSeasonAction>>>();
  loadSeason.mockReturnValue(list.promise);
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tick.mockReturnValueOnce(pending.promise);
  const { user } = await renderShow(watching); // the page (revision 1) has all of Season 1 ticked

  await user.click(box("S2E3 · Attic Window")); // still saving while Season 1 loads
  await user.click(seasonToggle("Season 1"));
  // Another tab unticked S1E2 since (revision 3).
  await act(async () => list.resolve({ coverage: readCoverage(seasonOne.map((one) => ({ ...one, ticked: one.episodeNumber !== 2 })), seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 3,
    episodes: seasonOne.map((one) => ({ ...one, ticked: one.episodeNumber !== 2 })),
  }));
  expect(box("S1E2 · Folded Corners").checked).toBe(false);
  expect(box("S1E1 · Pilot Light").checked).toBe(true);
  expect(box("S2E3 · Attic Window").checked).toBe(true); // the pending tick is applied again on top
  expect(screen.getByText("2 of 3 watched · 2022")).toBeTruthy();
  expect(screen.getByText("5 of 6 aired episodes · specials not counted")).toBeTruthy();

  tick.mockResolvedValueOnce({ coverage: tickCoverage([seasonOne[1]]), ok: true, entry: { ...entry(), progressRevision: 4 } });
  await user.click(box("S1E2 · Folded Corners"));
  expect(untick).not.toHaveBeenCalled();
  expect(Object.fromEntries(tick.mock.calls[1][0])).toEqual({ id: SHOW_ID, seasonNumber: "1", tmdbEpisodeId: "1102" });
  await act(async () => pending.resolve({ coverage: tickCoverage([seasonTwo[2]]), ok: true, entry: { ...entry(), progressRevision: 2 } }));
  expect(box("S1E2 · Folded Corners").checked).toBe(true);
  expect(box("S2E3 · Attic Window").checked).toBe(true);
});

test("a season list older than the page doesn't undo the page's ticks (C6)", async () => {
  loadSeason.mockResolvedValue({ coverage: readCoverage(seasonOne.map((one) => ({ ...one, ticked: false })), seasonFetchedAt), ...seasonReadFields,
    seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 0,
    episodes: seasonOne.map((one) => ({ ...one, ticked: false })),
  });
  const { user } = await renderShow(watching);

  await user.click(seasonToggle("Season 1"));
  expect(await screen.findByRole("checkbox", { name: "S1E2 · Folded Corners" })).toBeTruthy();
  expect(box("S1E2 · Folded Corners").checked).toBe(true);
});

// Alvaro's preview (Dec 13): Watching then Watchlist pressed quickly sent two status saves at once, so the pills
// flicked through three states. Like the library panel, the status buttons wait for the save in flight.
test("the status buttons are locked while a status save is out, so a quick second press sends nothing", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(watching);
  const status = screen.getByRole("group", { name: "Status" });
  const button = (name: string) => within(status).getByRole("button", { name }) as HTMLButtonElement;

  await user.click(button("Watched"));
  await markWatched(user);
  expect(button("Watched").getAttribute("aria-pressed")).toBe("true");
  expect(button("Watchlist").disabled).toBe(true);
  await user.click(button("Watchlist"));
  expect(setStatus).toHaveBeenCalledTimes(1);
  expect(button("Watched").getAttribute("aria-pressed")).toBe("true");

  await act(async () => save.resolve({ ok: false, error: "caught-up" }));
  expect(button("Watching").getAttribute("aria-pressed")).toBe("true");
  expect(button("Watchlist").disabled).toBe(false);
});
