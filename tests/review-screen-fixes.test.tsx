// The whole-feature review's screen findings (Dec 3): S1 the auth forms post, F2 the editor opens on the newest
// values, F3 the search's "logged" counts, F4 Try again retries the field's text, F5 late saves and deletes leave the
// next panel open, F8 a failed sign-out says so.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { deleteEntryAction, updateEntryAction } from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem } from "@/app/library/types";
import SignInPage from "@/app/sign-in/page";
import SignUpPage from "@/app/sign-up/page";
import { signOut } from "@/lib/auth-client";
import {
  addField, advance, copperKite, frostGarden, kiteResult, libraryView, paperMaze, renderLibrary, reply, settle, stubPendingSearch,
  stubSearch,
} from "./library-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }));

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const leave = vi.mocked(signOut);
const stamps = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };
type Saved = Awaited<ReturnType<typeof updateEntryAction>>;
type Removed = Awaited<ReturnType<typeof deleteEntryAction>>;

beforeEach(() => {
  vi.unstubAllGlobals();
  update.mockReset();
  remove.mockReset();
  leave.mockReset();
  router.refresh.mockReset();
  router.replace.mockReset();
  stubSearch(() => reply([kiteResult]));
});

/** Renders the library; `refresh` hands it a new page, as the server does after a save or navigation. */
async function renderScreen(items: LibraryItem[]) {
  const user = userEvent.setup();
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<LibraryScreen library={libraryView(items)} />);
  });
  const refresh = (next: LibraryItem[]) => act(async () => {
    view.rerender(<LibraryScreen library={libraryView(next)} />);
  });
  return { user, refresh };
}

