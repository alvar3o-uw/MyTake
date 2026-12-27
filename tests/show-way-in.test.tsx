// The show page's way in (F5 slice 5): the library card's progress line (R8, AC9), the edit panel's
// "Open Show" handle with its three double bounces (contract Motion 1), the page slide (Motion 2) and the panel's
// Watchlist confirm (AC7).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi, type Mock } from "vitest";
import { updateEntryAction } from "@/app/actions/entries";
import type { LibraryItem } from "@/app/library/types";
import { ShowLoading } from "@/app/shows/[id]/show-loading";
import { carriedRoute, carryShow } from "@/app/shows/carried";
import { ShowSlideHost } from "@/app/shows/slide";
import { copperKite, paperMaze, renderLibrary } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
const push = vi.fn();
const prefetch = vi.fn();
let pathname = "/library";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), prefetch }),
  usePathname: () => pathname,
}));
// A plain anchor that shows the prefetch setting it was given.
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children, ...props }: { href: string; prefetch?: boolean | null; children: React.ReactNode }) => (
    <a href={href} data-prefetch={String(prefetch)} {...props}>{children}</a>
  ),
}));

const update = vi.mocked(updateEntryAction);

const watchingShow: LibraryItem = { ...paperMaze, progress: "S2E5", progressLabel: null };
const longShow: LibraryItem = {
  ...paperMaze, id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a05", tmdbId: 98124005, progress: "Ep 1071", progressLabel: null,
  title: { ...paperMaze.title!, id: 98124005, name: "Long Voyage", medium: "Anime" },
};
const watchedShow: LibraryItem = {
  ...paperMaze, id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a06", tmdbId: 98124006, status: "watched", rating: 85,
  progress: null, progressLabel: null, title: { ...paperMaze.title!, id: 98124006, name: "Quiet Lake" },
};
const film: LibraryItem = { ...copperKite, progress: null, progressLabel: null };

/** A running animation as the handle sees it: its timing read back from its effect, and a "finish" event. */
type FakeAnimation = EventTarget & { pause: Mock; play: Mock; cancel: Mock; effect: { getTiming: () => EffectTiming } };
let animations: { element: Element; keyframes: Keyframe[]; timing: KeyframeAnimationOptions; animation: FakeAnimation }[];

beforeEach(() => {
  update.mockReset();
  push.mockReset();
  animations = [];
  HTMLElement.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[], timing: KeyframeAnimationOptions) {
    const animation = Object.assign(new EventTarget(), {
      pause: vi.fn(), play: vi.fn(), cancel: vi.fn(), effect: { getTiming: () => ({ ...timing }) as EffectTiming },
    });
    animations.push({ element: this, keyframes, timing, animation });
    return animation as unknown as Animation;
  }) as unknown as typeof HTMLElement.prototype.animate;
});

afterEach(() => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  delete document.documentElement.dataset.showSlide;
  // Leave no carried show for the next test.
  carryShow("/shows/done", watchingShow);
  carriedRoute("/shows/done");
  carriedRoute("/library");
  pathname = "/library";
});

const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const handleBounces = () => animations.filter(({ element }) => element.matches(".lib-handle"));

async function openByPointer(item: LibraryItem, others: LibraryItem[] = []) {
  const user = await renderLibrary([item, ...others]);
  await user.click(card(item.title!.name));
  const dialog = await screen.findByRole("dialog", { name: item.title!.name });
  return { user, dialog };
}

test("cards: Watched up to S2E5, Ep 1071 for a one-season show, no old hint on a Watched show (R8)", async () => {
  await renderLibrary([watchingShow, longShow, watchedShow, film]);

  expect(within(card("Paper Maze")).getByText("Watched Up to S2E5")).toBeTruthy();
  expect(within(card("Long Voyage")).getByText("Watched Up to Ep 1071")).toBeTruthy();
  expect(within(card("Quiet Lake")).queryByText("New Season")).toBeNull();
  expect(within(card("Quiet Lake")).queryByText(/Watched Up to/)).toBeNull();
  expect(within(card("Copper Kite")).queryByText(/Watched Up to|New Season/)).toBeNull();
});

test("a Watching card with no ticks shows nothing extra", async () => {
  await renderLibrary([{ ...watchingShow, progress: null }]);

  expect(within(card("Paper Maze")).queryByText(/Watched Up to|New Season/)).toBeNull();
});

