// The show page's Dec 21 dogfood: the Watchlist confirm names the show's rating and take when they go too (003), and
// focus stays on the season when a header button's save replaces it (002).
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { markSeasonWatchedAction, setShowStatusAction, tickUpToSeasonAction } from "@/app/actions/entries";
import { renderShow } from "./render-show";
import { allAired, ratedEntry, SHOW_ID, tickCoverage, watching } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => (await import("./show-action-mocks")).mockShowActions());
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => `/shows/${SHOW_ID}`,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const setStatus = vi.mocked(setShowStatusAction);
const mark = vi.mocked(markSeasonWatchedAction);
const upToSeason = vi.mocked(tickUpToSeasonAction);
beforeEach(() => { for (const mock of [setStatus, mark, upToSeason]) mock.mockReset(); });

test.each([
  [{ clearsRating: true, clearsTake: true }, " Your overall rating and take go too."],
  [{ clearsRating: true }, " Your overall rating goes too."],
  [{ clearsTake: true }, " Your take goes too."],
  [{}, ""],
] as const)("the Watchlist confirm names what else goes: %o", async (also, words) => {
  setStatus.mockResolvedValueOnce({
    ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 1, episodeRatingCount: 0, progressRevision: 7, headerRevision: 0,
    clearsFavourites: true, ...also,
  });
  const { user } = await renderShow(watching);
  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(within(dialog).getByText(`This deletes 5 ticked episodes and 1 season rating.${words} Favourites are cleared.`)).toBeTruthy();
});

const saved = { ok: true, entry: ratedEntry({ progressRevision: 2 }), coverage: tickCoverage(allAired) } as
  Awaited<ReturnType<typeof markSeasonWatchedAction>>;

test("after Mark Season Watched, focus is on the season's All Watched", async () => {
  let settle!: (value: typeof saved) => void;
  mark.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
  const { user } = await renderShow(watching);
  screen.getByRole("button", { name: "Mark Season 2 Watched" }).focus();
  await user.keyboard("{Enter}");
  await act(async () => settle(saved));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Mark Season 2 Watched" })).toBeNull());
  expect(document.activeElement?.textContent).toBe("All Watched");
  expect(document.activeElement?.closest("section")).toBe(screen.getByRole("region", { name: "Season 2" }));
});

test("focus moved elsewhere during the save stays there", async () => {
  let settle!: (value: typeof saved) => void;
  mark.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
  const { user } = await renderShow(watching);
  screen.getByRole("button", { name: "Mark Season 2 Watched" }).focus();
  await user.keyboard("{Enter}");
  const ratings = screen.getByRole("tab", { name: "Ratings" });
  ratings.focus();
  await act(async () => settle(saved));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Mark Season 2 Watched" })).toBeNull());
  expect(document.activeElement).toBe(ratings);
});

test("after Tick Up to Season, focus is on what took the button's place", async () => {
  const fresh = { ...watching, tickedIds: [], coverage: tickCoverage([]) };
  upToSeason.mockResolvedValueOnce({ ...saved, coverage: tickCoverage(allAired.filter((one) => one.seasonNumber === 1)) } as never);
  const { user } = await renderShow(fresh as typeof watching);
  const button = screen.getByRole("button", { name: /^Tick Up to Season 2$/ });
  button.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(button.isConnected).toBe(false));
  const here = screen.getByRole("region", { name: "Season 2" });
  await waitFor(() => expect(here.contains(document.activeElement)).toBe(true));
});
