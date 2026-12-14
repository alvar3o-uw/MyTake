// F4's screen review (Dec 9), the behaviour fixes: a list that can't be read (3), the Add field after an add (4),
// a card this tab saved (5) and Back and Forward's announcement (6).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addEntryAction, saveEntryFieldAction, setShowStatusAction, updateEntryAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem, LibraryView } from "@/app/library/types";
import type { LibrarySearchParams } from "@/lib/library-query";
import { addField, copperKite, kiteResult, paperMaze, reply, stubSearch } from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
  saveEntryFieldAction: vi.fn(), setShowStatusAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, unstable_rethrow: () => {} }));

const add = vi.mocked(addEntryAction);
const update = vi.mocked(updateEntryAction);
const setStatus = vi.mocked(setShowStatusAction);
const saveField = vi.mocked(saveEntryFieldAction);
const stamps = { userId: "u1", progressRevision: 0, createdAt: new Date(), updatedAt: new Date() };
const FAILED = "Couldn't load your library. Check your connection and try again.";

beforeEach(() => {
  vi.unstubAllGlobals();
  for (const mock of [add, update, setStatus, saveField, router.push, router.replace, router.refresh]) mock.mockReset();
  stubSearch(() => reply([kiteResult]));
});

afterEach(() => {
  vi.restoreAllMocks();
});

function view(items: LibraryItem[], { total = items.length, page = 1, pageCount = 1 } = {}): Promise<LibraryView> {
  return Promise.resolve({ items, total, page, pageCount, linkedEntry: null });
}

/** A list read that fails, as the server's would (a Neon pool error, say). */
const failing = () => Promise.reject<LibraryView>(new Error("Connection terminated unexpectedly"));

function urlFor(search: LibrarySearchParams) {
  const params = new URLSearchParams(search as Record<string, string>);
  return params.size ? `/library?${params}` : "/library";
}

async function show(search: LibrarySearchParams, library: Promise<LibraryView>) {
  window.history.replaceState(null, "", urlFor(search));
  const user = userEvent.setup();
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(<LibraryScreen library={library} search={search} />);
  });
  const next = (nextSearch: LibrarySearchParams, nextLibrary: Promise<LibraryView>) => act(async () => {
    window.history.replaceState(null, "", urlFor(nextSearch));
    rendered.rerender(<LibraryScreen library={nextLibrary} search={nextSearch} />);
  });
  return { user, next };
}

const group = (name: string) => screen.getByRole("group", { name });
const pressed = (name: string, button: string) =>
  within(group(name)).getByRole("button", { name: button }).getAttribute("aria-pressed");
const card = (name: string) => screen.queryByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const count = () => document.querySelector("main .lib-count")?.textContent ?? null;
const pager = () => screen.queryByRole("navigation", { name: "Pages" });
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {}); // React reports the caught error

// ---- 3: a list that can't be read ----

