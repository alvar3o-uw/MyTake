// The entry panel: add and edit (Q40, Q41), saves (busy, rollback), errors, and delete's in-place confirm (Q42).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import {
  addEntryAction, deleteEntryAction, saveShowEditsAction, updateEntryAction,
} from "@/app/actions/entries";
import { LibraryScreen } from "@/app/library/library-screen";
import {
  addField, copperKite, fruitMarket, kiteResult, libraryView, paperMaze, renderLibrary, reply, stubSearch,
} from "./library-fixtures";
import { markWatched } from "./mark-watched";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
  saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const add = vi.mocked(addEntryAction);
const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const saveShow = vi.mocked(saveShowEditsAction);
const saved = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

beforeEach(() => {
  vi.unstubAllGlobals();
  add.mockReset();
  update.mockReset();
  remove.mockReset();
  saveShow.mockReset();
  stubSearch(() => reply([kiteResult]));
});

async function openAdd() {
  const user = await renderLibrary([paperMaze]);
  await user.type(addField(), "kite");
  await user.click(await screen.findByRole("option", { name: /Copper Kite/ }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Copper Kite" }) };
}

async function openEdit() {
  const user = await renderLibrary([copperKite, paperMaze]);
  await user.click(screen.getByRole("link", { name: /^Copper Kite/ }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Copper Kite" }) };
}

const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole("textbox", { name }) as HTMLInputElement;
const card = (name: string) => screen.getByRole("link", { name: new RegExp(`^${name}`), hidden: true });

test("the add form opens with Watched picked, a decimal rating box and the take counter", async () => {
  const { user, dialog } = await openAdd();

  expect(within(dialog).getByText("2024 · Film")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Watched" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(dialog).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("false");
  expect(field(dialog, "Rating").getAttribute("inputmode")).toBe("decimal");
  expect(within(dialog).getByText("0/500")).toBeTruthy();
  await user.type(field(dialog, "Your Take"), "Lovely");
  expect(within(dialog).getByText("6/500")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Add to Library" })).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Hold to Delete" })).toBeNull();
});

// F5b AC11h replaces F5's reset: Watchlist hides the rating and a switch back brings the typed one back.
test("Watchlist hides the rating and keeps it for a switch back", async () => {
  const { user, dialog } = await openAdd();

  await user.type(field(dialog, "Rating"), "9.4");
  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  expect(within(dialog).queryByRole("textbox", { name: "Rating" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  expect(field(dialog, "Rating").value).toBe("9.4");
});

test("AC15 Watchlist hides the take box, keeps the text for a switch back, and saves without it", async () => {
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 0, seasonRatingCount: 0, episodeRatingCount: 0, clearsRating: true, clearsTake: true, progressRevision: 0, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...saved, status: "watchlist", rating: null, take: null } });
  const { user, dialog } = await openEdit();

  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  expect(within(dialog).queryByRole("textbox", { name: "Your Take" })).toBeNull();
  expect(within(dialog).queryByText(/\/500$/)).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Watched" }));
  expect(field(dialog, "Your Take").value).toBe(copperKite.take);

  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({ id: copperKite.id, status: "watchlist" });
  expect(Object.fromEntries(update.mock.calls[1][0])).toEqual({ id: copperKite.id, status: "watchlist", progressRevision: "0", headerRevision: "0" });
});

test("the submit stays enabled until the save starts, then shows busy with its label kept", async () => {
  let finish: (result: Awaited<ReturnType<typeof addEntryAction>>) => void = () => {};
  add.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const { user, dialog } = await openAdd();
  const submit = within(dialog).getByRole("button", { name: "Add to Library" }) as HTMLButtonElement;

  await user.type(field(dialog, "Rating"), "9.4");
  await user.type(field(dialog, "Your Take"), "Quietly perfect.");
  expect(submit.disabled).toBe(false);
  await user.click(submit);

  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(within(dialog).getByRole("button", { name: "Add to Library" })).toBe(submit);
  expect(add).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(add.mock.calls[0][0])).toEqual({
    mediaType: "movie", tmdbId: "98124001", status: "watched", rating: "9.4", take: "Quietly perfect.",
  });
  // Settle the held save: React keeps later transitions waiting on an action that never ends.
  await act(async () => finish({ ok: false, error: "title-unavailable" }));
});

test("a failed save rolls back: the card keeps its values and the panel keeps the input with the fix", async () => {
  update.mockRejectedValue(new Error("Failed to fetch"));
  const { user, dialog } = await openEdit();

  expect(field(dialog, "Rating").value).toBe("9.0");
  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "7.5");
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));

  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("Couldn't save. Check your connection and try again.");
  expect(screen.getByRole("dialog", { name: "Copper Kite" })).toBe(dialog);
  expect(field(dialog, "Rating").value).toBe("7.5");
  expect(within(dialog).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  const submit = within(dialog).getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(within(card("Copper Kite")).getByText("9.0")).toBeTruthy();
  expect(within(card("Copper Kite")).getByText("Watched")).toBeTruthy();
});