test("the edit panel of a show has the Open show handle, a link with prefetch off; films and adds don't", async () => {
  const { dialog } = await openByPointer(watchingShow, [film]);

  const handle = within(dialog).getByRole("link", { name: "Open Show" });
  expect(handle.getAttribute("href")).toBe(`/shows/${watchingShow.id}`);
  expect(handle.getAttribute("data-prefetch")).toBe("false");
});

test("no handle on a film's panel", async () => {
  const { dialog } = await openByPointer(film);

  expect(within(dialog).queryByRole("link", { name: "Open Show" })).toBeNull();
});

test("the handle bounces three times, 2 s apart from 0.4 s, all motion over within 5 s (Motion 1, WCAG 2.2.2)", async () => {
  await openByPointer(watchingShow);

  const [bounce] = handleBounces();
  expect(handleBounces()).toHaveLength(1);
  // The schedule as the running animation has it (its effect's timing), not as a constant says.
  const timing = bounce.animation.effect.getTiming();
  const delay = Number(timing.delay);
  const duration = Number(timing.duration);
  const iterations = Number(timing.iterations);
  const starts = Array.from({ length: Math.ceil(iterations) }, (_, index) => delay + index * duration);
  expect(starts).toEqual([400, 2400, 4400]);
  // Each cycle moves only in its first 600 ms (−6px, back, −3px, back), then rests.
  const { keyframes } = bounce;
  const lastMove = Math.max(...keyframes.filter((frame) => frame.transform !== "translateX(0px)").map((frame) => Number(frame.offset)));
  expect(lastMove * duration).toBeLessThan(600);
  expect(keyframes.map((frame) => frame.transform)).toEqual(expect.arrayContaining(["translateX(-6px)", "translateX(-3px)"]));
  expect(starts.at(-1)! + 600).toBeLessThanOrEqual(5000);
  expect(delay + iterations * duration).toBeLessThanOrEqual(5000);
});

test("as the phone's bar (wider than tall) the handle nudges right, the way its arrow points", async () => {
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(327);
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(48);
  onTestFinished(() => { width.mockRestore(); height.mockRestore(); });
  await openByPointer(watchingShow);

  const moves = handleBounces()[0].keyframes.map((frame) => frame.transform);
  expect(moves).toEqual(expect.arrayContaining(["translateX(6px)", "translateX(3px)"]));
  expect(moves.join()).not.toContain("-");
});

test("after the third bounce nothing replays: hover and leave don't restart it (C12)", async () => {
  const { dialog } = await openByPointer(watchingShow);
  const [{ animation }] = handleBounces();
  const handle = within(dialog).getByRole("link", { name: "Open Show" });

  animation.dispatchEvent(new Event("finish"));
  fireEvent.pointerEnter(handle);
  fireEvent.pointerLeave(handle);
  expect(animation.play).not.toHaveBeenCalled();
});

test("the bounce ends at 5 s even after a pause, and never resumes past it (C12)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { dialog } = await openByPointer(watchingShow);
  const [{ animation }] = handleBounces();
  const handle = within(dialog).getByRole("link", { name: "Open Show" });

  fireEvent.pointerEnter(handle); // paused mid-bounce, then the pointer stays past 5 s
  expect(animation.pause).toHaveBeenCalledTimes(1);
  expect(animation.cancel).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_000);
  expect(animation.cancel).toHaveBeenCalledTimes(1);
  fireEvent.pointerLeave(handle);
  expect(animation.play).not.toHaveBeenCalled();
});

test("the bounce pauses while the pointer is on the handle or a field has focus, and stops when the panel closes", async () => {
  const { user, dialog } = await openByPointer(watchingShow);
  const [{ animation }] = handleBounces();
  const handle = within(dialog).getByRole("link", { name: "Open Show" });

  fireEvent.pointerEnter(handle);
  expect(animation.pause).toHaveBeenCalledTimes(1);
  fireEvent.pointerLeave(handle);
  expect(animation.play).toHaveBeenCalledTimes(1);

  await user.click(within(dialog).getByRole("textbox", { name: "Rating" }));
  expect(animation.pause).toHaveBeenCalledTimes(2);
  fireEvent.pointerEnter(handle);
  fireEvent.pointerLeave(handle);
  expect(animation.play).toHaveBeenCalledTimes(1); // the field still has focus
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  expect(animation.play).toHaveBeenCalledTimes(2);

  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(animation.cancel).toHaveBeenCalled());
});

