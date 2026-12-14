// The show page's header and motion (F5b UI PR, slice U2): the rating and take edited in place, each saved alone
// (AC11d); Caught Up, New Episode and New Season (AC11i); the refused Watching (AC11j); "Next" scrolling, outlining
// and focusing its row (AC11e); the Watched pop, the bar, the soft More and the label fade, with none under reduced
// motion (AC11k: jsdom can't see the timing, so the reduced-motion branch is what's tested here).
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  loadShowSeasonAction, saveEntryFieldAction, setShowStatusAction, tickEpisodeAction, untickEpisodeAction,
  updateEntryAction,
} from "@/app/actions/entries";
import { ShowScreen } from "@/app/shows/[id]/show-screen";
import type { ShowView } from "@/app/shows/[id]/types";
import { markWatched } from "./mark-watched";
import { finished, seasonOne, SHOW_ID, watchedNewSeason, watching, watchlist, seasonFetchedAt } from "./show-fixtures";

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

const saveField = vi.mocked(saveEntryFieldAction);
const setStatus = vi.mocked(setShowStatusAction);
const update = vi.mocked(updateEntryAction);
const tick = vi.mocked(tickEpisodeAction);
const untick = vi.mocked(untickEpisodeAction);
const loadSeason = vi.mocked(loadShowSeasonAction);

const entry = (fields: Partial<{ status: "watching" | "watched"; rating: number | null; take: string | null }> = {}) => ({
  id: SHOW_ID, userId: "u1", mediaType: "tv" as const, tmdbId: 98124002, status: "watching" as const, rating: 91,
  take: "Office satire that turns into a thriller.", progressRevision: 1, createdAt: new Date(), updatedAt: new Date(),
  sweepNewSeason: null, ...fields,
});
type FieldResult = Awaited<ReturnType<typeof saveEntryFieldAction>>;
const held = <T,>() => {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { settle = resolve; });
  return { promise, settle };
};

beforeEach(() => {
  for (const action of [saveField, setStatus, update, tick, untick, loadSeason]) action.mockReset();
});

async function renderShow(show: ShowView) {
  const user = userEvent.setup();
  const view = await act(async () => render(<ShowScreen show={show} />));
  return { user, ...view };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => screen.queryByRole("button", { name });
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const ratingBox = () => screen.getByRole("textbox", { name: "Your Rating" }) as HTMLInputElement;
const takeBox = () => screen.getByRole("textbox", { name: "Your Take" }) as HTMLTextAreaElement;
const ring = () => button("Your Rating, 9.1. Edit Rating");
const takeButton = () => button("Your Take: Office satire that turns into a thriller. Edit Take");
const statusButton = (name: string) =>
  within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name }) as HTMLButtonElement;

/** Under reduced motion: `prefers-reduced-motion: reduce` matches. */
function reducedMotion() {
  const matchMedia = window.matchMedia;
  window.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query.includes("reduce") || query.includes("min-width") });
  onTestFinished(() => { window.matchMedia = matchMedia; });
}

/** The rules the show page's stylesheet sets under `prefers-reduced-motion: reduce`, by selector. */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
function reducedRules() {
  const css = read("../app/shows/[id]/show.css");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  onTestFinished(() => style.remove());
  const rules = [...style.sheet!.cssRules]
    .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText.includes("reduce"))
    .flatMap((media) => [...media.cssRules])
    .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule);
  return (selector: string) => rules.filter((rule) => rule.selectorText.split(",").map((one) => one.trim()).includes(selector))
    .map((rule) => rule.style);
}

// ---------- AC11d: the rating and take, edited in place ----------

test("the Edit rating and take button is gone; the ring and the take are the editors", async () => {
  await renderShow(watching);

  expect(screen.queryByRole("link", { name: /Edit rating and take/i })).toBeNull();
  expect(ring()).toBeTruthy();
  expect(takeButton()).toBeTruthy();
});