test("field errors stop the save and name the fix", async () => {
  const { user, dialog } = await openAdd();
  const submit = within(dialog).getByRole("button", { name: "Add to Library" });

  for (const rating of ["10.1", "7.55", "-1", "abc"]) {
    await user.clear(field(dialog, "Rating"));
    await user.type(field(dialog, "Rating"), rating);
    await user.click(submit);
    expect(within(dialog).getByText("Use 0.0 to 10.0 with one decimal")).toBeTruthy();
    expect(field(dialog, "Rating").getAttribute("aria-invalid")).toBe("true");
  }
  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "10");

  await user.click(field(dialog, "Your Take"));
  await user.paste("🎬".repeat(500));
  expect(within(dialog).getByText("500/500")).toBeTruthy();
  await user.paste("!");
  expect(within(dialog).getByText("501/500")).toBeTruthy();
  await user.click(submit);
  expect(within(dialog).getByText("Keep it under 500 characters")).toBeTruthy();
  expect(add).not.toHaveBeenCalled();
});

test("refusals from the server show their fixes", async () => {
  add.mockResolvedValueOnce({ ok: false, error: "title-unavailable" });
  add.mockResolvedValueOnce({ ok: false, error: "title-not-found" });
  const { user, dialog } = await openAdd();
  const submit = within(dialog).getByRole("button", { name: "Add to Library" });

  await user.click(submit);
  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("TMDB isn't answering, so this title can't be checked. Try again in a minute.");
  await user.click(submit);
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toBe("TMDB no longer has this title."));
});

test("a deleted entry's save says so", async () => {
  update.mockResolvedValue({ ok: false, error: "entry-not-found" });
  const { user, dialog } = await openEdit();

  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("This entry was deleted. Close the panel to refresh.");
});

test("a saved add closes the panel and its search result then reads In library", async () => {
  add.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, take: null }, placement: { hidden: false, page: 1 } });
  const { user, dialog } = await openAdd();

  await user.click(within(dialog).getByRole("button", { name: "Add to Library" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.type(addField(), "kite"); // the add cleared the field (F4 review, Alvaro's pick)
  const kite = await screen.findByRole("option", { name: /Copper Kite/ });
  expect(within(kite).getByText("In Library")).toBeTruthy();
  expect(within(kite).getByText("Watched")).toBeTruthy();
});

test("a saved edit sends only the entry's own fields and closes the panel", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, rating: 96 } });
  const { user, dialog } = await openEdit();

  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "9.6");
  await user.click(within(dialog).getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({
    id: copperKite.id, status: "watched", rating: "9.6", take: copperKite.take,
  });
});

