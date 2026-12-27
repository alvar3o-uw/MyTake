// The main buttons' pop, a success that is felt (the saved card's score ring, a new favourite's star) and hold to delete.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deleteEntryAction, updateEntryAction } from "@/app/actions/entries";
import { popStar, pulseRing } from "@/app/library/pop";
import { FavStar } from "@/app/shows/[id]/fav-star";
import { Button } from "@/components/ui/button";
import { addField, copperKite, paperMaze, renderLibrary } from "./library-fixtures";

vi.mock("@/app/actions/entries", () => ({
  addEntryAction: vi.fn(), updateEntryAction: vi.fn(), deleteEntryAction: vi.fn(), saveShowEditsAction: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

const update = vi.mocked(updateEntryAction);
const remove = vi.mocked(deleteEntryAction);
const saved = { userId: "u1", progressRevision: 0, headerRevision: 0, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, createdAt: new Date(), updatedAt: new Date() };

const played: { element: Element; frames: Keyframe[]; pseudo?: string | null }[] = [];
let reduced = false;

beforeEach(() => {
  played.length = 0;
  reduced = false;
  update.mockReset();
  remove.mockReset();
  const match = window.matchMedia;
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query.includes("prefers-reduced-motion") && reduced ? { ...match(query), matches: true } : match(query));
  Element.prototype.animate = function (this: Element, frames, options) {
    played.push({ element: this, frames: frames as Keyframe[], pseudo: (options as KeyframeAnimationOptions).pseudoElement });
    return { addEventListener() {}, removeEventListener() {}, cancel() {}, pause() {}, play() {} } as unknown as Animation;
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).animate;
});

const rings = () => played.filter(({ element, pseudo }) => element.matches(".lib-score") && !pseudo);
const inPanel = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name }) as HTMLButtonElement;

async function openEdit() {
  const user = await renderLibrary([copperKite, paperMaze]);
  await user.click(screen.getByRole("link", { name: /^Copper Kite/ }));
  return { user, dialog: await screen.findByRole("dialog", { name: "Copper Kite" }) };
}

// ---- Press ----

test("filled and delete buttons pop; the quiet ones keep the small press", () => {
  render(<>{(["default", "destructive", "outline-destructive", "outline", "ghost"] as const).map((variant) => (
    <Button key={variant} variant={variant}>{variant}</Button>))}</>);
  const pops = screen.getAllByRole("button").filter((one) => one.classList.contains("btn-pop")).map((one) => one.textContent);
  expect(pops).toEqual(["default", "destructive", "outline-destructive"]);
});

// ---- A success is felt ----

test("saving an edit pulses that card's score ring once, on what was saved", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved, rating: 96 } });
  const { user, dialog } = await openEdit();
  expect(rings()).toHaveLength(0);

  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rings()).toHaveLength(1);
  expect(rings()[0].element.closest("a")).toBe(screen.getByRole("link", { name: /^Copper Kite/ }));

  await user.click(addField()); // more renders don't play it again
  expect(rings()).toHaveLength(1);
});

test("saving with nothing changed closes the panel and pulses nothing", async () => {
  update.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Save Changes"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rings()).toHaveLength(0);
});

test("a failed save pulses nothing", async () => {
  update.mockResolvedValue({ ok: false, error: "invalid-input" });
  const { user, dialog } = await openEdit();
  await user.click(inPanel(dialog, "Save Changes"));
  await within(dialog).findByRole("alert");
  expect(rings()).toHaveLength(0);
});

test("under reduced motion the ring's light fades in place and a star stays still", () => {
  reduced = true;
  const { container } = render(<span className="lib-score" />);
  pulseRing(container.firstElementChild);
  popStar(container.firstElementChild);
  expect(played).toHaveLength(1);
  expect(played[0].pseudo).toBe("::after");
  expect(played[0].frames.every(({ scale }) => scale === 1)).toBe(true);
});

test("a star pops when it becomes the favourite: not on load, and not when it stops being it", () => {
  const { rerender } = render(<FavStar on />);
  rerender(<FavStar on={false} />);
  expect(played).toHaveLength(0);
  rerender(<FavStar on />);
  expect(played).toHaveLength(1);
  rerender(<FavStar on />);
  expect(played).toHaveLength(1);
});

// ---- Hold to delete ----

const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = { button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", pressure: 0.5, clientX: 10, clientY: 10 };

async function pressDelete(init: PointerEventInit = {}) {
  const { dialog } = await openEdit();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const button = inPanel(dialog, "Hold to Delete");
  fireEvent.pointerDown(button, { ...press, ...init });
  return { dialog, button };
}

test("holding Delete for a second deletes once, and the click that ends it asks nothing", async () => {
  let finish = () => {};
  remove.mockReturnValue(new Promise((resolve) => { finish = () => resolve({ ok: true, entry: { ...copperKite, ...saved } }); }));
  const { dialog, button } = await pressDelete();
  expect(button.getAttribute("data-hold")).toBe("on");
  await later(999);
  expect(remove).not.toHaveBeenCalled();
  await later(1);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(remove.mock.calls[0][0])).toEqual({ id: copperKite.id });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.disabled).toBe(true);

  fireEvent.pointerUp(button, press);
  fireEvent.click(button, { detail: 1 });
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();
  await later(3000);
  expect(remove).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  vi.useRealTimers();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("link", { name: /^Copper Kite/ })).toBeNull();
});