test("a rating save sends only the rating: click the ring, type, Enter; pending, then the new rating", async () => {
  const save = held<FieldResult>();
  saveField.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(watching);

  await user.click(ring());
  expect(document.activeElement).toBe(ratingBox());
  expect(ratingBox().value).toBe("9.1");
  expect(screen.getByText("0.0–10.0, Enter to save, Esc to cancel")).toBeTruthy();
  await user.clear(ratingBox());
  await user.type(ratingBox(), "7.5{Enter}");
  await user.keyboard("{Enter}"); // a second Enter while it saves sends nothing

  expect(saveField.mock.calls).toEqual([[SHOW_ID, "rating", "7.5"]]);
  expect(ratingBox().readOnly).toBe(true);
  expect(setStatus).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();

  await act(async () => save.settle({ ok: true, entry: entry({ rating: 75 }) }));
  expect(screen.queryByRole("textbox", { name: "Your Rating" })).toBeNull();
  expect(document.activeElement).toBe(button("Your Rating, 7.5. Edit Rating"));
});

test("a take save sends only the take: click the take, edit, Save", async () => {
  saveField.mockResolvedValueOnce({ ok: true, entry: entry({ take: "Slow start, great finale." }) });
  const { user } = await renderShow(watching);

  await user.click(takeButton());
  expect(document.activeElement).toBe(takeBox());
  expect(takeBox().value).toBe("Office satire that turns into a thriller.");
  expect(screen.getByText("41/500")).toBeTruthy();
  await user.clear(takeBox());
  await user.type(takeBox(), "Slow start, great finale.");
  await user.click(button("Save"));

  expect(saveField.mock.calls).toEqual([[SHOW_ID, "take", "Slow start, great finale."]]);
  expect(setStatus).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Your Take" })).toBeNull());
  expect(screen.getByText("Slow start, great finale.")).toBeTruthy();
  // Focus comes back in an effect after the editor leaves, a step after the textbox goes.
  await waitFor(() => expect(document.activeElement).toBe(button("Your Take: Slow start, great finale. Edit Take")));
});

test("Escape cancels either editor, nothing saved, focus back on its button", async () => {
  const { user } = await renderShow(watching);

  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "3.0");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox", { name: "Your Rating" })).toBeNull();
  expect(document.activeElement).toBe(ring());

  await user.click(takeButton());
  await user.type(takeBox(), " Changed.");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox", { name: "Your Take" })).toBeNull();
  expect(screen.getByText("Office satire that turns into a thriller.")).toBeTruthy();
  expect(document.activeElement).toBe(takeButton());

  await user.click(takeButton());
  await user.click(button("Cancel"));
  expect(screen.queryByRole("textbox", { name: "Your Take" })).toBeNull();
  expect(saveField).not.toHaveBeenCalled();
});

test("clicking away never saves: the rating box closes, the take keeps its draft", async () => {
  const { user } = await renderShow(watching);

  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "3.0");
  await user.click(screen.getByRole("heading", { level: 1 }));
  expect(screen.queryByRole("textbox", { name: "Your Rating" })).toBeNull();
  expect(screen.getByText("9.1")).toBeTruthy();

  await user.click(takeButton());
  await user.type(takeBox(), " Draft.");
  await user.click(screen.getByRole("heading", { level: 1 }));
  expect(takeBox().value).toBe("Office satire that turns into a thriller. Draft.");
  expect(saveField).not.toHaveBeenCalled();
});

test("a rating outside 0.0–10.0 is refused before sending", async () => {
  const { user } = await renderShow(watching);

  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "11{Enter}");
  expect(screen.getByText("Use 0.0 to 10.0 with one decimal")).toBeTruthy();
  expect(ratingBox().getAttribute("aria-invalid")).toBe("true");
  expect(saveField).not.toHaveBeenCalled();
});

test("a failed save keeps the editor open with the input kept and the error", async () => {
  saveField.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: false, error: "entry-not-found" });
  const { user } = await renderShow(watching);

  await user.click(ring());
  await user.clear(ratingBox());
  await user.type(ratingBox(), "6.4{Enter}");
  expect(await screen.findByText("Couldn't save. Check your connection and try again.")).toBeTruthy();
  expect(ratingBox().value).toBe("6.4");
  expect(ratingBox().readOnly).toBe(false);

  await user.keyboard("{Escape}");
  await user.click(takeButton());
  await user.type(takeBox(), " More.");
  await user.click(button("Save"));
  expect(await screen.findByText(/Couldn't save\./)).toBeTruthy();
  expect(takeBox().value).toBe("Office satire that turns into a thriller. More.");
});

