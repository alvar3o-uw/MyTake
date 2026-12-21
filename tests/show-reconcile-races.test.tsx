import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  tickEpisodeAction, untickEpisodeAction, rateEpisodeAction, setFavouriteSeasonAction, setShowStatusAction, loadShowSeasonAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { confirmWrite, emptyReconciliation, receivePage, reconcile } from "@/app/shows/[id]/reconcile";
import { renderShow } from "./render-show";
import { finished, seasonFetchedAt, seasonOne, seasonTwo, SHOW_ID, watching, seasonReadFields } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const rateEpisode = vi.mocked(rateEpisodeAction);
const favouriteSeason = vi.mocked(setFavouriteSeasonAction);
const untick = vi.mocked(untickEpisodeAction);
const setStatus = vi.mocked(setShowStatusAction);
const loadSeason = vi.mocked(loadShowSeasonAction);

beforeEach(() => { vi.resetAllMocks(); });

const held = <T,>() => {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, settle: resolve };
};

const entry = (fields: Partial<Omit<ShowView["header"], "title">> = {}) => ({
  id: SHOW_ID, userId: "u1", headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, mediaType: "tv" as const, tmdbId: watching.header.tmdbId,
  status: "watching" as const, rating: 91, take: watching.header.take,
  createdAt: watching.header.updatedAt, updatedAt: watching.header.updatedAt, progressRevision: 2, ...fields,
});
const favourites = (episodeId: number | null, seasonId: number | null) => ({
  favouriteEpisodeTmdbId: episodeId, favouriteSeasonTmdbId: seasonId,
  favouriteEpisodeSeason: episodeId === null ? null : 2,
  favouriteEpisodeNumber: episodeId === null ? null : 1,
  favouriteEpisodeName: episodeId === null ? null : "Second Draft",
  favouriteEpisodeVerifiedAt: episodeId === null ? null : seasonFetchedAt,
  favouriteEpisodeObservedAt: episodeId === null ? null : seasonFetchedAt,
  favouriteEpisodeMissing: null,
  favouriteSeasonNumber: seasonId === null ? null : seasonId - 700,
  favouriteSeasonVerifiedAt: seasonId === null ? null : seasonFetchedAt,
  favouriteSeasonObservedAt: seasonId === null ? null : seasonFetchedAt,
  favouriteSeasonMissing: null,
});
const rate = <E extends { rating: number | null }>(one: E, rating: number | null) => ({ ...one, rating });
const ratedOne = [rate(seasonOne[0], 82), rate(seasonOne[1], 74), seasonOne[2]];
const ratedTwo = [rate(seasonTwo[0], 96), ...seasonTwo.slice(1)];
const cell = (one: (typeof seasonOne)[number]) => one.rating !== null
  ? { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: "rated" as const, rating: one.rating }
  : { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: one.aired ? "unrated" as const : "unaired" as const, rating: null };
const rated: ShowView = {
  ...watching,
  openSeason: { ...watching.openSeason!, episodes: ratedTwo },
  ratingsGrid: {
    source: "catalogue",
    columns: [
      { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, cells: ratedOne.map(cell) },
      { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, cells: ratedTwo.map(cell) },
    ],
    favouriteEpisode: { tmdbEpisodeId: ratedTwo[0].id, seasonNumber: 2, episodeNumber: 1, name: "Second Draft" },
    favouriteSeason: { tmdbSeasonId: 701, seasonNumber: 1 },
  },
};

const seasonOneRead = { ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 1, episodes: ratedOne };


const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const tickEpisode = vi.mocked(tickEpisodeAction);
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