test("no bounce when the panel opened from the keyboard", async () => {
  const user = await renderLibrary([watchingShow]);
  card("Paper Maze").focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("dialog", { name: "Paper Maze" });
  expect(handleBounces()).toHaveLength(0);
});

test("no bounce when the panel opened by the URL", async () => {
  window.history.replaceState(null, "", `/library?entry=${watchingShow.id}`);
  await renderLibrary([watchingShow]);
  await screen.findByRole("dialog", { name: "Paper Maze" });
  expect(handleBounces()).toHaveLength(0);
});

test("no bounce under reduced motion", async () => {
  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query.includes("reduce") || query.includes("min-width") });
  await openByPointer(watchingShow);
  expect(handleBounces()).toHaveLength(0);
  window.matchMedia = matchMedia;
});

test("a pointer click on the handle starts the page slide and the navigation at once (Motion 2)", async () => {
  const transition = vi.fn((change: () => void) => {
    change();
    return { finished: new Promise(() => {}), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  });
  Object.assign(document, { startViewTransition: transition });
  render(<ShowSlideHost />); // lives in the root layout, so the arriving page outlasts the library
  const { user, dialog } = await openByPointer(watchingShow);

  await user.click(within(dialog).getByRole("link", { name: "Open Show" }));
  expect(push).toHaveBeenCalledWith(`/shows/${watchingShow.id}`);
  expect(transition).toHaveBeenCalledTimes(1);
  expect(push.mock.invocationCallOrder[0]).toBeLessThan(transition.mock.invocationCallOrder[0]);
  expect(document.documentElement.dataset.showSlide).toBe("in");
  expect(document.querySelector(".show-arriving")).toBeTruthy(); // the page's loading state rides in
});

test("while the page's loading state rides in, the library under it is inert: nothing focusable under aria-hidden (S-2)", async () => {
  const transition = vi.fn((change: () => void) => {
    change();
    return { finished: new Promise(() => {}), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  });
  Object.assign(document, { startViewTransition: transition });
  render(<ShowSlideHost />);
  const { user, dialog } = await openByPointer(watchingShow);

  await user.click(within(dialog).getByRole("link", { name: "Open Show" }));
  const focusable = "a[href], button, input, select, textarea, [tabindex]";
  const hiddenFocusable = [...document.querySelectorAll(`[aria-hidden="true"]:is(${focusable}), [aria-hidden="true"] :is(${focusable})`)];
  expect(hiddenFocusable.length).toBeGreaterThan(0); // the panel's focus guards and the page behind it
  for (const element of hiddenFocusable) expect(element.closest("[inert]"), element.outerHTML.slice(0, 80)).toBeTruthy();
  expect(within(dialog).getByRole("link", { name: "Open Show", hidden: true }).closest("[inert]")).toBeTruthy();
});

/** What a loading state mounted now, at the current URL, shows as its title. */
function loadingTitle() {
  const { container, unmount } = render(<ShowLoading />);
  const title = container.querySelector(".show-title")?.textContent;
  unmount();
  return title;
}

/** A slide whose end the test decides. */
function mockSlide() {
  const finished = Promise.withResolvers<void>();
  Object.assign(document, { startViewTransition: (change: () => void) => {
    change();
    return { finished: finished.promise, ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  } });
  return finished;
}

test("the slide carries the show's saved details from its first frame", async () => {
  mockSlide();
  render(<ShowSlideHost />);
  const { user, dialog } = await openByPointer({ ...watchingShow, rating: 91, take: "Slow start, great finish." });
  await user.type(within(dialog).getByRole("textbox", { name: "Your Take" }), " Unsaved.");
  await user.click(within(dialog).getByRole("link", { name: "Open Show" }));

  const page = document.querySelector<HTMLElement>(".show-arriving")!;
  expect(page.querySelector(".show-title")?.textContent).toBe("Paper Maze");
  expect(page.querySelector(".show-poster")).toBeTruthy();
  expect(page.querySelector(".show-ring")?.textContent).toBe("9.1");
  expect(page.querySelector(".show-take")?.textContent).toContain("Slow start, great finish.");
  expect(page.textContent).not.toContain("Unsaved");
  expect(page.querySelector("[aria-pressed=true]")?.textContent).toBe("Watching");
  expect(page.querySelector(".show-progress-title")?.textContent).toBe("Watched Up to S2E5");
});

test("a Watchlist show slides in with no rating or take", async () => {
  mockSlide();
  render(<ShowSlideHost />);
  const { user, dialog } = await openByPointer({ ...watchingShow, status: "watchlist", rating: null, take: null, progress: null });
  await user.click(within(dialog).getByRole("link", { name: "Open Show" }));

  const page = document.querySelector<HTMLElement>(".show-arriving")!;
  expect(page.querySelector("[aria-pressed=true]")?.textContent).toBe("Watchlist");
  expect(page.querySelector(".show-ring, .show-take")).toBeNull();
});

test("after the slide the carried page fades off the show page, which is no longer inert", async () => {
  const slide = mockSlide();
  const host = render(<ShowSlideHost />);
  const { user, dialog } = await openByPointer(watchingShow);
  await user.click(within(dialog).getByRole("link", { name: "Open Show" }));
  pathname = `/shows/${watchingShow.id}`;
  host.rerender(<ShowSlideHost />);
  expect(document.querySelector(".show-arriving")?.hasAttribute("data-leaving")).toBe(false); // still sliding

  slide.resolve();
  await waitFor(() => expect(document.querySelector(".show-arriving")?.hasAttribute("data-leaving")).toBe(true));
  expect(dialog.closest("[inert]")).toBeNull();
  await waitFor(() => expect(document.querySelector(".show-arriving")).toBeNull());
});

test("a slide the browser starts after the 10 s are over covers nothing", async () => {
  let begin = () => {};
  Object.assign(document, { startViewTransition: (change: () => void) => {
    begin = change;
    return { finished: new Promise(() => {}), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} };
  } });
  render(<ShowSlideHost />);
  const { dialog } = await openByPointer(watchingShow);
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  fireEvent.click(within(dialog).getByRole("link", { name: "Open Show" }), { detail: 1 });
  await act(() => vi.advanceTimersByTimeAsync(10_001));
  act(() => begin());
  expect(document.querySelector(".show-arriving")).toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
  expect(document.documentElement.dataset.showSlide).toBeUndefined();
});

test("the page's loading state wears the opened show, from the keyboard too, until the page is left", async () => {
  const host = render(<ShowSlideHost />);
  const { user, dialog } = await openByPointer(watchingShow);
  const go = (path: string) => {
    pathname = path;
    window.history.replaceState(null, "", path);
    host.rerender(<ShowSlideHost />);
  };
  onTestFinished(() => window.history.replaceState(null, "", "/library"));
  go(`/shows/${watchingShow.id}`);
  expect(loadingTitle()).toBeUndefined(); // a direct URL or a reload: the plain skeleton
  go("/library");

  within(dialog).getByRole("link", { name: "Open Show" }).focus();
  await user.keyboard("{Enter}");
  go(`/shows/${watchingShow.id}`);
  expect(loadingTitle()).toBe("Paper Maze");
  go("/library");
  go(`/shows/${watchingShow.id}`);
  expect(loadingTitle()).toBeUndefined();
});

test("two opens in a row: neither show's loading state wears the other's details", () => {
  onTestFinished(() => window.history.replaceState(null, "", "/library"));
  const at = (item: LibraryItem) => window.history.replaceState(null, "", `/shows/${item.id}`);
  carryShow(`/shows/${watchingShow.id}`, watchingShow);
  at(longShow); // Paper Maze never came in, and Long Voyage was reached without its panel
  expect(loadingTitle()).toBeUndefined();

  at(watchingShow);
  const first = render(<ShowLoading />); // hidden by Next, still mounted
  act(() => carryShow(`/shows/${longShow.id}`, longShow));
  at(longShow);
  expect(loadingTitle()).toBe("Long Voyage");
  expect(first.container.querySelector(".show-title")?.textContent).toBe("Paper Maze");
});

test("a show page that never comes in gives the library back 10 s after the click", async () => {
  const slide = mockSlide();
  render(<ShowSlideHost />);
  const { dialog } = await openByPointer(watchingShow);
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  fireEvent.click(within(dialog).getByRole("link", { name: "Open Show" }), { detail: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); slide.resolve(); });
  await act(() => vi.advanceTimersByTimeAsync(3_900));
  expect(document.querySelector(".show-arriving")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(document.querySelector(".show-arriving")).toBeNull();
  expect(dialog.closest("[inert]")).toBeNull();
});

test("a pointer or focus reaching the handle starts the show's data loading, once", async () => {
  const { dialog } = await openByPointer(watchingShow);
  const warm = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline")); // best effort: no error shown
  onTestFinished(() => warm.mockRestore());
  const handle = within(dialog).getByRole("link", { name: "Open Show" });
  expect(warm).not.toHaveBeenCalled();

  fireEvent.pointerEnter(handle);
  fireEvent.pointerDown(handle);
  handle.focus();
  expect(warm.mock.calls).toEqual([[`/api/shows/${watchingShow.id}/warm`]]);
  expect(prefetch.mock.calls).toEqual([[`/shows/${watchingShow.id}`]]);
});

test("Enter or Space on the handle navigates without the slide (C12)", async () => {
  const transition = vi.fn();
  Object.assign(document, { startViewTransition: transition });
  const { user, dialog } = await openByPointer(watchingShow);
  const handle = within(dialog).getByRole("link", { name: "Open Show" });

  handle.focus();
  await user.keyboard("{Enter}");
  expect(push.mock.calls).toEqual([[`/shows/${watchingShow.id}`]]);
  handle.focus();
  await user.keyboard(" ");
  expect(push.mock.calls).toEqual([[`/shows/${watchingShow.id}`], [`/shows/${watchingShow.id}`]]);
  expect(transition).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.showSlide).toBeUndefined();
});

test("the panel's Watchlist confirm: both counts, OK resubmits with the revision, a stale one asks again (AC7)", async () => {
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 14, seasonRatingCount: 2, episodeRatingCount: 0, progressRevision: 3, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 15, seasonRatingCount: 2, episodeRatingCount: 0, progressRevision: 4, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: true, entry: { ...watchingShow, status: "watchlist", rating: null, userId: "u1",
    progressRevision: 5, headerRevision: 1, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() } });
  const { user, dialog } = await openByPointer(watchingShow);

  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  expect(Object.fromEntries(update.mock.calls[0][0]).progressRevision).toBeUndefined();
  let confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(within(confirm).getByText("This deletes 14 ticked episodes and 2 season ratings.")).toBeTruthy();

  await new Promise((resolve) => setTimeout(resolve, 450));
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect(Object.fromEntries(update.mock.calls[1][0])).toMatchObject({ status: "watchlist", progressRevision: "3", headerRevision: "0" });
  confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  expect(await within(confirm).findByText("Your progress changed. Check the numbers and confirm again.")).toBeTruthy();
  expect(within(confirm).getByText("This deletes 15 ticked episodes and 2 season ratings.")).toBeTruthy();

  await new Promise((resolve) => setTimeout(resolve, 450));
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  expect(Object.fromEntries(update.mock.calls[2][0]).progressRevision).toBe("4");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Paper Maze" })).toBeNull());
});

test("AC15 Cancel on the panel's Watchlist confirm keeps the take", async () => {
  update.mockResolvedValue({ ok: false, error: "confirm-needed", tickCount: 1, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 3, headerRevision: 0 });
  const { user, dialog } = await openByPointer({ ...watchingShow, take: "Slow start, great finish." });

  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  expect(within(dialog).queryByRole("textbox", { name: "Your Take" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  expect((within(dialog).getByRole("textbox", { name: "Your Take" }) as HTMLTextAreaElement).value)
    .toBe("Slow start, great finish.");
});

test("Cancel on the panel's confirm keeps the panel open and saves nothing", async () => {
  update.mockResolvedValue({ ok: false, error: "confirm-needed", tickCount: 1, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 3, headerRevision: 0 });
  const { user, dialog } = await openByPointer(watchingShow);

  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("This deletes 1 ticked episode and no season ratings.")).toBeTruthy();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(update).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("dialog", { name: "Paper Maze" })).toBeTruthy();
});