test("nothing rated or said yet: Rate and Add Your Take", async () => {
  saveField.mockResolvedValueOnce({ ok: true, entry: entry({ rating: 80, take: null }) });
  const { user } = await renderShow({ ...watching, header: { ...watching.header, rating: null, take: null } });

  expect(button("Add Your Take")).toBeTruthy();
  await user.click(button("Rate"));
  expect(ratingBox().value).toBe("");
  await user.type(ratingBox(), "8{Enter}");
  expect(saveField.mock.calls).toEqual([[SHOW_ID, "rating", "8"]]);
  expect(await screen.findByRole("button", { name: "Your Rating, 8.0. Edit Rating" })).toBeTruthy();
});

test("on Watchlist there's nothing to edit: no ring, no take", async () => {
  await renderShow({ ...watchlist, header: { ...watchlist.header, take: null } });

  expect(noButton(/Edit Rating|^Rate$/)).toBeNull();
  expect(noButton(/Edit Take|Add Your Take/)).toBeNull();
  expect(screen.queryByText("–")).toBeNull();
});

// ---------- AC11i: Caught Up, New Episode, New Season ----------

test("the progress block shows the label getShow derived, in Title Case", async () => {
  const { unmount } = await renderShow({ ...finished, progressLabel: "Caught up" });
  expect(within(screen.getByRole("region", { name: /Watched Up to/ })).getByText("Caught Up")).toBeTruthy();
  unmount();

  const { unmount: second } = await renderShow({ ...watching, progressLabel: "New episode" });
  expect(screen.getByText("New Episode")).toBeTruthy();
  second();

  await renderShow({ ...watching, header: { ...watching.header, status: "watching" }, progressLabel: "New season" });
  expect(screen.getByText("New Season")).toBeTruthy();
  expect(screen.queryByText("New season")).toBeNull();
});

test("a New label clears at the next tick change", async () => {
  tick.mockResolvedValue({ ok: false, error: "title-unavailable" });
  const { user } = await renderShow({ ...watching, progressLabel: "New episode" });

  expect(screen.getByText("New Episode")).toBeTruthy();
  const save = held<Awaited<ReturnType<typeof tickEpisodeAction>>>();
  tick.mockReturnValueOnce(save.promise);
  await user.click(box("S2E3 · Attic Window"));
  await waitFor(() => {
    const label = screen.queryByText("New Episode");
    expect(!label || !!label.closest("[aria-hidden]")).toBe(true); // fading out, then gone
  });
  // React holds every later transition until a pending async one ends: settle it so the next test starts clean.
  await act(async () => save.settle({ ok: false, error: "title-unavailable" }));
});

// ---------- AC11j: Watching refused on a caught-up show ----------

test("choosing Watching on a caught-up show eases back to Watched and fades in the reason", async () => {
  const save = held<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(finished);

  await user.click(statusButton("Watching"));
  expect(statusButton("Watching").getAttribute("aria-pressed")).toBe("true");
  await act(async () => save.settle({ ok: false, error: "caught-up" }));

  expect(statusButton("Watched").getAttribute("aria-pressed")).toBe("true");
  const reason = screen.getByText("Untick an episode to move back to Watching");
  expect(reason.classList.contains("show-refusal")).toBe(true);
  expect(screen.getByRole("group", { name: "Status" }).hasAttribute("data-refused")).toBe(true);

  const reduced = reducedRules();
  expect(reduced(".show-refusal").some((style) => style.transition === "none")).toBe(true);
  expect(reduced(".show-segments[data-refused] .lib-segment").some((style) => style.transition === "none")).toBe(true);
});

// ---------- AC11e: Next ----------

