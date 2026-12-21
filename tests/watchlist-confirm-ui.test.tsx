import { act, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { setShowStatusAction, updateEntryAction } from "@/app/actions/entries";
import { WatchlistConfirm } from "@/app/library/status-confirm";
import { copperKite, renderLibrary } from "./library-fixtures";
import { renderShow } from "./render-show";
import { ratedEntry, SHOW_ID, watchlist } from "./show-fixtures";

vi.mock("@/app/actions/entries", async () => ({
  ...(await import("./show-action-mocks")).mockShowActions(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(), saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => `/shows/${SHOW_ID}`,
}));

const empty = { tickCount: 0, episodeRatingCount: 0, seasonRatingCount: 0, progressRevision: 2, headerRevision: 3 };
const prompt = { ok: false, error: "confirm-needed", ...empty, clearsRating: true } as const;
const fresh = { ...prompt, headerRevision: 4, clearsTake: true } as const;
const dialog = () => screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
const arm = () => act(() => new Promise((resolve) => setTimeout(resolve, 450)));

test.each([
  [{ clearsRating: true, clearsTake: true }, "This deletes your rating and take."],
  [{ clearsRating: true }, "This deletes your rating."],
  [{ clearsTake: true }, "This deletes your take."],
  [{ clearsRating: true, clearsTake: true, clearsFavourites: true }, "This deletes your rating and take. Favourites are cleared."],
  [{ clearsFavourites: true }, "Favourites are cleared."],
  [{ tickCount: 2, episodeRatingCount: 1, seasonRatingCount: 1, clearsRating: true, clearsTake: true, clearsFavourites: true },
    "This deletes 2 ticked episodes, 1 episode rating and 1 season rating. Your overall rating and take go too. Favourites are cleared."],
  [{ seasonRatingCount: 2 }, "This deletes no ticked episodes and 2 season ratings."],
  [{ tickCount: 1 }, "This deletes 1 ticked episode and no season ratings."],
] as const)("WatchlistConfirm describes %j", async (fields, copy) => {
  const ask = { ...empty, ...fields };
  render(<WatchlistConfirm ask={ask} send={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} />);
  expect((await dialog()).querySelector('[data-slot="alert-dialog-description"]')?.textContent).toBe(copy);
});

test("WatchlistConfirm overlay sits above the drawer layer", async () => {
  render(<WatchlistConfirm ask={prompt} send={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} />);
  await dialog();
  expect(document.querySelector('[data-slot="alert-dialog-overlay"]')?.classList).toContain("z-60");
});

test("EntryPanel sends both revisions and re-asks with updated rating and take copy", async () => {
  const update = vi.mocked(updateEntryAction);
  update.mockReset().mockResolvedValueOnce(prompt).mockResolvedValueOnce(fresh).mockResolvedValueOnce({
    ok: true, entry: { ...ratedEntry({ status: "watchlist", rating: null, take: null }), id: copperKite.id, mediaType: "movie", tmdbId: copperKite.tmdbId },
  });
  const user = await renderLibrary([{ ...copperKite, take: null }]);
  await user.click(screen.getByRole("link", { name: /^Copper Kite/ }));
  const panel = await screen.findByRole("dialog", { name: "Copper Kite" });
  await user.click(within(panel).getByRole("button", { name: "Watchlist" }));
  await user.click(within(panel).getByRole("button", { name: "Save Changes" }));
  const confirm = await dialog();
  expect(panel.classList).toContain("z-50");
  expect(document.querySelector('[data-slot="drawer-overlay"]')?.classList).toContain("z-50");
  expect(document.querySelector('[data-slot="drawer-viewport"]')?.classList).toContain("z-50");
  expect.soft(confirm.classList).toContain("z-60");
  expect.soft(within(confirm).queryByText("This deletes your rating.")).toBeTruthy();
  await arm();
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect.soft(Object.fromEntries(update.mock.calls[1][0])).toEqual({
    id: copperKite.id, status: "watchlist", progressRevision: "2", headerRevision: "3",
  });
  await within(confirm).findByRole("alert");
  expect.soft(within(confirm).queryByText("This deletes your rating and take.")).toBeTruthy();
  await arm();
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect.soft(Object.fromEntries(update.mock.calls[2][0])).toEqual({
    id: copperKite.id, status: "watchlist", progressRevision: "2", headerRevision: "4",
  });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("ShowScreen sends both revisions and re-asks with updated rating and take copy", async () => {
  const setStatus = vi.mocked(setShowStatusAction);
  setStatus.mockReset().mockResolvedValueOnce(prompt).mockResolvedValueOnce(fresh).mockResolvedValueOnce({
    ok: true, coverage: [], entry: ratedEntry({ status: "watchlist", rating: null, take: null, progressRevision: 2, headerRevision: 5 }),
  });
  const { user } = await renderShow({ ...watchlist, header: { ...watchlist.header, status: "watching", rating: 80, take: null, progressRevision: 2, headerRevision: 3 } });
  await user.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Watchlist" }));
  const confirm = await dialog();
  expect.soft(within(confirm).queryByText("This deletes your rating.")).toBeTruthy();
  await arm();
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect.soft(setStatus.mock.calls[1]).toEqual([SHOW_ID, "watchlist", 2, 3]);
  await within(confirm).findByRole("alert");
  expect.soft(within(confirm).queryByText("This deletes your rating and take.")).toBeTruthy();
  await arm();
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect.soft(setStatus.mock.calls[2]).toEqual([SHOW_ID, "watchlist", 2, 4]);
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});
