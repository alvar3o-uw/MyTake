// The entry panel: add and edit (Q40, Q41), saves (busy, rollback), errors, and delete's in-place confirm (Q42).
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { addEntryAction, deleteEntryAction, updateEntryAction } from "@/app/actions/entries";
import { addField, copperKite, kiteResult, paperMaze, renderLibrary, reply, stubSearch } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const add = vi.mocked(addEntryAction);
const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const saved = { userId: "u1", createdAt: new Date(), updatedAt: new Date() };

beforeEach(() => {
  vi.unstubAllGlobals();
  add.mockReset();
  update.mockReset();
  remove.mockReset();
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
  await user.type(field(dialog, "Your take"), "Lovely");
  expect(within(dialog).getByText("6/500")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Add to library" })).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
});

test("Watchlist hides and clears the rating", async () => {
  const { user, dialog } = await openAdd();

  await user.type(field(dialog, "Rating"), "9.4");
  await user.click(within(dialog).getByRole("button", { name: "Watchlist" }));
  expect(within(dialog).queryByRole("textbox", { name: "Rating" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Watching" }));
  expect(field(dialog, "Rating").value).toBe("");
});

test("the submit stays enabled until the save starts, then shows busy with its label kept", async () => {
  let finish: (result: Awaited<ReturnType<typeof addEntryAction>>) => void = () => {};
  add.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const { user, dialog } = await openAdd();
  const submit = within(dialog).getByRole("button", { name: "Add to library" }) as HTMLButtonElement;

  await user.type(field(dialog, "Rating"), "9.4");
  await user.type(field(dialog, "Your take"), "Quietly perfect.");
  expect(submit.disabled).toBe(false);
  await user.click(submit);

  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled).toBe(true);
  expect(within(dialog).getByRole("button", { name: "Add to library" })).toBe(submit);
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
  await user.click(within(dialog).getByRole("button", { name: "Save changes" }));

  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("Couldn't save. Check your connection and try again.");
  expect(screen.getByRole("dialog", { name: "Copper Kite" })).toBe(dialog);
  expect(field(dialog, "Rating").value).toBe("7.5");
  expect(within(dialog).getByRole("button", { name: "Watching" }).getAttribute("aria-pressed")).toBe("true");
  const submit = within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(false);
  expect(submit.getAttribute("aria-busy")).toBeNull();
  expect(within(card("Copper Kite")).getByText("9.0")).toBeTruthy();
  expect(within(card("Copper Kite")).getByText("Watched")).toBeTruthy();
});

test("field errors stop the save and name the fix", async () => {
  const { user, dialog } = await openAdd();
  const submit = within(dialog).getByRole("button", { name: "Add to library" });

  for (const rating of ["10.1", "7.55", "-1", "abc"]) {
    await user.clear(field(dialog, "Rating"));
    await user.type(field(dialog, "Rating"), rating);
    await user.click(submit);
    expect(within(dialog).getByText("Use 0.0 to 10.0 with one decimal")).toBeTruthy();
    expect(field(dialog, "Rating").getAttribute("aria-invalid")).toBe("true");
  }
  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "10");

  await user.click(field(dialog, "Your take"));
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
  const submit = within(dialog).getByRole("button", { name: "Add to library" });

  await user.click(submit);
  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("TMDB isn't answering, so this title can't be checked. Try again in a minute.");
  await user.click(submit);
  await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toBe("TMDB no longer has this title."));
});

test("a deleted entry's save says so", async () => {
  update.mockResolvedValue({ ok: false, error: "entry-not-found" });
  const { user, dialog } = await openEdit();

  await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
  expect((await within(dialog).findByRole("alert")).textContent)
    .toBe("This entry was deleted. Close the panel to refresh.");
});

test("a saved add closes the panel and its search result then reads In library", async () => {
  add.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, take: null } });
  const { user, dialog } = await openAdd();

  await user.click(within(dialog).getByRole("button", { name: "Add to library" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(addField());
  const kite = await screen.findByRole("option", { name: /Copper Kite/ });
  expect(within(kite).getByText("In library")).toBeTruthy();
  expect(within(kite).getByText("Watched")).toBeTruthy();
});

test("a saved edit sends only the entry's own fields and closes the panel", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, rating: 96 } });
  const { user, dialog } = await openEdit();

  await user.clear(field(dialog, "Rating"));
  await user.type(field(dialog, "Rating"), "9.6");
  await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(Object.fromEntries(update.mock.calls[0][0])).toEqual({
    id: copperKite.id, status: "watched", rating: "9.6", take: copperKite.take,
  });
});

test("delete asks in place: Cancel takes Delete's spot and Yes ignores clicks for its first 400 ms", async () => {
  remove.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { user, dialog } = await openEdit();

  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  const confirm = within(dialog).getByRole("group", { name: "Delete this entry?" });
  expect(within(confirm).getAllByRole("button").map((button) => button.textContent)).toEqual(["Cancel", "Yes, delete"]);
  expect(within(dialog).queryByRole("button", { name: "Delete" })).toBeNull();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  const yes = within(dialog).getByRole("button", { name: "Yes, delete" });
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