test("delete asks in place: Cancel takes Delete's spot and Yes ignores clicks for its first 400 ms", async () => {
  remove.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { user, dialog } = await openEdit();

  fireEvent.click(within(dialog).getByRole("button", { name: "Hold to Delete" })); // as a key press: a mouse holds
  const confirm = within(dialog).getByRole("group", { name: "Delete this entry?" });
  expect(within(confirm).getAllByRole("button").map((button) => button.textContent)).toEqual(["Cancel", "Yes, Delete"]);
  expect(within(dialog).queryByRole("button", { name: "Hold to Delete" })).toBeNull();
  expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" }));
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Hold to Delete" }));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  fireEvent.click(within(dialog).getByRole("button", { name: "Hold to Delete" }));
  const yes = within(dialog).getByRole("button", { name: "Yes, Delete" });
  fireEvent.click(yes);
  await act(() => vi.advanceTimersByTimeAsync(399));
  fireEvent.click(yes);
  expect(remove).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  fireEvent.click(yes);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(remove.mock.calls[0][0])).toEqual({ id: copperKite.id });
  vi.useRealTimers();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// ---- Fix round 1 (screenshot review and live pass) ----

const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;
const locked = (element: HTMLElement) =>
  (element as HTMLButtonElement).disabled || element.getAttribute("aria-disabled") === "true";
const spinnerIn = (element: HTMLElement) => element.querySelector('[data-slot="spinner"]');
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test("while the panel is open the page behind it is inert and \"/\" doesn't reach the Add field", async () => {
  const { user, dialog } = await openEdit();

  expect(document.querySelector("header")?.hasAttribute("inert")).toBe(true);
  expect(document.querySelector("main")?.hasAttribute("inert")).toBe(true);
  const save = inPanel(dialog, "Save Changes");
  save.focus();
  await user.keyboard("/");
  expect(document.activeElement).toBe(save);

  await user.click(inPanel(dialog, "Close"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.querySelector("header")?.hasAttribute("inert")).toBe(false);
  expect(document.querySelector("main")?.hasAttribute("inert")).toBe(false);
});

test("Tab and Shift+Tab wrap inside the panel with no empty stop", async () => {
  const { user, dialog } = await openEdit();
  const close = inPanel(dialog, "Close");
  const remove = inPanel(dialog, "Hold to Delete");

  remove.focus();
  await user.tab();
  expect(document.activeElement).toBe(close);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(remove);
});

test("closing returns focus to the card that opened the panel", async () => {
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Close"));
  await waitFor(() => expect(document.activeElement).toBe(card("Copper Kite")));
});

test("closing an add returns focus to the Add field", async () => {
  const { user } = await openAdd();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(addField()));
});

test("the fields lock while a save is in flight and come back with the input after a failure", async () => {
  let fail = () => {};
  update.mockReturnValue(new Promise((_, reject) => { fail = () => reject(new Error("Failed to fetch")); }));
  const { user, dialog } = await openEdit();

  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "7.5");
  await user.click(inPanel(dialog, "Save Changes"));
  expect(field(dialog, "Rating").readOnly).toBe(true);
  expect(field(dialog, "Your Take").readOnly).toBe(true);
  for (const name of ["Watchlist", "Watching", "Watched", "Hold to Delete"]) expect(locked(inPanel(dialog, name))).toBe(true);
  await user.type(field(dialog, "Your Take"), " and more");
  expect(field(dialog, "Your Take").value).toBe(copperKite.take);

  await act(async () => fail());
  await within(dialog).findByRole("alert");
  expect(field(dialog, "Rating").readOnly).toBe(false);
  expect(field(dialog, "Rating").value).toBe("7.5");
  expect(field(dialog, "Your Take").readOnly).toBe(false);
  for (const name of ["Watchlist", "Watching", "Watched", "Hold to Delete"]) expect(locked(inPanel(dialog, name))).toBe(false);
});

test("a panel opened from the keyboard opens without motion; a pointer open keeps the slide", async () => {
  const user = await renderLibrary([copperKite, paperMaze]);

  await user.click(screen.getByRole("link", { name: /^Paper Maze/ }));
  expect((await screen.findByRole("dialog", { name: "Paper Maze" })).hasAttribute("data-instant")).toBe(false);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  screen.getByRole("link", { name: /^Copper Kite/ }).focus();
  await user.keyboard("{Enter}");
  expect((await screen.findByRole("dialog", { name: "Copper Kite" })).hasAttribute("data-instant")).toBe(true);
});

