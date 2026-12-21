import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  rateEpisodeAction, rateSeasonAction, setFavouriteEpisodeAction, setFavouriteSeasonAction,
  setShowStatusAction, tickEpisodeAction,
} from "@/app/actions/entries";
import { DemoBar, DemoStatusProvider } from "@/app/_site/demo";
import { AddSearch } from "@/app/library/add-search";
import { WatchlistConfirm } from "@/app/library/status-confirm";
import { TiePrompt, type SeasonTie } from "@/app/shows/[id]/prompts";
import { RatingContext, RatingsPanel, type RatingControls } from "@/app/shows/[id]/ratings";
import type { ShowView } from "@/app/shows/[id]/types";
import { advance, kiteResult, reply, stubSearch } from "./library-fixtures";
import { renderShow } from "./render-show";
import { cell, favourites, rated, ratedEntry, seasonFetchedAt, seasonRatingObservation, seasonTwo, SHOW_ID, watching } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const minute = 60_000;
const demo = () => Promise.resolve({ endsAt: Date.now() + minute, addsLeft: 30 });
const nothing = () => {};
async function endDemo() {
  vi.setSystemTime(Date.now() + 2 * minute);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
}

test("the ended DemoBar sticks above the page while the active bar scrolls away", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const style = document.createElement("style");
  style.textContent = readFileSync("app/_site/site.css", "utf8");
  document.head.append(style);
  onTestFinished(() => style.remove());
  const status = demo();
  await act(async () => render(
    <DemoStatusProvider status={status}><DemoBar /><header className="site-top">Top</header><main>Page</main></DemoStatusProvider>,
  ));
  const bar = screen.getByRole("region", { name: "Demo account" });
  expect(["sticky", "fixed"]).not.toContain(getComputedStyle(bar).position);

  await endDemo();
  expect(bar.textContent).toContain("Demo ended.");
  // jsdom has no layout engine, so check viewport position and layering on the rendered banner.
  expect(["sticky", "fixed"]).toContain(getComputedStyle(bar).position);
  expect(getComputedStyle(bar).top).toBe("0px");
  expect(Number(getComputedStyle(bar).zIndex)).toBeGreaterThan(Number(getComputedStyle(document.querySelector("header")!).zIndex));
  for (const name of ["Sign Up", "Try Again"]) {
    expect(within(bar).getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
  }
  expect(bar.closest("[inert]")).toBeNull();
});

test("ending a demo removes the open Add search list and cancels its next search", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const fetch = stubSearch(() => reply([kiteResult]));
  const status = demo();
  const inputRef = createRef<HTMLInputElement>();
  await act(async () => render(
    <DemoStatusProvider status={status}>
      <DemoBar />
      <main><AddSearch inputRef={inputRef} lookup={() => ({ logged: false, entry: null })} onPick={nothing} /></main>
    </DemoStatusProvider>,
  ));
  const input = inputRef.current!;
  fireEvent.change(input, { target: { value: "ki" } });
  await advance(300);
  expect(screen.getByRole("option", { name: /Copper Kite/ })).toBeTruthy();
  fireEvent.change(input, { target: { value: "kite" } });
  expect(document.querySelector(".lib-popup")).toBeTruthy();

  await endDemo();
  expect.soft(document.querySelector(".lib-popup")).toBeNull();
  await advance(300);
  expect(fetch).toHaveBeenCalledOnce();
});

const limited = { ok: false, error: "rate-limited", retryAfter: 61, status: 429, message: "Too many title lookups" } as const;
const limitMessage = "Demo lookup limit reached. Try again in 2 minutes.";

test("a rate-limited tick gives the lookup limit and rolls back the tick", async () => {
  vi.mocked(tickEpisodeAction).mockResolvedValueOnce(limited);
  const { user } = await renderShow(watching);
  const tick = screen.getByRole<HTMLInputElement>("checkbox", { name: "S2E3 · Attic Window" });
  await user.click(tick);
  await screen.findByText(limitMessage);
  expect(tick.checked).toBe(false);
});