test("3 a first load that can't be read says so in the list's place, with Try again; Library and the controls stay", async () => {
  quiet();
  const { user, next } = await show({ medium: "film" }, failing());

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(FAILED);
  expect(screen.getByRole("heading", { level: 1, name: "Library" })).toBeTruthy();
  expect(count()).toBeNull();
  expect(pressed("Medium", "Film")).toBe("true");
  expect(group("Medium").closest("[inert]")).toBeNull(); // not held: the picks can change
  expect(screen.queryByRole("list", { name: "Your library" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(router.refresh).toHaveBeenCalledOnce();
  await next({ medium: "film" }, view([copperKite]));
  expect(screen.queryByText(FAILED)).toBeNull();
  expect(card("Copper Kite")).toBeTruthy();
  expect(count()).toBe("1 title · Your Rating");
});

test("3 a filter change that can't be read hides the previous view's count and pager, and keeps the requested pick", async () => {
  quiet();
  const { user, next } = await show({}, view([copperKite, paperMaze], { total: 30, pageCount: 2 }));
  expect(count()).toBe("30 titles · Your Rating");
  expect(pager()).toBeTruthy();

  await user.click(within(group("Medium")).getByRole("button", { name: "TV" }));
  await next({ medium: "tv" }, failing());
  expect((await screen.findByRole("alert")).textContent).toBe(FAILED);
  expect(count()).toBeNull();
  expect(pager()).toBeNull();
  expect(card("Copper Kite")).toBeNull();
  expect(pressed("Medium", "TV")).toBe("true");

  // Try again re-reads the requested view; until it's in, nothing shows the old view's count.
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(count()).toBeNull();
  await next({ medium: "tv" }, view([paperMaze], { total: 5 }));
  expect(count()).toBe("5 titles · Your Rating");
  expect(card("Paper Maze")).toBeTruthy();
});

// ---- The final verify (Dec 9): focus after a retry into an empty view, and Back from a view that failed ----

for (const [search, message] of [[{ medium: "tv" }, "No titles match these filters"], [{}, "Your library is empty"]] as const) {
  test(`3 when Try again reads an empty view, focus goes to its message in the list's place ("${message}")`, async () => {
    quiet();
    const { user, next } = await show(search, failing());

    await user.click(screen.getByRole("button", { name: "Try Again" }));
    await next(search, view([]));
    expect(document.activeElement).toBe(screen.getByText(message));
  });
}

test("3 when Try again reads a nonempty view, focus still goes to its list", async () => {
  quiet();
  const { user, next } = await show({}, failing());

  await user.click(screen.getByRole("button", { name: "Try Again" }));
  await next({}, view([copperKite]));
  expect(document.activeElement).toBe(screen.getByRole("list", { name: "Your library" }));
});

test("6 Back from a view that couldn't be read to the last good view announces its head once", async () => {
  quiet();
  const { next } = await show({}, view([paperMaze]));
  const region = screen.getAllByRole("status").find((status) => status.classList.contains("sr-only"))!;
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });

  await next({ medium: "film" }, failing());
  expect(screen.getByRole("alert").textContent).toBe(FAILED);
  await next({}, view([paperMaze])); // Back
  await next({}, view([paperMaze])); // the same view refreshed
  observer.disconnect();

  expect(count()).toBe("1 title · Your Rating");
  expect(said.filter(Boolean)).toEqual(["1 title · Your Rating"]);
});

test("6 a retry that reads the view whose read failed announces its head once", async () => {
  quiet();
  const { user, next } = await show({}, view([paperMaze]));
  const region = screen.getAllByRole("status").find((status) => status.classList.contains("sr-only"))!;
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });

  await next({ medium: "film" }, failing());
  await user.click(screen.getByRole("button", { name: "Try Again" }));
  await next({ medium: "film" }, view([copperKite])); // the retry's page
  await next({ medium: "film" }, view([copperKite])); // the same view refreshed
  observer.disconnect();

  expect(said.filter(Boolean)).toEqual(["1 title · Your Rating"]);
});

test("3 Try again stays busy with its label while the re-read is pending, and is enabled again when it fails again", async () => {
  quiet();
  const search = { medium: "film" };
  window.history.replaceState(null, "", urlFor(search));
  const first = failing();
  let failAgain!: (error: Error) => void;
  const rereading = new Promise<LibraryView>((_, reject) => { failAgain = reject; });
  // As Next's router.refresh(): the new page arrives inside Try again's transition, still being read.
  function Refreshing() {
    const [library, setLibrary] = useState(first);
    router.refresh.mockImplementation(() => setLibrary(rereading));
    return <LibraryScreen library={library} search={search} />;
  }
  await act(async () => {
    render(<Refreshing />);
  });

  // fireEvent inside an awaited act, not user-event: Testing Library wraps user-event's click in a synchronous act
  // that isn't awaited, and in jsdom React then never retries a transition that suspended there, even in a few lines
  // with no MyTake code; the outer await act(async ...) lets it finish (verify fix, Dec 9).
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
  });
  const busy = screen.getByRole<HTMLButtonElement>("button", { name: "Try Again" });
  expect(busy.disabled).toBe(true);
  expect(busy.getAttribute("aria-busy")).toBe("true");
  expect(count()).toBeNull();

  await act(async () => failAgain(new Error("Still unavailable")));
  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toBe(FAILED);
    const ready = screen.getByRole<HTMLButtonElement>("button", { name: "Try Again" });
    expect(ready.disabled).toBe(false);
    expect(ready.hasAttribute("aria-busy")).toBe(false);
  });
  expect(count()).toBeNull();
});