test("a search result picked with Enter opens the add form without motion", async () => {
  const user = await renderLibrary([paperMaze]);
  await user.type(addField(), "kite");
  await screen.findByRole("option", { name: /Copper Kite/ });
  await user.keyboard("{ArrowDown}{Enter}");
  expect((await screen.findByRole("dialog", { name: "Copper Kite" })).hasAttribute("data-instant")).toBe(true);
});

test("the save and delete spinners wait 200 ms before showing, while the busy state is immediate", async () => {
  let finish = () => {};
  update.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ ok: false, error: "title-unavailable" }); }));
  let finishDelete = () => {};
  remove.mockReturnValue(new Promise((resolve) => { finishDelete = () => resolve({ ok: false, error: "invalid-input" }); }));
  const { dialog } = await openEdit();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

  const save = inPanel(dialog, "Save Changes");
  fireEvent.click(save);
  expect(save.getAttribute("aria-busy")).toBe("true");
  expect(save.disabled).toBe(true);
  expect(spinnerIn(save)).toBeNull();
  await later(199);
  expect(spinnerIn(save)).toBeNull();
  await later(1);
  expect(spinnerIn(save)).not.toBeNull();
  await act(async () => finish());
  await later(300);

  fireEvent.click(inPanel(dialog, "Hold to Delete"));
  await later(400);
  const yes = inPanel(dialog, "Yes, Delete");
  fireEvent.click(yes);
  expect(yes.getAttribute("aria-busy")).toBe("true");
  expect(spinnerIn(yes)).toBeNull();
  await later(200);
  expect(spinnerIn(yes)).not.toBeNull();
  await act(async () => finishDelete()); // React keeps later transitions waiting on an action that never ends
});

test("card clicks are ignored for 400 ms after the panel closes, so a double click can't open the next card", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { user, dialog } = await openEdit();
  vi.useFakeTimers({ toFake: ["Date"] });

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(card("Paper Maze"));
  expect(screen.queryByRole("dialog")).toBeNull();
  vi.advanceTimersByTime(400);
  await user.click(card("Paper Maze"));
  expect(await screen.findByRole("dialog", { name: "Paper Maze" })).toBeTruthy();
});

test("the selected status is the status group's Tab stop", async () => {
  const { dialog } = await openEdit();
  expect(inPanel(dialog, "Watched").tabIndex).toBe(0);
  expect(inPanel(dialog, "Watchlist").tabIndex).toBe(-1);
  expect(inPanel(dialog, "Watching").tabIndex).toBe(-1);
});

// Dogfood ISSUE-001 (Dec 13): ticks on the show page move a started show's status, and Back returns to the library
// with the panel still open. The panel follows the entry's new status, and Save with no change writes nothing (M1).
test.each([
  { from: "watched", to: "watching" }, // an episode unticked on the show page
  { from: "watching", to: "watched" }, // the show finished on the show page
] as const)("an open panel follows the entry's status when it changes elsewhere ($from to $to)", async ({ from, to }) => {
  const label = { watched: "Watched", watching: "Watching" };
  const show = { ...paperMaze, status: from };
  const user = userEvent.setup();
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<LibraryScreen library={libraryView([copperKite, show])} />);
  });
  await user.click(card("Paper Maze"));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  expect(inPanel(dialog, label[from]).getAttribute("aria-pressed")).toBe("true");

  await act(async () => {
    view.rerender(<LibraryScreen library={libraryView([copperKite, { ...show, status: to }])} />);
  });
  expect(inPanel(dialog, label[to]).getAttribute("aria-pressed")).toBe("true");
  expect(inPanel(dialog, label[from]).getAttribute("aria-pressed")).toBe("false");

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(update).not.toHaveBeenCalled();
  expect(saveShow).not.toHaveBeenCalled();
});