test.each<[string, (button: HTMLElement) => void]>([
  ["letting go", (button) => fireEvent.pointerUp(button, press)],
  ["leaving the button", (button) => fireEvent.pointerLeave(button, press)],
  ["a scroll taking the finger", (button) => fireEvent.pointerCancel(button, press)],
  ["a finger drifting off", (button) => fireEvent.pointerMove(button, { ...press, buttons: 1, pointerType: "touch", clientY: 30 })],
  ["letting go of the left button while another is down", (button) => fireEvent.pointerMove(button, { ...press, buttons: 4 })],
  ["Escape", () => fireEvent.keyDown(document.body, { key: "Escape" })],
  ["another window taking over", () => fireEvent.blur(window)],
  ["browser Back", () => fireEvent.popState(window)],
])("%s before the second is up deletes nothing", async (_name, stop) => {
  const { button } = await pressDelete();
  await later(950);
  await act(async () => stop(button));
  expect(button.getAttribute("data-hold")).toBeNull();
  await later(2000);
  expect(remove).not.toHaveBeenCalled();
});

test("moving a little on the button keeps the hold going", async () => {
  remove.mockResolvedValue({ ok: true, entry: { ...copperKite, ...saved } });
  const { button } = await pressDelete();
  await later(500);
  fireEvent.pointerMove(button, { ...press, buttons: 1, clientX: 14 });
  await later(500);
  expect(remove).toHaveBeenCalledTimes(1);
});

test("a right click doesn't start the hold", async () => {
  const { button } = await pressDelete({ button: 2 });
  expect(button.getAttribute("data-hold")).toBeNull();
  await later(2000);
  expect(remove).not.toHaveBeenCalled();
});

test.each(["mouse", "touch", "pen"])("a quick %s press deletes nothing and asks nothing", async (pointerType) => {
  const { dialog, button } = await pressDelete({ pointerType });
  await later(100);
  fireEvent.pointerUp(button, { ...press, pointerType });
  fireEvent.click(button, { detail: 1 });
  expect(button.getAttribute("data-hold")).toBeNull();
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();
  await later(2000);
  expect(remove).not.toHaveBeenCalled();
});

test("a key press asks first, even after a quick press", async () => {
  const { user, dialog } = await openEdit();
  const button = inPanel(dialog, "Hold to Delete");
  fireEvent.pointerDown(button, press);
  fireEvent.pointerUp(button, press);
  fireEvent.click(button, { detail: 1 });
  button.focus();
  await user.keyboard("{Enter}");
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await user.keyboard(" "); // focus is back on the button
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
});

test.each<[string, PointerEventInit | null, number]>([
  ["no pointer at all", null, 1],
  ["a pointer with no size (VoiceOver)", { width: 0, height: 0, pressure: 0 }, 1],
  ["a mouse with no pressure (TalkBack)", { width: 1, height: 1, pressure: 0 }, 1],
  ["a click with no count", press, 0],
])("a screen reader's press asks first: %s", async (_name, pointer, detail) => {
  const { dialog } = await openEdit();
  const button = inPanel(dialog, "Hold to Delete");
  if (pointer) {
    fireEvent.pointerDown(button, { ...press, ...pointer });
    fireEvent.pointerUp(button, { ...press, ...pointer });
  }
  fireEvent.click(button, { detail });
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
});

test.each<[string, (button: HTMLElement) => void]>([
  ["let go off the button", (button) => fireEvent.pointerLeave(button, press)],
  ["taken by a scroll", (button) => fireEvent.pointerCancel(button, press)],
  ["let go with no click", (button) => fireEvent.pointerUp(button, press)],
])("a screen reader's press still asks after a pointer's was %s", async (_name, end) => {
  const { dialog, button } = await pressDelete();
  await act(async () => end(button));
  await later(1000);
  fireEvent.click(button, { detail: 1 }); // no pointer of its own
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
});

test("a press that slides off and back before letting go asks nothing", async () => {
  const { dialog, button } = await pressDelete();
  await act(async () => fireEvent.pointerLeave(button, press));
  await later(2000);
  fireEvent.pointerUp(button, press);
  fireEvent.click(button, { detail: 1 });
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

test("a screen reader's slow press never deletes on its own", async () => {
  const { dialog, button } = await pressDelete({ width: 0, height: 0, pressure: 0 });
  expect(button.getAttribute("data-hold")).toBeNull();
  await later(1500);
  expect(remove).not.toHaveBeenCalled();
  fireEvent.pointerUp(button, press);
  fireEvent.click(button, { detail: 1 });
  expect(within(dialog).getByRole("group", { name: "Delete this entry?" })).toBeTruthy();
});

test("a hold that can't delete shows why, and holding again tries again", async () => {
  remove.mockRejectedValueOnce(new Error("offline"));
  const { dialog, button } = await pressDelete();
  const shown = vi.fn();
  button.scrollIntoView = shown; // on phones the message pushes it under the Open Show bar
  await later(1000);
  expect(shown).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByRole("alert").textContent).toBe("Couldn't delete. Check your connection and try again.");
  expect(within(dialog).queryByRole("button", { name: "Yes, Delete" })).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.pointerUp(button, press); // the finger was still down when it failed
  fireEvent.click(button, { detail: 1 });
  expect(within(dialog).queryByRole("group", { name: "Delete this entry?" })).toBeNull();

  remove.mockResolvedValueOnce({ ok: true, entry: { ...copperKite, ...saved } });
  fireEvent.pointerDown(button, press);
  await later(1000);
  expect(remove).toHaveBeenCalledTimes(2);
});