test("a newer acknowledged untick cannot be undone by an older pending tick", async () => {
  const first = held<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  const second = held<Awaited<ReturnType<typeof untickEpisodeAction>>>();
  tickEpisode.mockReturnValueOnce(first.promise);
  untick.mockReturnValueOnce(second.promise);
  const { user, rerender } = await renderShow(watching);
  const box = () => checkbox("S2E3 · Attic Window");
  const older = entry({ progressRevision: 2, status: "watched", updatedAt: new Date(+watching.header.updatedAt + 1) });
  const newer = entry({ progressRevision: 3, status: "watching", updatedAt: new Date(+watching.header.updatedAt + 2) });
  try {
    await user.click(box());
    expect(box().checked).toBe(true);
    await user.click(box());
    expect(box().checked).toBe(false);
    expect(tickEpisode).toHaveBeenCalledOnce();
    expect(untick).toHaveBeenCalledOnce();
    await act(async () => second.settle({ ok: true, entry: newer }));
    expect.soft(box().checked).toBe(false);
    await act(async () => rerender(<ShowScreen show={{
      ...watching, header: { ...watching.header, progressRevision: 3, updatedAt: newer.updatedAt },
    }} />));
    expect.soft(box().checked).toBe(false);
  } finally {
    await act(async () => {
      first.settle({ ok: true, entry: older });
      second.settle({ ok: true, entry: newer });
    });
  }
  expect(box().checked).toBe(false);
});

test("rating an episode can retick it while an older untick reply is pending", async () => {
  const olderUntick = held<Awaited<ReturnType<typeof untickEpisodeAction>>>();
  const newerRate = held<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  untick.mockReturnValueOnce(olderUntick.promise);
  rateEpisode.mockReturnValueOnce(newerRate.promise);
  const { user, rerender } = await renderShow(rated);
  const box = () => checkbox("S2E2 · Crease");
  const older = entry({ progressRevision: 2, updatedAt: new Date(+rated.header.updatedAt + 1) });
  const newer = entry({ progressRevision: 3, updatedAt: new Date(+rated.header.updatedAt + 2) });
  try {
    expect(box().checked).toBe(true);
    await user.click(box());
    expect(box().checked).toBe(false);
    await user.click(button("Rate S2E2"));
    const popup = screen.getByRole("dialog");
    await user.type(within(popup).getByRole("textbox"), "8.5");
    await user.click(within(popup).getByRole("button", { name: "Save" }));
    expect(rateEpisode).toHaveBeenCalledOnce();
    await act(async () => newerRate.settle({ ok: true, entry: newer }));
    expect.soft(box().checked).toBe(true);
    const episodes = ratedTwo.map(one => one.id === 1202 ? rate(one, 85) : one);
    await act(async () => rerender(<ShowScreen show={{
      ...rated,
      header: { ...rated.header, progressRevision: 3, updatedAt: newer.updatedAt },
      openSeason: { ...rated.openSeason!, episodes },
      ratingsGrid: { ...rated.ratingsGrid, columns: [
        rated.ratingsGrid.columns[0],
        { ...rated.ratingsGrid.columns[1], cells: episodes.map(cell) },
      ] },
    }} />));
    expect.soft(box().checked).toBe(true);
  } finally {
    await act(async () => {
      newerRate.settle({ ok: true, entry: newer });
      olderUntick.settle({ ok: true, entry: older });
    });
  }
  expect(box().checked).toBe(true);
  expect(button("S2E2 Rating, 8.5. Edit Rating")).toBeTruthy();
});

test("an old untick reply cannot replace a newer acknowledged episode rating", async () => {
  const olderUntick = held<Awaited<ReturnType<typeof untickEpisodeAction>>>();
  untick.mockReturnValueOnce(olderUntick.promise);
  rateEpisode.mockResolvedValueOnce({ ok: true, entry: entry({
    progressRevision: 3, updatedAt: new Date(+rated.header.updatedAt + 2),
  }) });
  const { user } = await renderShow(rated);
  const box = () => checkbox("S2E2 · Crease");
  try {
    await user.click(box());
    await user.click(button("Rate S2E2"));
    const popup = screen.getByRole("dialog");
    await user.type(within(popup).getByRole("textbox"), "8.5");
    await user.click(within(popup).getByRole("button", { name: "Save" }));
    expect(rateEpisode).toHaveBeenCalledOnce();
  } finally {
    // The server committed the untick first (revision 2), and then rate reticked (3).
    await act(async () => olderUntick.settle({ ok: true, entry: entry({
      progressRevision: 2, updatedAt: new Date(+rated.header.updatedAt + 1),
    }) }));
  }
  await waitFor(() => expect(box().checked).toBe(true));
  expect(noButton("S2E2 Rating, 8.5. Edit Rating")).toBeTruthy();
});