// The Dec 13 verify's edge case: a status picked here but not saved wins over a change from elsewhere, so an open
// Watchlist confirm still moves the entry to Watchlist (it sent the refreshed status with a cleared rating).
test("an unsaved status pick, and an open Watchlist confirm, survive a status change from elsewhere", async () => {
  const show = { ...paperMaze, status: "watched" as const, rating: 65, take: "Saved take" };
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 3, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watchlist", rating: null, take: null } });
  const user = userEvent.setup();
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<LibraryScreen library={libraryView([copperKite, show])} />);
  });
  await user.click(card("Paper Maze"));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });

  await user.click(inPanel(dialog, "Watchlist"));
  await user.click(inPanel(dialog, "Save Changes"));
  const confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await act(async () => {
    view.rerender(<LibraryScreen library={libraryView([copperKite, { ...show, status: "watching" }])} />);
  });
  // The confirm hides the panel from the accessibility tree while it's open.
  expect(within(dialog).getByRole("button", { name: "Watchlist", hidden: true }).getAttribute("aria-pressed")).toBe("true");

  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(Object.fromEntries(update.mock.calls[1][0])).toEqual({ id: paperMaze.id, status: "watchlist", progressRevision: "3", headerRevision: "0" });
});

// The Dec 13 closing verify (V-1) and fresh review (M5): the panel follows every field it hasn't been edited in, keeps
// what was typed or picked, and the Watchlist confirm always sends Watchlist.
async function openShow(show: typeof paperMaze) {
  const user = userEvent.setup();
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<LibraryScreen library={libraryView([copperKite, show])} />);
  });
  await user.click(card("Paper Maze"));
  const dialog = await screen.findByRole("dialog", { name: "Paper Maze" });
  const refresh = (next: Partial<typeof paperMaze>) => act(async () => {
    view.rerender(<LibraryScreen library={libraryView([copperKite, { ...show, ...next }])} />);
  });
  return { user, dialog, refresh };
}

test("editing a show to Watched asks before saving its status and other edits", async () => {
  const show = { ...paperMaze, status: "watchlist" as const };
  saveShow.mockResolvedValue({ ok: true, entry: { ...show, ...saved, status: "watched", rating: 85 } });
  const { user, dialog } = await openShow(show);

  await user.click(inPanel(dialog, "Watched"));
  await user.type(field(dialog, "Rating"), "8.5");
  await user.click(inPanel(dialog, "Save Changes"));

  const confirm = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  expect(within(confirm).getByText("This ticks every remaining aired episode.")).toBeTruthy();
  expect(saveShow).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  await markWatched(user);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form)))
    .toEqual([{ id: show.id, status: "watched", rating: "8.5" }]);
});