test("a rate-limited status change gives the lookup limit with singular minutes", async () => {
  vi.mocked(setShowStatusAction).mockResolvedValueOnce({ ...limited, retryAfter: 1 });
  const { user } = await renderShow(watching);
  await user.click(button("Watchlist"));
  await screen.findByText("Demo lookup limit reached. Try again in 1 minute.");
});

test("a rate-limited season star gives the lookup limit", async () => {
  vi.mocked(setFavouriteSeasonAction).mockResolvedValueOnce(limited);
  const { user } = await renderShow(watching);
  await user.click(button("Favourite Season 1"));
  await screen.findByText(limitMessage);
});

test("a rate-limited season rating keeps the draft and gives the lookup limit", async () => {
  vi.mocked(rateSeasonAction).mockResolvedValueOnce(limited);
  const { user } = await renderShow(watching);
  await user.click(button("Rate Season 2"));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Season 2 Rating" });
  await user.type(input, "8.8{Enter}");
  await screen.findByText(limitMessage);
  expect(input.value).toBe("8.8");
});

test.each(["Save", "Favourite Episode", "Clear"])("a rate-limited episode editor %s gives the lookup limit", async (action) => {
  vi.mocked(rateEpisodeAction).mockResolvedValueOnce(limited);
  vi.mocked(setFavouriteEpisodeAction).mockResolvedValueOnce(limited);
  const { user } = await renderShow(rated);
  await user.click(button("S2E1 Rating, 9.6. Edit Rating"));
  const popup = screen.getByRole("dialog");
  if (action === "Save") {
    const input = within(popup).getByRole("textbox");
    await user.clear(input);
    await user.type(input, "8.8");
  }
  await user.click(within(popup).getByRole("button", { name: action }));
  await within(popup).findByText(limitMessage);
});

test("a rate-limited Watchlist confirmation gives the lookup limit", async () => {
  const send = vi.fn().mockResolvedValue(limited);
  render(<WatchlistConfirm ask={{ tickCount: 3, seasonRatingCount: 1, progressRevision: 1, headerRevision: 2 }}
    send={send} onSaved={nothing} onClose={nothing} />);
  // The confirm deliberately ignores early clicks for 400 ms.
  await act(async () => new Promise(resolve => setTimeout(resolve, 450)));
  await userEvent.setup().click(button("Move to Watchlist"));
  expect(send).toHaveBeenCalledWith(1, 2);
  await screen.findByText(limitMessage);
});

const tie2: SeasonTie = {
  progressRevision: 2, seasons: [{ seasonNumber: 1, tmdbSeasonId: 701 }, { seasonNumber: 2, tmdbSeasonId: 702 }],
};
const tie3: SeasonTie = {
  progressRevision: 3, seasons: [...tie2.seasons, { seasonNumber: 3, tmdbSeasonId: 703 }],
};

test("a rate-limited tie pick explains the limit inside the prompt", async () => {
  const pick = vi.fn().mockResolvedValue(limited);
  render(<TiePrompt tie={tie2} pick={pick} onSaved={nothing} onFailed={nothing} onClose={nothing} />);
  await userEvent.setup().click(button("Season 2"));
  expect(pick).toHaveBeenCalledWith(tie2.seasons[1], 2);
  await within(screen.getByRole("alertdialog")).findByText(limitMessage);
});