test("a Watchlist revision received from another tab must clear old season observations", async () => {
  loadSeason.mockResolvedValueOnce(seasonOneRead);
  const { user, rerender } = await renderShow(rated);
  await user.click(button("Season 1"));
  expect(await screen.findByRole("button", { name: "S1E1 Rating, 8.2. Edit Rating" })).toBeTruthy();
  const movedAt = new Date(+rated.header.updatedAt + 1);
  const resetEpisodes = ratedTwo.map(one => ({ ...one, rating: null, ticked: false }));
  // The other tab reset progress; the catalogue now has a missing Season 1.
  const reset: ShowView = {
    ...rated,
    header: { ...rated.header, status: "watchlist", rating: null, take: null, progressRevision: 2, updatedAt: movedAt },
    ticks: [], progress: null, tickedCount: 0, airedCount: null,
    seasons: rated.seasons.map(season => ({ ...season, rating: null,
      ...(season.seasonNumber === 1 ? { aired: false, airedCount: null } : {}) })),
    nextEpisode: { id: 1201, seasonNumber: 2, episodeNumber: 1, name: ratedTwo[0].name },
    openSeason: { ...rated.openSeason!, episodes: resetEpisodes },
    ratingsGrid: { source: "catalogue", favouriteEpisode: null, favouriteSeason: null,
      columns: [
        { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: true, cells: [] },
        { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, cells: resetEpisodes.map(cell) },
      ] },
  };
  await act(async () => rerender(<ShowScreen show={reset} />));
  expect(noButton(/^S1E1 Rating/)).toBeNull();
  // A status-only move to Watching keeps progressRevision, but bumps updatedAt.
  const watchingSince = new Date(+movedAt + 1);
  setStatus.mockResolvedValueOnce({ ok: true, entry: entry({
    status: "watching", rating: null, take: null, progressRevision: 2, updatedAt: watchingSince,
  }) });
  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watching" }));
  await waitFor(() => expect(button("Watching").getAttribute("aria-pressed")).toBe("true"));
  await act(async () => rerender(<ShowScreen show={{
    ...reset, header: { ...reset.header, status: "watching", updatedAt: watchingSince },
  }} />));
  expect(checkbox("S1E1 · Pilot Light").checked).toBe(false);
  expect(noButton(/^S1E1 Rating/)).toBeNull();
  expect(button("Rate S1E1")).toBeTruthy();
});

test("late favourite replies cannot replace a newer saved favourite", async () => {
  const first = held<Awaited<ReturnType<typeof setFavouriteSeasonAction>>>();
  const later = held<Awaited<ReturnType<typeof setFavouriteSeasonAction>>>();
  favouriteSeason.mockReturnValueOnce(first.promise).mockReturnValueOnce(later.promise);
  const { user } = await renderShow(rated);
  const one = () => button("Favourite Season 1");
  const two = () => button("Favourite Season 2");
  expect(one().getAttribute("aria-pressed")).toBe("true");
  const earlierEntry = { ...entry({ progressRevision: 2 }), ...favourites(1201, null) };
  const laterEntry = { ...entry({ progressRevision: 3 }), ...favourites(1201, 702) };
  try {
    await user.click(one()); // server removes favourite one at revision 2
    await user.click(two()); // server sets favourite two at revision 3
    expect(favouriteSeason).toHaveBeenCalledTimes(2);
    await act(async () => later.settle({ ok: true, entry: laterEntry }));
  } finally {
    await act(async () => {
      later.settle({ ok: true, entry: laterEntry });
      first.settle({ ok: true, entry: earlierEntry });
    });
  }
  expect(one().getAttribute("aria-pressed")).toBe("false");
  expect(two().getAttribute("aria-pressed")).toBe("true");
});

