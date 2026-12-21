// When a demo ends with something open (since-F6 review, findings 6 and 7): panels, confirms and the rating editor
// close, the page stays off, and a fresh demo starts with a full page load so nothing of the old one is left.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DemoStatusProvider } from "@/app/_site/demo";
import { LibraryScreen } from "@/app/library/library-screen";
import { WatchedConfirm, WatchlistConfirm } from "@/app/library/status-confirm";
import { SignedInTop } from "@/app/library/signed-in-top";
import { TiePrompt, UntickConfirm } from "@/app/shows/[id]/prompts";
import { RatingContext, RatingInput, type RatingControls } from "@/app/shows/[id]/ratings";
import { copperKite, libraryView } from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/library" }));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(), saveShowEditsAction: vi.fn(),
  rateEpisodeAction: vi.fn(), setFavouriteEpisodeAction: vi.fn(), setFavouriteSeasonAction: vi.fn(),
}));

const MINUTE = 60_000;
const load = vi.fn(); // window.location.replace: a full page load

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  router.replace.mockReset();
  load.mockReset();
  window.history.replaceState(null, "", "/library");
});
afterEach(() => vi.unstubAllGlobals());

const banner = () => document.querySelector<HTMLElement>(".demo-bar")!;

async function endDemo() {
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(banner().textContent).toContain("Demo ended.");
}

const demo = () => Promise.resolve({ endsAt: Date.now() + MINUTE, addsLeft: 30 });

test("a library panel open at the deadline closes, and the whole page beside the banner stays off", async () => {
  const status = demo();
  await act(async () => {
    render(<DemoStatusProvider status={status}><LibraryScreen library={libraryView([copperKite])} /></DemoStatusProvider>);
  });
  await userEvent.setup().click(screen.getByRole("link", { name: /^Copper Kite/ }));
  await screen.findByRole("dialog", { name: "Copper Kite" });

  await endDemo();

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(banner().hasAttribute("inert")).toBe(false);
  for (const part of ["header.lib-top", "main", "footer"]) {
    expect(document.querySelector(part)!.hasAttribute("inert"), part).toBe(true);
  }
  expect(within(banner()).getByRole("button", { name: "Try Again" })).toBeTruthy();
});

const nothing = () => {};
const episode = { id: 11, seasonNumber: 1, episodeNumber: 1 };
const controls = {
  showId: "show", ratingOf: () => null, favouriteEpisode: null, nameOf: () => null, onOpen: nothing, onRated: nothing,
  onFavourite: nothing,
} as unknown as RatingControls;
const dialogs = {
  "the Watched confirm": <WatchedConfirm ask={{ remaining: 3 }} onConfirm={nothing} onClose={nothing} />,
  "the Watchlist confirm": (
    <WatchlistConfirm ask={{ tickCount: 3, seasonRatingCount: 0, progressRevision: 1, headerRevision: 0 }}
      send={vi.fn()} onSaved={nothing} onClose={nothing} />
  ),
  "the untick confirm": (
    <UntickConfirm ask={{ title: "Untick S1E1?", description: "Its rating goes too.", confirm: nothing }} onClose={nothing} />
  ),
  "the tie prompt": (
    <TiePrompt {...{ onFailed: nothing }} tie={{
      seasons: [{ tmdbSeasonId: 1, seasonNumber: 1 }, { tmdbSeasonId: 2, seasonNumber: 2 }], progressRevision: 1,
    }} pick={vi.fn()} onSaved={nothing} onClose={nothing} />
  ),
  "the rating editor": (
    <RatingContext value={controls}><RatingInput episode={episode} open /></RatingContext>
  ),
};

test.each(Object.entries(dialogs))("%s closes when the demo ends", async (_name, dialog) => {
  const status = demo();
  await act(async () => {
    render(<DemoStatusProvider status={status}><SignedInTop here="/shows" /><main>{dialog}</main></DemoStatusProvider>);
  });
  const open = () => document.querySelector('[role="alertdialog"], [role="dialog"]');
  await waitFor(() => expect(open()).not.toBeNull());

  await endDemo();

  await waitFor(() => expect(open()).toBeNull());
  expect(document.querySelector("main")!.hasAttribute("inert")).toBe(true);
});

test("Try Again opens the fresh demo with a full page load, so the old demo's search can't carry over", async () => {
  vi.stubGlobal("location", { ...window.location, replace: load });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ redirectTo: "/library" })));
  await act(async () => {
    render(<DemoStatusProvider status={demo()}><SignedInTop here="/library" /></DemoStatusProvider>);
  });
  await endDemo();

  await userEvent.setup().click(within(banner()).getByRole("button", { name: "Try Again" }));

  expect(load).toHaveBeenCalledWith("/library");
  expect(router.replace).not.toHaveBeenCalled();
});