// ---- 4: the Add field after an add ----

async function pickKite(user: ReturnType<typeof userEvent.setup>) {
  await user.type(addField(), "kite");
  await user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  return screen.findByRole("dialog", { name: "Copper Kite" });
}

test("4 after an add, focus returns to the Add field with its text cleared and its results closed; typing opens them", async () => {
  add.mockResolvedValue({ ok: true, entry: { ...copperKite, ...stamps, take: null }, placement: { hidden: false, page: 1 } });
  const { user } = await show({}, view([paperMaze]));

  const dialog = await pickKite(user);
  await user.click(within(dialog).getByRole("button", { name: "Add to Library" }));
  await closed();
  await waitFor(() => expect(document.activeElement).toBe(addField()));
  expect((addField() as HTMLInputElement).value).toBe("");
  expect(screen.queryByRole("option", { name: /Copper Kite/ })).toBeNull(); // (by name: an open Sort list has options too)

  await user.type(addField(), "ki");
  expect(await screen.findByRole("option", { name: /Copper Kite/ })).toBeTruthy();
});

test("4 a cancelled add keeps the Add field's text", async () => {
  const { user } = await show({}, view([paperMaze]));

  await pickKite(user);
  await user.keyboard("{Escape}");
  await closed();
  await waitFor(() => expect(document.activeElement).toBe(addField()));
  expect((addField() as HTMLInputElement).value).toBe("kite");
  expect(add).not.toHaveBeenCalled();
});

// ---- 5: a card this tab saved ----

test("5 a card this tab saved shows the saved status, rating and take until the refreshed list has them", async () => {
  const take = "Better than I hoped.";
  // A show's panel saves only what was touched (F5b review M1): its status, then its rating and take.
  setStatus.mockResolvedValue({ ok: true, entry: { ...paperMaze, ...stamps, status: "watched" } });
  saveField.mockResolvedValue({ ok: true, entry: { ...paperMaze, ...stamps, status: "watched", rating: 75, take } });
  const search = { sort: "title" };
  const { user, next } = await show(search, view([copperKite, paperMaze]));

  await user.click(card("Paper Maze")!);
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  await user.click(within(dialog).getByRole("button", { name: "Watched" }));
  await user.type(within(dialog).getByRole("textbox", { name: "Rating" }), "7.5");
  await user.type(within(dialog).getByRole("textbox", { name: "Your Take" }), take);
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await closed();

  // The list here is still the one from before the save.
  const saved = card("Paper Maze")!;
  expect(within(saved).getByText("Watched")).toBeTruthy();
  expect(within(saved).getByText("7.5")).toBeTruthy();
  expect(within(saved).getByText(take)).toBeTruthy();

  await next(search, view([copperKite, { ...paperMaze, status: "watched", rating: 75, take }]));
  expect(within(card("Paper Maze")!).getByText("7.5")).toBeTruthy();
  await next(search, view([copperKite, { ...paperMaze, status: "watched", rating: 80, take }])); // changed since, elsewhere
  expect(within(card("Paper Maze")!).getByText("8.0")).toBeTruthy();
});

// ---- 6: Back and Forward ----

test("6 Back to a view whose head reads the same is still announced, once", async () => {
  const empty = view([]);
  const first = { status: "watchlist", unrated: "1" };
  const { user, next } = await show(first, empty);
  const region = screen.getAllByRole("status").find((status) => status.classList.contains("sr-only"))!;
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });

  await user.click(within(group("Medium")).getByRole("button", { name: "Film" }));
  await next({ ...first, medium: "film" }, view([]));
  await next(first, view([])); // Back: a history navigation, not a control
  await next(first, view([])); // the same view refreshed
  observer.disconnect();

  expect(said.filter(Boolean)).toEqual(["0 titles · Your Rating", "0 titles · Your Rating"]);
});