test("a late tie observation cannot replace a newer season tie", async () => {
  const earlier = Promise.withResolvers<Awaited<ReturnType<typeof rateSeasonAction>>>();
  const later = Promise.withResolvers<Awaited<ReturnType<typeof rateSeasonAction>>>();
  vi.mocked(rateSeasonAction).mockReturnValueOnce(earlier.promise).mockReturnValueOnce(later.promise);
  const show: ShowView = {
    ...watching, seasons: watching.seasons.map(season => season.seasonNumber === 3
      ? { ...season, aired: true, airedCount: 1, episodeCount: 1, airDate: "2026-01-01" } : season),
  };
  const { user } = await renderShow(show);
  await user.click(button("Rate Season 2"));
  await user.type(screen.getByRole("textbox", { name: "Season 2 Rating" }), "8.8{Enter}");
  await user.click(button("Rate Season 3"));
  await user.type(screen.getByRole("textbox", { name: "Season 3 Rating" }), "8.8{Enter}");
  expect(rateSeasonAction).toHaveBeenCalledTimes(2);
  await act(async () => later.resolve({
    ok: true, entry: ratedEntry({ progressRevision: 3, ...favourites(null, null) }),
    seasonRating: seasonRatingObservation(703, 88), seasonTie: tie3,
  }));
  await act(async () => earlier.resolve({
    ok: true, entry: ratedEntry({ progressRevision: 2, ...favourites(null, null) }),
    seasonRating: seasonRatingObservation(702, 88), seasonTie: tie2,
  }));
  expect(await screen.findByRole("alertdialog", { name: "Seasons 1, 2 and 3 share your top rating." })).toBeTruthy();
});

test("a delayed tie pick requests closure only for the revision that was picked", async () => {
  const oldPick = Promise.withResolvers<Awaited<ReturnType<typeof setFavouriteSeasonAction>>>();
  const pick = vi.fn().mockReturnValue(oldPick.promise);
  const onClose = vi.fn();
  const props = { pick, onSaved: nothing, onFailed: nothing, onClose };
  const { rerender } = render(<TiePrompt tie={tie2} {...props} />);
  await userEvent.setup().click(button("Season 2"));
  expect(pick).toHaveBeenCalledWith(tie2.seasons[1], 2);
  rerender(<TiePrompt tie={tie3} {...props} />);
  await act(async () => oldPick.resolve({ ok: false, error: "stale-progress" }));
  expect(onClose).toHaveBeenCalledExactlyOnceWith(2);
  expect(screen.getByRole("alertdialog", { name: "Seasons 1, 2 and 3 share your top rating." })).toBeTruthy();
  await userEvent.setup().click(button("Not Now"));
  expect(onClose).toHaveBeenLastCalledWith(3);
});

test("when two open Ratings editors move, focus follows the episode whose editor owned it", async () => {
  const save = Promise.withResolvers<Awaited<ReturnType<typeof rateEpisodeAction>>>();
  vi.mocked(rateEpisodeAction).mockReturnValueOnce(save.promise);
  const controls: RatingControls = {
    showId: SHOW_ID, writable: true, ratingOf: () => null, favouriteEpisode: null, nameOf: () => null,
    onOpen: nothing, beginRating: () => nothing, onFavourite: nothing,
  };
  const panel = (episodes: typeof seasonTwo) => (
    <RatingContext value={controls}>
      <RatingsPanel grid={{ source: "catalogue", favouriteEpisode: null, favouriteSeason: null,
        columns: [{ seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, fetchedAt: seasonFetchedAt, cells: episodes.map(cell) }],
      }} seasons={watching.seasons} seasonRating={() => null} favouriteSeason={() => false} watchlist={false} />
    </RatingContext>
  );
  const user = userEvent.setup();
  const { rerender } = render(panel(seasonTwo));
  await user.click(button("S2E2, not rated"));
  await user.type(screen.getByRole("textbox", { name: "S2E2 Rating" }), "8.8{Enter}");
  expect(rateEpisodeAction).toHaveBeenCalledOnce();
  await user.click(button("S2E1, not rated"));
  const focused = screen.getByRole("textbox", { name: "S2E1 Rating" });
  await waitFor(() => expect(document.activeElement).toBe(focused));
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  const [one, two, ...rest] = seasonTwo;
  await act(async () => rerender(panel([{ ...two, episodeNumber: 1 }, { ...one, episodeNumber: 2 }, ...rest])));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button("S2E2, not rated"));
  await act(async () => save.resolve({ ok: false, error: "entry-not-found" }));
});