test("cancelling Watched in the library saves nothing and keeps the panel open", async () => {
  const { user, dialog } = await openShow(paperMaze);
  await user.click(inPanel(dialog, "Watched"));
  await user.type(field(dialog, "Your Take"), "An unsaved take");
  const save = inPanel(dialog, "Save Changes");
  await user.click(save);

  const confirm = await screen.findByRole("alertdialog", { name: "Mark as Watched?" });
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(document.activeElement).toBe(save));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByRole("dialog", { name: "Paper Maze" })).toBe(dialog);
  expect(field(dialog, "Your Take").value).toBe("An unsaved take");
  expect(saveShow).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test("adding a show as Watched saves directly", async () => {
  stubSearch(() => reply([fruitMarket]));
  add.mockResolvedValue({
    ok: true, entry: { ...paperMaze, ...saved, tmdbId: fruitMarket.id, status: "watched" },
    placement: { hidden: false, page: 1 },
  });
  const user = await renderLibrary([]);
  await user.type(addField(), "fruit");
  await user.click(await screen.findByRole("option", { name: /Fruit Market/ }));
  const dialog = await screen.findByRole("dialog", { name: "Fruit Market" });

  await user.click(inPanel(dialog, "Watching"));
  await user.click(inPanel(dialog, "Watched"));
  await user.click(inPanel(dialog, "Add to Library"));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(add.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([
    { mediaType: "tv", tmdbId: String(fruitMarket.id), status: "watched", rating: "", take: "" },
  ]);
});

test("saving a rating on an already Watched show saves directly", async () => {
  const show = { ...paperMaze, status: "watched" as const };
  saveShow.mockResolvedValue({ ok: true, entry: { ...show, ...saved, rating: 85 } });
  const { user, dialog } = await openShow(show);
  await user.type(field(dialog, "Rating"), "8.5");
  await user.click(inPanel(dialog, "Save Changes"));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([{ id: show.id, rating: "8.5" }]);
});

test("editing a movie to Watched saves directly", async () => {
  const movie = { ...copperKite, status: "watching" as const };
  update.mockResolvedValue({ ok: true, entry: { ...movie, ...saved, status: "watched" } });
  const user = await renderLibrary([movie]);
  await user.click(card("Copper Kite"));
  const dialog = await screen.findByRole("dialog", { name: "Copper Kite" });
  await user.click(inPanel(dialog, "Watched"));
  await user.click(inPanel(dialog, "Save Changes"));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(update.mock.calls.map(([form]) => form.get("status"))).toEqual(["watched"]);
});

test("an open Watchlist confirm sends Watchlist after two status changes from elsewhere", async () => {
  const show = { ...paperMaze, status: "watched" as const, rating: 65, take: "Saved take" };
  update.mockResolvedValueOnce({ ok: false, error: "confirm-needed", tickCount: 5, seasonRatingCount: 0, episodeRatingCount: 0, progressRevision: 3, headerRevision: 0 });
  update.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watchlist", rating: null, take: null } });
  const { user, dialog, refresh } = await openShow(show);

  await user.click(inPanel(dialog, "Watchlist"));
  await user.click(inPanel(dialog, "Save Changes"));
  const confirm = await screen.findByRole("alertdialog", { name: "Move to Watchlist?" });
  await refresh({ status: "watchlist", rating: null, take: null });
  await refresh({ status: "watching", rating: null, take: null });

  await act(() => new Promise((resolve) => setTimeout(resolve, 450))); // the confirm arms after 400 ms
  await user.click(within(confirm).getByRole("button", { name: "Move to Watchlist" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(Object.fromEntries(update.mock.calls[1][0])).toEqual({ id: paperMaze.id, status: "watchlist", progressRevision: "3", headerRevision: "0" });
});

test("a rating and take cleared elsewhere stay cleared in an open panel", async () => {
  const show = { ...paperMaze, status: "watched" as const, rating: 65, take: "Saved take" };
  saveShow.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watching", rating: null, take: null } });
  const { user, dialog, refresh } = await openShow(show);

  await refresh({ status: "watchlist", rating: null, take: null }); // moved to Watchlist on the show page
  await user.click(inPanel(dialog, "Watching"));
  expect(field(dialog, "Rating").value).toBe("");
  expect(field(dialog, "Your Take").value).toBe("");
  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([{ id: paperMaze.id, status: "watching" }]);
});

test("an unsaved status pick and a typed rating survive status changes from elsewhere that pass through them", async () => {
  const show = { ...paperMaze, status: "watched" as const, rating: 65, take: "Saved take" };
  saveShow.mockResolvedValueOnce({ ok: true, entry: { ...show, ...saved, status: "watching", rating: 70 } });
  const { user, dialog, refresh } = await openShow(show);

  await user.click(inPanel(dialog, "Watching"));
  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "7");
  await refresh({ status: "watching" });
  await refresh({ status: "watched" });
  expect(inPanel(dialog, "Watching").getAttribute("aria-pressed")).toBe("true");
  expect(field(dialog, "Rating").value).toBe("7");
  expect(field(dialog, "Your Take").value).toBe("Saved take");
  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveShow.mock.calls.map(([form]) => Object.fromEntries(form))).toEqual([{ id: paperMaze.id, status: "watching", rating: "7" }]);
});