test("Next opens its closed season, scrolls smoothly, outlines and focuses its row, ticks nothing", async () => {
  loadSeason.mockResolvedValue({ seasonNumber: 2, fetchedAt: seasonFetchedAt, episodes: watchedNewSeason.openSeason!.episodes, progressRevision: 0, unavailable: false });
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  onTestFinished(() => scroll.mockRestore());
  const show: ShowView = { ...watchedNewSeason, openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne } };
  const { user } = await renderShow(show);

  await user.click(button("Next: S2E1 Second Draft"));
  await waitFor(() => expect(document.activeElement).toBe(box("S2E1 · Second Draft")));
  const row = box("S2E1 · Second Draft").closest("li")!;
  expect(screen.getByRole("button", { name: "Season 2" }).getAttribute("aria-expanded")).toBe("true");
  expect(row.hasAttribute("data-outlined")).toBe(true);
  expect(scroll.mock.contexts.at(-1)).toBe(row);
  expect(scroll.mock.calls.at(-1)).toEqual([{ block: "center", behavior: "smooth" }]);
  expect(tick).not.toHaveBeenCalled();
  expect(box("S2E1 · Second Draft").checked).toBe(false);
});

test("reduced motion: Next jumps, and its outline is static and still clears after ~1.5 s", async () => {
  reducedMotion();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  onTestFinished(() => scroll.mockRestore());
  await renderShow(watching);

  vi.useFakeTimers();
  fireEvent.click(button("Next: S2E3 Attic Window"));
  const row = box("S2E3 · Attic Window").closest("li")!;
  expect(scroll.mock.calls.at(-1)).toEqual([{ block: "center", behavior: "instant" }]);
  expect(row.hasAttribute("data-outlined")).toBe(true);
  act(() => { vi.advanceTimersByTime(1600); });
  expect(row.hasAttribute("data-outlined")).toBe(false);
  expect(reducedRules()(".show-ep[data-outlined]").some((style) => style.transition === "none")).toBe(true);
});

// ---------- AC11k: the Watched pop, the bar, More, labels; none under reduced motion ----------

test("only confirmed Watched fills the remaining aired ticks at once, each row popping", async () => {
  const save = held<Awaited<ReturnType<typeof setShowStatusAction>>>();
  setStatus.mockReturnValueOnce(save.promise);
  const { user } = await renderShow(watching);

  await user.click(statusButton("Watched"));
  const dialog = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  const remaining = screen.getByRole("checkbox", { name: "S2E3 · Attic Window", hidden: true }) as HTMLInputElement;
  expect(remaining.checked).toBe(false);
  expect(remaining.closest("li")?.hasAttribute("data-pop")).toBe(false);
  await user.click(within(dialog).getByRole("button", { name: "Mark Watched" }));
  expect(setStatus).not.toHaveBeenCalled(); // the first 400 ms are guarded
  await markWatched(user);
  expect(setStatus.mock.calls).toEqual([[SHOW_ID, "watched"]]);
  expect(box("S2E3 · Attic Window").checked).toBe(true);
  expect(box("S2E4 · Margins").checked).toBe(false); // not aired
  expect(box("S2E3 · Attic Window").closest("li")!.hasAttribute("data-pop")).toBe(true);
  expect(box("S2E1 · Second Draft").closest("li")!.hasAttribute("data-pop")).toBe(false); // already ticked
  const bar = screen.getByRole("progressbar", { name: "Episodes watched" });
  expect(bar.getAttribute("aria-valuenow")).toBe("6");
  await act(async () => save.settle({ ok: false, error: "title-unavailable" }));
  expect(box("S2E3 · Attic Window").checked).toBe(false); // rolled back
});

// The pop itself is declared only where motion is allowed (tests/show-review-fixes.test.tsx, M4).
test("reduced motion: no bar easing, no soft More, no label fade", async () => {
  const reduced = reducedRules();
  const none = (selector: string, property: "animation" | "transition") =>
    reduced(selector).some((style) => style[property] === "none");

  expect(none(".show-track i", "transition")).toBe(true);
  expect(none(".show-ep-desc[data-open]", "animation")).toBe(true);
  expect(none(".show-label", "transition")).toBe(true);
});