const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`), hidden: true });
const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole("textbox", { name }) as HTMLInputElement;
const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const armDelay = () => act(() => new Promise((resolve) => setTimeout(resolve, 450))); // "Yes, Delete" arms after 400 ms

/** Opens a card with Enter (keyboard opens skip the 400 ms card guard after a close). */
async function openWithKeyboard(user: ReturnType<typeof userEvent.setup>, name: string) {
  card(name).focus();
  await user.keyboard("{Enter}");
  return screen.findByRole("dialog", { name });
}

async function setRating(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, value: string) {
  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), value);
}

// ---- S1: no password in a URL ----

test("both auth forms post, so a submit before the page's JavaScript runs never puts the password in the URL", () => {
  const { unmount } = render(<SignInPage />);
  expect(document.querySelector("form")?.getAttribute("method")).toBe("post");
  unmount();
  render(<SignUpPage />);
  expect(document.querySelector("form")?.getAttribute("method")).toBe("post");
});

// ---- F2: the editor opens on the newest values (AC7) ----

test("after a save and the refreshed list, the editor reopens on the saved rating and the next save keeps it", async () => {
  update.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...stamps, rating: 96 } });
  const { user, refresh } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  let dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await setRating(user, dialog, "9.6");
  await user.click(inPanel(dialog, "Save Changes"));
  await closed();
  await refresh([{ ...copperKite, rating: 96 }, paperMaze]);

  dialog = await openWithKeyboard(user, "Copper Kite");
  expect(field(dialog, "Rating").value).toBe("9.6");
  update.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...stamps, rating: 96, take: "Better twice." } });
  await user.clear(field(dialog, "Your Take"));
  await user.type(field(dialog, "Your Take"), "Better twice.");
  await user.click(inPanel(dialog, "Save Changes"));
  await closed();
  expect(Object.fromEntries(update.mock.calls[1][0])).toEqual({
    id: copperKite.id, status: "watched", rating: "9.6", take: "Better twice.",
  });
});

test("the saved values win until the refreshed list has them, then the list wins", async () => {
  update.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...stamps, rating: 96 } });
  const { user, refresh } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  let dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await setRating(user, dialog, "9.6");
  await user.click(inPanel(dialog, "Save Changes"));
  await closed();

  // The list here is still the one from before the save.
  dialog = await openWithKeyboard(user, "Copper Kite");
  expect(field(dialog, "Rating").value).toBe("9.6");
  await user.click(inPanel(dialog, "Close"));
  await closed();

  await refresh([{ ...copperKite, rating: 96 }, paperMaze]);
  await refresh([{ ...copperKite, rating: 85 }, paperMaze]); // changed since, in another tab
  dialog = await openWithKeyboard(user, "Copper Kite");
  expect(field(dialog, "Rating").value).toBe("8.5");
});

// F5b review M5 (Dec 13): what was typed stays; a field nobody edited follows the refreshed entry.
test("a refreshed list never resets a typed field while the panel is open", async () => {
  const { user, refresh } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await setRating(user, dialog, "7.7");
  await refresh([{ ...copperKite, rating: 85, take: "Changed elsewhere." }, paperMaze]);
  expect(screen.getByRole("dialog", { name: "Copper Kite" })).toBe(dialog);
  expect(field(dialog, "Rating").value).toBe("7.7");
  expect(field(dialog, "Your Take").value).toBe("Changed elsewhere.");
});

// ---- F3: the search's "logged" counts once the list is in (AC4, AC6) ----

test("a title logged in another tab reads In library, and picking it navigates to that entry", async () => {
  stubSearch(() => reply([{ ...kiteResult, logged: true, entryId: copperKite.id }]));
  const { user, refresh } = await renderScreen([paperMaze]);

  await user.type(addField(), "kite");
  const option = await screen.findByRole("option", { name: /Copper Kite/ });
  expect(within(option).getByText("In Library")).toBeTruthy();
  await user.click(option);
  expect(router.replace).toHaveBeenCalledWith(`/library?entry=${copperKite.id}`, { scroll: false });
  expect(screen.queryByRole("dialog")).toBeNull(); // not the add form

  window.history.replaceState(null, "", `/library?entry=${copperKite.id}`);
  await refresh([copperKite, paperMaze]);
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(inPanel(dialog, "Save Changes")).toBeTruthy();
  expect(field(dialog, "Rating").value).toBe("9.0");
});

test("after this tab deletes an entry, a reply that still says logged opens the add form", async () => {
  stubSearch(() => reply([{ ...kiteResult, logged: true, entryId: copperKite.id }]));
  remove.mockResolvedValue({ ok: true, entry: { ...copperKite, ...stamps } });
  const { user } = await renderScreen([copperKite, paperMaze]);

  await user.type(addField(), "kite");
  expect(within(await screen.findByRole("option", { name: /Copper Kite/ })).getByText("In Library")).toBeTruthy();
  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  fireEvent.click(inPanel(dialog, "Hold to Delete")); // as a key press: a mouse holds
  await armDelay();
  await user.click(inPanel(dialog, "Yes, Delete"));
  await closed();

  // The same reply, and a list that hasn't refreshed yet: the delete here wins.
  await user.click(addField());
  const option = await screen.findByRole("option", { name: /Copper Kite/ });
  expect(within(option).queryByText("In Library")).toBeNull();
  await user.click(option);
  const add = await screen.findByRole("dialog", { name: "Copper Kite" });
  expect(inPanel(add, "Add to Library")).toBeTruthy();
  expect(router.replace).not.toHaveBeenCalled();
});

// ---- F4: Try again retries the text in the field ----

test("Try again searches the text in the field now, not the text that failed", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { calls } = stubPendingSearch();
  const user = await renderLibrary([]);

  await user.type(addField(), "ab");
  await advance(300);
  await settle(calls[0], reply([], 503));
  expect(await screen.findByText("Search is down, try again")).toBeTruthy();
  await user.type(addField(), "c");
  await advance(300);
  expect(calls.map(({ url }) => url)).toEqual(["/api/search?q=ab", "/api/search?q=abc"]);

  await user.click(screen.getByRole("button", { name: "Try Again" }));
  expect(calls.at(-1)?.url).toBe("/api/search?q=abc");
  await settle(calls.at(-1)!, reply([frostGarden]));
  expect(screen.getByRole("option", { name: /Frost Garden/ }).getAttribute("aria-disabled")).not.toBe("true");
});

// ---- F5: a save or delete that finishes late closes only its own panel ----

test("a save that finishes after its panel closed leaves the next panel open, and still updates its entry", async () => {
  let finish: (result: Saved) => void = () => {};
  update.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const { user } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  let dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await setRating(user, dialog, "9.6");
  await user.click(inPanel(dialog, "Save Changes"));
  await user.click(inPanel(dialog, "Close"));
  await closed();
  const maze = await openWithKeyboard(user, "Paper Maze");

  await act(async () => finish({ ok: true, entry: { ...copperKite, ...stamps, rating: 96 } }));
  expect(window.location.search).toBe(`?entry=${paperMaze.id}`);
  expect(screen.getByRole("dialog", { name: "Paper Maze" })).toBe(maze);

  await user.click(inPanel(maze, "Close"));
  await closed();
  dialog = await openWithKeyboard(user, "Copper Kite");
  expect(field(dialog, "Rating").value).toBe("9.6");
});

test("a delete that finishes after its panel closed leaves the next panel open", async () => {
  let finish: (result: Removed) => void = () => {};
  remove.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const { user } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  fireEvent.click(inPanel(dialog, "Hold to Delete")); // as a key press: a mouse holds
  await armDelay();
  await user.click(inPanel(dialog, "Yes, Delete"));
  await user.click(inPanel(dialog, "Close"));
  await closed();
  const maze = await openWithKeyboard(user, "Paper Maze");

  await act(async () => finish({ ok: true, entry: { ...copperKite, ...stamps } }));
  expect(window.location.search).toBe(`?entry=${paperMaze.id}`);
  expect(screen.getByRole("dialog", { name: "Paper Maze" })).toBe(maze);
});

test("Cancel is disabled while the delete runs, and comes back if it fails", async () => {
  let finish: (result: Removed) => void = () => {};
  remove.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const { user } = await renderScreen([copperKite, paperMaze]);

  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  fireEvent.click(inPanel(dialog, "Hold to Delete")); // as a key press: a mouse holds
  await armDelay();
  expect(inPanel(dialog, "Cancel").disabled).toBe(false);
  await user.click(inPanel(dialog, "Yes, Delete"));
  expect(inPanel(dialog, "Cancel").disabled).toBe(true);

  await act(async () => finish({ ok: false, error: "invalid-input" }));
  expect(within(dialog).getByRole("alert").textContent).toBe("Couldn't delete. Check your connection and try again.");
  expect(inPanel(dialog, "Cancel").disabled).toBe(false);
});

// ---- F8: a failed sign-out says so ----

test("a failed sign-out says so beside the button, which works again, and the next try clears the message", async () => {
  leave.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const user = await renderLibrary();
  const button = screen.getByRole("button", { name: "Sign Out" }) as HTMLButtonElement;

  await user.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't sign out. Try again.");
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-busy")).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();

  let finish: (value: never) => void = () => {};
  leave.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }) as never);
  await user.click(button);
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => finish({ data: null, error: { status: 500, statusText: "", message: "Refused" } } as never));
  expect((await screen.findByRole("alert")).textContent).toBe("Couldn't sign out. Try again.");
  expect(button.disabled).toBe(false);
});