test("a season read observing Watchlist clears the whole show even before a page refresh", async () => {
  const resetAt = new Date(+rated.header.updatedAt + 1);
  const resetRead = {
    ...seasonOneRead, progressRevision: 2, watchlistAt: resetAt, status: "watchlist" as const, updatedAt: resetAt, headerRevision: 1, rating: null, take: null,
    episodes: ratedOne.map(one => ({ ...one, rating: null, ticked: false })),
  };
  loadSeason.mockResolvedValueOnce(resetRead);
  setStatus.mockResolvedValueOnce({ ok: true, entry: entry({
    status: "watching", rating: null, take: null, progressRevision: 2, updatedAt: new Date(+resetAt + 1),
  }) });
  const { user } = await renderShow(rated);
  await user.click(button("Season 1"));
  await waitFor(() => expect(button("Watchlist").getAttribute("aria-pressed")).toBe("true"));
  await user.click(button("Watching"));
  await waitFor(() => expect(button("Watching").getAttribute("aria-pressed")).toBe("true"));
  expect(checkbox("S2E1 · Second Draft").checked).toBe(false);
  expect(button("Rate S2E1")).toBeTruthy();
  expect(button("Rate Season 1")).toBeTruthy();
  expect(button("Favourite Season 1").getAttribute("aria-pressed")).toBe("false");
});

test("AC1 an older season-rating confirmation cannot overwrite a newer page observation", () => {
  const newer = { ...rated, header: { ...rated.header, ...entry({ progressRevision: 4 }) },
    seasons: rated.seasons.map(season => season.id === 701 ? { ...season, rating: 75 } : season) };
  const observed = receivePage(emptyReconciliation, newer);
  const late = confirmWrite(observed, {
    kind: "season-rating", id: 701, value: 82, entry: entry({ progressRevision: 3 }),
  });
  expect(reconcile(newer, late).seasonRating(newer.seasons[0])).toBe(75);
});

test("watchlist reset also clears season header ratings while the refreshed page is pending", async () => {
  const movedAt = new Date(+rated.header.updatedAt + 1);
  setStatus.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 3,
    clearsFavourites: true, progressRevision: 1,
  }).mockResolvedValueOnce({
    ok: true, entry: entry({ status: "watchlist", rating: null, take: null, progressRevision: 2, updatedAt: movedAt }),
  }).mockResolvedValueOnce({
    ok: true, entry: entry({ status: "watching", rating: null, take: null, progressRevision: 2,
      updatedAt: new Date(+movedAt + 1) }),
  });
  const { user } = await renderShow(rated);
  const status = (name: string) => within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name });
  expect(button(/Season 1 Rating 8\.8/)).toBeTruthy();
  await user.click(status("Watchlist"));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await act(() => new Promise(resolve => setTimeout(resolve, 450)));
  await user.click(within(dialog).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(status("Watchlist").getAttribute("aria-pressed")).toBe("true"));
  await user.click(status("Watching"));
  await waitFor(() => expect(status("Watching").getAttribute("aria-pressed")).toBe("true"));
  expect(noButton(/Season 1 Rating 8\.8/)).toBeNull();
  expect(button("Rate Season 1")).toBeTruthy();
});

test("AC7 an unrelated favourite write does not extend the caught-up refusal", async () => {
  const original = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...original(query), matches: query.includes("min-width") || query.includes("reduce") });
  onTestFinished(() => { window.matchMedia = original; vi.useRealTimers(); });
  await renderShow(finished);
  vi.useFakeTimers();
  setStatus.mockResolvedValueOnce({ ok: false, error: "caught-up" });
  favouriteSeason.mockResolvedValueOnce({ ok: true, entry: { ...entry({ status: "watched" }), ...favourites(null, 701) } });
  fireEvent.click(button("Watching"));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText("Untick an episode to move back to Watching")).toBeTruthy();
  await act(async () => { vi.advanceTimersByTime(2900); });
  fireEvent.click(button("Favourite Season 1"));
  await act(async () => { await Promise.resolve(); });
  expect(button("Favourite Season 1").getAttribute("aria-pressed")).toBe("true");
  await act(async () => { vi.advanceTimersByTime(100); });
  expect(screen.queryByText("Untick an episode to move back to Watching")).toBeNull();
});
